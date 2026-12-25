use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};

use crate::db::{self, Query};
use crate::error::{invalid, AppResult};
use crate::services::{audit, expenses, stock, suppliers};
use crate::state::SessionUser;

#[derive(Debug, Deserialize)]
pub struct PurchaseItemInput {
    pub product_id: i64,
    pub quantity: f64,
    pub unit_cost: i64,
    /// Date de péremption du lot reçu (AAAA-MM-JJ).
    pub expiry_date: Option<String>,
    /// Couleur ou taille reçue.
    #[serde(default)]
    pub variant_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct PurchaseInput {
    pub supplier_id: Option<i64>,
    pub items: Vec<PurchaseItemInput>,
    pub note: Option<String>,
    /// Met à jour le prix d'achat des produits au coût moyen unitaire pondéré (CMUP).
    pub update_costs: Option<bool>,
    /// Nouveaux prix de vente éventuels (product_id → prix).
    pub new_sale_prices: Option<Vec<(i64, i64)>>,
    /// Ce qui est payé à la réception ; absent (ancien appareil) : la réception est considérée comme payée.
    #[serde(default)]
    pub payment: Option<PaidInput>,
    /// Numéro de la facture du fournisseur, et date prévue pour payer le reste.
    #[serde(default)]
    pub invoice_number: Option<String>,
    #[serde(default)]
    pub due_on: Option<String>,
}

/// Payé à la réception : tout, une partie ou rien (0), hors du tiroir-caisse.
#[derive(Debug, Deserialize)]
pub struct PaidInput {
    pub amount: i64,
    pub source: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PurchaseItem {
    pub id: i64,
    pub product_id: i64,
    pub product_name: String,
    pub quantity: f64,
    pub unit_cost: i64,
    pub total: i64,
    pub expiry_date: Option<String>,
    pub variant_id: Option<i64>,
    /// Déjà rendu au fournisseur.
    pub returned_quantity: f64,
}

#[derive(Debug, Serialize)]
pub struct Purchase {
    pub id: i64,
    pub number: String,
    pub supplier_id: Option<i64>,
    pub supplier_name: Option<String>,
    pub user_name: String,
    pub total: i64,
    pub note: Option<String>,
    pub created_at: String,
    pub items_count: i64,
    pub items: Vec<PurchaseItem>,
    pub invoice_number: Option<String>,
    pub due_on: Option<String>,
    /// Faux : réception considérée comme payée (avant la 0.48, ou sans fournisseur).
    pub on_account: bool,
    /// Valeur des marchandises rendues au fournisseur.
    pub returned_total: i64,
    /// Reste à payer au fournisseur.
    pub left: i64,
}

const PURCHASE_SELECT: &str = "SELECT pu.id, pu.number, pu.supplier_id, s.name, u.full_name, pu.total, pu.note, pu.created_at,
        (SELECT COUNT(*) FROM purchase_items pi WHERE pi.purchase_id = pu.id), pu.invoice_number, pu.due_on, pu.on_account,
        (SELECT COALESCE(SUM(pr.total), 0) FROM purchase_returns pr WHERE pr.purchase_id = pu.id)
    FROM purchases pu
    JOIN users u ON u.id = pu.user_id
    LEFT JOIN suppliers s ON s.id = pu.supplier_id";

fn purchase_from_row(r: &Row) -> rusqlite::Result<Purchase> {
    Ok(Purchase {
        id: r.get(0)?,
        number: r.get(1)?,
        supplier_id: r.get(2)?,
        supplier_name: r.get(3)?,
        user_name: r.get(4)?,
        total: r.get(5)?,
        note: r.get(6)?,
        created_at: r.get(7)?,
        items_count: r.get(8)?,
        items: Vec::new(),
        invoice_number: r.get(9)?,
        due_on: r.get(10)?,
        on_account: r.get(11)?,
        returned_total: r.get(12)?,
        left: 0,
    })
}

pub fn get_purchase(conn: &Connection, id: i64) -> AppResult<Purchase> {
    let mut p = conn.query_row(&format!("{PURCHASE_SELECT} WHERE pu.id = ?1"), [id], purchase_from_row)?;
    if let (true, Some(supplier)) = (p.on_account, p.supplier_id) {
        let account = suppliers::account(conn, supplier)?;
        p.left = account.charges.iter().find(|c| c.purchase_id == Some(id)).map_or(0, |c| c.left);
    }
    let mut stmt = conn.prepare(
        "SELECT id, product_id, product_name, quantity, unit_cost, total, expiry_date, variant_id,
                (SELECT COALESCE(ROUND(SUM(ri.quantity), 3), 0.0) FROM purchase_return_items ri WHERE ri.purchase_item_id = purchase_items.id)
         FROM purchase_items WHERE purchase_id = ?1 ORDER BY id",
    )?;
    p.items = stmt
        .query_map([id], |r| {
            Ok(PurchaseItem {
                id: r.get(0)?,
                product_id: r.get(1)?,
                product_name: r.get(2)?,
                quantity: r.get(3)?,
                unit_cost: r.get(4)?,
                total: r.get(5)?,
                expiry_date: r.get(6)?,
                variant_id: r.get(7)?,
                returned_quantity: r.get(8)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(p)
}

/// Réception de marchandises : entrée en stock et mise à jour optionnelle des coûts.
pub fn create_purchase(conn: &mut Connection, user: &SessionUser, input: PurchaseInput) -> AppResult<Purchase> {
    if input.items.is_empty() {
        return invalid("Ajoutez au moins un produit.");
    }
    for item in &input.items {
        if item.quantity <= 0.0 || !item.quantity.is_finite() {
            return invalid("Les quantités doivent être supérieures à zéro.");
        }
        if item.unit_cost < 0 {
            return invalid("Les coûts ne peuvent pas être négatifs.");
        }
        if let Some(d) = db::clean(&item.expiry_date) {
            if chrono::NaiveDate::parse_from_str(&d, "%Y-%m-%d").is_err() {
                return invalid("Date de péremption invalide.");
            }
        }
    }
    let update_costs = input.update_costs.unwrap_or(true);
    let tx = conn.transaction()?;
    let number = db::next_number(&tx, "purchases", "A")?;
    let now = db::now();
    let total: i64 = input.items.iter().map(|i| (i.quantity * i.unit_cost as f64).round() as i64).sum();
    let invoice_number = db::clean(&input.invoice_number);
    let due_on = suppliers::clean_due(&input.due_on)?;
    // Avec un fournisseur, la réception compte dans ce que la boutique doit, et ce qui est payé tout de suite en est retiré.
    let on_account = input.payment.is_some() && input.supplier_id.is_some();
    if let Some(p) = &input.payment {
        if p.amount < 0 || p.amount > total {
            return invalid("Le montant payé doit être compris entre zéro et le total de la réception.");
        }
        if input.supplier_id.is_none() && p.amount != total {
            return invalid("Choisissez un fournisseur pour une réception qui n'est pas entièrement payée.");
        }
        if p.amount > 0 {
            expenses::check_source(p.source.as_deref().unwrap_or(""))?;
        }
    }
    tx.execute(
        "INSERT INTO purchases (number, supplier_id, user_id, total, note, created_at, on_account, invoice_number, due_on) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![number, input.supplier_id, user.id, total, db::clean(&input.note), now, on_account, invoice_number, due_on],
    )?;
    let purchase_id = tx.last_insert_rowid();

    for item in &input.items {
        let qty = db::round_qty(item.quantity);
        let (name, old_stock, old_cost): (String, f64, i64) = tx.query_row(
            "SELECT name, stock, purchase_price FROM products WHERE id = ?1",
            [item.product_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let line_total = (qty * item.unit_cost as f64).round() as i64;
        let variant = crate::services::variants::check_line(&tx, item.product_id, item.variant_id, false)?;
        let name = match &variant {
            Some(v) => format!("{name} ({})", v.label),
            None => name,
        };
        tx.execute(
            "INSERT INTO purchase_items (purchase_id, product_id, product_name, quantity, unit_cost, total, expiry_date, variant_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![purchase_id, item.product_id, name, qty, item.unit_cost, line_total, db::clean(&item.expiry_date), item.variant_id],
        )?;
        if let Some(expiry) = db::clean(&item.expiry_date) {
            // On garde la date la plus proche tant que l'ancien stock n'est pas écoulé.
            tx.execute(
                "UPDATE products SET expiry_date = CASE
                    WHEN ?1 > 0 AND expiry_date IS NOT NULL AND expiry_date <> '' AND expiry_date < ?2 THEN expiry_date
                    ELSE ?2 END
                 WHERE id = ?3",
                params![old_stock, expiry, item.product_id],
            )?;
        }
        stock::apply_change_v(&tx, item.product_id, item.variant_id, qty, "purchase", Some(item.unit_cost), Some(&number), None, user.id)?;
        if update_costs {
            // Coût moyen unitaire pondéré (CMUP).
            let new_cost = if old_stock > 0.0 {
                ((old_stock * old_cost as f64 + qty * item.unit_cost as f64) / (old_stock + qty)).round() as i64
            } else {
                item.unit_cost
            };
            tx.execute("UPDATE products SET purchase_price = ?1 WHERE id = ?2", params![new_cost, item.product_id])?;
        }
        if let Some(supplier_id) = input.supplier_id {
            tx.execute(
                "UPDATE products SET supplier_id = ?1 WHERE id = ?2 AND supplier_id IS NULL",
                params![supplier_id, item.product_id],
            )?;
        }
    }
    for (product_id, price) in input.new_sale_prices.unwrap_or_default() {
        if price >= 0 {
            tx.execute("UPDATE products SET sale_price = ?1, updated_at = ?2 WHERE id = ?3", params![price, now, product_id])?;
        }
    }
    audit::log(&tx, user, "Réception fournisseur", "purchase", Some(purchase_id), format!("{number} — total {total}"))?;
    if let (true, Some(supplier_id), Some(p)) = (on_account, input.supplier_id, &input.payment) {
        if p.amount > 0 {
            suppliers::record_payment(&tx, user, supplier_id, p.amount, p.source.as_deref().unwrap_or(""), Some(purchase_id), None, None)?;
        }
    }
    tx.commit()?;
    get_purchase(conn, purchase_id)
}

#[derive(Debug, Default, Deserialize)]
pub struct PurchaseFilter {
    pub from: Option<String>,
    pub to: Option<String>,
    pub supplier_id: Option<i64>,
    pub limit: Option<i64>,
}

pub fn list_purchases(conn: &Connection, f: &PurchaseFilter) -> AppResult<Vec<Purchase>> {
    let mut q = Query::new(PURCHASE_SELECT);
    if let Some(from) = db::clean(&f.from) {
        q.and("pu.created_at >= ?", vec![db::text(from)]);
    }
    if let Some(to) = db::clean(&f.to) {
        q.and("pu.created_at < date(?, '+1 day')", vec![db::text(to)]);
    }
    if let Some(s) = f.supplier_id {
        q.and("pu.supplier_id = ?", vec![db::int(s)]);
    }
    q.tail("ORDER BY pu.id DESC LIMIT ?", vec![db::int(f.limit.unwrap_or(500).clamp(1, 5000))]);
    let mut stmt = conn.prepare(&q.sql)?;
    let mut list = stmt.query_map(q.params(), purchase_from_row)?.collect::<Result<Vec<_>, _>>()?;
    let left = suppliers::left_by_purchase(conn)?;
    for p in list.iter_mut() {
        p.left = left.get(&p.id).copied().unwrap_or(0);
    }
    Ok(list)
}
