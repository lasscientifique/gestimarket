//! Inventaire guidé (0.46) : on compte meuble par meuble, à plusieurs, boutique ouverte ; un responsable voit les
//! écarts et valide avec son PIN.
//!
//! Le stock d'un article est un total. L'écart est donc la somme de toutes ses places comptées moins le stock au
//! moment du comptage, et c'est cet écart (jamais la quantité comptée) qui est appliqué : une vente ou une réception
//! faite entre le comptage et la validation n'est pas perdue. Un article dont le stock a bougé entre deux places
//! comptées, ou qui a été corrigé ou mis en perte après le comptage, est « à recompter » : son écart serait faux.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::db;
use crate::error::{invalid, AppResult};
use crate::services::{audit, stock};
use crate::state::SessionUser;

/// Lignes renvoyées au plus pour une feuille de comptage, et articles non comptés listés au plus dans les écarts.
const MAX_ROWS: usize = 500;
const MAX_UNCOUNTED: usize = 1000;

#[derive(Debug, Clone, Serialize)]
pub struct Inventory {
    pub id: i64,
    pub number: String,
    pub name: String,
    /// all, floor, fixture ou category.
    pub scope: String,
    pub scope_id: Option<i64>,
    /// open, applied ou cancelled.
    pub status: String,
    pub note: Option<String>,
    pub created_by_name: Option<String>,
    pub created_at: String,
    pub closed_by_name: Option<String>,
    pub closed_at: Option<String>,
    /// Lignes à compter et déjà comptées (un article rangé à deux endroits fait deux lignes).
    pub total: i64,
    pub counted: i64,
    /// Valeur des manquants et des surplus au prix d'achat (inventaire validé, responsables seulement).
    pub missing_value: Option<i64>,
    pub surplus_value: Option<i64>,
    /// Faux : inventaire de départ, ses écarts ne comptent pas dans le bénéfice.
    pub in_profit: bool,
}

const SELECT: &str = "SELECT i.id, i.number, i.name, i.scope, i.scope_id, i.status, i.note, cu.full_name, i.created_at, xu.full_name, i.closed_at, i.in_profit
    FROM inventories i
    LEFT JOIN users cu ON cu.id = i.created_by
    LEFT JOIN users xu ON xu.id = i.closed_by";

fn from_row(r: &Row) -> rusqlite::Result<Inventory> {
    Ok(Inventory {
        id: r.get(0)?,
        number: r.get(1)?,
        name: r.get(2)?,
        scope: r.get(3)?,
        scope_id: r.get(4)?,
        status: r.get(5)?,
        note: r.get(6)?,
        created_by_name: r.get(7)?,
        created_at: r.get(8)?,
        closed_by_name: r.get(9)?,
        closed_at: r.get(10)?,
        in_profit: r.get(11)?,
        total: 0,
        counted: 0,
        missing_value: None,
        surplus_value: None,
    })
}

fn get(conn: &Connection, id: i64) -> AppResult<Inventory> {
    match conn.query_row(&format!("{SELECT} WHERE i.id = ?1"), [id], from_row).optional()? {
        Some(i) => Ok(i),
        None => invalid("Inventaire introuvable."),
    }
}

fn get_open(conn: &Connection, id: i64) -> AppResult<Inventory> {
    let inv = get(conn, id)?;
    if inv.status != "open" {
        return invalid("Cet inventaire est terminé : on ne peut plus rien y changer.");
    }
    Ok(inv)
}

// ───────────────────────────── Ce qu'il y a à compter ─────────────────────────────

#[derive(Debug, Clone)]
struct Count {
    id: i64,
    quantity: f64,
    stock_at: f64,
    /// Dernier mouvement de stock de l'article au moment du comptage, et maintenant.
    marker: i64,
    marker_now: i64,
    /// Stock corrigé ou mis en perte depuis le comptage.
    corrected: bool,
    /// Vendu dans les 15 minutes suivantes : l'article était peut-être déjà dans un panier.
    sold_after: bool,
    user_id: Option<i64>,
    user_name: Option<String>,
    created_at: String,
}

/// Un article (ou une de ses couleurs, tailles) à une de ses places.
#[derive(Debug, Clone)]
struct Line {
    product_id: i64,
    variant_id: Option<i64>,
    location_id: Option<i64>,
    name: String,
    color: Option<String>,
    size: Option<String>,
    unit: String,
    barcode: Option<String>,
    image_id: Option<i64>,
    stock: f64,
    cost: i64,
    fixture_id: Option<i64>,
    fixture_code: Option<String>,
    fixture_name: Option<String>,
    floor_name: Option<String>,
    etage: Option<String>,
    rangee: Option<String>,
    count: Option<Count>,
    recount: bool,
}

