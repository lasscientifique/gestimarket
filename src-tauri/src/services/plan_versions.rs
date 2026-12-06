//! Versions du plan de la boutique (0.38) : copie du plan (niveaux, meubles, cases et rangement des
//! produits), enregistrée à la main, ou automatiquement avant une grosse opération : plan dessiné par
//! l'assistant, meuble garni supprimé, niveau supprimé, dessin du bâtiment changé, retour à une version.
//!
//! Revenir à une version remet le plan et le rangement des produits comme à cette date. Le stock, les
//! ventes, les produits et l'historique ne changent jamais : seuls les meubles et les places des produits
//! bougent. Un produit créé depuis garde sa place si sa case existe encore, sinon il devient « non rangé ».
//! Juste avant, l'état actuel est enregistré (copie automatique) : un retour peut lui-même être annulé.
//!
//! Format : tables copiées colonne par colonne ({cols, rows}) ; au retour, seules les colonnes encore
//! présentes sont relues (une version enregistrée avant une migration reste lisible).

use std::collections::{HashMap, HashSet};

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

use crate::db;
use crate::error::{invalid, AppResult};
use crate::services::{audit, media};
use crate::state::SessionUser;

/// Copies automatiques gardées : les plus anciennes sont effacées. Les versions nommées restent.
pub const KEEP_AUTO: i64 = 15;
/// Versions nommées (enregistrées à la main), au plus.
pub const MAX_NAMED: i64 = 50;
/// Copie automatique « en rafale » (plusieurs meubles supprimés de suite) : une seule par période (secondes).
const BURST_SECONDS: i64 = 120;
const FORMAT: i64 = 1;

