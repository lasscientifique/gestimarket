//! Plan de la boutique, comme un plan d'architecte : niveaux du bâtiment, palette de meubles
//! (gondoles, frigos, congélateurs, vitrines, présentoirs, réserve… et meubles personnalisés),
//! meubles posés sur le plan (position, taille et rotation en mètres) et leurs cases (étage × case).
//!
//! Rangement : « poser » un produit dans une case, le « prendre » (retirer), le déplacer.
//! Un produit a un emplacement principal (products.location_id) et d'autres emplacements
//! éventuels (product_locations) : rayon, réserve, frigo… Le stock reste global.

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::db;
use crate::error::{invalid, AppResult};
use crate::services::{audit, plan_versions, settings, templates};
use crate::state::SessionUser;

pub const MAX_LEVELS: i64 = 30;
pub const MAX_SECTIONS: i64 = 30;
const CATEGORIES: &[&str] = &["rayon", "froid", "presentation", "rangement", "zone", "batiment", "salle", "cuisine"];
const FLOOR_STYLES: &[&str] = &["tiles", "concrete", "wood", "vinyl"];

#[derive(Debug, Serialize)]
pub struct Floor {
    pub id: i64,
    pub name: String,
    pub sort: i64,
    pub width: f64,
    pub depth: f64,
    /// Hauteur des murs (mètres) et sol (tiles, concrete, wood, vinyl) pour la vue 3D.
    pub wall_height: f64,
    pub floor_style: String,
    /// Dessin du bâtiment en fond (image) et son cadrage {x, y, w, h, opacity} en mètres.
    pub backdrop_id: Option<i64>,
    pub backdrop: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FixtureType {
    pub id: i64,
    pub code: String,
    pub name: String,
    pub category: String,
    pub prefix: String,
    pub color: String,
    pub width: f64,
    pub depth: f64,
    pub levels: i64,
    pub sections: i64,
    pub storage: bool,
    pub builtin: bool,
    pub sort: i64,
    /// Nombre de meubles de ce type sur le plan.
    pub used: i64,
    /// Forme 3D : code d'un meuble de base (gondole, refrigerateur…) ou pièces d'un meuble composé (« compose:… »).
    pub model: String,
    /// Hauteur par défaut (mètres).
    pub height: f64,
    /// Places assises (tables, banquettes, comptoir de bar) ; 0 sinon.
    pub seats: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Fixture {
    pub id: i64,
    pub floor_id: i64,
    pub type_id: i64,
    pub type_code: String,
    pub type_name: String,
    pub category: String,
    /// Reçoit des produits (faux pour un mur, une porte, une pièce…).
    pub storage: bool,
    pub code: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub rotation: i64,
    /// Couleur affichée (celle du meuble, sinon celle du type).
    pub color: String,
    pub custom_color: Option<String>,
    pub levels: i64,
    pub sections: i64,
    pub notes: Option<String>,
    /// Produits rangés dans ce meuble (emplacement principal ou autre).
    pub product_count: i64,
    /// Forme 3D (celle du type) et hauteur (celle du meuble, sinon celle du type).
    pub model: String,
    pub height: f64,
    pub custom_height: Option<f64>,
    /// Places assises (celles du meuble, sinon celles du type) : couverts d'une table.
    pub seats: i64,
    pub custom_seats: Option<i64>,
    /// Porte : entrée principale du niveau (départ du chemin « Localiser un produit »).
    pub main_entry: bool,
    /// Sièges d'une table : vide = chaises ; club, rotin, plastique (fauteuils), tabouret.
    pub seat_style: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Plan {
    pub floors: Vec<Floor>,
    pub types: Vec<FixtureType>,
    pub fixtures: Vec<Fixture>,
    /// Produits actifs suivis en stock qui n'ont aucun emplacement (plats et services exclus).
    pub unplaced: i64,
}

const TYPE_SELECT: &str = "SELECT t.id, t.code, t.name, t.category, t.prefix, t.color, t.width, t.depth, t.levels, t.sections,
        t.storage, t.builtin, t.sort, (SELECT COUNT(*) FROM fixtures f WHERE f.type_id = t.id), t.model, t.height, t.seats
    FROM fixture_types t";

fn type_from_row(r: &Row) -> rusqlite::Result<FixtureType> {
    Ok(FixtureType {
        id: r.get(0)?,
        code: r.get(1)?,
        name: r.get(2)?,
        category: r.get(3)?,
        prefix: r.get(4)?,
        color: r.get(5)?,
        width: r.get(6)?,
        depth: r.get(7)?,
        levels: r.get(8)?,
        sections: r.get(9)?,
        storage: r.get(10)?,
        builtin: r.get(11)?,
        sort: r.get(12)?,
        used: r.get(13)?,
        model: r.get(14)?,
        height: r.get(15)?,
        seats: r.get(16)?,
    })
}

const FIXTURE_SELECT: &str = "SELECT f.id, f.floor_id, f.type_id, t.code, t.name, t.category, t.storage, f.code, f.name,
        f.x, f.y, f.w, f.h, f.rotation, COALESCE(NULLIF(f.color, ''), t.color), NULLIF(f.color, ''), f.levels, f.sections, f.notes,
        COALESCE(NULLIF(t.model, ''), t.code), COALESCE(f.height, t.height), f.height, COALESCE(f.seats, t.seats), f.seats, f.main_entry,
        f.seat_style
    FROM fixtures f JOIN fixture_types t ON t.id = f.type_id";

fn fixture_from_row(r: &Row) -> rusqlite::Result<Fixture> {
    Ok(Fixture {
        id: r.get(0)?,
        floor_id: r.get(1)?,
        type_id: r.get(2)?,
        type_code: r.get(3)?,
        type_name: r.get(4)?,
        category: r.get(5)?,
        storage: r.get(6)?,
        code: r.get(7)?,
        name: r.get(8)?,
        x: r.get(9)?,
        y: r.get(10)?,
        w: r.get(11)?,
        h: r.get(12)?,
        rotation: r.get(13)?,
        color: r.get(14)?,
        custom_color: r.get(15)?,
        levels: r.get(16)?,
        sections: r.get(17)?,
        notes: r.get(18)?,
        product_count: 0,
        model: r.get(19)?,
        height: r.get(20)?,
        custom_height: r.get(21)?,
        seats: r.get(22)?,
        custom_seats: r.get(23)?,
        main_entry: r.get(24)?,
        seat_style: r.get(25)?,
    })
}

/// Nombre de produits (actifs) rangés dans chaque meuble.
fn product_counts(conn: &Connection) -> AppResult<HashMap<i64, i64>> {
    let mut stmt = conn.prepare(
        "SELECT l.fixture_id, COUNT(DISTINCT x.pid) FROM (
             SELECT id AS pid, location_id AS lid FROM products WHERE active = 1 AND location_id IS NOT NULL
             UNION ALL
             SELECT pl.product_id, pl.location_id FROM product_locations pl JOIN products p ON p.id = pl.product_id WHERE p.active = 1
         ) x JOIN locations l ON l.id = x.lid GROUP BY l.fixture_id",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?;
    Ok(rows.collect::<Result<HashMap<_, _>, _>>()?)
}

pub fn get(conn: &Connection) -> AppResult<Plan> {
    let mut stmt =
        conn.prepare("SELECT id, name, sort, width, depth, wall_height, floor_style, backdrop_id, backdrop FROM store_floors ORDER BY sort, id")?;
    let floors = stmt
        .query_map([], |r| {
            Ok(Floor {
                id: r.get(0)?,
                name: r.get(1)?,
                sort: r.get(2)?,
                width: r.get(3)?,
                depth: r.get(4)?,
                wall_height: r.get(5)?,
                floor_style: r.get(6)?,
                backdrop_id: r.get(7)?,
                backdrop: r.get::<_, Option<String>>(8)?.and_then(|b| serde_json::from_str(&b).ok()),
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut stmt = conn.prepare(&format!("{TYPE_SELECT} ORDER BY t.builtin DESC, t.sort, t.name"))?;
    let types = stmt.query_map([], type_from_row)?.collect::<Result<Vec<_>, _>>()?;
    let counts = product_counts(conn)?;
    // Les pièces d'abord (dessinées sous les meubles), puis les meubles.
    let mut stmt = conn.prepare(&format!("{FIXTURE_SELECT} ORDER BY t.category = 'zone' DESC, f.id"))?;
    let fixtures = stmt
        .query_map([], fixture_from_row)?
        .map(|f| {
            f.map(|mut f| {
                f.product_count = counts.get(&f.id).copied().unwrap_or(0);
                f
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let unplaced = unplaced_count(conn)?;
    Ok(Plan { floors, types, fixtures, unplaced })
}

/// « Produits non rangés » : actifs, suivis en stock, sans emplacement principal ni autre emplacement.
/// Les plats et services (sans suivi de stock) et la fiche « Articles libres » ne comptent pas.
pub fn unplaced_count(conn: &Connection) -> AppResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM products p WHERE p.active = 1 AND p.is_system = 0 AND p.track_stock = 1 AND p.location_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM product_locations pl WHERE pl.product_id = p.id)",
        [],
        |r| r.get(0),
    )?)
}

pub fn get_fixture(conn: &Connection, id: i64) -> AppResult<Fixture> {
    let mut f = conn
        .query_row(&format!("{FIXTURE_SELECT} WHERE f.id = ?1"), [id], fixture_from_row)
        .optional()?
        .ok_or_else(|| crate::error::AppError::Validation("Meuble introuvable.".into()))?;
    f.product_count = product_counts(conn)?.get(&id).copied().unwrap_or(0);
    Ok(f)
}

fn get_type(conn: &Connection, id: i64) -> AppResult<FixtureType> {
    conn.query_row(&format!("{TYPE_SELECT} WHERE t.id = ?1"), [id], type_from_row)
        .optional()?
        .ok_or_else(|| crate::error::AppError::Validation("Type de meuble inconnu.".into()))
}

fn floor_size(conn: &Connection, floor_id: i64) -> AppResult<(f64, f64)> {
    conn.query_row("SELECT width, depth FROM store_floors WHERE id = ?1", [floor_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| crate::error::AppError::Validation("Niveau du bâtiment introuvable.".into()))
}

// ───────────────────────────── Cases ─────────────────────────────

/// Libellés affichés d'une case : numéro d'étage (si plusieurs) et de case (si plusieurs).
fn slot_labels(levels: i64, sections: i64, level: i64, section: i64) -> (String, String) {
    (
        if levels > 1 { level.to_string() } else { String::new() },
        if sections > 1 { section.to_string() } else { String::new() },
    )
}

/// Crée les cases manquantes d'un meuble (grille étages × cases complète).
pub fn ensure_slots(conn: &Connection, fixture_id: i64) -> AppResult<i64> {
    let (code, levels, sections, storage): (String, i64, i64, bool) = conn.query_row(
        "SELECT f.code, f.levels, f.sections, t.storage FROM fixtures f JOIN fixture_types t ON t.id = f.type_id WHERE f.id = ?1",
        [fixture_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    if !storage {
        return Ok(0);
    }
    let mut created = 0;
    let mut stmt = conn.prepare(
        "INSERT OR IGNORE INTO locations (fixture_id, level, section, bloc, etage, rangee) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?;
    for level in 1..=levels {
        for section in 1..=sections {
            let (etage, rangee) = slot_labels(levels, sections, level, section);
            created += stmt.execute(params![fixture_id, level, section, code, etage, rangee])? as i64;
        }
    }
    Ok(created)
}

/// Renumérote les libellés des cases après un changement d'étages ou de cases.
fn relabel(conn: &Connection, fixture_id: i64, levels: i64, sections: i64) -> AppResult<()> {
    conn.execute(
        "UPDATE locations SET etage = CASE WHEN ?2 > 1 THEN CAST(level AS TEXT) ELSE '' END,
                              rangee = CASE WHEN ?3 > 1 THEN CAST(section AS TEXT) ELSE '' END
         WHERE fixture_id = ?1",
        params![fixture_id, levels, sections],
    )?;
    Ok(())
}

/// Texte d'une case : « Réfrigérateur FR1 · Étage 3 · Case 2 ».
pub fn slot_text(conn: &Connection, location_id: i64) -> AppResult<String> {
    let (name, etage, rangee): (String, String, String) = conn
        .query_row(
            "SELECT f.name, l.etage, l.rangee FROM locations l JOIN fixtures f ON f.id = l.fixture_id WHERE l.id = ?1",
            [location_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| crate::error::AppError::Validation("Emplacement introuvable.".into()))?;
    let mut parts = vec![name];
    if !etage.is_empty() {
        parts.push(format!("Étage {etage}"));
    }
    if !rangee.is_empty() {
        parts.push(format!("Case {rangee}"));
    }
    Ok(parts.join(" · "))
}

// ───────────────────────────── Niveaux du bâtiment ─────────────────────────────

#[derive(Debug, Default, Deserialize)]
pub struct FloorInput {
    pub name: String,
    pub width: f64,
    pub depth: f64,
    #[serde(default)]
    pub wall_height: Option<f64>,
    #[serde(default)]
    pub floor_style: Option<String>,
}

pub fn save_floor(conn: &Connection, user: &SessionUser, id: Option<i64>, input: FloorInput) -> AppResult<i64> {
    let name = input.name.trim();
    if name.is_empty() {
        return invalid("Donnez un nom au niveau (ex. Rez-de-chaussée, 1er étage, Entrepôt).");
    }
    if !(2.0..=500.0).contains(&input.width) || !(2.0..=500.0).contains(&input.depth) {
        return invalid("Dimensions du niveau : de 2 à 500 mètres.");
    }
    if input.wall_height.is_some_and(|h| !(2.0..=12.0).contains(&h)) {
        return invalid("Hauteur des murs : de 2 à 12 mètres.");
    }
    if input.floor_style.as_deref().is_some_and(|s| !FLOOR_STYLES.contains(&s)) {
        return invalid("Revêtement de sol inconnu.");
    }
    let id = match id {
        Some(id) => {
            conn.execute(
                "UPDATE store_floors SET name = ?1, width = ?2, depth = ?3, wall_height = COALESCE(?4, wall_height),
                        floor_style = COALESCE(?5, floor_style) WHERE id = ?6",
                params![name, input.width, input.depth, input.wall_height, input.floor_style, id],
            )?;
            id
        }
        None => {
            let sort: i64 = conn.query_row("SELECT COALESCE(MAX(sort), -1) + 1 FROM store_floors", [], |r| r.get(0))?;
            conn.execute(
                "INSERT INTO store_floors (name, sort, width, depth, wall_height, floor_style) VALUES (?1, ?2, ?3, ?4, COALESCE(?5, 3.0), COALESCE(?6, 'tiles'))",
                params![name, sort, input.width, input.depth, input.wall_height, input.floor_style],
            )?;
            conn.last_insert_rowid()
        }
    };
    audit::log(conn, user, "Plan : niveau enregistré", "plan", Some(id), format!("{name} ({} × {} m)", input.width, input.depth))?;
    Ok(id)
}

pub fn delete_floor(conn: &Connection, user: &SessionUser, id: i64) -> AppResult<()> {
    let floors: i64 = conn.query_row("SELECT COUNT(*) FROM store_floors", [], |r| r.get(0))?;
    if floors <= 1 {
        return invalid("Le plan garde au moins un niveau.");
    }
    let placed: i64 = conn.query_row(
        "SELECT COUNT(*) FROM locations l JOIN fixtures f ON f.id = l.fixture_id WHERE f.floor_id = ?1
           AND (EXISTS (SELECT 1 FROM products p WHERE p.location_id = l.id)
                OR EXISTS (SELECT 1 FROM product_locations pl WHERE pl.location_id = l.id))",
        [id],
        |r| r.get(0),
    )?;
    if placed > 0 {
        return invalid(format!("Ce niveau contient des produits rangés ({placed} case(s)) : déplacez-les d'abord."));
    }
    let backdrop: Option<i64> = conn.query_row("SELECT backdrop_id FROM store_floors WHERE id = ?1", [id], |r| r.get(0)).optional()?.flatten();
    // Copie automatique du plan : le niveau peut revenir (Versions du plan).
    let name: Option<String> = conn.query_row("SELECT name FROM store_floors WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    if let Some(name) = &name {
        plan_versions::auto_save(conn, Some(user), &format!("Avant : niveau « {name} » supprimé"), false)?;
    }
    let n = conn.execute("DELETE FROM store_floors WHERE id = ?1", [id])?;
    if n == 0 {
        return invalid("Niveau introuvable.");
    }
    // Le dessin du bâtiment de ce niveau n'est plus utilisé.
    crate::services::media::cleanup(conn, backdrop)?;
    audit::log(conn, user, "Plan : niveau supprimé", "plan", Some(id), "")?;
    Ok(())
}

/// « Dupliquer le niveau » : nouveau niveau de même taille avec une copie de ses meubles
/// (vides de produits, codes suivants : GO1 → GO7, T1 → T9). Le dessin du bâtiment n'est pas copié.
pub fn duplicate_floor(conn: &mut Connection, user: &SessionUser, id: i64) -> AppResult<i64> {
    let tx = conn.transaction()?;
    let (name, width, depth, wall_height, floor_style): (String, f64, f64, f64, String) = tx
        .query_row("SELECT name, width, depth, wall_height, floor_style FROM store_floors WHERE id = ?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .optional()?
        .ok_or_else(|| crate::error::AppError::Validation("Niveau introuvable.".into()))?;
    let sort: i64 = tx.query_row("SELECT COALESCE(MAX(sort), -1) + 1 FROM store_floors", [], |r| r.get(0))?;
    let copy_name = format!("{name} (copie)");
    tx.execute(
        "INSERT INTO store_floors (name, sort, width, depth, wall_height, floor_style) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![copy_name, sort, width, depth, wall_height, floor_style],
    )?;
    let new_id = tx.last_insert_rowid();
    let mut stmt = tx.prepare(&format!("{FIXTURE_SELECT} WHERE f.floor_id = ?1 ORDER BY f.id"))?;
    let list: Vec<Fixture> = stmt.query_map([id], fixture_from_row)?.collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    for f in &list {
        let prefix: String = tx.query_row("SELECT prefix FROM fixture_types WHERE id = ?1", [f.type_id], |r| r.get(0))?;
        let code = next_code(&tx, &prefix)?;
        // « Gondole GO1 » devient « Gondole GO7 » ; un nom choisi par la boutique reste tel quel.
        let suffix = format!(" {}", f.code);
        let new_name = if f.name.ends_with(&suffix) { format!("{} {code}", &f.name[..f.name.len() - suffix.len()]) } else { f.name.clone() };
        tx.execute(
            "INSERT INTO fixtures (floor_id, type_id, code, name, x, y, w, h, rotation, color, levels, sections, notes, height, seats, main_entry, seat_style)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                new_id, f.type_id, code, new_name, f.x, f.y, f.w, f.h, f.rotation, f.custom_color, f.levels, f.sections, f.notes,
                f.custom_height, f.custom_seats, f.main_entry, f.seat_style
            ],
        )?;
        let fid = tx.last_insert_rowid();
        ensure_slots(&tx, fid)?;
    }
    audit::log(&tx, user, "Plan : niveau dupliqué", "plan", Some(new_id), format!("{name} → {copy_name} ({} élément(s))", list.len()))?;
    tx.commit()?;
    Ok(new_id)
}

// ───────────────────────────── Meubles ─────────────────────────────

/// Prochain code libre pour un préfixe : FR1, FR2…
fn next_code(conn: &Connection, prefix: &str) -> AppResult<String> {
    let mut stmt = conn.prepare("SELECT code FROM fixtures")?;
    let codes = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    let prefix = prefix.to_uppercase();
    let max = codes
        .iter()
        .filter_map(|c| c.to_uppercase().strip_prefix(prefix.as_str()).and_then(|n| n.parse::<i64>().ok()))
        .max()
        .unwrap_or(0);
    Ok(format!("{prefix}{}", max + 1))
}

fn check_code(conn: &Connection, code: &str, except: i64) -> AppResult<String> {
    let code = code.trim().to_uppercase();
    if code.is_empty() || code.chars().count() > 12 || !code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return invalid("Code du meuble : 1 à 12 lettres ou chiffres (ex. FR1, A, R-12).");
    }
    let taken: Option<i64> = conn
        .query_row("SELECT id FROM fixtures WHERE code = ?1 COLLATE NOCASE AND id <> ?2", params![code, except], |r| r.get(0))
        .optional()?;
    if taken.is_some() {
        return invalid(format!("Le code {code} est déjà utilisé par un autre meuble."));
    }
    Ok(code)
}

/// Nom court d'un type : « Gondole (rayon double face) » → « Gondole ».
fn short_name(name: &str) -> &str {
    name.split(" (").next().unwrap_or(name).split(" / ").next().unwrap_or(name).trim()
}

fn overlaps(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64)) -> bool {
    a.0 < b.0 + b.2 && b.0 < a.0 + a.2 && a.1 < b.1 + b.3 && b.1 < a.1 + a.3
}

/// Place libre sur un niveau pour un meuble de taille w × h (le niveau s'agrandit si besoin).
pub fn free_spot(conn: &Connection, floor_id: i64, w: f64, h: f64) -> AppResult<(f64, f64)> {
    if let Some(p) = scan_free(conn, floor_id, w, h)? {
        return Ok(p);
    }
    let (_, fd) = floor_size(conn, floor_id)?;
    let mut stmt = conn.prepare(
        "SELECT f.y + CASE WHEN f.rotation IN (90, 270) THEN f.w ELSE f.h END
         FROM fixtures f JOIN fixture_types t ON t.id = f.type_id WHERE f.floor_id = ?1 AND t.category <> 'zone'",
    )?;
    let bottoms = stmt.query_map([floor_id], |r| r.get::<_, f64>(0))?.collect::<Result<Vec<_>, _>>()?;
    // Plus de place : le niveau s'allonge, le meuble se place en bas.
    let bottom = bottoms.into_iter().fold(fd, f64::max);
    let y = bottom + 1.0;
    conn.execute("UPDATE store_floors SET depth = ?1 WHERE id = ?2", params![(y + h + 1.0).ceil(), floor_id])?;
    Ok((1.0, y))
}

/// Première place libre d'un niveau (de haut en bas, de gauche à droite), à 50 cm des autres meubles.
fn scan_free(conn: &Connection, floor_id: i64, w: f64, h: f64) -> AppResult<Option<(f64, f64)>> {
    let (fw, fd) = floor_size(conn, floor_id)?;
    let mut stmt = conn.prepare(
        "SELECT f.x, f.y, CASE WHEN f.rotation IN (90, 270) THEN f.h ELSE f.w END, CASE WHEN f.rotation IN (90, 270) THEN f.w ELSE f.h END
         FROM fixtures f JOIN fixture_types t ON t.id = f.type_id WHERE f.floor_id = ?1 AND t.category <> 'zone'",
    )?;
    let taken = stmt
        .query_map([floor_id], |r| Ok((r.get::<_, f64>(0)?, r.get::<_, f64>(1)?, r.get::<_, f64>(2)?, r.get::<_, f64>(3)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    let margin = 0.5;
    let mut y = 1.0;
    while y + h <= fd - margin + 1e-9 {
        let mut x = 1.0;
        while x + w <= fw - margin + 1e-9 {
            let r = (x - margin, y - margin, w + 2.0 * margin, h + 2.0 * margin);
            if !taken.iter().any(|t| overlaps(r, *t)) {
                return Ok(Some((x, y)));
            }
            x += 0.5;
        }
        y += 0.5;
    }
    Ok(None)
}

#[derive(Debug, Default, Deserialize)]
pub struct FixtureInput {
    pub floor_id: Option<i64>,
    /// Places assises d'une table ; 0 : celles du type.
    #[serde(default)]
    pub seats: Option<i64>,
    /// Porte : entrée principale du niveau.
    #[serde(default)]
    pub main_entry: Option<bool>,
    /// Sièges d'une table : « chaise » ou vide = chaises ; club, rotin, plastique, tabouret.
    #[serde(default)]
    pub seat_style: Option<String>,
    pub type_id: Option<i64>,
    pub code: Option<String>,
    pub name: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub w: Option<f64>,
    pub h: Option<f64>,
    pub rotation: Option<i64>,
    pub color: Option<String>,
    pub levels: Option<i64>,
    pub sections: Option<i64>,
    pub notes: Option<String>,
    /// Hauteur propre (mètres) ; 0 : celle du type.
    pub height: Option<f64>,
}

fn norm_rotation(r: i64) -> i64 {
    r.rem_euclid(360)
}

fn check_size(w: f64, h: f64) -> AppResult<()> {
    if !(0.05..=200.0).contains(&w) || !(0.05..=200.0).contains(&h) {
        return invalid("Taille du meuble : de 5 cm à 200 m.");
    }
    Ok(())
}

/// Places d'une table : vide ou 0 = celles de son type ; 40 au plus.
fn check_seats(n: Option<i64>) -> AppResult<Option<i64>> {
    match n {
        None => Ok(None),
        Some(n) if n <= 0 => Ok(None),
        Some(n) if n <= 40 => Ok(Some(n)),
        Some(_) => invalid("Places d'une table : 40 au plus."),
    }
}

/// Sièges d'une table : chaises (vide), fauteuils club, rotin ou plastique, tabourets.
pub const SEAT_STYLES: [&str; 5] = ["chaise", "club", "rotin", "plastique", "tabouret"];

/// Sièges d'une table : « chaise » ou vide = chaises (rien d'enregistré).
fn check_seat_style(s: &Option<String>) -> AppResult<Option<String>> {
    match db::clean(s).map(|v| v.to_lowercase()) {
        None => Ok(None),
        Some(v) if v == "chaise" => Ok(None),
        Some(v) if SEAT_STYLES.contains(&v.as_str()) => Ok(Some(v)),
        Some(_) => invalid("Sièges inconnus : chaises, fauteuils club, rotin ou plastique, tabourets."),
    }
}

/// Hauteur d'un meuble : vide ou 0 = celle de son type.
fn check_height(h: Option<f64>) -> AppResult<Option<f64>> {
    match h {
        None => Ok(None),
        Some(h) if h <= 0.0 => Ok(None),
        Some(h) if h.is_finite() && h <= 20.0 => Ok(Some(h)),
        Some(_) => invalid("Hauteur du meuble : 20 mètres au plus."),
    }
}

fn check_color(color: &Option<String>) -> AppResult<Option<String>> {
    match db::clean(color) {
        None => Ok(None),
        Some(c) if c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit()) => Ok(Some(c)),
        Some(_) => invalid("Couleur invalide (format #RRVVBB)."),
    }
}

/// Crée un meuble (position libre si non précisée) et ses cases.
pub fn create_fixture(conn: &Connection, user: Option<&SessionUser>, input: FixtureInput) -> AppResult<Fixture> {
    let t = get_type(conn, input.type_id.ok_or_else(|| crate::error::AppError::Validation("Choisissez un type de meuble.".into()))?)?;
    let floor_id = match input.floor_id {
        Some(f) => f,
        None => conn.query_row("SELECT id FROM store_floors ORDER BY sort, id LIMIT 1", [], |r| r.get(0))?,
    };
    let (fw, fd) = floor_size(conn, floor_id)?;
    let (w, h) = (input.w.unwrap_or(t.width), input.h.unwrap_or(t.depth));
    check_size(w, h)?;
    let (x, y) = match (input.x, input.y) {
        (Some(x), Some(y)) => (x.clamp(0.0, (fw - w).max(0.0)), y.clamp(0.0, (fd - h).max(0.0))),
        _ => free_spot(conn, floor_id, w, h)?,
    };
    let code = match db::clean(&input.code) {
        Some(c) => check_code(conn, &c, 0)?,
        None => next_code(conn, &t.prefix)?,
    };
    // Meuble : « Gondole GO1 » ; pièce, mur, porte… : « Salle de vente » (le code reste interne).
    let name = db::clean(&input.name).unwrap_or_else(|| {
        if t.storage {
            format!("{} {code}", short_name(&t.name))
        } else {
            short_name(&t.name).to_string()
        }
    });
    let (levels, sections) = if t.storage {
        (input.levels.unwrap_or(t.levels).clamp(1, MAX_LEVELS), input.sections.unwrap_or(t.sections).clamp(1, MAX_SECTIONS))
    } else {
        (1, 1)
    };
    let color = check_color(&input.color)?;
    let height = check_height(input.height)?;
    let seats = check_seats(input.seats)?;
    let seat_style = check_seat_style(&input.seat_style)?;
    let main_entry = input.main_entry.unwrap_or(false) && t.code == "porte";
    if main_entry {
        conn.execute("UPDATE fixtures SET main_entry = 0 WHERE floor_id = ?1", [floor_id])?;
    }
    conn.execute(
        "INSERT INTO fixtures (floor_id, type_id, code, name, x, y, w, h, rotation, color, levels, sections, notes, height, seats, main_entry, seat_style)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        params![
            floor_id, t.id, code, name, x, y, w, h, norm_rotation(input.rotation.unwrap_or(0)), color, levels, sections,
            db::clean(&input.notes), height, seats, main_entry, seat_style
        ],
    )?;
    let id = conn.last_insert_rowid();
    ensure_slots(conn, id)?;
    if let Some(u) = user {
        audit::log(conn, u, "Plan : meuble ajouté", "plan", Some(id), format!("{name} ({code})"))?;
    }
    get_fixture(conn, id)
}

/// Modifie un meuble : nom, code, taille, position, couleur, étages et cases.
pub fn update_fixture(conn: &mut Connection, user: &SessionUser, id: i64, input: FixtureInput) -> AppResult<Fixture> {
    let cur = get_fixture(conn, id)?;
    let tx = conn.transaction()?;
    let code = match db::clean(&input.code) {
        Some(c) if !c.eq_ignore_ascii_case(&cur.code) => check_code(&tx, &c, id)?,
        _ => cur.code.clone(),
    };
    let name = db::clean(&input.name).unwrap_or_else(|| cur.name.clone());
    let floor_id = input.floor_id.unwrap_or(cur.floor_id);
    let (w, h) = (input.w.unwrap_or(cur.w), input.h.unwrap_or(cur.h));
    check_size(w, h)?;
    let (fw, fd) = floor_size(&tx, floor_id)?;
    let rotation = norm_rotation(input.rotation.unwrap_or(cur.rotation));
    let mut x = input.x.unwrap_or(cur.x).clamp(-w, fw);
    let mut y = input.y.unwrap_or(cur.y).clamp(-h, fd);
    // Meuble envoyé sur un autre niveau sans position : à la place libre la plus proche de la même position.
    let loose = cur.category == "zone" || cur.category == "batiment" || cur.model == "texte" || is_loose(&cur.model);
    if floor_id != cur.floor_id && input.x.is_none() && input.y.is_none() && !loose {
        (x, y) = nearest_free(&tx, floor_id, w, h, rotation, x.clamp(0.0, (fw - w).max(0.0)), y.clamp(0.0, (fd - h).max(0.0)))?;
    }
    let (levels, sections) = if cur.storage {
        (input.levels.unwrap_or(cur.levels).clamp(1, MAX_LEVELS), input.sections.unwrap_or(cur.sections).clamp(1, MAX_SECTIONS))
    } else {
        (1, 1)
    };
    if levels < cur.levels || sections < cur.sections {
        let busy: i64 = tx.query_row(
            "SELECT COUNT(*) FROM locations l WHERE l.fixture_id = ?1 AND (l.level > ?2 OR l.section > ?3)
               AND (EXISTS (SELECT 1 FROM products p WHERE p.location_id = l.id)
                    OR EXISTS (SELECT 1 FROM product_locations pl WHERE pl.location_id = l.id))",
            params![id, levels, sections],
            |r| r.get(0),
        )?;
        if busy > 0 {
            return invalid(format!("{busy} case(s) à retirer contiennent encore des produits : déplacez-les d'abord."));
        }
        tx.execute("DELETE FROM locations WHERE fixture_id = ?1 AND (level > ?2 OR section > ?3)", params![id, levels, sections])?;
    }
    let color = match &input.color {
        Some(_) => check_color(&input.color)?,
        None => cur.custom_color.clone(),
    };
    let notes = match &input.notes {
        Some(_) => db::clean(&input.notes),
        None => cur.notes.clone(),
    };
    let height = match input.height {
        Some(_) => check_height(input.height)?,
        None => cur.custom_height,
    };
    let seats = match input.seats {
        Some(_) => check_seats(input.seats)?,
        None => cur.custom_seats,
    };
    let seat_style = match &input.seat_style {
        Some(_) => check_seat_style(&input.seat_style)?,
        None => cur.seat_style.clone(),
    };
    let main_entry = input.main_entry.unwrap_or(cur.main_entry) && cur.type_code == "porte";
    if main_entry && !cur.main_entry {
        tx.execute("UPDATE fixtures SET main_entry = 0 WHERE floor_id = ?1", [floor_id])?;
    }
    if floor_id != cur.floor_id || x != cur.x || y != cur.y || w != cur.w || h != cur.h || rotation != cur.rotation {
        check_places(&tx, &[(id, floor_id, rect_of(x, y, w, h, rotation))])?;
    }
    tx.execute(
        "UPDATE fixtures SET floor_id = ?1, code = ?2, name = ?3, x = ?4, y = ?5, w = ?6, h = ?7, rotation = ?8, color = ?9,
                levels = ?10, sections = ?11, notes = ?12, updated_at = ?13, height = ?15, seats = ?16, main_entry = ?17, seat_style = ?18
         WHERE id = ?14",
        params![floor_id, code, name, x, y, w, h, rotation, color, levels, sections, notes, db::now(), id, height, seats, main_entry, seat_style],
    )?;
    if code != cur.code {
        tx.execute("UPDATE locations SET bloc = ?1 WHERE fixture_id = ?2", params![code, id])?;
    }
    if levels != cur.levels || sections != cur.sections {
        relabel(&tx, id, levels, sections)?;
    }
    ensure_slots(&tx, id)?;
    if code != cur.code || name != cur.name || levels != cur.levels || sections != cur.sections {
        audit::log(&tx, user, "Plan : meuble modifié", "plan", Some(id), format!("{name} ({code}) — {levels} étage(s) × {sections} case(s)"))?;
    }
    tx.commit()?;
    get_fixture(conn, id)
}

#[derive(Debug, Deserialize)]
pub struct Geometry {
    pub id: i64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub rotation: i64,
}

/// Déplacements, redimensionnements et rotations (glisser-déposer, annuler / rétablir).
/// Refusé si un meuble sortirait de son niveau ou chevaucherait un autre meuble (voir `check_places`).
pub fn move_fixtures(conn: &mut Connection, items: Vec<Geometry>) -> AppResult<()> {
    let tx = conn.transaction()?;
    let mut moves = Vec::new();
    for g in &items {
        check_size(g.w, g.h)?;
        if !g.x.is_finite() || !g.y.is_finite() || g.x.abs() > 1000.0 || g.y.abs() > 1000.0 {
            return invalid("Position invalide.");
        }
        let floor: Option<i64> = tx.query_row("SELECT floor_id FROM fixtures WHERE id = ?1", [g.id], |r| r.get(0)).optional()?;
        if let Some(floor_id) = floor {
            moves.push((g.id, floor_id, rect_of(g.x, g.y, g.w, g.h, norm_rotation(g.rotation))));
        }
    }
    check_places(&tx, &moves)?;
    for g in &items {
        tx.execute(
            "UPDATE fixtures SET x = ?1, y = ?2, w = ?3, h = ?4, rotation = ?5, updated_at = ?6 WHERE id = ?7",
            params![g.x, g.y, g.w, g.h, norm_rotation(g.rotation), db::now(), g.id],
        )?;
    }
    tx.commit()?;
    Ok(())
}

// ───────────────────────────── Places libres (chevauchements) ─────────────────────────────

/// Emprise au sol : (x, y, largeur, profondeur) en mètres.
type Rect = (f64, f64, f64, f64);

/// Tolérance : deux meubles qui se touchent (ou presque) ne se chevauchent pas.
const TOUCH: f64 = 0.02;

/// Meuble d'un niveau, pour les contrôles de place.
struct Spot {
    id: i64,
    floor_id: i64,
    name: String,
    /// Pièce, texte, mur, porte, fenêtre… : se pose librement, comme dans la vue 3D.
    free: bool,
    /// Gêne la pose d'un meuble : tout sauf les pièces, les textes et les portes.
    obstacle: bool,
    rect: Rect,
}

/// Chaise, tabouret, fauteuil, pouf, chaise haute, parasol : posés librement (ils peuvent toucher une table ou
/// passer au-dessus), sans gêner la pose des autres meubles. Canapés et coins salon, eux, barrent le passage.
fn is_loose(model: &str) -> bool {
    matches!(model, "chaise" | "tabouret" | "parasol" | "fauteuil_club" | "fauteuil_rotin" | "fauteuil_plastique" | "pouf" | "chaise_haute")
}

/// Emprise au sol d'un meuble posé au coin (x, y), de taille w × h, tourné d'un quart de tour ou non.
fn rect_of(x: f64, y: f64, w: f64, h: f64, rot: i64) -> Rect {
    footprint(x + w / 2.0, y + h / 2.0, w, h, rot)
}

fn clash(a: Rect, b: Rect) -> bool {
    a.0 + TOUCH < b.0 + b.2 && b.0 + TOUCH < a.0 + a.2 && a.1 + TOUCH < b.1 + b.3 && b.1 + TOUCH < a.1 + a.3
}

fn inside(r: Rect, fw: f64, fd: f64) -> bool {
    r.0 >= -TOUCH && r.1 >= -TOUCH && r.0 + r.2 <= fw + TOUCH && r.1 + r.3 <= fd + TOUCH
}

fn spots(conn: &Connection, filter: &str, value: i64) -> AppResult<Vec<Spot>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT f.id, f.floor_id, f.name, t.category, COALESCE(NULLIF(t.model, ''), t.code), f.x, f.y, f.w, f.h, f.rotation
         FROM fixtures f JOIN fixture_types t ON t.id = f.type_id WHERE {filter}"
    ))?;
    let rows = stmt.query_map([value], |r| {
        let category: String = r.get(3)?;
        let model: String = r.get(4)?;
        Ok(Spot {
            id: r.get(0)?,
            floor_id: r.get(1)?,
            name: r.get(2)?,
            free: category == "zone" || category == "batiment" || model == "texte" || is_loose(&model),
            obstacle: !(category == "zone" || model == "texte" || model == "porte" || is_loose(&model)),
            rect: rect_of(r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?),
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// Nouvelles places de meubles (id, niveau, emprise) : aucun meuble ne sort de son niveau ni n'en chevauche
/// un autre. Les meubles déplacés ensemble sont contrôlés à leurs nouvelles places. Ce qui était déjà ainsi
/// avant le déplacement (plan dessiné avant la 0.17) reste permis.
fn check_places(conn: &Connection, moves: &[(i64, i64, Rect)]) -> AppResult<()> {
    let moved: HashMap<i64, (i64, Rect)> = moves.iter().map(|&(id, floor, r)| (id, (floor, r))).collect();
    let mut floors: Vec<i64> = moves.iter().map(|m| m.1).collect();
    floors.sort_unstable();
    floors.dedup();
    for floor_id in floors {
        let (fw, fd) = floor_size(conn, floor_id)?;
        let floor_name: String = conn.query_row("SELECT name FROM store_floors WHERE id = ?1", [floor_id], |r| r.get(0))?;
        let mut list = spots(conn, "f.floor_id = ?1", floor_id)?;
        // Meubles qui arrivent d'un autre niveau.
        for (&id, &(floor, _)) in &moved {
            if floor == floor_id && !list.iter().any(|s| s.id == id) {
                list.extend(spots(conn, "f.id = ?1", id)?);
            }
        }
        // Place sur ce niveau après le déplacement, et avant.
        let now = |s: &Spot| match moved.get(&s.id) {
            Some(&(floor, r)) => (floor == floor_id).then_some(r),
            None => Some(s.rect),
        };
        let was = |s: &Spot| (s.floor_id == floor_id).then_some(s.rect);
        for s in &list {
            let Some(&(floor, r)) = moved.get(&s.id) else { continue };
            if floor != floor_id || s.free {
                continue;
            }
            if !inside(r, fw, fd) && was(s).is_none_or(|w| inside(w, fw, fd)) {
                return invalid(format!("{} sortirait du niveau « {} » : le meuble revient à sa place.", s.name, floor_name));
            }
            for o in &list {
                if o.id == s.id || !o.obstacle {
                    continue;
                }
                let Some(ro) = now(o) else { continue };
                let before = matches!((was(s), was(o)), (Some(a), Some(b)) if clash(a, b));
                if clash(r, ro) && !before {
                    return invalid(format!("Place occupée par {} : le meuble revient à sa place.", o.name));
                }
            }
        }
    }
    Ok(())
}

/// Place libre la plus proche de (x, y) pour un meuble w × h : recherche par pas de 10 cm jusqu'à 6 m,
/// sinon la première place libre du niveau. Le niveau ne s'agrandit pas : un message le propose.
fn nearest_free(conn: &Connection, floor_id: i64, w: f64, h: f64, rot: i64, x: f64, y: f64) -> AppResult<(f64, f64)> {
    let (fw, fd) = floor_size(conn, floor_id)?;
    let obstacles: Vec<Rect> = spots(conn, "f.floor_id = ?1", floor_id)?.into_iter().filter(|s| s.obstacle).map(|s| s.rect).collect();
    let fits = |px: f64, py: f64| {
        let r = rect_of(px, py, w, h, rot);
        inside(r, fw, fd) && !obstacles.iter().any(|o| clash(r, *o))
    };
    if fits(x, y) {
        return Ok((x, y));
    }
    let mut offsets: Vec<(i32, i32)> = (-60..=60).flat_map(|i| (-60..=60).map(move |j| (i, j))).filter(|&(i, j)| i * i + j * j <= 3600).collect();
    offsets.sort_by_key(|&(i, j)| (i * i + j * j, j, i));
    for (i, j) in offsets {
        let (px, py) = (r2(x + f64::from(i) * 0.1), r2(y + f64::from(j) * 0.1));
        if fits(px, py) {
            return Ok((px, py));
        }
    }
    match scan_free(conn, floor_id, w, h)? {
        Some(p) => Ok(p),
        None => invalid("Plus de place libre sur ce niveau pour ce meuble : agrandissez le niveau (bouton ⚙ à côté des niveaux) ou libérez de la place."),
    }
}

/// Meuble posé par l'utilisateur (palette, dupliquer, répéter) : s'il tombe sur un autre meuble,
/// il prend la place libre la plus proche.
pub fn create_fixture_free(conn: &Connection, user: Option<&SessionUser>, mut input: FixtureInput) -> AppResult<Fixture> {
    if let (Some(x), Some(y), Some(type_id)) = (input.x, input.y, input.type_id) {
        let t = get_type(conn, type_id)?;
        let model = if t.model.is_empty() { t.code.as_str() } else { t.model.as_str() };
        if !(t.category == "zone" || t.category == "batiment" || model == "texte" || is_loose(model)) {
            let floor_id = match input.floor_id {
                Some(f) => f,
                None => conn.query_row("SELECT id FROM store_floors ORDER BY sort, id LIMIT 1", [], |r| r.get(0))?,
            };
            let (fw, fd) = floor_size(conn, floor_id)?;
            let (w, h) = (input.w.unwrap_or(t.width), input.h.unwrap_or(t.depth));
            check_size(w, h)?;
            let (x, y) = (x.clamp(0.0, (fw - w).max(0.0)), y.clamp(0.0, (fd - h).max(0.0)));
            let (x, y) = nearest_free(conn, floor_id, w, h, norm_rotation(input.rotation.unwrap_or(0)), x, y)?;
            input.floor_id = Some(floor_id);
            input.x = Some(x);
            input.y = Some(y);
        }
    }
    create_fixture(conn, user, input)
}

/// Supprime un meuble. Ses produits gardent leurs autres emplacements (l'un d'eux devient principal).
pub fn delete_fixture(conn: &mut Connection, user: &SessionUser, id: i64) -> AppResult<i64> {
    let f = get_fixture(conn, id)?;
    let tx = conn.transaction()?;
    // Meuble garni : copie automatique du plan avant (une seule pour plusieurs meubles supprimés de suite).
    if f.product_count > 0 {
        plan_versions::auto_save(&tx, Some(user), &format!("Avant : meuble {} supprimé", f.code), true)?;
    }
    let mut stmt = tx.prepare("SELECT p.id FROM products p JOIN locations l ON l.id = p.location_id WHERE l.fixture_id = ?1")?;
    let products = stmt.query_map([id], |r| r.get::<_, i64>(0))?.collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    for pid in &products {
        let next: Option<i64> = tx
            .query_row(
                "SELECT pl.location_id FROM product_locations pl JOIN locations l ON l.id = pl.location_id
                 WHERE pl.product_id = ?1 AND l.fixture_id <> ?2 ORDER BY pl.created_at, pl.location_id LIMIT 1",
                params![pid, id],
                |r| r.get(0),
            )
            .optional()?;
        tx.execute("UPDATE products SET location_id = ?1, updated_at = ?2 WHERE id = ?3", params![next, db::now(), pid])?;
        if let Some(n) = next {
            tx.execute("DELETE FROM product_locations WHERE product_id = ?1 AND location_id = ?2", params![pid, n])?;
        }
    }
    tx.execute("DELETE FROM product_locations WHERE location_id IN (SELECT id FROM locations WHERE fixture_id = ?1)", [id])?;
    tx.execute("DELETE FROM locations WHERE fixture_id = ?1", [id])?;
    tx.execute("DELETE FROM fixtures WHERE id = ?1", [id])?;
    audit::log(&tx, user, "Plan : meuble supprimé", "plan", Some(id), format!("{} ({}) — {} produit(s) concerné(s)", f.name, f.code, f.product_count))?;
    tx.commit()?;
    Ok(f.product_count)
}

// ───────────────────────────── Palette : meubles personnalisés ─────────────────────────────

#[derive(Debug, Default, Deserialize)]
pub struct TypeInput {
    pub name: String,
    pub category: String,
    pub prefix: String,
    pub color: String,
    pub width: f64,
    pub depth: f64,
    pub levels: i64,
    pub sections: i64,
    /// Forme 3D : code d'un meuble de base, ou pièces d'un meuble composé (vide : selon la famille).
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub height: Option<f64>,
    /// Places assises (table personnalisée : « Table de 8 »).
    #[serde(default)]
    pub seats: Option<i64>,
}

/// Forme 3D proposée pour une famille de meubles.
fn default_model(category: &str) -> &'static str {
    match category {
        "rayon" => "etagere_murale",
        "froid" => "refrigerateur",
        "presentation" => "presentoir",
        "rangement" => "armoire",
        "zone" => "zone_autre",
        "salle" => "table_carree_4",
        "cuisine" => "plan_travail",
        _ => "texte",
    }
}

/// Meuble construit pièce par pièce (0.47) : « compose:frame=legs;support=basket;… », écrit par
/// src/components/plan3d/compose.ts. Vrai si chaque pièce est présente une seule fois, avec une valeur connue.
fn composed_ok(model: &str) -> bool {
    let Some(parts) = model.strip_prefix("compose:") else { return false };
    let number = |v: &str, min: i64, max: i64| v.parse::<i64>().is_ok_and(|n| (min..=max).contains(&n));
    let color = |v: &str| v.is_empty() || (v.len() == 7 && v.starts_with('#') && v.chars().skip(1).all(|c| c.is_ascii_hexdigit()));
    let mut seen: Vec<&str> = Vec::new();
    for part in parts.split(';') {
        let Some((key, value)) = part.split_once('=') else { return false };
        let ok = match key {
            "frame" => matches!(value, "legs" | "back" | "none"),
            "support" => matches!(value, "shelf" | "wire" | "basket" | "crate" | "glass"),
            "back" => matches!(value, "none" | "panel" | "grid" | "perforated"),
            "sides" => matches!(value, "none" | "panel" | "grid"),
            "header" => matches!(value, "none" | "panel" | "perforated"),
            "base" => matches!(value, "feet" | "wheels" | "plinth"),
            "dividers" => matches!(value, "no" | "yes"),
            "tilt" => number(value, 0, 35),
            "upper" => number(value, 30, 100),
            "low" => number(value, 0, 80),
            "high" => number(value, 5, 100),
            "cs" | "cb" | "ch" | "cr" => color(value),
            _ => false,
        };
        if !ok || seen.contains(&key) {
            return false;
        }
        seen.push(key);
    }
    seen.len() == 15
}

pub fn save_type(conn: &Connection, user: &SessionUser, id: Option<i64>, input: TypeInput) -> AppResult<i64> {
    let name = input.name.trim();
    if name.is_empty() {
        return invalid("Donnez un nom au meuble (ex. Frigo à boissons, Étagère à épices).");
    }
    if !CATEGORIES.contains(&input.category.as_str()) {
        return invalid("Famille de meuble inconnue.");
    }
    let prefix = input.prefix.trim().to_uppercase();
    if prefix.is_empty() || prefix.len() > 3 || !prefix.chars().all(|c| c.is_ascii_uppercase()) {
        return invalid("Préfixe des codes : 1 à 3 lettres (ex. FB pour FB1, FB2…).");
    }
    let color = check_color(&Some(input.color.clone()))?.unwrap_or_else(|| "#64748b".into());
    check_size(input.width, input.depth)?;
    let storage = !matches!(input.category.as_str(), "zone" | "batiment" | "salle");
    let seats = input.seats.unwrap_or(0).clamp(0, 40);
    let (levels, sections) = if storage { (input.levels.clamp(1, MAX_LEVELS), input.sections.clamp(1, MAX_SECTIONS)) } else { (1, 1) };
    let model = db::clean(&input.model).unwrap_or_else(|| default_model(&input.category).to_string());
    let known: bool = if model.starts_with("compose:") {
        storage && composed_ok(&model)
    } else {
        conn.query_row("SELECT EXISTS(SELECT 1 FROM fixture_types WHERE builtin = 1 AND code = ?1)", [&model], |r| r.get(0))?
    };
    if !known {
        return invalid("Forme 3D inconnue.");
    }
    let height = match input.height {
        Some(h) if h.is_finite() && (0.0..=20.0).contains(&h) => h,
        Some(_) => return invalid("Hauteur du meuble : 20 mètres au plus."),
        None if input.category == "zone" => 0.02,
        None => 1.8,
    };
    let id = match id {
        Some(id) => {
            let t = get_type(conn, id)?;
            if t.builtin {
                return invalid("Les meubles de base ne se modifient pas : créez un meuble personnalisé.");
            }
            if t.used > 0 && t.storage != storage {
                return invalid("Ce meuble est déjà posé sur le plan : sa famille ne peut plus changer (rangement ou non).");
            }
            conn.execute(
                "UPDATE fixture_types SET name = ?1, category = ?2, prefix = ?3, color = ?4, width = ?5, depth = ?6, levels = ?7, sections = ?8, storage = ?9,
                        model = ?11, height = ?12, seats = ?13
                 WHERE id = ?10",
                params![name, input.category, prefix, color, input.width, input.depth, levels, sections, storage, id, model, height, seats],
            )?;
            id
        }
        None => {
            let code = format!("perso_{}", chrono::Local::now().format("%Y%m%d%H%M%S%3f"));
            conn.execute(
                "INSERT INTO fixture_types (code, name, category, prefix, color, width, depth, levels, sections, storage, builtin, sort, model, height, seats)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, 100, ?11, ?12, ?13)",
                params![code, name, input.category, prefix, color, input.width, input.depth, levels, sections, storage, model, height, seats],
            )?;
            conn.last_insert_rowid()
        }
    };
    audit::log(conn, user, "Plan : meuble personnalisé enregistré", "plan", Some(id), name)?;
    Ok(id)
}

pub fn delete_type(conn: &Connection, user: &SessionUser, id: i64) -> AppResult<()> {
    let t = get_type(conn, id)?;
    if t.builtin {
        return invalid("Les meubles de base ne se suppriment pas.");
    }
    if t.used > 0 {
        return invalid(format!("Ce meuble est posé {} fois sur le plan : retirez-les d'abord.", t.used));
    }
    conn.execute("DELETE FROM fixture_types WHERE id = ?1", [id])?;
    audit::log(conn, user, "Plan : meuble personnalisé supprimé", "plan", Some(id), &t.name)?;
    Ok(())
}

// ───────────────────────────── Vue 3D : contenu des cases d'un niveau ─────────────────────────────

/// Produit rangé dans une case (vue 3D) : de quoi le dessiner à sa taille, avec sa photo, son prix et son stock.
#[derive(Debug, Serialize)]
pub struct ShelfItem {
    pub id: i64,
    pub name: String,
    pub price: i64,
    pub unit: String,
    /// Vide : stock non suivi (service, plat) ; le rayon paraît plein.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stock: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_id: Option<i64>,
    /// Forme et hauteur choisies par le commerçant (vide : automatique).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shape: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height_cm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Classement Sugu Eden, quand il est choisi : il précise le type de produit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sugu_code: Option<String>,
    /// Emplacement principal : il est garni en premier quand le produit est rangé à plusieurs endroits.
    pub primary: bool,
}

/// Case garnie d'un meuble (vue 3D) : nombre de produits, couleur de la catégorie, photo du premier et produits.
#[derive(Debug, Serialize)]
pub struct CellFill {
    pub fixture_id: i64,
    pub level: i64,
    pub section: i64,
    pub products: i64,
    pub color: Option<String>,
    pub image_id: Option<i64>,
    /// Produits de la case, ceux qui ont une photo d'abord.
    pub items: Vec<ShelfItem>,
}

pub fn floor_fill(conn: &Connection, floor_id: i64) -> AppResult<Vec<CellFill>> {
    let mut stmt = conn.prepare(
        "SELECT l.fixture_id, l.level, l.section, COALESCE(pc.color, c.color), p.image_id,
                p.id, p.name, p.sale_price, p.unit, CASE WHEN p.track_stock = 1 THEN p.stock END,
                p.shape3d, p.height_cm, c.name, pc.name, p.sugu_code, COALESCE(p.location_id = l.id, 0)
         FROM (
             SELECT id AS pid, location_id AS lid FROM products WHERE active = 1 AND location_id IS NOT NULL
             UNION
             SELECT pl.product_id, pl.location_id FROM product_locations pl JOIN products pp ON pp.id = pl.product_id WHERE pp.active = 1
         ) x
         JOIN locations l ON l.id = x.lid
         JOIN fixtures f ON f.id = l.fixture_id
         JOIN products p ON p.id = x.pid
         LEFT JOIN categories c ON c.id = p.category_id
         LEFT JOIN categories pc ON pc.id = c.parent_id
         WHERE f.floor_id = ?1
         ORDER BY l.fixture_id, l.level, l.section, p.image_id IS NULL, p.name COLLATE NOCASE",
    )?;
    let rows = stmt.query_map([floor_id], |r| {
        let color: Option<String> = r.get(3)?;
        let item = ShelfItem {
            id: r.get(5)?,
            name: r.get(6)?,
            price: r.get(7)?,
            unit: r.get(8)?,
            stock: r.get(9)?,
            image_id: r.get(4)?,
            shape: r.get(10)?,
            height_cm: r.get(11)?,
            category: r.get(12)?,
            parent_category: r.get(13)?,
            color,
            sugu_code: r.get(14)?,
            primary: r.get(15)?,
        };
        Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, item))
    })?;
    let mut cells: Vec<CellFill> = Vec::new();
    for row in rows {
        let (fixture_id, level, section, item) = row?;
        match cells.last_mut() {
            Some(c) if c.fixture_id == fixture_id && c.level == level && c.section == section => {
                c.products += 1;
                c.items.push(item);
            }
            _ => cells.push(CellFill {
                fixture_id,
                level,
                section,
                products: 1,
                color: item.color.clone(),
                image_id: item.image_id,
                items: vec![item],
            }),
        }
    }
    Ok(cells)
}

// ───────────────────────────── État du stock et ventes sur le plan ─────────────────────────────

/// Produits d'un meuble à signaler : en rupture, en stock bas (stock ≤ stock minimum),
/// qui périment dans les N jours du réglage (ou sont périmés).
#[derive(Debug, Serialize)]
pub struct FixtureStatus {
    pub fixture_id: i64,
    pub products: i64,
    pub out_of_stock: i64,
    pub low_stock: i64,
    pub expiring: i64,
    /// Produits différents à signaler (un produit en stock bas qui périme compte une fois).
    pub alerts: i64,
}

/// Case à signaler (vue 3D) : « out », « low » ou « expiring », le plus grave.
#[derive(Debug, Serialize)]
pub struct CellStatus {
    pub fixture_id: i64,
    pub level: i64,
    pub section: i64,
    pub status: &'static str,
}

#[derive(Debug, Serialize)]
pub struct FloorStatus {
    /// Délai d'alerte de péremption (Paramètres), en jours.
    pub alert_days: i64,
    pub fixtures: Vec<FixtureStatus>,
    pub cells: Vec<CellStatus>,
}

/// Produits rangés (emplacement principal et autres) avec leur état : rupture, stock bas, péremption proche.
/// Mêmes règles que le tableau de bord. ?2 : « +N days ».
const PLACED_STATE: &str = "SELECT l.fixture_id, l.level, l.section, p.id,
        (p.track_stock = 1 AND p.stock <= 0),
        (p.track_stock = 1 AND p.stock > 0 AND p.stock <= p.min_stock),
        (p.stock > 0 AND p.expiry_date IS NOT NULL AND p.expiry_date <> '' AND p.expiry_date <= date('now', 'localtime', ?2)),
        p.name, p.unit, p.stock, p.min_stock, NULLIF(p.expiry_date, ''), l.etage, l.rangee
    FROM (
        SELECT id AS pid, location_id AS lid FROM products WHERE active = 1 AND location_id IS NOT NULL
        UNION
        SELECT pl.product_id, pl.location_id FROM product_locations pl JOIN products pp ON pp.id = pl.product_id WHERE pp.active = 1
    ) x
    JOIN locations l ON l.id = x.lid
    JOIN fixtures f ON f.id = l.fixture_id
    JOIN products p ON p.id = x.pid";

/// Gravité : 3 rupture, 2 stock bas, 1 péremption proche, 0 rien à signaler.
fn severity(out: bool, low: bool, expiring: bool) -> u8 {
    if out {
        3
    } else if low {
        2
    } else if expiring {
        1
    } else {
        0
    }
}

fn severity_name(s: u8) -> &'static str {
    match s {
        3 => "out",
        2 => "low",
        _ => "expiring",
    }
}

struct PlacedState {
    fixture_id: i64,
    level: i64,
    section: i64,
    product_id: i64,
    out: bool,
    low: bool,
    expiring: bool,
    name: String,
    unit: String,
    stock: f64,
    min_stock: f64,
    expiry_date: Option<String>,
    etage: String,
    rangee: String,
}

fn placed_states(conn: &Connection, filter: &str, value: i64) -> AppResult<(i64, Vec<PlacedState>)> {
    let alert_days = settings::get_i64(conn, "expiry_alert_days")?.max(0);
    let mut stmt = conn.prepare(&format!("{PLACED_STATE} WHERE {filter} ORDER BY l.fixture_id, l.level, l.section"))?;
    let rows = stmt.query_map(params![value, format!("+{alert_days} days")], |r| {
        Ok(PlacedState {
            fixture_id: r.get(0)?,
            level: r.get(1)?,
            section: r.get(2)?,
            product_id: r.get(3)?,
            out: r.get::<_, Option<bool>>(4)?.unwrap_or(false),
            low: r.get::<_, Option<bool>>(5)?.unwrap_or(false),
            expiring: r.get::<_, Option<bool>>(6)?.unwrap_or(false),
            name: r.get(7)?,
            unit: r.get(8)?,
            stock: r.get(9)?,
            min_stock: r.get(10)?,
            expiry_date: r.get(11)?,
            etage: r.get::<_, Option<String>>(12)?.unwrap_or_default(),
            rangee: r.get::<_, Option<String>>(13)?.unwrap_or_default(),
        })
    })?;
    Ok((alert_days, rows.collect::<Result<Vec<_>, _>>()?))
}

/// État du stock des meubles d'un niveau (affichage « État du stock » du plan).
pub fn floor_status(conn: &Connection, floor_id: i64) -> AppResult<FloorStatus> {
    let (alert_days, rows) = placed_states(conn, "f.floor_id = ?1", floor_id)?;
    // Un produit rangé dans deux cases d'un même meuble compte une fois pour le meuble.
    let mut per: std::collections::BTreeMap<i64, [std::collections::HashSet<i64>; 5]> = std::collections::BTreeMap::new();
    let mut cells: std::collections::BTreeMap<(i64, i64, i64), u8> = std::collections::BTreeMap::new();
    for p in &rows {
        let sets = per.entry(p.fixture_id).or_default();
        sets[0].insert(p.product_id);
        for (i, on) in [p.out, p.low, p.expiring].into_iter().enumerate() {
            if on {
                sets[i + 1].insert(p.product_id);
            }
        }
        let s = severity(p.out, p.low, p.expiring);
        if s > 0 {
            sets[4].insert(p.product_id);
            let c = cells.entry((p.fixture_id, p.level, p.section)).or_insert(0);
            *c = (*c).max(s);
        }
    }
    Ok(FloorStatus {
        alert_days,
        fixtures: per
            .into_iter()
            .map(|(fixture_id, s)| FixtureStatus {
                fixture_id,
                products: s[0].len() as i64,
                out_of_stock: s[1].len() as i64,
                low_stock: s[2].len() as i64,
                expiring: s[3].len() as i64,
                alerts: s[4].len() as i64,
            })
            .collect(),
        cells: cells
            .into_iter()
            .map(|((fixture_id, level, section), s)| CellStatus { fixture_id, level, section, status: severity_name(s) })
            .collect(),
    })
}

/// Produit d'un meuble à signaler, avec sa case.
#[derive(Debug, Serialize)]
pub struct StockAlert {
    pub product_id: i64,
    pub name: String,
    pub unit: String,
    pub stock: f64,
    pub min_stock: f64,
    pub expiry_date: Option<String>,
    /// « out », « low » ou « expiring » (le plus grave) ; `expiring` : péremption proche en plus.
    pub status: &'static str,
    pub expiring: bool,
    pub etage: String,
    pub rangee: String,
}

/// Produits à signaler d'un meuble : rupture, puis stock bas, puis péremption proche.
pub fn fixture_alerts(conn: &Connection, fixture_id: i64) -> AppResult<Vec<StockAlert>> {
    let (_, rows) = placed_states(conn, "l.fixture_id = ?1", fixture_id)?;
    let mut seen = std::collections::HashSet::new();
    let mut list: Vec<(u8, StockAlert)> = Vec::new();
    for p in rows {
        let s = severity(p.out, p.low, p.expiring);
        if s == 0 || !seen.insert(p.product_id) {
            continue;
        }
        list.push((
            s,
            StockAlert {
                product_id: p.product_id,
                name: p.name,
                unit: p.unit,
                stock: p.stock,
                min_stock: p.min_stock,
                expiry_date: p.expiry_date,
                status: severity_name(s),
                expiring: p.expiring,
                etage: p.etage,
                rangee: p.rangee,
            },
        ));
    }
    list.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.name.to_lowercase().cmp(&b.1.name.to_lowercase())));
    Ok(list.into_iter().map(|(_, a)| a).collect())
}

/// Ventes d'un meuble sur une période (produits attribués à leur emplacement principal actuel).
#[derive(Debug, Serialize)]
pub struct FixtureSales {
    pub fixture_id: i64,
    pub revenue: i64,
    pub margin: i64,
    pub quantity: f64,
    /// Produits différents vendus.
    pub products: i64,
}

#[derive(Debug, Serialize)]
pub struct SalesMap {
    pub from: String,
    pub to: String,
    /// Chiffre d'affaires de la période, et part des produits non rangés.
    pub total: i64,
    pub unplaced: i64,
    pub fixtures: Vec<FixtureSales>,
}

/// Carte des ventes : chiffre d'affaires et marge de chaque meuble, retours déduits, entre deux dates (AAAA-MM-JJ, incluses).
pub fn sales_map(conn: &Connection, from: &str, to: &str) -> AppResult<SalesMap> {
    let parse = |d: &str| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d");
    let (Ok(start), Ok(end)) = (parse(from), parse(to)) else {
        return invalid("Date invalide (format AAAA-MM-JJ).");
    };
    if start > end {
        return invalid("La date de début est après la date de fin.");
    }
    let mut stmt = conn.prepare(&format!(
        "SELECT loc.fixture_id, CAST(ROUND(SUM(l.amount)) AS INTEGER), CAST(ROUND(SUM(l.margin)) AS INTEGER),
                SUM(l.qty), COUNT(DISTINCT CASE WHEN l.sale_id IS NOT NULL THEN l.product_id END)
         FROM ({}) l
         JOIN products p ON p.id = l.product_id
         LEFT JOIN locations loc ON loc.id = p.location_id
         GROUP BY loc.fixture_id",
        crate::services::reports::net_lines()
    ))?;
    let rows = stmt.query_map(params![from, to], |r| {
        Ok((
            r.get::<_, Option<i64>>(0)?,
            FixtureSales {
                fixture_id: 0,
                revenue: r.get::<_, Option<i64>>(1)?.unwrap_or(0),
                margin: r.get::<_, Option<i64>>(2)?.unwrap_or(0),
                quantity: r.get::<_, Option<f64>>(3)?.unwrap_or(0.0),
                products: r.get(4)?,
            },
        ))
    })?;
    let (mut total, mut unplaced, mut fixtures) = (0, 0, Vec::new());
    for row in rows {
        let (fixture, mut s) = row?;
        total += s.revenue;
        match fixture {
            Some(id) => {
                s.fixture_id = id;
                fixtures.push(s);
            }
            None => unplaced += s.revenue,
        }
    }
    fixtures.sort_by_key(|f| std::cmp::Reverse(f.revenue));
    Ok(SalesMap { from: from.to_string(), to: to.to_string(), total, unplaced, fixtures })
}

// ───────────────────────────── Assistant « Créer ma boutique » ─────────────────────────────

#[derive(Debug, Default, Deserialize)]
pub struct LayoutInput {
    /// Niveau à remplacer (sans produits rangés) ; vide : nouveau niveau.
    #[serde(default)]
    pub floor_id: Option<i64>,
    #[serde(default)]
    pub name: Option<String>,
    /// Dimensions intérieures de la salle (mètres) : largeur de gauche à droite, profondeur de haut en bas.
    pub width: f64,
    pub depth: f64,
    /// Hauteur sous plafond (mètres) : hauteur des murs ; un meuble plus haut est abaissé.
    #[serde(default)]
    pub height: Option<f64>,
    /// Côté de l'entrée sur le plan : bottom, top, left, right.
    pub entry: String,
    #[serde(default)]
    pub storage_room: bool,
    /// Niveau à l'étage : on y arrive par un escalier (ni porte d'entrée ni caisse).
    #[serde(default)]
    pub upstairs: bool,
    /// Un seul type de commerce (vide : ceux de la boutique).
    #[serde(default)]
    pub business_type: Option<String>,
    /// Activités de la boutique, la principale d'abord (3 au plus) ; vide : celles de la boutique.
    #[serde(default)]
    pub activities: Option<Vec<String>>,
    /// Métier de bouche en activité principale : format (table, fastfood ; boutique, salon ; bar, maquis).
    #[serde(default)]
    pub format: Option<String>,
    /// Couverts souhaités (0 ou vide : autant que la salle en permet).
    #[serde(default)]
    pub covers: Option<i64>,
    /// Terrasse devant l'entrée, sur le même niveau : profondeur en mètres (0 : aucune ; maquis : 4 m).
    #[serde(default)]
    pub terrace: Option<f64>,
    /// Cuisine (laboratoire) au fond, derrière une cloison (oui par défaut).
    #[serde(default)]
    pub kitchen: Option<bool>,
    /// Comptoir de bar dans la salle d'un restaurant.
    #[serde(default)]
    pub bar: Option<bool>,
    /// Sièges des tables : chaise, rotin (fauteuils), plastique, mixte (chaises et coins salon) ;
    /// vide : chaises (maquis : fauteuils plastique).
    #[serde(default)]
    pub seat: Option<String>,
}

/// Options de l'assistant pour un métier de bouche (restaurant, boulangerie-pâtisserie, bar).
struct FoodOpts {
    /// Format : table, fastfood (restaurant) ; boutique, salon (boulangerie) ; bar, maquis. Vide : celui par défaut.
    format: String,
    /// Couverts souhaités (0 : autant que la salle en permet).
    covers: i64,
    /// Profondeur de la terrasse devant l'entrée (0 : aucune).
    terrace: f64,
    kitchen: bool,
    bar: bool,
    /// Sièges des tables : chaise, rotin, plastique ou mixte (chaises, et coins salon près de l'entrée).
    seat: &'static str,
}

impl Default for FoodOpts {
    fn default() -> Self {
        FoodOpts { format: String::new(), covers: 0, terrace: 0.0, kitchen: true, bar: false, seat: "chaise" }
    }
}

/// Sièges proposés par l'assistant (vide : chaises ; maquis : fauteuils plastique).
fn layout_seat(asked: Option<&str>, maquis: bool) -> AppResult<&'static str> {
    match asked.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(if maquis { "plastique" } else { "chaise" }),
        Some("chaise") => Ok("chaise"),
        Some("rotin") => Ok("rotin"),
        Some("plastique") => Ok("plastique"),
        Some("mixte") => Ok("mixte"),
        Some(_) => invalid("Sièges inconnus : chaises, fauteuils, fauteuils plastique ou mixte."),
    }
}

/// Métier de bouche : restaurant, boulangerie-pâtisserie ou bar (codes des types de commerce).
fn food_kind(id: &str) -> Option<&'static str> {
    match id {
        "restaurant" => Some("restaurant"),
        "bakery" => Some("bakery"),
        "bar" => Some("bar"),
        _ => None,
    }
}

/// Format retenu : celui demandé s'il convient au métier, sinon celui par défaut.
fn food_format(kind: &str, asked: &str) -> &'static str {
    match (kind, asked) {
        ("restaurant", "fastfood") => "fastfood",
        ("restaurant", _) => "table",
        ("bakery", "salon") => "salon",
        ("bakery", _) => "boutique",
        (_, "maquis") => "maquis",
        _ => "bar",
    }
}

/// Places assises des meubles de base (mêmes valeurs que la migration 018).
fn table_seats(code: &str) -> i64 {
    match code {
        "table_carree_2" | "table_ronde_2" | "mange_debout" => 2,
        "table_carree_4" | "table_rect_4" | "table_ronde_4" | "box_4" | "comptoir_bar" => 4,
        "table_rect_6" | "table_ronde_6" => 6,
        "banquette" | "canape_3" => 3,
        "salon_2" | "canape_2" => 2,
        "salon_4" => 4,
        "chaise" | "tabouret" | "fauteuil_club" | "fauteuil_rotin" | "fauteuil_plastique" | "pouf" | "chaise_haute" => 1,
        _ => 0,
    }
}

/// Table entourée de chaises (que l'on peut remplacer par des fauteuils).
fn has_chairs(code: &str) -> bool {
    code.starts_with("table_carree") || code.starts_with("table_rect") || code.starts_with("table_ronde")
}

/// Siège autour d'une table : profondeur de sa place (chaise tirée) et largeur de place le long de la table
/// (mêmes valeurs que `SEATS` de geometry.ts).
fn seat_dims(style: &str) -> (f64, f64) {
    match style {
        "club" => (0.75, 0.82),
        "rotin" => (0.62, 0.7),
        "plastique" => (0.56, 0.62),
        "tabouret" => (0.4, 0.5),
        _ => (0.45, 0.6),
    }
}

/// Emprise d'une table de base avec ses sièges : le plateau reste le même, les places grandissent
/// (comme `seatedSize` de geometry.ts).
fn seated_size(code: &str, style: &str) -> (f64, f64) {
    let (w, d) = table_size(code);
    if !has_chairs(code) || !matches!(style, "club" | "rotin" | "plastique") {
        return (w, d);
    }
    let (c0, _) = seat_dims("chaise");
    let (c, p) = seat_dims(style);
    let n = table_seats(code) as f64;
    match code {
        "table_carree_4" => (w - 2.0 * c0 + 2.0 * c, d - 2.0 * c0 + 2.0 * c),
        "table_ronde_2" => {
            let dia = w.min(d - 2.0 * c0);
            (w.max(p), dia + 2.0 * c)
        }
        "table_ronde_4" | "table_ronde_6" => {
            let r = (w.min(d) / 2.0 - c0).max(n * p / std::f64::consts::TAU - c / 2.0);
            (2.0 * r + 2.0 * c, 2.0 * r + 2.0 * c)
        }
        _ => (w.max(p * (n / 2.0).ceil()), d - 2.0 * c0 + 2.0 * c),
    }
}

/// Emprise d'une table de base, chaises tirées comprises (largeur, profondeur).
fn table_size(code: &str) -> (f64, f64) {
    match code {
        "table_carree_2" => (0.8, 1.7),
        "table_rect_4" => (1.3, 1.8),
        "table_rect_6" => (1.9, 1.8),
        "table_ronde_2" => (0.8, 1.6),
        "table_ronde_4" => (1.9, 1.9),
        "table_ronde_6" => (2.2, 2.2),
        "box_4" => (1.2, 1.7),
        "mange_debout" => (0.7, 0.7),
        "salon_2" => (0.8, 1.6),
        _ => (1.8, 1.8),
    }
}

/// Taille des meubles de cuisine et de bar posés contre un mur (largeur, profondeur).
fn equipment_size(code: &str) -> (f64, f64) {
    match code {
        "cuisiniere" => (1.2, 0.8),
        "plan_travail" => (1.8, 0.7),
        "four" => (1.0, 1.0),
        "four_pain" => (2.0, 1.8),
        "plonge" => (1.2, 0.7),
        "echelle_patissiere" => (0.6, 0.8),
        "congelateur_coffre" => (1.5, 0.7),
        "etagere_murale" => (2.0, 0.5),
        _ => (0.7, 0.7),
    }
}

/// Meuble à poser dans le repère « entrée en bas » de la salle : centre, taille et rotation.
struct Piece {
    code: &'static str,
    cx: f64,
    cy: f64,
    w: f64,
    h: f64,
    rot: i64,
    sections: Option<i64>,
    /// Nom et couleur propres (rayon d'une activité).
    name: Option<String>,
    color: Option<&'static str>,
    /// Places propres (comptoir de bar raccourci).
    seats: Option<i64>,
    /// Porte d'entrée de la boutique (départ du chemin « Localiser un produit »).
    main_entry: bool,
    /// Sièges d'une table (vide : chaises).
    seat: Option<&'static str>,
}

fn pc(code: &'static str, cx: f64, cy: f64, w: f64, h: f64, rot: i64) -> Piece {
    Piece { code, cx, cy, w, h, rot, sections: None, name: None, color: None, seats: None, main_entry: false, seat: None }
}

/// Emprise au sol (x, y, largeur, profondeur) d'un rectangle tourné d'un quart de tour ou non.
fn footprint(cx: f64, cy: f64, w: f64, h: f64, rot: i64) -> (f64, f64, f64, f64) {
    let (fw, fh) = if rot.rem_euclid(180) == 90 { (h, w) } else { (w, h) };
    (cx - fw / 2.0, cy - fh / 2.0, fw, fh)
}

fn is_structure(code: &str) -> bool {
    code == "mur" || code == "porte" || code.starts_with("zone_")
}

/// Activité d'une salle partagée : type de commerce, nom de son rayon et meubles proposés.
struct Activity {
    id: String,
    label: String,
    palette: Vec<&'static str>,
}

/// Couleurs des rayons au sol, dans l'ordre des activités.
const DEPT_COLORS: [&str; 3] = ["#dbeafe", "#fef3c7", "#dcfce7"];

/// Part de la salle de chaque activité, la principale d'abord.
fn shares(n: usize) -> &'static [f64] {
    match n {
        0 | 1 => &[1.0],
        2 => &[0.6, 0.4],
        _ => &[0.5, 0.25, 0.25],
    }
}

/// Ce que les rayons partagent : la salle, la réserve au fond à droite, l'entrée au milieu du bas.
struct Room {
    lw: f64,
    ld: f64,
    reserve: bool,
    sw: f64,
    sd: f64,
    dx: f64,
    door: f64,
    upstairs: bool,
    multi: bool,
    /// Sièges des tables (chaise, rotin, plastique) ; « mixte » : chaises.
    seat: &'static str,
}

/// Épaisseur des murs posés par l'assistant (mètres).
const WALL: f64 = 0.15;

/// Mur horizontal de x0 à x1 (centre en y) ; rien s'il est trop court.
fn wall_x(v: &mut Vec<Piece>, x0: f64, x1: f64, y: f64) {
    if x1 - x0 > 0.05 {
        v.push(pc("mur", (x0 + x1) / 2.0, y, x1 - x0, WALL, 0));
    }
}

/// Mur vertical de y0 à y1 (centre en x) ; rien s'il est trop court.
fn wall_y(v: &mut Vec<Piece>, x: f64, y0: f64, y1: f64) {
    if y1 - y0 > 0.05 {
        v.push(pc("mur", x, (y0 + y1) / 2.0, WALL, y1 - y0, 0));
    }
}

/// La place de `p` (agrandie de `margin`) ne touche aucun meuble déjà posé (`v`, puis `extra`).
fn room_for(v: &[Piece], extra: &[Piece], p: &Piece, margin: f64) -> bool {
    let a = footprint(p.cx, p.cy, p.w, p.h, p.rot);
    let a = (a.0 - margin, a.1 - margin, a.2 + 2.0 * margin, a.3 + 2.0 * margin);
    !v.iter()
        .chain(extra.iter())
        .filter(|k| !is_structure(k.code) && !is_loose(k.code))
        .any(|k| overlaps(a, footprint(k.cx, k.cy, k.w, k.h, k.rot)))
}

/// Meubles contre le mur du fond (y = `y_wall`) de x0 à x1, dans l'ordre, tant qu'ils tiennent ; façade vers la salle.
fn back_row(v: &mut Vec<Piece>, codes: &[&'static str], x0: f64, x1: f64, y_wall: f64) {
    let mut x = x0;
    for &code in codes {
        let (w, d) = equipment_size(code);
        if x + w > x1 + 1e-9 {
            continue;
        }
        v.push(pc(code, x + w / 2.0, y_wall + 0.05 + d / 2.0, w, d, 0));
        x += w + 0.05;
    }
}

/// Tables en colonnes dans la zone (x0, y0, x1, y1) : la première colonne (`small`, tables de 2) contre le mur,
/// puis des tables `main` ; 0,6 m entre deux tables (passage du serveur). `from_left` : les colonnes partent
/// du bord gauche de la zone. Les places qui toucheraient un meuble déjà posé sont sautées.
fn table_grid(v: &[Piece], area: (f64, f64, f64, f64), from_left: bool, small: Option<&'static str>, main: &'static str, seat: &'static str) -> Vec<Piece> {
    const GAP: f64 = 0.6;
    let (x0, y0, x1, y1) = area;
    let mut out: Vec<Piece> = Vec::new();
    if x1 - x0 < 0.7 || y1 - y0 < 0.7 {
        return out;
    }
    let mut edge = if from_left { x0 } else { x1 };
    let mut first = true;
    loop {
        let code = if first { small.unwrap_or(main) } else { main };
        first = false;
        let (tw, th) = seated_size(code, seat);
        let fits = if from_left { edge + tw <= x1 + 1e-9 } else { edge - tw >= x0 - 1e-9 };
        if !fits {
            break;
        }
        let cx = if from_left { edge + tw / 2.0 } else { edge - tw / 2.0 };
        let rows = (((y1 - y0) + GAP) / (th + GAP)).floor() as i64;
        if rows >= 1 {
            let total = rows as f64 * th + (rows - 1) as f64 * GAP;
            let start = y0 + ((y1 - y0) - total) / 2.0;
            for j in 0..rows {
                let mut p = pc(code, cx, start + th / 2.0 + j as f64 * (th + GAP), tw, th, 0);
                p.seat = (seat != "chaise" && has_chairs(code)).then_some(seat);
                if room_for(v, &out, &p, 0.4) {
                    out.push(p);
                }
            }
        }
        edge = if from_left { edge + tw + GAP } else { edge - tw - GAP };
    }
    out
}

/// Couverts souhaités : garde les tables les plus proches de `centre` jusqu'à `covers` places (0 : toutes).
fn keep_covers(mut tables: Vec<Piece>, covers: i64, centre: (f64, f64)) -> Vec<Piece> {
    if covers <= 0 {
        return tables;
    }
    let dist = |p: &Piece| (p.cx - centre.0).hypot(p.cy - centre.1);
    tables.sort_by(|a, b| dist(a).partial_cmp(&dist(b)).unwrap_or(std::cmp::Ordering::Equal));
    let mut seats = 0;
    let mut kept = Vec::new();
    for t in tables {
        if seats >= covers {
            break;
        }
        seats += table_seats(t.code);
        kept.push(t);
    }
    kept
}

/// Sièges « mixte » : les tables de la salle les plus proches de l'entrée deviennent des coins salon (fauteuils et
/// table basse) de même emprise ou plus petits : salon de 4 sur une table de 4 ou 6, coin de 2 sinon. Il reste
/// toujours des tables : un coin salon dès 2 tables dans la salle, deux dès 6.
fn cosy_corners(tables: &mut [Piece], ld: f64) {
    let mut inside: Vec<usize> = (0..tables.len()).filter(|&i| has_chairs(tables[i].code) && tables[i].cy + tables[i].h.min(tables[i].w) / 2.0 <= ld + 1e-6).collect();
    inside.sort_by(|&a, &b| tables[b].cy.partial_cmp(&tables[a].cy).unwrap_or(std::cmp::Ordering::Equal));
    let most = match inside.len() {
        0 | 1 => 0,
        2..=5 => 1,
        _ => 2,
    };
    let mut done = 0;
    for i in inside {
        if done >= most {
            break;
        }
        let t = &mut tables[i];
        let (code, w, h) = if t.w >= 1.8 - 1e-6 && t.h >= 1.8 - 1e-6 {
            ("salon_4", 1.8, 1.8)
        } else if t.w >= 0.8 - 1e-6 && t.h >= 1.6 - 1e-6 {
            ("salon_2", 0.8, 1.6)
        } else {
            continue;
        };
        t.code = code;
        t.w = w;
        t.h = h;
        t.seat = None;
        t.seats = None;
        done += 1;
    }
}

/// Profondeur ajoutée devant la salle par la terrasse (mur de façade compris) ; 0 : aucune terrasse.
fn terrace_depth(opts: &FoodOpts, upstairs: bool) -> f64 {
    if !upstairs && opts.terrace >= 1.5 {
        WALL + opts.terrace.min(20.0)
    } else {
        0.0
    }
}

/// Disposition proposée pour une salle lw × ld (entrée au milieu du mur du bas). Avec plusieurs
/// activités, la salle est partagée en rayons côte à côte (60/40 ou 50/25/25), chacun avec ses meubles.
/// Un métier de bouche en activité principale (restaurant, boulangerie-pâtisserie, bar) a sa propre
/// disposition (`food_room`) ; une terrasse peut s'ajouter devant l'entrée (au-delà de ld).
/// Fauteuils demandés mais aucune table ne tient avec eux (petite salle) : des chaises, plutôt qu'aucune table.
fn layout_pieces(lw: f64, ld: f64, storage_room: bool, acts: &[Activity], upstairs: bool, opts: &FoodOpts) -> Vec<Piece> {
    let v = layout_room(lw, ld, storage_room, acts, upstairs, opts);
    if matches!(opts.seat, "chaise" | "mixte") || v.iter().any(|p| has_chairs(p.code)) {
        return v;
    }
    let chairs = FoodOpts { format: opts.format.clone(), seat: "chaise", ..*opts };
    let w = layout_room(lw, ld, storage_room, acts, upstairs, &chairs);
    if w.iter().any(|p| has_chairs(p.code)) {
        w
    } else {
        v
    }
}

fn layout_room(lw: f64, ld: f64, storage_room: bool, acts: &[Activity], upstairs: bool, opts: &FoodOpts) -> Vec<Piece> {
    const T: f64 = WALL;
    let food = acts.first().and_then(|a| food_kind(&a.id));
    let format = food.map(|k| food_format(k, &opts.format));
    let (sw, sd) = ((lw * 0.3).clamp(2.5, 6.0), (ld * 0.25).clamp(2.0, 5.0));
    let mut bands = Vec::new();
    let mut x = 0.0;
    for (i, share) in shares(acts.len()).iter().enumerate().take(acts.len().max(1)) {
        let x1 = if i + 1 >= acts.len() { lw } else { x + lw * share };
        bands.push((x, x1));
        x = x1;
    }
    let mut reserve = storage_room && lw >= 6.0 && ld >= 6.0;
    // Métier de bouche principal : sa réserve est au bout de la cuisine ; celle du fond à droite reste
    // pour les autres rayons si elle ne touche pas la cuisine.
    if food.is_some() && (acts.len() == 1 || lw - sw < bands[0].1 + 0.5) {
        reserve = false;
    }
    let seat = if opts.seat == "mixte" { "chaise" } else { opts.seat };
    let room = Room { lw, ld, reserve, sw, sd, dx: lw / 2.0, door: 1.6, upstairs, multi: acts.len() > 1, seat };
    let mut v: Vec<Piece> = Vec::new();

    // Sol : un rayon par activité (nommé, en couleur), sinon la salle de vente ; réserve au fond à droite.
    if room.multi {
        for (i, (a, (x0, x1))) in acts.iter().zip(&bands).enumerate() {
            if i == 0 && food.is_some() {
                continue;
            }
            let mut z = pc("zone_vente", (x0 + x1) / 2.0, ld / 2.0, x1 - x0, ld, 0);
            z.name = Some(a.label.clone());
            z.color = Some(DEPT_COLORS[i % DEPT_COLORS.len()]);
            v.push(z);
        }
    } else if food.is_none() {
        v.push(pc("zone_vente", lw / 2.0, ld / 2.0, lw, ld, 0));
    }
    if reserve {
        v.push(pc("zone_reserve", lw - sw / 2.0, sd / 2.0, sw, sd, 0));
    }

    // Murs ; entrée (porte de 1,6 m au milieu du mur du bas) ou, à l'étage, escalier.
    let (door, dx) = (room.door, room.dx);
    v.push(pc("mur", lw / 2.0, -T / 2.0, lw + 2.0 * T, T, 0));
    v.push(pc("mur", -T / 2.0, ld / 2.0, T, ld, 0));
    v.push(pc("mur", lw + T / 2.0, ld / 2.0, T, ld, 0));
    if upstairs {
        v.push(pc("mur", lw / 2.0, ld + T / 2.0, lw + 2.0 * T, T, 0));
        v.push(pc("escalier", dx, ld - 1.25, 1.0, 2.3, 0));
    } else {
        let left_len = dx - door / 2.0 + T;
        v.push(pc("mur", -T + left_len / 2.0, ld + T / 2.0, left_len, T, 0));
        let right_len = lw + T - (dx + door / 2.0);
        v.push(pc("mur", dx + door / 2.0 + right_len / 2.0, ld + T / 2.0, right_len, T, 0));
        let mut entry = pc("porte", dx, ld + T / 2.0, door, 0.2, 0);
        entry.main_entry = true;
        v.push(entry);
    }
    if reserve {
        // Cloison de la réserve avec sa porte, rack contre le mur du fond.
        let x0 = lw - sw;
        v.push(pc("mur", x0 - T / 2.0, sd / 2.0, T, sd, 0));
        let gap = 1.0;
        let wall_len = sw - gap - 0.1;
        v.push(pc("mur", x0 + 0.1 + gap + wall_len / 2.0, sd + T / 2.0, wall_len, T, 0));
        v.push(pc("porte", x0 + 0.1 + gap / 2.0, sd + T / 2.0, gap, 0.2, 0));
        let rl = (sw - 0.4).min(2.5);
        if rl >= 1.2 && sd >= 2.0 {
            let mut p = pc("rack", x0 + 0.2 + rl / 2.0, 0.55, rl, 1.0, 0);
            p.sections = Some(((rl * 1.2).round() as i64).max(1));
            v.push(p);
        }
    }

    // Caisse à droite de l'entrée (une seule pour toute la boutique) ; métiers de bouche : au comptoir,
    // sauf au restaurant à table.
    if !upstairs && matches!(format, None | Some("table")) {
        let cash_x = (dx + door / 2.0 + 1.6).min(lw - 0.9);
        v.push(pc("caisse", cash_x, ld - 1.4, 1.2, 0.7, 0));
    }

    let mut tables: Vec<Piece> = Vec::new();
    for (i, a) in acts.iter().enumerate() {
        if let (0, Some(kind), Some(fmt)) = (i, food, format) {
            tables.extend(food_room(&mut v, a, kind, fmt, opts, bands[0], storage_room, &room));
        } else {
            department(&mut v, &a.palette, food_kind(&a.id), bands[i], i == 0, i + 1 == acts.len(), &room);
        }
    }

    // Terrasse devant l'entrée, sur le même niveau : tables rondes et parasols, allée de la porte libre.
    let ext = terrace_depth(opts, upstairs);
    if ext > 0.0 {
        let tz = ext - T;
        v.push(pc("zone_exterieur", lw / 2.0, ld + T + tz / 2.0, lw, tz, 0));
        let main = if tz >= 2.5 { "table_ronde_4" } else { "table_ronde_2" };
        let (y0, y1) = (ld + T + 0.3, ld + T + tz - 0.2);
        let left = table_grid(&v, (0.2, y0, dx - door / 2.0 - 0.3, y1), true, None, main, room.seat);
        let right = table_grid(&v, (dx + door / 2.0 + 0.3, y0, lw - 0.2, y1), false, None, main, room.seat);
        tables.extend(left);
        tables.extend(right);
    }
    let mut tables = keep_covers(tables, opts.covers, (dx, ld * 0.6));
    if opts.seat == "mixte" {
        cosy_corners(&mut tables, ld);
    }
    for t in tables {
        let parasol = (t.cy > ld && t.code == "table_ronde_4").then(|| {
            let s = (t.w + 0.4).min(2.5);
            pc("parasol", t.cx, t.cy, s, s, 0)
        });
        v.push(t);
        if let Some(p) = parasol {
            v.push(p);
        }
    }

    // Aucun meuble ne déborde de la salle (ou de la terrasse) ni n'en chevauche un autre ;
    // chaises, tabourets et parasols se posent librement.
    let depth = ld + ext;
    let mut kept: Vec<Piece> = Vec::new();
    for p in v {
        if !is_structure(p.code) {
            let a = footprint(p.cx, p.cy, p.w, p.h, p.rot);
            let inside = a.0 >= -1e-6 && a.1 >= -1e-6 && a.0 + a.2 <= lw + 1e-6 && a.1 + a.3 <= depth + 1e-6;
            let shrink = |r: (f64, f64, f64, f64)| (r.0 + 0.01, r.1 + 0.01, r.2 - 0.02, r.3 - 0.02);
            let clash = !is_loose(p.code)
                && kept
                    .iter()
                    .filter(|k| !k.code.starts_with("zone_") && !is_loose(k.code))
                    .any(|k| overlaps(shrink(a), shrink(footprint(k.cx, k.cy, k.w, k.h, k.rot))));
            if !inside || clash {
                continue;
            }
        }
        kept.push(p);
    }
    kept
}

/// Salle d'un métier de bouche dans la bande [bx0, bx1] (activité principale) : cuisine ou laboratoire au fond
/// derrière une cloison (cuisine ouverte en fast-food), comptoir, salle des clients avec une allée de 1,20 m de
/// l'entrée vers le fond. Retourne les tables : l'appelant les pose après le choix du nombre de couverts.
#[allow(clippy::too_many_arguments)]
fn food_room(v: &mut Vec<Piece>, a: &Activity, kind: &str, format: &str, opts: &FoodOpts, (bx0, bx1): (f64, f64), storage_room: bool, r: &Room) -> Vec<Piece> {
    const T: f64 = WALL;
    let (ld, dx) = (r.ld, r.dx);
    let wall_right = bx1 >= r.lw - 1e-9;
    let left_wall = bx0 <= 1e-9;
    // Bord intérieur droit : le mur entre la cuisine et le rayon voisin quand la salle est partagée.
    let inner1 = if wall_right { bx1 } else { bx1 - T };
    let bw = inner1 - bx0;
    let kd = if opts.kitchen && !r.upstairs && kind != "bar" && ld >= 6.0 && bw >= 3.0 {
        let k = (ld * if kind == "bakery" { 0.35 } else { 0.3 }).clamp(2.5, 5.0);
        // Boulangerie : la boutique garde au moins 4 m (étagères à pain, vitrines, clients).
        let k = if kind == "bakery" { k.min(ld - 4.0 - T) } else { k };
        if k >= 2.5 { k } else { 0.0 }
    } else {
        0.0
    };
    // Sol : salle des clients (au nom de l'activité si la salle est partagée), cuisine ou laboratoire au fond.
    let mut salle = pc("zone_salle", (bx0 + bx1) / 2.0, (kd + ld) / 2.0, bx1 - bx0, ld - kd, 0);
    if r.multi {
        salle.name = Some(a.label.clone());
        salle.color = Some(DEPT_COLORS[0]);
    }
    v.push(salle);
    let open = format == "fastfood";
    let reserve_w = if kd > 0.0 && storage_room && bw >= 8.0 { (bw * 0.25).clamp(2.5, 4.0) } else { 0.0 };
    let kx1 = inner1 - reserve_w;
    // Porte de service : dans l'axe de l'entrée (restaurant), derrière le comptoir à gauche (boulangerie).
    let door_x = if kind == "bakery" { bx0 + 1.2 } else { dx.clamp(bx0 + 0.8, (kx1 - 0.8).max(bx0 + 0.8)) };
    if kd > 0.0 {
        v.push(pc(if kind == "bakery" { "zone_labo" } else { "zone_cuisine" }, (bx0 + kx1) / 2.0, kd / 2.0, kx1 - bx0, kd, 0));
        let y = kd + T / 2.0;
        if open {
            // Cuisine ouverte : seule la réserve est fermée.
            if reserve_w > 0.0 {
                wall_x(v, kx1, inner1, y);
            }
        } else {
            wall_x(v, bx0, door_x - 0.5, y);
            wall_x(v, door_x + 0.5, inner1, y);
            v.push(pc("porte", door_x, y, 1.0, 0.2, 0));
        }
        if !wall_right {
            wall_y(v, bx1 - T / 2.0, 0.0, kd + T);
        }
        if reserve_w > 0.0 {
            // Réserve au bout de la cuisine, porte côté cuisine, rack contre le mur du fond.
            v.push(pc("zone_reserve", kx1 + reserve_w / 2.0, kd / 2.0, reserve_w, kd, 0));
            wall_y(v, kx1 + T / 2.0, 0.0, kd - 1.05);
            v.push(pc("porte", kx1 + T / 2.0, kd - 0.6, 0.9, 0.2, 90));
            wall_y(v, kx1 + T / 2.0, kd - 0.15, kd);
            let rl = (reserve_w - 0.45).min(2.5);
            let mut p = pc("rack", kx1 + T + 0.15 + rl / 2.0, 0.55, rl, 1.0, 0);
            p.sections = Some(((rl * 1.2).round() as i64).max(1));
            v.push(p);
        }
        // Équipement contre le mur du fond ; chambre froide au bout d'une grande cuisine.
        let mut x1 = kx1 - 0.1;
        if kind == "restaurant" && (kx1 - bx0) * kd > 12.0 && kd >= 3.8 && kx1 - bx0 >= 7.0 {
            v.push(pc("chambre_froide", x1 - 1.5, 0.05 + 1.25, 3.0, 2.5, 0));
            x1 -= 3.1;
        }
        let row: &[&'static str] = if kind == "bakery" {
            if kd >= 3.0 && kx1 - bx0 >= 6.0 {
                &["four_pain", "four", "plan_travail", "echelle_patissiere", "echelle_patissiere", "refrigerateur", "plan_travail"]
            } else {
                &["four", "plan_travail", "echelle_patissiere", "refrigerateur", "plan_travail"]
            }
        } else {
            &["cuisiniere", "plan_travail", "four", "plonge", "refrigerateur", "refrigerateur", "plan_travail", "congelateur_armoire"]
        };
        back_row(v, row, bx0 + 0.1, x1, 0.0);
    }

    let y_top = if kd > 0.0 { kd + T } else { 0.0 };
    let (xl, xr) = (bx0 + 0.15, if wall_right { bx1 - 0.15 } else { inner1 - 0.3 });
    // Allée principale de 1,20 m de l'entrée vers le fond : les tables sont de part et d'autre.
    let halves = |y0: f64, y1: f64| [(xl, y0, dx - 0.6, y1), (dx + 0.6, y0, xr, y1)];
    let mut tables: Vec<Piece> = Vec::new();
    if r.upstairs {
        // Salle à l'étage : des tables seulement (on y arrive par l'escalier).
        let [left, right] = halves(0.4, ld - 0.3);
        let (main, small) = match kind {
            "bar" => ("table_ronde_4", None),
            "bakery" => ("table_ronde_2", None),
            _ => ("table_carree_4", Some("table_carree_2")),
        };
        tables.extend(table_grid(v, left, true, small.filter(|_| left_wall), main, r.seat));
        tables.extend(table_grid(v, right, false, small.filter(|_| wall_right), main, r.seat));
        return tables;
    }
    match format {
        "table" => {
            if opts.bar {
                // Comptoir de bar à droite de l'allée, 1 m de passage derrière.
                let len = (xr - (dx + 0.6) - 0.3).min(4.0);
                let mut p = pc("comptoir_bar", xr - len / 2.0, y_top + 1.0 + 0.55, len, 1.1, 0);
                if len >= 1.5 && room_for(v, &[], &p, 0.3) {
                    p.seats = Some(((len / 0.6).floor() as i64).max(1));
                    v.push(p);
                }
            }
            let (y0, y1) = (y_top + 0.4, ld - 0.3);
            let main = if (xr - xl) * (y1 - y0) >= 80.0 { "table_rect_6" } else { "table_carree_4" };
            let [left, right] = halves(y0, y1);
            tables.extend(table_grid(v, left, true, left_wall.then_some("table_carree_2"), main, r.seat));
            tables.extend(table_grid(v, right, false, wall_right.then_some("table_carree_2"), main, r.seat));
        }
        "fastfood" => {
            // Comptoir de commande en travers de la salle, caisse au bout ; cuisine ouverte derrière.
            let y_c = if kd > 0.0 {
                kd + T + 0.4
            } else {
                back_row(v, &["refrigerateur", "refrigerateur", "etagere_murale"], xl + 0.15, xr - 0.15, 0.0);
                1.7
            };
            let span = xr - xl - 1.8;
            let n = if span >= 1.25 { (((span - 1.25) / 2.05).floor() as i64).clamp(0, 3) } else { 0 };
            let total = 1.25 + n as f64 * 2.05;
            let mut x = (xl + xr) / 2.0 - total / 2.0;
            v.push(pc("caisse", x + 0.6, y_c, 1.2, 0.7, 0));
            x += 1.25;
            for _ in 0..n {
                v.push(pc("comptoir_commande", x + 1.0, y_c, 2.0, 0.7, 0));
                x += 2.05;
            }
            // Mange-debout le long de la vitrine, à gauche de l'entrée.
            let mut x = xl + 0.45;
            while x + 0.35 <= dx - r.door / 2.0 - 0.4 {
                let p = pc("mange_debout", x, ld - 0.55, 0.7, 0.7, 0);
                if room_for(v, &[], &p, 0.3) {
                    v.push(p);
                }
                x += 1.3;
            }
            let [left, right] = halves(y_c + 0.35 + 1.2, ld - 0.3);
            tables.extend(table_grid(v, left, true, left_wall.then_some("table_carree_2"), "table_carree_4", r.seat));
            tables.extend(table_grid(v, right, false, wall_right.then_some("table_carree_2"), "table_carree_4", r.seat));
        }
        "boutique" | "salon" => {
            // Étagères à pain contre la cloison (côté boutique), 1 m de passage, puis les vitrines à gâteaux face
            // aux clients avec la caisse au bout ; sans place pour les étagères, les vitrines seules.
            let ys = y_top + 0.05;
            let mut yv = ys + 0.5 + 1.0 + 0.45;
            let shelves = yv + 0.45 <= ld - 1.5;
            if shelves {
                let mut x = if kd > 0.0 { door_x + 0.6 } else { xl + 0.1 };
                while x + 2.0 <= xr - 0.1 {
                    v.push(pc("etagere_murale", x + 1.0, ys + 0.25, 2.0, 0.5, 0));
                    x += 2.05;
                }
            } else {
                yv = ys + 1.0 + 0.45;
            }
            let n = (((xr - xl - 1.8 - 1.25) / 1.5).floor() as i64).clamp(1, 3);
            let total = n as f64 * 1.5 + 1.25;
            let x0 = (xl + xr) / 2.0 - total / 2.0;
            for i in 0..n {
                v.push(pc("vitrine_gateaux", x0 + 0.75 + i as f64 * 1.5, yv, 1.5, 0.9, 0));
            }
            v.push(pc("caisse", x0 + n as f64 * 1.5 + 0.05 + 0.6, yv, 1.2, 0.7, 0));
            if format == "salon" {
                // Salon de thé : 2 à 4 tables rondes de 2 le long de la vitrine, de part et d'autre de l'entrée.
                let (tw, th) = seated_size("table_ronde_2", r.seat);
                let table = |x: f64| {
                    let mut p = pc("table_ronde_2", x, ld - 0.35 - tw / 2.0, tw, th, 90);
                    p.seat = (r.seat != "chaise").then_some(r.seat);
                    p
                };
                let step = (th + 0.4).max(2.0);
                let mut x = xl + 0.1 + th / 2.0;
                while tables.len() < 4 && x + th / 2.0 <= dx - r.door / 2.0 - 0.3 {
                    let p = table(x);
                    if room_for(v, &tables, &p, 0.3) {
                        tables.push(p);
                    }
                    x += step;
                }
                let mut x = xr - 0.1 - th / 2.0;
                while tables.len() < 4 && x - th / 2.0 >= dx + r.door / 2.0 + 0.3 {
                    let p = table(x);
                    if room_for(v, &tables, &p, 0.3) {
                        tables.push(p);
                    }
                    x -= step;
                }
            }
        }
        _ => {
            // Bar et maquis : frigos et congélateur coffre au fond, comptoir de bar (tabourets) devant,
            // caisse au bout du comptoir, tables rondes de 4.
            back_row(v, &["refrigerateur", "refrigerateur", "refrigerateur", "congelateur_coffre", "etagere_murale"], xl + 0.15, xr - 0.15, 0.0);
            let yb = 0.05 + 0.7 + 1.0 + 0.55;
            let len = (xr - xl - 0.3 - 1.25 - 0.9).min(9.0);
            let mut x = xl + 0.15;
            if len >= 1.2 {
                let n = (len / 3.0).ceil().max(1.0);
                let seg = len / n;
                for _ in 0..(n as i64) {
                    let mut p = pc("comptoir_bar", x + seg / 2.0, yb, seg, 1.1, 0);
                    p.seats = Some(((seg / 0.6).floor() as i64).max(1));
                    v.push(p);
                    x += seg;
                }
                x += 0.05;
            }
            v.push(pc("caisse", x + 0.6, yb, 1.2, 0.7, 0));
            let [left, right] = halves(yb + 0.55 + 1.0, ld - 0.3);
            tables.extend(table_grid(v, left, true, None, "table_ronde_4", r.seat));
            tables.extend(table_grid(v, right, false, None, "table_ronde_4", r.seat));
        }
    }
    tables
}

/// Meubles d'une activité dans sa bande de salle [bx0, bx1] : froid au fond, étagères au mur,
/// allées du meuble principal, comptoir ou vitrine réfrigérée face aux clients.
fn department(v: &mut Vec<Piece>, palette: &[&'static str], food: Option<&str>, (bx0, bx1): (f64, f64), first: bool, last: bool, r: &Room) {
    const AISLE: f64 = 1.3;
    if let Some(kind) = food {
        food_corner(v, kind, (bx0, bx1), first, last, r);
        return;
    }
    let has = |c: &str| palette.contains(&c);
    let first_two = &palette[..palette.len().min(2)];
    let (lw, ld) = (r.lw, r.ld);
    let bw = bx1 - bx0;
    let mid = (bx0 + bx1) / 2.0;

    // Comptoir réfrigéré face aux clients (boulangerie, boucherie…).
    let counter_showcase = palette.first() == Some(&"vitrine_refrigeree");
    if counter_showcase {
        let n = (((bw * 0.6) / 2.0).floor() as i64).clamp(1, 2);
        let total = n as f64 * 2.0;
        for i in 0..n {
            v.push(pc("vitrine_refrigeree", mid - total / 2.0 + 1.0 + i as f64 * 2.0, ld * 0.4, 2.0, 0.9, 0));
        }
    }

    // Froid le long du mur du fond (sans entrer dans la réserve).
    let back_end = if r.reserve && bx1 > lw - r.sw { (lw - r.sw - 0.4).min(bx1 - 0.3) } else { bx1 - 0.3 };
    let start = bx0 + 0.3;
    let mut x = start;
    let mut back_used = false;
    let cold = ["refrigerateur", "congelateur_armoire", "vitrine_refrigeree"]
        .into_iter()
        .find(|c| has(c) && !(counter_showcase && *c == "vitrine_refrigeree"));
    if let Some(code) = cold {
        let (uw, ud, max_n) = if code == "vitrine_refrigeree" { (2.0, 0.9, 2) } else { (0.7, 0.7, 8) };
        let limit = (start + (back_end - start) * 0.7).max(start + uw);
        let mut n = 0;
        while n < max_n && x + uw <= limit && x + uw <= back_end {
            v.push(pc(code, x + uw / 2.0, 0.05 + ud / 2.0, uw, ud, 0));
            x += uw;
            n += 1;
        }
        back_used = n > 0;
    }
    if has("congelateur_coffre") {
        x += 0.4;
        for _ in 0..2 {
            if x + 1.5 <= back_end {
                v.push(pc("congelateur_coffre", x + 0.75, 0.4, 1.5, 0.7, 0));
                x += 1.6;
                back_used = true;
            }
        }
    }

    // Étagères murales (2 m, ou 1 m dans une petite salle) : mur de gauche pour la première activité,
    // mur de droite pour la dernière quand la salle est partagée.
    let shelf = if ld < 6.0 { 1.0 } else { 2.0 };
    let left_shelves = first && has("etagere_murale");
    if left_shelves {
        let mut y = if back_used { 1.0 } else { 0.3 };
        while y + shelf <= ld - 2.2 {
            v.push(pc("etagere_murale", 0.3, y + shelf / 2.0, shelf, 0.5, 270));
            y += shelf;
        }
    }
    let mut right_shelves = false;
    if last && r.multi && has("etagere_murale") {
        let mut y = if r.reserve { r.sd + 0.4 } else if back_used { 1.0 } else { 0.3 };
        while y + shelf <= ld - 2.2 {
            v.push(pc("etagere_murale", lw - 0.3, y + shelf / 2.0, shelf, 0.5, 90));
            y += shelf;
            right_shelves = true;
        }
    }

    // Allées : le meuble principal de l'activité, en rangées parallèles à la profondeur.
    let main = ["gondole", "portant", "vitrine_fermee", "presentoir", "bac_vrac", "rack", "palette"]
        .into_iter()
        .find(|c| first_two.contains(c));
    let mut placed_main = false;
    if let Some(code) = main {
        let (uw, ud, linear) = match code {
            "gondole" => (3.0, 0.9, true),
            "rack" => (2.5, 1.0, true),
            "portant" => (1.5, 0.6, true),
            "vitrine_fermee" => (1.5, 0.6, true),
            "presentoir" => (1.0, 1.0, false),
            _ => (1.2, 0.8, false),
        };
        let xl = if first { if left_shelves { 0.55 + AISLE } else { AISLE } } else { bx0 + AISLE / 2.0 };
        let xr = if last { if right_shelves { lw - 0.55 - AISLE } else { lw - AISLE } } else { bx1 - AISLE / 2.0 };
        let yt = if r.reserve && xr > lw - r.sw - AISLE {
            r.sd + 1.2
        } else if back_used {
            0.75 + AISLE
        } else {
            AISLE
        };
        let yb = ld - 2.4;
        let len = yb - yt;
        if xr - xl >= ud && len >= 1.0 {
            placed_main = true;
            let n = (((xr - xl + AISLE) / (ud + AISLE)).floor() as i64).clamp(1, 8);
            let total = n as f64 * ud + (n - 1) as f64 * AISLE;
            let x0 = xl + (xr - xl - total) / 2.0;
            for i in 0..n {
                let cx = x0 + ud / 2.0 + i as f64 * (ud + AISLE);
                if linear {
                    let k = (len / uw).ceil().max(1.0) as i64;
                    let seg = len / k as f64;
                    for j in 0..k {
                        let mut p = pc(code, cx, yt + seg * (j as f64 + 0.5), seg, ud, 90);
                        if code == "gondole" || code == "rack" {
                            let per_metre = if code == "gondole" { 2.0 } else { 1.2 };
                            p.sections = Some(((seg * per_metre).round() as i64).max(1));
                        }
                        v.push(p);
                    }
                } else {
                    let step = uw + 0.8;
                    let k = (((len + 0.8) / step).floor() as i64).max(1);
                    let start = yt + (len - (k as f64 * step - 0.8)) / 2.0;
                    for j in 0..k {
                        v.push(pc(code, cx, start + uw / 2.0 + j as f64 * step, uw, ud, 90));
                    }
                }
            }
        }
    }
    if !placed_main && has("comptoir") && !counter_showcase {
        // Petit commerce ou rayon au comptoir : comptoir au milieu, les étagères derrière.
        // Dans une petite salle, il reste en retrait de la caisse.
        v.push(pc("comptoir", mid, (ld * 0.45).min(ld - 2.2), (bw * 0.5).clamp(1.5, 4.0).min(bw - 0.6), 0.6, 0));
    }

    // Présentoir près de l'entrée.
    let px = r.dx - r.door / 2.0 - 1.2;
    if has("presentoir") && main != Some("presentoir") && !r.upstairs && px - 0.5 > bx0 && px + 0.5 < bx1 {
        v.push(pc("presentoir", px, ld - 1.4, 1.0, 1.0, 0));
    }
}

/// Coin restauration d'une activité secondaire (restaurant, boulangerie ou bar dans une boutique) :
/// froid et étagère au fond, comptoir (ou vitrines à gâteaux) devant, quelques tables.
fn food_corner(v: &mut Vec<Piece>, kind: &str, (bx0, bx1): (f64, f64), first: bool, last: bool, r: &Room) {
    let ld = r.ld;
    let xa = if first { bx0 + 0.3 } else { bx0 + 0.65 };
    let xb = if last { bx1 - 0.3 } else { bx1 - 0.65 };
    // La réserve (au fond à droite) est dans cette bande : le coin commence sous elle.
    let under_reserve = r.reserve && xb > r.lw - r.sw;
    let y0 = if under_reserve {
        r.sd + WALL + 0.3
    } else {
        back_row(v, &["refrigerateur", "refrigerateur", "etagere_murale"], xa, xb, 0.0);
        0.75
    };
    let (code, cw, cd) = match kind {
        "bakery" => ("vitrine_gateaux", 1.5, 0.9),
        "bar" => ("comptoir_bar", 3.0, 1.1),
        _ => ("comptoir_commande", 2.0, 0.7),
    };
    let yc = y0 + 1.0 + cd / 2.0;
    let span = xb - xa - 1.0;
    if kind == "bar" {
        // Comptoir de bar raccourci à la place disponible (tabourets : une place tous les 60 cm).
        let len = span.min(cw);
        if len >= 1.2 {
            let mut p = pc(code, (xa + xb) / 2.0, yc, len, cd, 0);
            p.seats = Some(((len / 0.6).floor() as i64).max(1));
            v.push(p);
        }
    } else {
        let n = ((span / cw).floor() as i64).clamp(0, 2);
        let x0 = (xa + xb) / 2.0 - n as f64 * cw / 2.0;
        for i in 0..n {
            v.push(pc(code, x0 + cw / 2.0 + i as f64 * cw, yc, cw, cd, 0));
        }
    }
    let (small, main) = match kind {
        "bakery" => (None, "table_ronde_2"),
        "bar" => (None, "table_ronde_4"),
        _ => (Some("table_carree_2"), "table_carree_4"),
    };
    let tables = table_grid(v, (xa, yc + cd / 2.0 + 1.2, xb, ld - 2.4), first, if first { small } else { None }, main, r.seat);
    v.extend(tables);
}

/// Repère « entrée en bas » (salle lw × ld) → plan : centre et rotation selon le côté de l'entrée.
fn to_plan(p: &Piece, entry: &str, lw: f64, ld: f64) -> (f64, f64, i64) {
    match entry {
        "top" => (lw - p.cx, ld - p.cy, p.rot + 180),
        "left" => (ld - p.cy, p.cx, p.rot + 90),
        "right" => (p.cy, lw - p.cx, p.rot + 270),
        _ => (p.cx, p.cy, p.rot),
    }
}

fn r2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Activités de la salle : celles demandées, sinon celles de la boutique (paramètre « business_types »).
fn layout_activities(conn: &Connection, input: &LayoutInput) -> AppResult<Vec<Activity>> {
    let mut ids: Vec<String> = match (&input.activities, db::clean(&input.business_type)) {
        (Some(list), _) if !list.is_empty() => list.clone(),
        (_, Some(b)) => vec![b],
        _ => {
            let all = settings::get(conn, "business_types")?;
            if all.trim().is_empty() {
                vec![settings::get(conn, "business_type")?]
            } else {
                all.split(',').map(|s| s.trim().to_string()).collect()
            }
        }
    };
    ids.dedup();
    let en = settings::get(conn, "shop_lang")? == "en";
    let profiles = templates::profiles();
    let mut acts: Vec<Activity> = Vec::new();
    for id in ids {
        if acts.len() >= 3 {
            break;
        }
        if let Some(p) = profiles.iter().find(|p| p.id == id) {
            let label = if en { p.department_en } else { p.department }.to_string();
            if !acts.iter().any(|a| a.label == label && a.palette == p.fixtures) {
                acts.push(Activity { id: id.clone(), label, palette: p.fixtures.clone() });
            }
        }
    }
    if acts.is_empty() {
        acts.push(Activity { id: String::new(), label: String::new(), palette: vec!["gondole", "etagere_murale", "refrigerateur", "comptoir"] });
    }
    Ok(acts)
}

/// Meuble proposé, dans le repère du plan (coin haut gauche du rectangle non tourné).
struct Placed {
    t: FixtureType,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rot: i64,
    sections: Option<i64>,
    name: Option<String>,
    color: Option<String>,
    height: Option<f64>,
    seats: Option<i64>,
    main_entry: bool,
    seat: Option<&'static str>,
}

/// Plan proposé : hauteur sous plafond, taille du niveau (marges et terrasse comprises) et meubles placés.
struct Proposal {
    ceiling: f64,
    width: f64,
    depth: f64,
    placed: Vec<Placed>,
}

/// Marge d'un mètre autour de la salle, sur le niveau.
const ROOM_MARGIN: f64 = 1.0;

/// Calcule le plan proposé (sans rien enregistrer) : hauteur sous plafond, taille du niveau et meubles placés.
fn propose(conn: &Connection, input: &LayoutInput) -> AppResult<Proposal> {
    if !(3.0..=200.0).contains(&input.width) || !(3.0..=200.0).contains(&input.depth) {
        return invalid("Dimensions de la salle : de 3 à 200 mètres.");
    }
    let ceiling = input.height.unwrap_or(3.0);
    if !(2.0..=12.0).contains(&ceiling) {
        return invalid("Hauteur sous plafond : de 2 à 12 mètres.");
    }
    let entry = input.entry.as_str();
    if !["bottom", "top", "left", "right"].contains(&entry) {
        return invalid("Côté de l'entrée inconnu.");
    }
    let covers = input.covers.unwrap_or(0);
    if !(0..=1000).contains(&covers) {
        return invalid("Couverts : de 0 à 1 000.");
    }
    let acts = layout_activities(conn, input)?;
    let format = db::clean(&input.format).unwrap_or_default();
    let terrace = match input.terrace {
        Some(t) => t,
        // Maquis : une terrasse de 4 m par défaut.
        None if format == "maquis" && acts.first().map(|a| a.id.as_str()) == Some("bar") => 4.0,
        None => 0.0,
    };
    if !(0.0..=20.0).contains(&terrace) {
        return invalid("Terrasse : de 0 à 20 mètres.");
    }
    let maquis = format == "maquis" && acts.first().map(|a| a.id.as_str()) == Some("bar");
    let seat = layout_seat(input.seat.as_deref(), maquis)?;
    let opts = FoodOpts { format, covers, terrace, kitchen: input.kitchen.unwrap_or(true), bar: input.bar.unwrap_or(false), seat };
    let (lw, ld) = if matches!(entry, "left" | "right") { (input.depth, input.width) } else { (input.width, input.depth) };
    let pieces = layout_pieces(lw, ld, input.storage_room, &acts, input.upstairs, &opts);
    // La terrasse agrandit le niveau du côté de l'entrée.
    let ext = terrace_depth(&opts, input.upstairs);
    let big = ld + ext;
    let mut types: HashMap<&'static str, Option<FixtureType>> = HashMap::new();
    let mut placed = Vec::new();
    for p in pieces {
        if !types.contains_key(p.code) {
            let id: Option<i64> = conn.query_row("SELECT id FROM fixture_types WHERE code = ?1", [p.code], |r| r.get(0)).optional()?;
            types.insert(p.code, id.map(|id| get_type(conn, id)).transpose()?);
        }
        let Some(t) = types.get(p.code).cloned().flatten() else { continue };
        let (cx, cy, rot) = to_plan(&p, entry, lw, big);
        // Murs à hauteur du plafond ; un meuble plus haut que le plafond est abaissé.
        let wanted = if p.code == "mur" { ceiling } else if t.category != "zone" && t.height > ceiling - 0.1 { r2(ceiling - 0.1) } else { t.height };
        placed.push(Placed {
            x: r2(cx + ROOM_MARGIN - p.w / 2.0),
            y: r2(cy + ROOM_MARGIN - p.h / 2.0),
            w: r2(p.w),
            h: r2(p.h),
            rot: norm_rotation(rot),
            sections: p.sections,
            name: p.name,
            color: p.color.map(String::from),
            height: if (wanted - t.height).abs() > 1e-9 { Some(wanted) } else { None },
            seats: p.seats,
            main_entry: p.main_entry,
            seat: p.seat,
            t,
        });
    }
    let (w, d) = if matches!(entry, "left" | "right") { (input.width + ext, input.depth) } else { (input.width, input.depth + ext) };
    Ok(Proposal { ceiling, width: w + 2.0 * ROOM_MARGIN, depth: d + 2.0 * ROOM_MARGIN, placed })
}

#[derive(Debug, Serialize)]
pub struct LayoutPreview {
    pub floor: Floor,
    pub fixtures: Vec<Fixture>,
}

/// Aperçu du plan proposé (rien n'est enregistré) : affiché en 3D et vu de dessus avant « Garder ce plan ».
pub fn preview_layout(conn: &Connection, input: LayoutInput) -> AppResult<LayoutPreview> {
    let Proposal { ceiling, width, depth, placed } = propose(conn, &input)?;
    let floor = Floor {
        id: 0,
        name: db::clean(&input.name).unwrap_or_else(|| "Boutique".into()),
        sort: 0,
        width,
        depth,
        wall_height: ceiling,
        floor_style: "tiles".into(),
        backdrop_id: None,
        backdrop: None,
    };
    let mut counters: HashMap<String, i64> = HashMap::new();
    let fixtures = placed
        .into_iter()
        .enumerate()
        .map(|(i, p)| {
            let prefix = p.t.prefix.to_uppercase();
            let n = counters.entry(prefix.clone()).or_insert(0);
            *n += 1;
            let code = format!("{prefix}{n}");
            let t = p.t;
            let name = p.name.unwrap_or_else(|| if t.storage { format!("{} {code}", short_name(&t.name)) } else { short_name(&t.name).to_string() });
            Fixture {
                id: -(i as i64) - 1,
                floor_id: 0,
                type_id: t.id,
                type_code: t.code.clone(),
                type_name: t.name.clone(),
                category: t.category.clone(),
                storage: t.storage,
                code,
                name,
                x: p.x,
                y: p.y,
                w: p.w,
                h: p.h,
                rotation: p.rot,
                color: p.color.clone().unwrap_or_else(|| t.color.clone()),
                custom_color: p.color,
                levels: if t.storage { t.levels } else { 1 },
                sections: if t.storage { p.sections.unwrap_or(t.sections).clamp(1, MAX_SECTIONS) } else { 1 },
                notes: None,
                product_count: 0,
                model: if t.model.is_empty() { t.code.clone() } else { t.model.clone() },
                height: p.height.unwrap_or(t.height),
                custom_height: p.height,
                seats: p.seats.unwrap_or(t.seats),
                custom_seats: p.seats,
                main_entry: p.main_entry,
                seat_style: p.seat.map(String::from),
            }
        })
        .collect();
    Ok(LayoutPreview { floor, fixtures })
}

/// Dessine une boutique complète en une fois : murs, entrée, caisse, froid, étagères, allées et réserve,
/// selon les dimensions de la salle et les activités. Retourne le niveau créé ou remplacé.
pub fn generate_layout(conn: &mut Connection, user: &SessionUser, input: LayoutInput) -> AppResult<i64> {
    let Proposal { ceiling, width: fw, depth: fd, placed } = propose(conn, &input)?;
    let tx = conn.transaction()?;
    // Niveau redessiné : copie automatique du plan avant.
    if input.floor_id.is_some() {
        plan_versions::auto_save(&tx, Some(user), "Avant : plan dessiné par l'assistant", false)?;
    }
    let floor_id = match input.floor_id {
        Some(id) => {
            floor_size(&tx, id)?;
            let busy: i64 = tx.query_row(
                "SELECT COUNT(*) FROM locations l JOIN fixtures f ON f.id = l.fixture_id WHERE f.floor_id = ?1
                   AND (EXISTS (SELECT 1 FROM products p WHERE p.location_id = l.id)
                        OR EXISTS (SELECT 1 FROM product_locations pl WHERE pl.location_id = l.id))",
                [id],
                |r| r.get(0),
            )?;
            if busy > 0 {
                return invalid("Ce niveau contient des produits rangés : dessinez la boutique sur un nouveau niveau.");
            }
            tx.execute("DELETE FROM locations WHERE fixture_id IN (SELECT id FROM fixtures WHERE floor_id = ?1)", [id])?;
            tx.execute("DELETE FROM fixtures WHERE floor_id = ?1", [id])?;
            tx.execute(
                "UPDATE store_floors SET width = ?1, depth = ?2, wall_height = ?3, name = COALESCE(?4, name) WHERE id = ?5",
                params![fw, fd, ceiling, db::clean(&input.name), id],
            )?;
            id
        }
        None => {
            let name = db::clean(&input.name).unwrap_or_else(|| "Boutique".to_string());
            let sort: i64 = tx.query_row("SELECT COALESCE(MAX(sort), -1) + 1 FROM store_floors", [], |r| r.get(0))?;
            tx.execute(
                "INSERT INTO store_floors (name, sort, width, depth, wall_height) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![name, sort, fw, fd, ceiling],
            )?;
            tx.last_insert_rowid()
        }
    };
    let mut created = 0;
    for p in placed {
        let f = create_fixture(
            &tx,
            None,
            FixtureInput {
                floor_id: Some(floor_id),
                type_id: Some(p.t.id),
                name: p.name,
                color: p.color,
                x: Some(p.x),
                y: Some(p.y),
                w: Some(p.w),
                h: Some(p.h),
                rotation: Some(p.rot),
                sections: p.sections,
                height: p.height,
                seats: p.seats,
                main_entry: p.main_entry.then_some(true),
                seat_style: p.seat.map(String::from),
                ..Default::default()
            },
        )?;
        // Position exacte (create_fixture ramène dans le niveau la boîte non tournée).
        tx.execute("UPDATE fixtures SET x = ?1, y = ?2 WHERE id = ?3", params![p.x, p.y, f.id])?;
        created += 1;
    }
    audit::log(
        &tx,
        user,
        "Plan : boutique dessinée par l'assistant",
        "plan",
        Some(floor_id),
        format!("{} × {} m, hauteur {ceiling} m, entrée {}, {created} élément(s)", input.width, input.depth, input.entry),
    )?;
    tx.commit()?;
    Ok(floor_id)
}

// ───────────────────────────── Dessin du bâtiment en fond ─────────────────────────────

#[derive(Debug, Deserialize)]
pub struct BackdropInput {
    pub floor_id: i64,
    /// Image du dessin (photo, ou page de PDF convertie en image) ; vide : retirer le dessin.
    pub media_id: Option<i64>,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub w: f64,
    #[serde(default)]
    pub h: f64,
    #[serde(default)]
    pub opacity: Option<f64>,
}

/// Pose, recadre ou retire le dessin du bâtiment sous le plan d'un niveau (cadrage en mètres).
pub fn set_backdrop(conn: &Connection, user: &SessionUser, input: BackdropInput) -> AppResult<()> {
    let old: Option<i64> = conn
        .query_row("SELECT backdrop_id FROM store_floors WHERE id = ?1", [input.floor_id], |r| r.get(0))
        .optional()?
        .ok_or_else(|| crate::error::AppError::Validation("Niveau du bâtiment introuvable.".into()))?;
    if old.is_some() && old != input.media_id {
        plan_versions::auto_save(conn, Some(user), "Avant : dessin du bâtiment changé", true)?;
    }
    match input.media_id {
        None => {
            conn.execute("UPDATE store_floors SET backdrop_id = NULL, backdrop = NULL WHERE id = ?1", [input.floor_id])?;
            audit::log(conn, user, "Plan : dessin du bâtiment retiré", "plan", Some(input.floor_id), "")?;
        }
        Some(media) => {
            let ok = |v: f64| v.is_finite() && v.abs() <= 1000.0;
            if !(ok(input.x) && ok(input.y) && ok(input.w) && ok(input.h)) || input.w < 0.5 || input.h < 0.5 {
                return invalid("Cadrage du dessin invalide.");
            }
            let opacity = input.opacity.unwrap_or(0.6).clamp(0.1, 1.0);
            let frame = serde_json::json!({ "x": r2(input.x), "y": r2(input.y), "w": r2(input.w), "h": r2(input.h), "opacity": opacity });
            conn.execute(
                "UPDATE store_floors SET backdrop_id = ?1, backdrop = ?2 WHERE id = ?3",
                params![media, frame.to_string(), input.floor_id],
            )?;
            if old != Some(media) {
                audit::log(conn, user, "Plan : dessin du bâtiment posé", "plan", Some(input.floor_id), "")?;
            }
        }
    }
    if old.is_some() && old != input.media_id {
        crate::services::media::cleanup(conn, old)?;
    }
    Ok(())
}

// ───────────────────────────── Contenu d'un meuble (vue de face) ─────────────────────────────

#[derive(Debug, Serialize)]
pub struct SlotProduct {
    pub product_id: i64,
    pub name: String,
    pub barcode: Option<String>,
    pub image_id: Option<i64>,
    pub stock: f64,
    pub unit: String,
    /// Emplacement principal du produit (sinon : autre emplacement).
    pub primary: bool,
}

#[derive(Debug, Serialize)]
pub struct Slot {
    pub id: i64,
    pub level: i64,
    pub section: i64,
    pub etage: String,
    pub rangee: String,
    pub label: Option<String>,
    pub products: Vec<SlotProduct>,
}

#[derive(Debug, Serialize)]
pub struct FixtureContents {
    pub fixture: Fixture,
    pub slots: Vec<Slot>,
}

pub fn contents(conn: &Connection, fixture_id: i64) -> AppResult<FixtureContents> {
    let fixture = get_fixture(conn, fixture_id)?;
    let mut stmt = conn.prepare("SELECT id, level, section, etage, rangee, label FROM locations WHERE fixture_id = ?1 ORDER BY level, section")?;
    let mut slots = stmt
        .query_map([fixture_id], |r| {
            Ok(Slot { id: r.get(0)?, level: r.get(1)?, section: r.get(2)?, etage: r.get(3)?, rangee: r.get(4)?, label: r.get(5)?, products: Vec::new() })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let index: HashMap<i64, usize> = slots.iter().enumerate().map(|(i, s)| (s.id, i)).collect();
    let mut stmt = conn.prepare(
        "SELECT x.lid, p.id, p.name, p.barcode, p.image_id, p.stock, p.unit, x.prim FROM (
             SELECT id AS pid, location_id AS lid, 1 AS prim FROM products WHERE location_id IN (SELECT id FROM locations WHERE fixture_id = ?1)
             UNION ALL
             SELECT product_id, location_id, 0 FROM product_locations WHERE location_id IN (SELECT id FROM locations WHERE fixture_id = ?1)
         ) x JOIN products p ON p.id = x.pid
         WHERE p.active = 1
         ORDER BY p.name COLLATE NOCASE",
    )?;
    let rows = stmt.query_map([fixture_id], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            SlotProduct {
                product_id: r.get(1)?,
                name: r.get(2)?,
                barcode: r.get(3)?,
                image_id: r.get(4)?,
                stock: r.get(5)?,
                unit: r.get(6)?,
                primary: r.get(7)?,
            },
        ))
    })?;
    for row in rows {
        let (lid, p) = row?;
        if let Some(&i) = index.get(&lid) {
            slots[i].products.push(p);
        }
    }
    Ok(FixtureContents { fixture, slots })
}

// ───────────────────────────── Où est le produit ? ─────────────────────────────

#[derive(Debug, Serialize)]
pub struct Place {
    pub location_id: i64,
    pub primary: bool,
    pub fixture_id: i64,
    pub fixture_code: String,
    pub fixture_name: String,
    pub type_name: String,
    pub category: String,
    pub floor_id: i64,
    pub floor_name: String,
    pub level: i64,
    pub section: i64,
    pub etage: String,
    pub rangee: String,
    pub levels: i64,
    pub sections: i64,
}

/// Emplacements d'un produit : le principal d'abord.
pub fn product_places(conn: &Connection, product_id: i64) -> AppResult<Vec<Place>> {
    let mut stmt = conn.prepare(
        "SELECT l.id, x.prim, f.id, f.code, f.name, t.name, t.category, s.id, s.name, l.level, l.section, l.etage, l.rangee, f.levels, f.sections
         FROM (SELECT location_id AS lid, 1 AS prim, '' AS at FROM products WHERE id = ?1 AND location_id IS NOT NULL
               UNION ALL
               SELECT location_id, 0, created_at FROM product_locations WHERE product_id = ?1) x
         JOIN locations l ON l.id = x.lid
         JOIN fixtures f ON f.id = l.fixture_id
         JOIN fixture_types t ON t.id = f.type_id
         JOIN store_floors s ON s.id = f.floor_id
         ORDER BY x.prim DESC, x.at, l.id",
    )?;
    let rows = stmt.query_map([product_id], |r| {
        Ok(Place {
            location_id: r.get(0)?,
            primary: r.get(1)?,
            fixture_id: r.get(2)?,
            fixture_code: r.get(3)?,
            fixture_name: r.get(4)?,
            type_name: r.get(5)?,
            category: r.get(6)?,
            floor_id: r.get(7)?,
            floor_name: r.get(8)?,
            level: r.get(9)?,
            section: r.get(10)?,
            etage: r.get(11)?,
            rangee: r.get(12)?,
            levels: r.get(13)?,
            sections: r.get(14)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

// ───────────────────────────── Poser, prendre, déplacer ─────────────────────────────

fn current_primary(conn: &Connection, product_id: i64) -> AppResult<(String, Option<i64>)> {
    conn.query_row("SELECT name, location_id FROM products WHERE id = ?1", [product_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| crate::error::AppError::Validation("Produit introuvable.".into()))
}

#[derive(Debug, Deserialize)]
pub struct PutInput {
    pub product_id: i64,
    /// Case de destination.
    pub location_id: i64,
    /// Case d'origine quand le produit est déplacé d'une case à une autre.
    pub from_location_id: Option<i64>,
    /// Vrai : la case devient l'emplacement principal (l'ancien reste comme autre emplacement).
    pub primary: Option<bool>,
}

/// Pose un produit dans une case (ou le déplace). Sans emplacement principal, la case le devient ;
/// sinon elle s'ajoute comme autre emplacement (ex. le même produit au rayon et au frigo).
pub fn put(conn: &mut Connection, user: &SessionUser, input: PutInput) -> AppResult<Vec<Place>> {
    let (name, primary) = current_primary(conn, input.product_id)?;
    let target = input.location_id;
    let storage: Option<bool> = conn
        .query_row(
            "SELECT t.storage FROM locations l JOIN fixtures f ON f.id = l.fixture_id JOIN fixture_types t ON t.id = f.type_id WHERE l.id = ?1",
            [target],
            |r| r.get(0),
        )
        .optional()?;
    if storage != Some(true) {
        return invalid("Case introuvable.");
    }
    let tx = conn.transaction()?;
    let set_primary = |id: Option<i64>| tx.execute("UPDATE products SET location_id = ?1, updated_at = ?2 WHERE id = ?3", params![id, db::now(), input.product_id]);
    let add_other = |id: i64| tx.execute("INSERT OR IGNORE INTO product_locations (product_id, location_id) VALUES (?1, ?2)", params![input.product_id, id]);
    let remove_other = |id: i64| tx.execute("DELETE FROM product_locations WHERE product_id = ?1 AND location_id = ?2", params![input.product_id, id]);
    match input.from_location_id {
        Some(from) if from == target => {}
        Some(from) => {
            if primary == Some(from) {
                set_primary(Some(target))?;
                remove_other(target)?;
            } else {
                if remove_other(from)? == 0 {
                    return invalid("Ce produit n'est plus à cet endroit : actualisez le plan.");
                }
                if primary != Some(target) {
                    add_other(target)?;
                }
            }
        }
        None => match primary {
            None => {
                set_primary(Some(target))?;
                remove_other(target)?;
            }
            Some(p) if p == target => {}
            Some(p) => {
                if input.primary == Some(true) {
                    set_primary(Some(target))?;
                    remove_other(target)?;
                    add_other(p)?;
                } else {
                    add_other(target)?;
                }
            }
        },
    }
    let place = slot_text(&tx, target)?;
    audit::log(&tx, user, "Rangement d'un produit", "plan", Some(input.product_id), format!("{name} → {place}"))?;
    tx.commit()?;
    product_places(conn, input.product_id)
}

/// Retire (« prend ») un produit d'une case. S'il s'agissait de l'emplacement principal,
/// son plus ancien autre emplacement le remplace.
pub fn take(conn: &mut Connection, user: &SessionUser, product_id: i64, location_id: i64) -> AppResult<Vec<Place>> {
    let (name, primary) = current_primary(conn, product_id)?;
    let place = slot_text(conn, location_id)?;
    let tx = conn.transaction()?;
    if primary == Some(location_id) {
        let next: Option<i64> = tx
            .query_row(
                "SELECT location_id FROM product_locations WHERE product_id = ?1 ORDER BY created_at, location_id LIMIT 1",
                [product_id],
                |r| r.get(0),
            )
            .optional()?;
        tx.execute("UPDATE products SET location_id = ?1, updated_at = ?2 WHERE id = ?3", params![next, db::now(), product_id])?;
        if let Some(n) = next {
            tx.execute("DELETE FROM product_locations WHERE product_id = ?1 AND location_id = ?2", params![product_id, n])?;
        }
    } else if tx.execute("DELETE FROM product_locations WHERE product_id = ?1 AND location_id = ?2", params![product_id, location_id])? == 0 {
        return invalid("Ce produit n'est pas rangé à cet endroit.");
    }
    audit::log(&tx, user, "Retrait d'un produit", "plan", Some(product_id), format!("{name} ← {place}"))?;
    tx.commit()?;
    product_places(conn, product_id)
}

/// Fait d'un autre emplacement l'emplacement principal du produit.
pub fn set_primary(conn: &mut Connection, user: &SessionUser, product_id: i64, location_id: i64) -> AppResult<Vec<Place>> {
    let (name, primary) = current_primary(conn, product_id)?;
    if primary == Some(location_id) {
        return product_places(conn, product_id);
    }
    let tx = conn.transaction()?;
    if tx.execute("DELETE FROM product_locations WHERE product_id = ?1 AND location_id = ?2", params![product_id, location_id])? == 0 {
        return invalid("Ce produit n'est pas rangé à cet endroit.");
    }
    if let Some(p) = primary {
        tx.execute("INSERT OR IGNORE INTO product_locations (product_id, location_id) VALUES (?1, ?2)", params![product_id, p])?;
    }
    tx.execute("UPDATE products SET location_id = ?1, updated_at = ?2 WHERE id = ?3", params![location_id, db::now(), product_id])?;
    let place = slot_text(&tx, location_id)?;
    audit::log(&tx, user, "Emplacement principal changé", "plan", Some(product_id), format!("{name} → {place}"))?;
    tx.commit()?;
    product_places(conn, product_id)
}

#[cfg(test)]
mod layout_tests {
    use super::*;

    fn activity(id: &str) -> Activity {
        let p = templates::profiles().into_iter().find(|p| p.id == id).unwrap();
        Activity { id: id.to_string(), label: p.department.into(), palette: p.fixtures }
    }

    fn check(ids: &[&str], lw: f64, ld: f64, storage: bool, upstairs: bool, each: bool) {
        check_with(ids, lw, ld, storage, upstairs, each, &FoodOpts::default());
    }

    /// Vérifie une proposition : rien ne déborde ni ne se chevauche (chaises, tabourets et parasols mis à part) ;
    /// porte (ou escalier) et caisse ; si `each` : chaque activité a au moins un de ses meubles dans son rayon.
    fn check_with(ids: &[&str], lw: f64, ld: f64, storage: bool, upstairs: bool, each: bool, opts: &FoodOpts) -> Vec<Piece> {
        let acts: Vec<Activity> = ids.iter().map(|id| activity(id)).collect();
        let v = layout_pieces(lw, ld, storage, &acts, upstairs, opts);
        let what = format!("{ids:?} {lw}×{ld} réserve={storage} étage={upstairs} format={} terrasse={} cuisine={}", opts.format, opts.terrace, opts.kitchen);
        let depth = ld + terrace_depth(opts, upstairs);
        let items: Vec<&Piece> = v.iter().filter(|p| !is_structure(p.code) && !is_loose(p.code)).collect();
        for (i, a) in items.iter().enumerate() {
            let ra = footprint(a.cx, a.cy, a.w, a.h, a.rot);
            assert!(ra.0 >= -1e-6 && ra.1 >= -1e-6 && ra.0 + ra.2 <= lw + 1e-6 && ra.1 + ra.3 <= depth + 1e-6, "{what} : {} déborde", a.code);
            for b in &items[i + 1..] {
                let rb = footprint(b.cx, b.cy, b.w, b.h, b.rot);
                let clash = ra.0 + 0.02 < rb.0 + rb.2 && rb.0 + 0.02 < ra.0 + ra.2 && ra.1 + 0.02 < rb.1 + rb.3 && rb.1 + 0.02 < ra.1 + ra.3;
                assert!(!clash, "{what} : {} chevauche {}", a.code, b.code);
            }
        }
        let n = |code: &str| v.iter().filter(|p| p.code == code).count();
        if upstairs {
            assert_eq!((n("escalier"), n("caisse")), (1, 0), "{what}");
        } else {
            assert_eq!(n("caisse"), 1, "{what}");
            assert!(n("porte") >= 1, "{what}");
        }
        if each {
            let mut x = 0.0;
            for (i, (a, share)) in acts.iter().zip(shares(acts.len())).enumerate() {
                let x1 = if i + 1 == acts.len() { lw } else { x + lw * share };
                let found = items.iter().any(|p| a.palette.contains(&p.code) && p.cx >= x - 1e-6 && p.cx <= x1 + 1e-6);
                assert!(found, "{what} : rien pour {}", a.label);
                x = x1;
            }
            if acts.len() > 1 {
                let zones = v.iter().filter(|p| (p.code == "zone_vente" || p.code == "zone_salle") && p.name.is_some()).count();
                assert_eq!(zones, acts.len(), "{what} : un rayon nommé par activité");
            }
        }
        v
    }

    #[test]
    fn every_type_and_every_pair_gets_a_clean_plan() {
        let ids: Vec<&str> = templates::profiles().iter().map(|p| p.id).collect();
        assert_eq!(ids.len(), 22);
        for a in &ids {
            for (w, d) in [(4.0, 3.5), (5.0, 3.5), (12.0, 9.0), (25.0, 18.0)] {
                check(&[*a], w, d, true, false, w >= 5.0);
                check(&[*a], w, d, false, false, w >= 5.0);
            }
            check(&[*a], 10.0, 8.0, false, true, true);
            for b in &ids {
                if a != b {
                    for (w, d) in [(5.0, 4.0), (12.0, 9.0), (25.0, 18.0)] {
                        check(&[*a, *b], w, d, true, false, w >= 12.0);
                    }
                }
            }
        }
        // Trios : la principale avec deux autres.
        for (i, a) in ids.iter().enumerate() {
            let b = ids[(i + 7) % ids.len()];
            let c = ids[(i + 13) % ids.len()];
            check(&[*a, b, c], 25.0, 18.0, true, false, true);
            check(&[*a, b, c], 8.0, 6.0, true, false, false);
        }
    }

    #[test]
    fn food_formats_draw_tables_kitchen_and_terrace() {
        let seats = |v: &[Piece]| v.iter().map(|p| p.seats.unwrap_or_else(|| table_seats(p.code))).sum::<i64>();
        let n = |v: &[Piece], code: &str| v.iter().filter(|p| p.code == code).count();
        let formats = [("restaurant", "table"), ("restaurant", "fastfood"), ("bakery", "boutique"), ("bakery", "salon"), ("bar", "bar"), ("bar", "maquis")];
        for (w, d) in [(5.0, 4.0), (8.0, 6.0), (12.0, 9.0), (20.0, 14.0)] {
            for kitchen in [true, false] {
                for terrace in [0.0, 3.0] {
                    let all = formats.into_iter().flat_map(|(i, f)| ["chaise", "rotin", "plastique", "mixte"].map(move |s| (i, f, s)));
                    for (id, format, seat) in all {
                        let opts = FoodOpts { format: format.into(), covers: 0, terrace, kitchen, bar: format == "table", seat };
                        let v = check_with(&[id], w, d, true, false, true, &opts);
                        let what = format!("{id} {format} {w}×{d} cuisine={kitchen} terrasse={terrace} sièges={seat}");
                        if id == "bakery" {
                            assert!(n(&v, "vitrine_gateaux") >= 1, "{what} : vitrine à gâteaux");
                        } else {
                            assert!(seats(&v) > 0, "{what} : des places assises");
                        }
                        let k = (d * 0.35_f64).clamp(2.5, 5.0).min(d - 4.0 - WALL);
                        let expected = kitchen && id != "bar" && d >= 6.0 && (id != "bakery" || k >= 2.5);
                        assert_eq!(n(&v, "zone_cuisine") + n(&v, "zone_labo") > 0, expected, "{what} : cuisine");
                        assert_eq!(n(&v, "zone_exterieur") > 0, terrace > 0.0, "{what} : terrasse");
                        assert_eq!(v.iter().filter(|p| p.main_entry).count(), 1, "{what} : entrée principale");
                        if format == "table" {
                            // Allée principale de l'entrée vers la cuisine libre.
                            let kd = v.iter().find(|p| p.code == "zone_cuisine").map(|z| z.h + WALL).unwrap_or(0.0);
                            let dx = w / 2.0;
                            let aisle = (dx - 0.55, kd + 0.05, 1.1, d - kd - 0.1);
                            let blocked = v
                                .iter()
                                .filter(|p| !is_structure(p.code) && !is_loose(p.code))
                                .find(|p| overlaps(aisle, footprint(p.cx, p.cy, p.w, p.h, p.rot)));
                            assert!(blocked.is_none(), "{what} : allée bouchée par {:?}", blocked.map(|p| p.code));
                        }
                    }
                }
            }
        }
        // Couverts souhaités : moins de tables, mais assez de places.
        let acts = [activity("restaurant")];
        let all = layout_pieces(20.0, 14.0, true, &acts, false, &FoodOpts { format: "table".into(), ..FoodOpts::default() });
        let few = layout_pieces(20.0, 14.0, true, &acts, false, &FoodOpts { format: "table".into(), covers: 12, ..FoodOpts::default() });
        assert!(seats(&few) >= 12 && seats(&few) < seats(&all), "couverts : {} sur {}", seats(&few), seats(&all));
        // Salle à l'étage : des tables, ni caisse ni cuisine.
        let up = check_with(&["restaurant"], 10.0, 8.0, true, true, true, &FoodOpts::default());
        assert!(seats(&up) > 0 && n(&up, "zone_cuisine") == 0);
    }

    #[test]
    fn armchairs_enlarge_tables_and_mixte_adds_salons() {
        // Le plateau garde sa taille : seules les places grandissent, de la chaise au fauteuil club.
        for code in ["table_carree_2", "table_carree_4", "table_rect_4", "table_rect_6", "table_ronde_2", "table_ronde_4", "table_ronde_6"] {
            let (w0, d0) = table_size(code);
            assert_eq!(seated_size(code, "chaise"), (w0, d0), "{code}");
            let mut last = (w0, d0);
            for style in ["plastique", "rotin", "club"] {
                let (w, d) = seated_size(code, style);
                assert!(w >= last.0 - 1e-9 && d >= last.1 - 1e-9 && d > d0, "{code} {style} : {w} × {d}");
                last = (w, d);
            }
        }
        assert_eq!(seated_size("box_4", "club"), table_size("box_4"));
        let (w, d) = seated_size("table_rect_6", "rotin");
        assert!((w - 2.1).abs() < 1e-9 && (d - 2.14).abs() < 1e-9, "table de 6 en rotin : {w} × {d}");
        // Sièges de l'assistant : chaises par défaut, fauteuils plastique au maquis.
        assert_eq!(layout_seat(None, false).unwrap(), "chaise");
        assert_eq!(layout_seat(Some(""), true).unwrap(), "plastique");
        assert_eq!(layout_seat(Some("mixte"), true).unwrap(), "mixte");
        assert!(layout_seat(Some("trône"), false).is_err());

        let acts = [activity("restaurant")];
        let n = |v: &[Piece], code: &str| v.iter().filter(|p| p.code == code).count();
        let tables = |v: &[Piece]| v.iter().filter(|p| has_chairs(p.code)).count();
        let chairs = layout_pieces(12.0, 9.0, true, &acts, false, &FoodOpts { format: "table".into(), ..FoodOpts::default() });
        assert!(chairs.iter().all(|p| p.seat.is_none()), "chaises : rien d'enregistré");
        let rotin = layout_pieces(12.0, 9.0, true, &acts, false, &FoodOpts { format: "table".into(), seat: "rotin", ..FoodOpts::default() });
        assert!(tables(&rotin) > 0 && tables(&rotin) <= tables(&chairs), "fauteuils : {} tables sur {}", tables(&rotin), tables(&chairs));
        assert!(rotin.iter().filter(|p| has_chairs(p.code)).all(|p| p.seat == Some("rotin")), "fauteuils en rotin à chaque table");
        let mixte = layout_pieces(12.0, 9.0, true, &acts, false, &FoodOpts { format: "table".into(), seat: "mixte", ..FoodOpts::default() });
        let salons = n(&mixte, "salon_2") + n(&mixte, "salon_4");
        assert!((1..=2).contains(&salons), "mixte : {salons} coin(s) salon");
        assert!(mixte.iter().all(|p| p.seat.is_none()), "mixte : chaises aux tables");
        // Salon de thé : un coin salon le long de la vitrine.
        let tea = layout_pieces(10.0, 8.0, true, &[activity("bakery")], false, &FoodOpts { format: "salon".into(), seat: "mixte", ..FoodOpts::default() });
        assert!(n(&tea, "salon_2") >= 1, "salon de thé : coin salon");
        // Maquis en fauteuils plastique : sur la terrasse aussi.
        let maquis = layout_pieces(10.0, 8.0, true, &[activity("bar")], false, &FoodOpts { format: "maquis".into(), terrace: 4.0, seat: "plastique", ..FoodOpts::default() });
        assert!(maquis.iter().any(|p| p.cy > 8.0 && p.seat == Some("plastique")), "terrasse en fauteuils plastique");
    }

    #[test]
    fn single_activity_keeps_the_0_13_layout() {
        let v = layout_pieces(14.0, 10.0, true, &[activity("supermarket")], false, &FoodOpts::default());
        let n = |code: &str| v.iter().filter(|p| p.code == code).count();
        assert!(n("gondole") >= 4 && n("refrigerateur") >= 2 && n("caisse") == 1 && n("zone_vente") == 1);
        assert!(v.iter().all(|p| p.name.is_none()), "une seule activité : pas de rayon nommé");
    }
}