impl Line {
    fn key(&self) -> (i64, i64) {
        (self.product_id, self.variant_id.unwrap_or(0))
    }
    fn done(&self) -> bool {
        self.count.is_some() && !self.recount
    }
}

/// Toutes les lignes d'un inventaire ouvert (ou celles d'un seul article). Un article à compter l'est à toutes ses
/// places, même hors du meuble ou du niveau choisi : sans elles, son total serait inconnu.
fn lines(conn: &Connection, inv: &Inventory, product: Option<i64>) -> AppResult<Vec<Line>> {
    let id = inv.scope_id.unwrap_or(0);
    let scope = match inv.scope.as_str() {
        "floor" => format!(
            "AND p.id IN (SELECT x.pid FROM places x JOIN locations l ON l.id = x.lid JOIN fixtures f ON f.id = l.fixture_id WHERE f.floor_id = {id})"
        ),
        "fixture" => format!("AND p.id IN (SELECT x.pid FROM places x JOIN locations l ON l.id = x.lid WHERE l.fixture_id = {id})"),
        "category" => format!(
            "AND p.category_id IN (WITH RECURSIVE sub(id) AS (SELECT {id} UNION SELECT c.id FROM categories c JOIN sub ON c.parent_id = sub.id) SELECT id FROM sub)"
        ),
        _ => String::new(),
    };
    let one = product.map(|p| format!("AND p.id = {p}")).unwrap_or_default();
    let mut stmt = conn.prepare(&format!(
        "WITH places(pid, lid) AS (
             SELECT id, location_id FROM products WHERE location_id IS NOT NULL
             UNION
             SELECT product_id, location_id FROM product_locations
         ), items AS (
             SELECT p.id AS pid, v.id AS vid, p.name AS name, v.color AS color, v.size AS size, p.unit AS unit,
                    COALESCE(v.barcode, p.barcode) AS barcode, COALESCE(v.photo_id, p.image_id) AS image_id,
                    COALESCE(v.stock, p.stock) AS stock, p.purchase_price AS cost, v.position AS position
             FROM products p
             LEFT JOIN product_variants v ON v.product_id = p.id AND (v.active = 1 OR v.stock <> 0)
             WHERE p.active = 1 AND p.is_system = 0 AND p.track_stock = 1 {scope} {one}
         )
         SELECT i.pid, i.vid, x.lid, i.name, i.color, i.size, i.unit, i.barcode, i.image_id, i.stock, i.cost,
                f.id, f.code, f.name, fl.name, l.etage, l.rangee,
                c.id, c.quantity, c.stock_at, c.movement_at, c.user_id, u.full_name, c.created_at,
                CASE WHEN c.id IS NULL THEN 0 ELSE COALESCE((SELECT MAX(m.id) FROM stock_movements m
                    WHERE m.product_id = c.product_id AND m.variant_id IS c.variant_id), 0) END,
                CASE WHEN c.id IS NULL THEN 0 ELSE EXISTS (SELECT 1 FROM stock_movements m
                    WHERE m.product_id = c.product_id AND m.variant_id IS c.variant_id AND m.id > c.movement_at
                      AND m.kind IN ('adjustment', 'loss')) END,
                CASE WHEN c.id IS NULL THEN 0 ELSE EXISTS (SELECT 1 FROM stock_movements m
                    WHERE m.product_id = c.product_id AND m.variant_id IS c.variant_id AND m.id > c.movement_at
                      AND m.kind = 'sale' AND m.created_at <= datetime(c.created_at, '+15 minutes')) END
         FROM items i
         LEFT JOIN places x ON x.pid = i.pid
         LEFT JOIN locations l ON l.id = x.lid
         LEFT JOIN fixtures f ON f.id = l.fixture_id
         LEFT JOIN store_floors fl ON fl.id = f.floor_id
         LEFT JOIN inventory_counts c ON c.inventory_id = ?1 AND c.product_id = i.pid
              AND IFNULL(c.variant_id, 0) = IFNULL(i.vid, 0) AND IFNULL(c.location_id, 0) = IFNULL(x.lid, 0)
         LEFT JOIN users u ON u.id = c.user_id
         ORDER BY f.id IS NULL, fl.sort, fl.id, f.code COLLATE NOCASE, f.id, l.level DESC, l.section,
                  i.name COLLATE NOCASE, i.pid, i.position, i.vid"
    ))?;
    let mut list = stmt
        .query_map([inv.id], |r| {
            let count_id: Option<i64> = r.get(17)?;
            let count = match count_id {
                Some(id) => Some(Count {
                    id,
                    quantity: r.get(18)?,
                    stock_at: r.get(19)?,
                    marker: r.get(20)?,
                    user_id: r.get(21)?,
                    user_name: r.get(22)?,
                    created_at: r.get(23)?,
                    marker_now: r.get(24)?,
                    corrected: r.get(25)?,
                    sold_after: r.get(26)?,
                }),
                None => None,
            };
            Ok(Line {
                product_id: r.get(0)?,
                variant_id: r.get(1)?,
                location_id: r.get(2)?,
                name: r.get(3)?,
                color: r.get(4)?,
                size: r.get(5)?,
                unit: r.get(6)?,
                barcode: r.get(7)?,
                image_id: r.get(8)?,
                stock: r.get(9)?,
                cost: r.get(10)?,
                fixture_id: r.get(11)?,
                fixture_code: r.get(12)?,
                fixture_name: r.get(13)?,
                floor_name: r.get(14)?,
                etage: r.get(15)?,
                rangee: r.get(16)?,
                count,
                recount: false,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    // À recompter : stock corrigé depuis ; ou, pour un article à plusieurs places, stock qui a bougé entre deux
    // comptages (ou avant que toutes ses places soient comptées).
    let mut groups: HashMap<(i64, i64), (usize, usize, i64)> = HashMap::new();
    for l in &list {
        let g = groups.entry(l.key()).or_insert((0, 0, 0));
        g.0 += 1;
        if let Some(c) = &l.count {
            g.1 += 1;
            g.2 = g.2.max(c.marker);
        }
    }
    for l in &mut list {
        let (places, counted, last) = groups[&l.key()];
        if let Some(c) = &l.count {
            l.recount = c.corrected || c.marker < last || (counted < places && c.marker < c.marker_now);
        }
    }
    Ok(list)
}

fn with_progress(conn: &Connection, mut inv: Inventory) -> AppResult<Inventory> {
    let list = lines(conn, &inv, None)?;
    inv.total = list.len() as i64;
    inv.counted = list.iter().filter(|l| l.done()).count() as i64;
    Ok(inv)
}

/// Inventaires, les ouverts d'abord. En caisse : seulement ceux à compter. `brief` : sans la progression (menu).
pub fn list(conn: &Connection, user: &SessionUser, brief: bool) -> AppResult<Vec<Inventory>> {
    let cashier = user.role == "cashier";
    let only_open = if cashier || brief { "WHERE i.status = 'open'" } else { "" };
    let mut stmt = conn.prepare(&format!("{SELECT} {only_open} ORDER BY i.status <> 'open', i.id DESC LIMIT 200"))?;
    let all = stmt.query_map([], from_row)?.collect::<Result<Vec<_>, _>>()?;
    if brief {
        return Ok(all);
    }
    let mut values: HashMap<i64, (i64, i64)> = HashMap::new();
    if !cashier {
        let mut stmt = conn.prepare(
            "SELECT inventory_id, CAST(ROUND(SUM(CASE WHEN d < 0 THEN -d * cost ELSE 0 END)) AS INTEGER),
                    CAST(ROUND(SUM(CASE WHEN d > 0 THEN d * cost ELSE 0 END)) AS INTEGER)
             FROM (SELECT inventory_id, SUM(quantity) - MIN(stock_at) AS d, COALESCE(MIN(unit_cost), 0) AS cost
                   FROM inventory_counts WHERE applied = 1
                   GROUP BY inventory_id, product_id, variant_id)
             GROUP BY inventory_id",
        )?;
        for row in stmt.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))? {
            let (id, v): (i64, (i64, i64)) = row?;
            values.insert(id, v);
        }
    }
    let mut out = Vec::with_capacity(all.len());
    for mut inv in all {
        if inv.status == "open" {
            inv = with_progress(conn, inv)?;
        } else if inv.status == "applied" {
            let (missing, surplus) = values.get(&inv.id).copied().unwrap_or((0, 0));
            inv.missing_value = Some(missing);
            inv.surplus_value = Some(surplus);
        }
        out.push(inv);
    }
    Ok(out)
}

#[derive(Debug, Deserialize)]
pub struct CreateInput {
    pub scope: String,
    pub scope_id: Option<i64>,
}

pub fn create(conn: &mut Connection, user: &SessionUser, input: CreateInput) -> AppResult<Inventory> {
    let name: Option<String> = match (input.scope.as_str(), input.scope_id) {
        ("all", _) => Some("Toute la boutique".into()),
        ("floor", Some(id)) => conn.query_row("SELECT name FROM store_floors WHERE id = ?1", [id], |r| r.get(0)).optional()?,
        ("fixture", Some(id)) => conn.query_row("SELECT code || ' · ' || name FROM fixtures WHERE id = ?1", [id], |r| r.get(0)).optional()?,
        ("category", Some(id)) => conn.query_row("SELECT name FROM categories WHERE id = ?1", [id], |r| r.get(0)).optional()?,
        _ => None,
    };
    let Some(name) = name else {
        return invalid("Choisissez ce qu'il faut compter.");
    };
    let scope_id = if input.scope == "all" { None } else { input.scope_id };
    let already: Option<String> = conn
        .query_row(
            "SELECT number FROM inventories WHERE status = 'open' AND scope = ?1 AND scope_id IS ?2",
            params![input.scope, scope_id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(number) = already {
        return invalid(format!("Cet inventaire est déjà en cours ({number}) : reprenez-le."));
    }
    let tx = conn.transaction()?;
    let number = db::next_number(&tx, "inventories", "INV")?;
    tx.execute(
        "INSERT INTO inventories (number, name, scope, scope_id, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![number, name, input.scope, scope_id, user.id, db::now()],
    )?;
    let id = tx.last_insert_rowid();
    let inv = with_progress(&tx, get(&tx, id)?)?;
    if inv.total == 0 {
        return invalid("Aucun article suivi en stock à compter ici.");
    }
    audit::log(&tx, user, "Inventaire commencé", "inventory", Some(id), format!("{number} : {name}"))?;
    tx.commit()?;
    Ok(inv)
}

// ───────────────────────────── Compter ─────────────────────────────

#[derive(Debug, Serialize)]
pub struct FixtureProgress {
    /// Vide : articles sans emplacement.
    pub fixture_id: Option<i64>,
    pub code: Option<String>,
    pub name: Option<String>,
    pub floor_name: Option<String>,
    pub total: i64,
    pub counted: i64,
    pub recount: i64,
}

#[derive(Debug, Serialize)]
pub struct Overview {
    pub inventory: Inventory,
    pub fixtures: Vec<FixtureProgress>,
}

/// Meubles à compter et leur avancement.
pub fn overview(conn: &Connection, id: i64) -> AppResult<Overview> {
    let mut inv = get_open(conn, id)?;
    let mut fixtures: Vec<FixtureProgress> = Vec::new();
    for l in lines(conn, &inv, None)? {
        inv.total += 1;
        if fixtures.last().map(|f| f.fixture_id) != Some(l.fixture_id) {
            fixtures.push(FixtureProgress {
                fixture_id: l.fixture_id,
                code: l.fixture_code.clone(),
                name: l.fixture_name.clone(),
                floor_name: l.floor_name.clone(),
                total: 0,
                counted: 0,
                recount: 0,
            });
        }
        if let Some(f) = fixtures.last_mut() {
            f.total += 1;
            if l.done() {
                f.counted += 1;
                inv.counted += 1;
            }
            if l.recount {
                f.recount += 1;
            }
        }
    }
    Ok(Overview { inventory: inv, fixtures })
}

#[derive(Debug, Clone, Serialize)]
pub struct Pack {
    pub name: String,
    pub quantity: f64,
}

/// Ligne de la feuille de comptage : jamais le stock attendu, pour que chacun compte vraiment.
#[derive(Debug, Serialize)]
pub struct SheetRow {
    pub product_id: i64,
    pub variant_id: Option<i64>,
    pub location_id: Option<i64>,
    pub name: String,
    pub color: Option<String>,
    pub size: Option<String>,
    pub unit: String,
    pub barcode: Option<String>,
    pub image_id: Option<i64>,
    pub fixture_id: Option<i64>,
    pub fixture_code: Option<String>,
    pub fixture_name: Option<String>,
    pub etage: Option<String>,
    pub rangee: Option<String>,
    pub quantity: Option<f64>,
    pub recount: bool,
    pub user_id: Option<i64>,
    pub user_name: Option<String>,
    pub counted_at: Option<String>,
    /// Cartons, sacs… de l'article (compter 2 cartons et 5 pièces).
    pub packagings: Vec<Pack>,
    /// Nombre de places de l'article.
    pub places: i64,
}

#[derive(Debug, Default, Deserialize)]
pub struct SheetFilter {
    pub fixture_id: Option<i64>,
    /// Articles sans emplacement.
    #[serde(default)]
    pub unplaced: bool,
    pub product_id: Option<i64>,
    pub search: Option<String>,
    /// Seulement ce qui reste à compter ou à recompter.
    #[serde(default)]
    pub todo: bool,
    /// Feuille à imprimer : toutes les lignes.
    #[serde(default)]
    pub full: bool,
}

#[derive(Debug, Serialize)]
pub struct Sheet {
    pub rows: Vec<SheetRow>,
    /// Lignes trouvées en tout (la liste est limitée).
    pub total: i64,
}

pub fn sheet(conn: &Connection, id: i64, f: &SheetFilter) -> AppResult<Sheet> {
    let inv = get_open(conn, id)?;
    let all = lines(conn, &inv, f.product_id)?;
    let mut places: HashMap<(i64, i64), i64> = HashMap::new();
    for l in &all {
        *places.entry(l.key()).or_insert(0) += 1;
    }
    let search = db::clean(&f.search).map(|s| s.to_lowercase());
    let mut found: Vec<Line> = all
        .into_iter()
        .filter(|l| f.fixture_id.is_none_or(|x| l.fixture_id == Some(x)))
        .filter(|l| !f.unplaced || l.fixture_id.is_none())
        .filter(|l| !f.todo || !l.done())
        .filter(|l| match &search {
            Some(s) => l.name.to_lowercase().contains(s) || l.barcode.as_deref() == Some(s.as_str()),
            None => true,
        })
        .collect();
    let total = found.len() as i64;
    if !f.full {
        found.truncate(MAX_ROWS);
    }
    let mut packs: HashMap<i64, Vec<Pack>> = HashMap::new();
    let mut stmt = conn.prepare("SELECT product_id, name, quantity FROM product_packagings ORDER BY product_id, quantity DESC, id")?;
    for row in stmt.query_map([], |r| Ok((r.get(0)?, Pack { name: r.get(1)?, quantity: r.get(2)? })))? {
        let (id, pack): (i64, Pack) = row?;
        packs.entry(id).or_default().push(pack);
    }
    let rows = found
        .into_iter()
        .map(|l| {
            let key = l.key();
            let count = l.count;
            SheetRow {
                product_id: l.product_id,
                variant_id: l.variant_id,
                location_id: l.location_id,
                name: l.name,
                color: l.color,
                size: l.size,
                unit: l.unit,
                barcode: l.barcode,
                image_id: l.image_id,
                fixture_id: l.fixture_id,
                fixture_code: l.fixture_code,
                fixture_name: l.fixture_name,
                etage: l.etage,
                rangee: l.rangee,
                quantity: count.as_ref().map(|c| c.quantity),
                recount: l.recount,
                user_id: count.as_ref().and_then(|c| c.user_id),
                user_name: count.as_ref().and_then(|c| c.user_name.clone()),
                counted_at: count.map(|c| c.created_at),
                packagings: packs.get(&l.product_id).cloned().unwrap_or_default(),
                places: places.get(&key).copied().unwrap_or(1),
            }
        })
        .collect();
    Ok(Sheet { rows, total })
}

#[derive(Debug, Deserialize)]
pub struct CountInput {
    pub inventory_id: i64,
    pub product_id: i64,
    pub variant_id: Option<i64>,
    pub location_id: Option<i64>,
    pub quantity: f64,
    /// Ajoute à ce qui est déjà compté à cette place (deux personnes, un carton retrouvé…).
    #[serde(default)]
    pub add: bool,
}

/// Dernier mouvement de stock de l'article.
fn marker(conn: &Connection, product_id: i64, variant_id: Option<i64>) -> AppResult<i64> {
    Ok(conn.query_row(
        "SELECT COALESCE(MAX(id), 0) FROM stock_movements WHERE product_id = ?1 AND variant_id IS ?2",
        params![product_id, variant_id],
        |r| r.get(0),
    )?)
}

fn clear_count(conn: &Connection, inventory: i64, l: &Line) -> AppResult<()> {
    conn.execute(
        "DELETE FROM inventory_counts WHERE inventory_id = ?1 AND product_id = ?2
         AND IFNULL(variant_id, 0) = IFNULL(?3, 0) AND IFNULL(location_id, 0) = IFNULL(?4, 0)",
        params![inventory, l.product_id, l.variant_id, l.location_id],
    )?;
    Ok(())
}

fn save_count(conn: &Connection, inventory: i64, l: &Line, quantity: f64, user_id: i64) -> AppResult<()> {
    clear_count(conn, inventory, l)?;
    conn.execute(
        "INSERT INTO inventory_counts (inventory_id, product_id, variant_id, location_id, quantity, stock_at, movement_at, user_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            inventory,
            l.product_id,
            l.variant_id,
            l.location_id,
            db::round_qty(quantity),
            l.stock,
            marker(conn, l.product_id, l.variant_id)?,
            user_id,
            db::now()
        ],
    )?;
    Ok(())
}

fn find_line(conn: &Connection, inv: &Inventory, product_id: i64, variant_id: Option<i64>, location_id: Option<i64>) -> AppResult<Line> {
    let found = lines(conn, inv, Some(product_id))?.into_iter().find(|l| l.variant_id == variant_id && l.location_id == location_id);
    match found {
        Some(l) => Ok(l),
        None => invalid("Cet article n'est plus à compter à cet endroit : rechargez la feuille."),
    }
}

/// Enregistre une quantité comptée ; renvoie les lignes de l'article à toutes ses places.
pub fn count(conn: &mut Connection, user: &SessionUser, input: CountInput) -> AppResult<Sheet> {
    if !input.quantity.is_finite() || !(0.0..=10_000_000.0).contains(&input.quantity) {
        return invalid("Quantité comptée invalide.");
    }
    let tx = conn.transaction()?;
    let inv = get_open(&tx, input.inventory_id)?;
    let line = find_line(&tx, &inv, input.product_id, input.variant_id, input.location_id)?;
    let mut quantity = input.quantity;
    if input.add {
        if let Some(c) = &line.count {
            if line.recount || c.marker != c.marker_now {
                return invalid("Le stock de cet article a bougé depuis le premier comptage : recomptez tout ce qu'il y a à cette place.");
            }
            quantity += c.quantity;
        }
    }
    save_count(&tx, inv.id, &line, quantity, user.id)?;
    tx.commit()?;
    sheet(conn, inv.id, &SheetFilter { product_id: Some(input.product_id), ..Default::default() })
}

#[derive(Debug, Deserialize)]
pub struct UncountInput {
    pub inventory_id: i64,
    pub product_id: i64,
    pub variant_id: Option<i64>,
    pub location_id: Option<i64>,
}

/// Efface une quantité comptée : la sienne en caisse, n'importe laquelle pour un responsable.
pub fn uncount(conn: &Connection, user: &SessionUser, input: UncountInput) -> AppResult<Sheet> {
    let inv = get_open(conn, input.inventory_id)?;
    let line = find_line(conn, &inv, input.product_id, input.variant_id, input.location_id)?;
    if let Some(c) = &line.count {
        if user.role == "cashier" && c.user_id != Some(user.id) {
            return invalid("Cette quantité a été comptée par quelqu'un d'autre : demandez à un responsable de l'effacer.");
        }
        clear_count(conn, inv.id, &line)?;
    }
    sheet(conn, inv.id, &SheetFilter { product_id: Some(input.product_id), ..Default::default() })
}

// ───────────────────────────── Écarts et validation ─────────────────────────────

#[derive(Debug, Serialize)]
pub struct ReviewPlace {
    pub location_id: Option<i64>,
    pub bloc: Option<String>,
    pub etage: Option<String>,
    pub rangee: Option<String>,
    pub fixture_name: Option<String>,
    pub quantity: Option<f64>,
    pub recount: bool,
}

#[derive(Debug, Serialize)]
pub struct ReviewLine {
    pub product_id: i64,
    pub variant_id: Option<i64>,
    pub name: String,
    pub color: Option<String>,
    pub size: Option<String>,
    pub unit: String,
    /// diff (écart), incomplete (une place manque), recount (stock bougé pendant le comptage), uncounted.
    pub status: &'static str,
    pub expected: f64,
    pub counted: Option<f64>,
    pub diff: Option<f64>,
    /// Écart au prix d'achat.
    pub value: Option<i64>,
    /// Vendu juste après le comptage : l'article manquant était peut-être déjà dans un panier.
    pub sold_after: bool,
    pub places: Vec<ReviewPlace>,
}

#[derive(Debug, Serialize)]
pub struct Review {
    pub inventory: Inventory,
    pub lines: Vec<ReviewLine>,
    /// Articles entièrement comptés, et ceux dont le compte est juste.
    pub counted: i64,
    pub exact: i64,
    pub missing_value: i64,
    pub surplus_value: i64,
    /// Articles non comptés : avec du stock, et déjà à zéro.
    pub uncounted: i64,
    pub uncounted_zero: i64,
}

impl Review {
    fn new(inventory: Inventory) -> Self {
        Review { inventory, lines: vec![], counted: 0, exact: 0, missing_value: 0, surplus_value: 0, uncounted: 0, uncounted_zero: 0 }
    }
    /// Article entièrement compté : écart, valeur, totaux.
    fn add_counted(&mut self, mut line: ReviewLine, cost: i64) {
        let diff = db::round_qty(line.counted.unwrap_or(0.0) - line.expected);
        self.counted += 1;
        if diff == 0.0 {
            self.exact += 1;
            return;
        }
        let value = (diff * cost as f64).round() as i64;
        if value < 0 {
            self.missing_value -= value;
        } else {
            self.surplus_value += value;
        }
        line.status = "diff";
        line.diff = Some(diff);
        line.value = Some(value);
        self.lines.push(line);
    }
}

/// Lignes regroupées par article (toutes ses places), dans l'ordre des noms.
fn by_item(list: Vec<Line>) -> Vec<Vec<Line>> {
    let mut groups: BTreeMap<(String, i64, i64), Vec<Line>> = BTreeMap::new();
    for l in list {
        let (p, v) = l.key();
        groups.entry((l.name.to_lowercase(), p, v)).or_default().push(l);
    }
    groups.into_values().collect()
}

/// Écarts : calculés sur le moment tant que l'inventaire est ouvert, figés une fois validé.
pub fn review(conn: &Connection, id: i64) -> AppResult<Review> {
    let inv = get(conn, id)?;
    if inv.status != "open" {
        return closed_review(conn, inv);
    }
    let mut out = Review::new(inv);
    let list = lines(conn, &out.inventory, None)?;
    out.inventory.total = list.len() as i64;
    out.inventory.counted = list.iter().filter(|l| l.done()).count() as i64;
    for places in by_item(list) {
        let first = &places[0];
        let counts: Vec<&Count> = places.iter().filter_map(|l| l.count.as_ref()).collect();
        let status = if counts.is_empty() {
            "uncounted"
        } else if places.iter().any(|l| l.recount) {
            "recount"
        } else if counts.len() < places.len() {
            "incomplete"
        } else {
            "diff"
        };
        if status == "uncounted" {
            if db::round_qty(first.stock) == 0.0 {
                out.uncounted_zero += 1;
                continue;
            }
            out.uncounted += 1;
            if out.uncounted as usize > MAX_UNCOUNTED {
                continue;
            }
        }
        let line = ReviewLine {
            product_id: first.product_id,
            variant_id: first.variant_id,
            name: first.name.clone(),
            color: first.color.clone(),
            size: first.size.clone(),
            unit: first.unit.clone(),
            status,
            expected: if status == "diff" { counts[0].stock_at } else { first.stock },
            counted: if counts.is_empty() { None } else { Some(db::round_qty(counts.iter().map(|c| c.quantity).sum())) },
            diff: None,
            value: None,
            sold_after: counts.iter().any(|c| c.sold_after),
            places: places
                .iter()
                .map(|l| ReviewPlace {
                    location_id: l.location_id,
                    bloc: l.fixture_code.clone(),
                    etage: l.etage.clone(),
                    rangee: l.rangee.clone(),
                    fixture_name: l.fixture_name.clone(),
                    quantity: l.count.as_ref().map(|c| c.quantity),
                    recount: l.recount,
                })
                .collect(),
        };
        if status == "diff" {
            out.add_counted(line, first.cost);
        } else {
            out.lines.push(line);
        }
    }
    Ok(out)
}

fn closed_review(conn: &Connection, inv: Inventory) -> AppResult<Review> {
    let mut stmt = conn.prepare(
        "SELECT c.product_id, c.variant_id, p.name, v.color, v.size, p.unit, c.applied, SUM(c.quantity), MIN(c.stock_at), COALESCE(MIN(c.unit_cost), 0)
         FROM inventory_counts c
         JOIN products p ON p.id = c.product_id
         LEFT JOIN product_variants v ON v.id = c.variant_id
         WHERE c.inventory_id = ?1
         GROUP BY c.product_id, c.variant_id, c.applied
         ORDER BY p.name COLLATE NOCASE, c.product_id, c.variant_id, c.applied DESC",
    )?;
    let rows = stmt
        .query_map([inv.id], |r| {
            let line = ReviewLine {
                product_id: r.get(0)?,
                variant_id: r.get(1)?,
                name: r.get(2)?,
                color: r.get(3)?,
                size: r.get(4)?,
                unit: r.get(5)?,
                status: "incomplete",
                expected: r.get(8)?,
                counted: Some(r.get(7)?),
                diff: None,
                value: None,
                sold_after: false,
                places: vec![],
            };
            Ok((line, r.get::<_, bool>(6)?, r.get::<_, i64>(9)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut out = Review::new(inv);
    let mut applied: HashSet<(i64, Option<i64>)> = HashSet::new();
    for (line, done, cost) in rows {
        let key = (line.product_id, line.variant_id);
        if done {
            applied.insert(key);
            out.add_counted(line, cost);
        } else if !applied.contains(&key) {
            out.lines.push(line);
        }
    }
    Ok(out)
}

#[derive(Debug, Deserialize)]
pub struct ItemRef {
    pub product_id: i64,
    pub variant_id: Option<i64>,
}

/// Articles introuvables, vérifiés par un responsable : zéro à chaque place pas encore comptée.
pub fn zero(conn: &mut Connection, user: &SessionUser, id: i64, items: Vec<ItemRef>) -> AppResult<Review> {
    let wanted: HashSet<(i64, i64)> = items.iter().map(|i| (i.product_id, i.variant_id.unwrap_or(0))).collect();
    let tx = conn.transaction()?;
    let inv = get_open(&tx, id)?;
    let mut names: Vec<String> = Vec::new();
    for l in lines(&tx, &inv, None)?.iter().filter(|l| l.count.is_none() && wanted.contains(&l.key())) {
        save_count(&tx, inv.id, l, 0.0, user.id)?;
        if !names.contains(&l.name) {
            names.push(l.name.clone());
        }
    }
    if names.is_empty() {
        return invalid("Aucun article à mettre à zéro : rechargez les écarts.");
    }
    let shown = names.iter().take(20).cloned().collect::<Vec<_>>().join(", ");
    audit::log(&tx, user, "Inventaire : articles comptés à zéro", "inventory", Some(id), format!("{} : {} article(s) ({shown})", inv.number, names.len()))?;
    tx.commit()?;
    review(conn, id)
}

/// Validation par un responsable (PIN vérifié avant) : l'écart de chaque article entièrement compté est appliqué au
/// stock. Les autres ne changent pas. `starting` : inventaire de départ, ses écarts ne sont ni une perte ni un gain.
pub fn apply(conn: &mut Connection, user: &SessionUser, approver_id: i64, id: i64, starting: bool) -> AppResult<Review> {
    let tx = conn.transaction()?;
    let inv = get_open(&tx, id)?;
    let (mut items, mut changed) = (0, 0);
    for places in by_item(lines(&tx, &inv, None)?) {
        if !places.iter().all(Line::done) {
            continue;
        }
        let first = &places[0];
        let counts: Vec<&Count> = places.iter().filter_map(|l| l.count.as_ref()).collect();
        let counted = db::round_qty(counts.iter().map(|c| c.quantity).sum());
        let expected = counts[0].stock_at;
        let diff = db::round_qty(counted - expected);
        for c in &counts {
            tx.execute("UPDATE inventory_counts SET applied = 1, unit_cost = ?1 WHERE id = ?2", params![first.cost, c.id])?;
        }
        items += 1;
        if diff != 0.0 {
            stock::apply_change_v(
                &tx,
                first.product_id,
                first.variant_id,
                diff,
                "adjustment",
                Some(first.cost),
                Some(&inv.number),
                Some(&format!("Inventaire : {counted} compté(s) pour {expected} attendu(s)")),
                user.id,
            )?;
            changed += 1;
        }
    }
    if items == 0 {
        return invalid("Aucun article n'est entièrement compté : rien à valider.");
    }
    tx.execute(
        "UPDATE inventories SET status = 'applied', closed_by = ?1, closed_at = ?2, in_profit = ?3 WHERE id = ?4",
        params![approver_id, db::now(), !starting, id],
    )?;
    audit::log(
        &tx,
        user,
        "Inventaire validé",
        "inventory",
        Some(id),
        format!("{} ({}) : {items} article(s) compté(s), {changed} corrigé(s)", inv.number, inv.name),
    )?;
    tx.commit()?;
    review(conn, id)
}

/// Abandon : le stock ne change pas, ce qui a été compté reste consultable.
pub fn cancel(conn: &Connection, user: &SessionUser, id: i64) -> AppResult<()> {
    let inv = get_open(conn, id)?;
    conn.execute(
        "UPDATE inventories SET status = 'cancelled', closed_by = ?1, closed_at = ?2 WHERE id = ?3",
        params![user.id, db::now(), id],
    )?;
    audit::log(conn, user, "Inventaire abandonné", "inventory", Some(id), format!("{} : {}", inv.number, inv.name))
}

/// Compter ou non les écarts d'un inventaire validé dans le bénéfice (administrateur).
pub fn set_in_profit(conn: &Connection, user: &SessionUser, id: i64, in_profit: bool) -> AppResult<Review> {
    let inv = get(conn, id)?;
    if inv.status != "applied" {
        return invalid("Cet inventaire n'est pas validé.");
    }
    conn.execute("UPDATE inventories SET in_profit = ?1 WHERE id = ?2", params![in_profit, id])?;
    let what = if in_profit { "écarts comptés dans le bénéfice" } else { "stock de départ, écarts non comptés dans le bénéfice" };
    audit::log(conn, user, "Inventaire et bénéfice", "inventory", Some(id), format!("{} : {what}", inv.number))?;
    review(conn, id)
}