#[derive(Debug, Serialize)]
pub struct PlanVersion {
    pub id: i64,
    pub name: String,
    /// Copie automatique (avant une grosse opération) ; faux : version nommée.
    pub auto: bool,
    pub username: Option<String>,
    pub floors: i64,
    pub fixtures: i64,
    /// Places de produits (principales et autres) dans cette version.
    pub placed: i64,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct Restored {
    pub floors: i64,
    pub fixtures: i64,
    pub placed: i64,
    /// Produits qui avaient une place et n'en ont plus après le retour (leur meuble n'existait pas dans cette version).
    pub unplaced: i64,
}

pub fn list(conn: &Connection) -> AppResult<Vec<PlanVersion>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, auto, username, floors, fixtures, placed, created_at FROM plan_versions ORDER BY created_at DESC, id DESC",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PlanVersion {
                id: r.get(0)?,
                name: r.get(1)?,
                auto: r.get::<_, i64>(2)? != 0,
                username: r.get(3)?,
                floors: r.get(4)?,
                fixtures: r.get(5)?,
                placed: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

// ───────────────────────────── Copie du plan ─────────────────────────────

fn to_json(v: ValueRef) -> Value {
    match v {
        ValueRef::Null | ValueRef::Blob(_) => Value::Null,
        ValueRef::Integer(i) => json!(i),
        ValueRef::Real(f) => json!(f),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
    }
}

fn to_sql(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(*b as i64),
        Value::Number(n) => match n.as_i64() {
            Some(i) => SqlValue::Integer(i),
            None => SqlValue::Real(n.as_f64().unwrap_or(0.0)),
        },
        Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

/// Lignes d'une requête : {cols: [...], rows: [[...], ...]}.
fn dump(conn: &Connection, sql: &str) -> AppResult<Value> {
    let mut stmt = conn.prepare(sql)?;
    let cols: Vec<String> = stmt.column_names().map(|c| c.to_string()).collect();
    let n = cols.len();
    let rows = stmt
        .query_map([], |r| {
            let mut row = Vec::with_capacity(n);
            for i in 0..n {
                row.push(to_json(r.get_ref(i)?));
            }
            Ok(Value::Array(row))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({ "cols": cols, "rows": rows }))
}

fn pairs(conn: &Connection, sql: &str) -> AppResult<Vec<(i64, i64)>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

struct Capture {
    data: Value,
    floors: i64,
    fixtures: i64,
    placed: i64,
    media: Vec<i64>,
}

fn capture(conn: &Connection) -> AppResult<Capture> {
    let floors = dump(conn, "SELECT * FROM store_floors ORDER BY id")?;
    let fixtures = dump(conn, "SELECT * FROM fixtures ORDER BY id")?;
    let locations = dump(conn, "SELECT * FROM locations ORDER BY id")?;
    // Meubles personnalisés utilisés : recréés au retour s'ils ont été supprimés de la palette entre-temps.
    let types = dump(conn, "SELECT * FROM fixture_types WHERE id IN (SELECT type_id FROM fixtures) ORDER BY id")?;
    let primaries = pairs(conn, "SELECT id, location_id FROM products WHERE location_id IS NOT NULL ORDER BY id")?;
    let mut stmt = conn.prepare("SELECT product_id, location_id, created_at FROM product_locations ORDER BY product_id, location_id")?;
    let others = stmt
        .query_map([], |r| Ok(json!([r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?])))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    let max_product: i64 = conn.query_row("SELECT COALESCE(MAX(id), 0) FROM products", [], |r| r.get(0))?;
    let media: Vec<i64> = pairs(conn, "SELECT backdrop_id, 0 FROM store_floors WHERE backdrop_id IS NOT NULL")?
        .into_iter()
        .map(|(m, _)| m)
        .collect();
    let count = |v: &Value| v["rows"].as_array().map(|a| a.len() as i64).unwrap_or(0);
    let (n_floors, n_fixtures) = (count(&floors), count(&fixtures));
    let placed = primaries.len() as i64 + others.len() as i64;
    Ok(Capture {
        data: json!({
            "format": FORMAT,
            "max_product": max_product,
            "store_floors": floors,
            "fixture_types": types,
            "fixtures": fixtures,
            "locations": locations,
            "primaries": primaries,
            "others": others,
        }),
        floors: n_floors,
        fixtures: n_fixtures,
        placed,
        media,
    })
}

fn insert(conn: &Connection, name: &str, auto: bool, user: Option<&SessionUser>, c: &Capture) -> AppResult<i64> {
    let media_ids = if c.media.is_empty() {
        String::new()
    } else {
        format!(",{},", c.media.iter().map(|m| m.to_string()).collect::<Vec<_>>().join(","))
    };
    conn.execute(
        "INSERT INTO plan_versions (name, auto, username, floors, fixtures, placed, media_ids, data, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            name,
            auto as i64,
            user.map(|u| u.full_name.clone()),
            c.floors,
            c.fixtures,
            c.placed,
            media_ids,
            c.data.to_string(),
            db::now()
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

/// Dessins du bâtiment gardés par une version : effacés s'ils ne servent plus à rien.
fn release_media(conn: &Connection, media_ids: &str) -> AppResult<()> {
    for m in media_ids.split(',').filter_map(|s| s.trim().parse::<i64>().ok()) {
        media::cleanup(conn, Some(m))?;
    }
    Ok(())
}

/// Enregistre le plan actuel sous un nom (version nommée).
pub fn save(conn: &Connection, user: &SessionUser, name: &str) -> AppResult<PlanVersion> {
    let name = name.trim();
    if name.is_empty() {
        return invalid("Donnez un nom à cette version du plan (ex. Avant les travaux, Rentrée).");
    }
    if name.chars().count() > 80 {
        return invalid("Nom de version trop long (80 caractères au plus).");
    }
    let named: i64 = conn.query_row("SELECT COUNT(*) FROM plan_versions WHERE auto = 0", [], |r| r.get(0))?;
    if named >= MAX_NAMED {
        return invalid(format!("Déjà {MAX_NAMED} versions enregistrées : supprimez-en une ancienne d'abord."));
    }
    let c = capture(conn)?;
    let id = insert(conn, name, false, Some(user), &c)?;
    audit::log(conn, user, "Plan : version enregistrée", "plan", Some(id), format!("« {name} » — {} meuble(s)", c.fixtures))?;
    get(conn, id)
}

fn get(conn: &Connection, id: i64) -> AppResult<PlanVersion> {
    list(conn)?
        .into_iter()
        .find(|v| v.id == id)
        .ok_or_else(|| crate::error::AppError::Validation("Version du plan introuvable.".into()))
}

/// Copie automatique avant une grosse opération. Plan vide : rien à garder. `burst` : une seule copie
/// par période quand l'opération se répète (plusieurs meubles supprimés de suite).
pub fn auto_save(conn: &Connection, user: Option<&SessionUser>, name: &str, burst: bool) -> AppResult<Option<i64>> {
    let (fixtures, backdrops): (i64, i64) = conn.query_row(
        "SELECT (SELECT COUNT(*) FROM fixtures), (SELECT COUNT(*) FROM store_floors WHERE backdrop_id IS NOT NULL)",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if fixtures == 0 && backdrops == 0 {
        return Ok(None);
    }
    if burst {
        let recent: Option<String> = conn
            .query_row("SELECT created_at FROM plan_versions WHERE auto = 1 ORDER BY id DESC LIMIT 1", [], |r| r.get(0))
            .optional()?;
        if let Some(at) = recent {
            let fresh: bool = conn.query_row(
                "SELECT (julianday(?1) - julianday(?2)) * 86400 < ?3",
                params![db::now(), at, BURST_SECONDS],
                |r| r.get(0),
            )?;
            if fresh {
                return Ok(None);
            }
        }
    }
    let c = capture(conn)?;
    let id = insert(conn, name, true, user, &c)?;
    // Les plus anciennes copies automatiques s'effacent (et leurs dessins du bâtiment s'ils ne servent plus).
    let mut stmt = conn.prepare("SELECT id, media_ids FROM plan_versions WHERE auto = 1 ORDER BY id DESC LIMIT -1 OFFSET ?1")?;
    let old = stmt.query_map([KEEP_AUTO], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?.collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    for (vid, media_ids) in old {
        conn.execute("DELETE FROM plan_versions WHERE id = ?1", [vid])?;
        release_media(conn, &media_ids)?;
    }
    Ok(Some(id))
}

pub fn delete(conn: &Connection, user: &SessionUser, id: i64) -> AppResult<()> {
    let row: Option<(String, String)> = conn
        .query_row("SELECT name, media_ids FROM plan_versions WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let Some((name, media_ids)) = row else {
        return invalid("Version du plan introuvable.");
    };
    conn.execute("DELETE FROM plan_versions WHERE id = ?1", [id])?;
    release_media(conn, &media_ids)?;
    audit::log(conn, user, "Plan : version supprimée", "plan", Some(id), format!("« {name} »"))?;
    Ok(())
}

// ───────────────────────────── Retour à une version ─────────────────────────────

fn columns(conn: &Connection, table: &str) -> AppResult<HashSet<String>> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let cols = stmt.query_map([], |r| r.get::<_, String>(1))?.collect::<Result<HashSet<_>, _>>()?;
    Ok(cols)
}

/// Remet les lignes d'une table copiée (colonnes encore présentes seulement). `fix` corrige une ligne avant
/// l'écriture (nom de colonne → valeur) ; elle peut l'écarter en rendant faux.
fn restore_rows(
    conn: &Connection,
    table: &str,
    data: &Value,
    fix: &mut dyn FnMut(&mut HashMap<String, Value>) -> AppResult<bool>,
) -> AppResult<i64> {
    let existing = columns(conn, table)?;
    let cols: Vec<String> = data["cols"]
        .as_array()
        .map(|a| a.iter().filter_map(|c| c.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let keep: Vec<(usize, &String)> = cols.iter().enumerate().filter(|(_, c)| existing.contains(*c)).collect();
    if keep.is_empty() {
        return Ok(0);
    }
    let sql = format!(
        "INSERT INTO {table} ({}) VALUES ({})",
        keep.iter().map(|(_, c)| format!("\"{c}\"")).collect::<Vec<_>>().join(", "),
        (1..=keep.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(", ")
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut n = 0;
    for row in data["rows"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let Some(values) = row.as_array() else { continue };
        let mut map: HashMap<String, Value> =
            keep.iter().map(|(i, c)| ((*c).clone(), values.get(*i).cloned().unwrap_or(Value::Null))).collect();
        if !fix(&mut map)? {
            continue;
        }
        stmt.execute(params_from_iter(keep.iter().map(|(_, c)| to_sql(&map[*c]))))?;
        n += 1;
    }
    Ok(n)
}

fn id_of(v: &Value) -> Option<i64> {
    v.as_i64()
}

pub fn restore(conn: &mut Connection, user: &SessionUser, id: i64) -> AppResult<Restored> {
    let row: Option<(String, String, String)> = conn
        .query_row("SELECT name, created_at, data FROM plan_versions WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let Some((name, created_at, data)) = row else {
        return invalid("Version du plan introuvable.");
    };
    let snap: Value = serde_json::from_str(&data).map_err(|_| crate::error::AppError::Validation("Version du plan illisible.".into()))?;
    if snap["format"].as_i64().unwrap_or(0) > FORMAT {
        return invalid("Cette version du plan vient d'une version plus récente de GestiMarket : mettez GestiMarket à jour.");
    }
    let max_product = snap["max_product"].as_i64().unwrap_or(0);

    let tx = conn.transaction()?;
    // 1. L'état actuel est gardé : le retour peut être annulé.
    auto_save(&tx, Some(user), &format!("Avant le retour à « {name} »"), false)?;

    // 2. Places actuelles des produits, et dessins du bâtiment utilisés aujourd'hui.
    let current_primary: HashMap<i64, i64> =
        pairs(&tx, "SELECT id, location_id FROM products WHERE location_id IS NOT NULL")?.into_iter().collect();
    let mut stmt = tx.prepare("SELECT product_id, location_id, created_at FROM product_locations")?;
    let current_others = stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    let old_media: Vec<i64> =
        pairs(&tx, "SELECT backdrop_id, 0 FROM store_floors WHERE backdrop_id IS NOT NULL")?.into_iter().map(|(m, _)| m).collect();

    // 3. Plan actuel retiré (les produits, leur stock et leurs ventes ne sont pas touchés).
    tx.execute_batch(
        "DELETE FROM product_locations;
         DELETE FROM locations;
         DELETE FROM fixtures;
         DELETE FROM store_floors;",
    )?;

    // 4. Meubles personnalisés supprimés depuis : recréés (ou remplacés par celui qui a pris leur code).
    let mut type_map: HashMap<i64, i64> = HashMap::new();
    restore_rows(&tx, "fixture_types", &snap["fixture_types"], &mut |row| {
        let (Some(tid), Some(code)) = (row.get("id").and_then(id_of), row.get("code").and_then(|c| c.as_str()).map(String::from)) else {
            return Ok(false);
        };
        if tx.query_row("SELECT 1 FROM fixture_types WHERE id = ?1", [tid], |_| Ok(())).optional()?.is_some() {
            return Ok(false);
        }
        let same_code: Option<i64> =
            tx.query_row("SELECT id FROM fixture_types WHERE code = ?1 COLLATE NOCASE", [&code], |r| r.get(0)).optional()?;
        if let Some(other) = same_code {
            type_map.insert(tid, other);
            return Ok(false);
        }
        Ok(true)
    })?;

    // 5. Niveaux, meubles et cases de la version (mêmes numéros qu'à l'époque).
    let floors = restore_rows(&tx, "store_floors", &snap["store_floors"], &mut |row| {
        // Dessin du bâtiment effacé depuis : le niveau revient sans dessin.
        if let Some(m) = row.get("backdrop_id").and_then(id_of) {
            if tx.query_row("SELECT 1 FROM media WHERE id = ?1", [m], |_| Ok(())).optional()?.is_none() {
                row.insert("backdrop_id".into(), Value::Null);
                row.insert("backdrop".into(), Value::Null);
            }
        }
        Ok(true)
    })?;
    if floors == 0 {
        return invalid("Cette version du plan est vide.");
    }
    let fixtures = restore_rows(&tx, "fixtures", &snap["fixtures"], &mut |row| {
        if let Some(t) = row.get("type_id").and_then(id_of) {
            if let Some(to) = type_map.get(&t) {
                row.insert("type_id".into(), json!(to));
            }
        }
        Ok(true)
    })?;
    restore_rows(&tx, "locations", &snap["locations"], &mut |_| Ok(true))?;

    // 6. Places des produits : celles de la version pour les produits qui existaient alors, les places
    //    actuelles (si leur case existe encore) pour les produits créés depuis.
    let products: HashSet<i64> = pairs(&tx, "SELECT id, 0 FROM products")?.into_iter().map(|(p, _)| p).collect();
    let slots: HashSet<i64> = pairs(&tx, "SELECT id, 0 FROM locations")?.into_iter().map(|(l, _)| l).collect();
    let ok = |p: i64, l: i64| products.contains(&p) && slots.contains(&l);
    let mut primary: HashMap<i64, i64> = HashMap::new();
    for pair in snap["primaries"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        if let (Some(p), Some(l)) = (pair.get(0).and_then(id_of), pair.get(1).and_then(id_of)) {
            if ok(p, l) {
                primary.insert(p, l);
            }
        }
    }
    let mut others: Vec<(i64, i64, String)> = Vec::new();
    for o in snap["others"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        if let (Some(p), Some(l)) = (o.get(0).and_then(id_of), o.get(1).and_then(id_of)) {
            if ok(p, l) {
                others.push((p, l, o.get(2).and_then(|c| c.as_str()).map(String::from).unwrap_or_else(db::now)));
            }
        }
    }
    for (&p, &l) in &current_primary {
        if p > max_product && ok(p, l) {
            primary.insert(p, l);
        }
    }
    for (p, l, at) in current_others {
        if p > max_product && ok(p, l) {
            others.push((p, l, at));
        }
    }
    // Pas de place principale mais d'autres places : la plus ancienne devient principale.
    others.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.2.cmp(&b.2)).then(a.1.cmp(&b.1)));
    for (p, l, _) in &others {
        primary.entry(*p).or_insert(*l);
    }
    let now = db::now();
    let mut touched: HashSet<i64> = current_primary.keys().copied().collect();
    touched.extend(primary.keys().copied());
    for p in touched {
        let new = primary.get(&p).copied();
        if new != current_primary.get(&p).copied() {
            tx.execute("UPDATE products SET location_id = ?1, updated_at = ?2 WHERE id = ?3", params![new, now, p])?;
        } else if new.is_some() {
            // Même case qu'avant (effacée puis remise avec le même numéro).
            tx.execute("UPDATE products SET location_id = ?1 WHERE id = ?2", params![new, p])?;
        }
    }
    let mut placed = primary.len() as i64;
    for (p, l, at) in &others {
        if primary.get(p) == Some(l) {
            continue;
        }
        placed += tx.execute(
            "INSERT OR IGNORE INTO product_locations (product_id, location_id, created_at) VALUES (?1, ?2, ?3)",
            params![p, l, at],
        )? as i64;
    }
    // Contrôle limité aux tables du plan (une vieille incohérence ailleurs ne bloque pas le retour).
    let broken: i64 = tx.query_row(
        "SELECT (SELECT COUNT(*) FROM pragma_foreign_key_check('store_floors'))
              + (SELECT COUNT(*) FROM pragma_foreign_key_check('fixtures'))
              + (SELECT COUNT(*) FROM pragma_foreign_key_check('locations'))
              + (SELECT COUNT(*) FROM pragma_foreign_key_check('product_locations'))",
        [],
        |r| r.get(0),
    )?;
    if broken > 0 {
        return Err(crate::error::AppError::Internal(format!("retour à une version du plan : {broken} référence(s) invalide(s)")));
    }
    // Dessins du bâtiment qui ne servent plus (ni au plan, ni à une version) : effacés.
    for m in old_media {
        media::cleanup(&tx, Some(m))?;
    }
    // Produits qui avaient une place et n'en ont plus (leur meuble n'existait pas dans cette version).
    let unplaced = current_primary.keys().filter(|p| !primary.contains_key(*p)).count() as i64;
    audit::log(
        &tx,
        user,
        "Plan : retour à une version",
        "plan",
        Some(id),
        format!("« {name} » du {created_at} — {fixtures} meuble(s), {placed} place(s) de produits"),
    )?;
    tx.commit()?;
    Ok(Restored { floors, fixtures, placed, unplaced })
}
