//! Ce que la boutique doit à ses fournisseurs (0.48).
//!
//! Le solde n'est écrit nulle part, il se calcule : dette de départ + réceptions « à compter » − paiements −
//! marchandises rendues + remboursements reçus. L'argent paie d'abord la dette la plus ancienne ; payé en trop, il
//! devient une avance, utilisée à la réception suivante. Payer un fournisseur ne change jamais le bénéfice.

use std::collections::{BTreeMap, HashMap};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db;
use crate::error::{invalid, AppResult};
use crate::services::{audit, cash, expenses, stock, variants};
use crate::state::SessionUser;

/// Une dette « bientôt » à payer l'est dans les 7 jours.
const SOON_DAYS: i64 = 7;

// ───────────────────────────── Soldes ─────────────────────────────

/// Une dette : une réception, ou la dette de départ (sans réception).
#[derive(Debug, Clone, Serialize)]
pub struct Charge {
    pub purchase_id: Option<i64>,
    pub number: Option<String>,
    pub date: String,
    pub due_on: Option<String>,
    pub total: i64,
    /// Reste à payer.
    pub left: i64,
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct Account {
    pub owed: i64,
    pub advance: i64,
    #[serde(skip)]
    pub charges: Vec<Charge>,
    /// Paiements et marchandises rendues pas encore rattachés à une dette, remboursements déduits.
    #[serde(skip)]
    pool: i64,
}

impl Account {
    fn settle(&mut self) {
        for c in self.charges.iter_mut() {
            let used = c.left.min(self.pool.max(0));
            c.left -= used;
            self.pool -= used;
        }
        // Remboursement reçu puis paiement annulé : l'argent manque, c'est une dette sans échéance.
        self.owed = self.charges.iter().map(|c| c.left).sum::<i64>() + (-self.pool).max(0);
        self.advance = self.pool.max(0);
    }
}

/// Comptes de tous les fournisseurs, ou d'un seul.
pub fn accounts(conn: &Connection, supplier: Option<i64>) -> AppResult<BTreeMap<i64, Account>> {
    let mut map: BTreeMap<i64, Account> = BTreeMap::new();
    // Dettes : celle de départ d'abord, puis les réceptions, de la plus ancienne à la plus récente.
    let mut stmt = conn.prepare(
        "SELECT supplier_id, purchase_id, number, date, due_on, amount FROM (
            SELECT supplier_id, NULL AS purchase_id, NULL AS number, created_at AS date, due_on, amount, 0 AS rank, id
              FROM supplier_payments WHERE kind = 'opening' AND cancelled_at IS NULL
            UNION ALL
            SELECT supplier_id, id, number, created_at, due_on, total, 1, id
              FROM purchases WHERE on_account = 1 AND supplier_id IS NOT NULL
         ) WHERE ?1 IS NULL OR supplier_id = ?1 ORDER BY rank, date, id",
    )?;
    let rows = stmt.query_map([supplier], |r| {
        let total: i64 = r.get(5)?;
        Ok((r.get::<_, i64>(0)?, Charge { purchase_id: r.get(1)?, number: r.get(2)?, date: r.get(3)?, due_on: r.get(4)?, total, left: total }))
    })?;
    for row in rows {
        let (id, charge) = row?;
        map.entry(id).or_default().charges.push(charge);
    }
    // Ce qui diminue la dette, rattaché à sa réception quand elle est connue.
    let mut stmt = conn.prepare(
        "SELECT supplier_id, purchase_id, amount FROM (
            SELECT supplier_id, purchase_id, CASE kind WHEN 'refund' THEN -amount ELSE amount END AS amount
              FROM supplier_payments WHERE kind <> 'opening' AND cancelled_at IS NULL
            UNION ALL
            SELECT supplier_id, purchase_id, total FROM purchase_returns WHERE supplier_id IS NOT NULL
         ) WHERE ?1 IS NULL OR supplier_id = ?1",
    )?;
    let rows = stmt.query_map([supplier], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, i64>(2)?)))?;
    for row in rows {
        let (id, purchase, mut amount) = row?;
        let account = map.entry(id).or_default();
        if purchase.is_some() && amount > 0 {
            if let Some(c) = account.charges.iter_mut().find(|c| c.purchase_id == purchase) {
                let used = c.left.min(amount);
                c.left -= used;
                amount -= used;
            }
        }
        account.pool += amount;
    }
    map.values_mut().for_each(Account::settle);
    Ok(map)
}

pub fn account(conn: &Connection, supplier: i64) -> AppResult<Account> {
    Ok(accounts(conn, Some(supplier))?.remove(&supplier).unwrap_or_default())
}

/// Reste à payer de chaque réception pas entièrement payée.
pub fn left_by_purchase(conn: &Connection) -> AppResult<HashMap<i64, i64>> {
    let all = accounts(conn, None)?;
    Ok(all.values().flat_map(|a| a.charges.iter()).filter(|c| c.left > 0).filter_map(|c| Some((c.purchase_id?, c.left))).collect())
}

#[derive(Debug, Serialize)]
pub struct DueItem {
    pub supplier_id: i64,
    pub supplier_name: String,
    pub purchase_id: Option<i64>,
    pub number: Option<String>,
    pub due_on: String,
    pub left: i64,
    pub late: bool,
}

/// Ce que la boutique doit, et ce qui est à payer bientôt ou en retard.
#[derive(Debug, Default, Serialize)]
pub struct Due {
    pub owed: i64,
    pub advance: i64,
    pub late_count: i64,
    pub late_total: i64,
    pub soon_count: i64,
    pub soon_total: i64,
    /// En retard, puis à payer dans les 7 jours, dans l'ordre des dates.
    pub items: Vec<DueItem>,
}

pub fn due(conn: &Connection) -> AppResult<Due> {
    let today = chrono::Local::now().date_naive();
    let (today, limit) = (today.to_string(), (today + chrono::Duration::days(SOON_DAYS)).to_string());
    let mut out = Due::default();
    for (id, a) in accounts(conn, None)? {
        out.owed += a.owed;
        out.advance += a.advance;
        for c in a.charges {
            let Some(due_on) = c.due_on.filter(|d| c.left > 0 && *d <= limit) else { continue };
            let late = due_on < today;
            if late {
                out.late_count += 1;
                out.late_total += c.left;
            } else {
                out.soon_count += 1;
                out.soon_total += c.left;
            }
            let supplier_name = conn.query_row("SELECT name FROM suppliers WHERE id = ?1", [id], |r| r.get(0))?;
            out.items.push(DueItem { supplier_id: id, supplier_name, purchase_id: c.purchase_id, number: c.number, due_on, left: c.left, late });
        }
    }
    out.items.sort_by(|a, b| a.due_on.cmp(&b.due_on));
    Ok(out)
}

// ───────────────────────────── Fiche d'un fournisseur ─────────────────────────────

#[derive(Debug, Serialize)]
pub struct Entry {
    /// opening, purchase, payment, return ou refund.
    pub kind: String,
    pub id: i64,
    pub number: String,
    pub date: String,
    pub amount: i64,
    pub source: Option<String>,
    pub note: Option<String>,
    pub due_on: Option<String>,
    pub user_name: String,
    pub cancelled_at: Option<String>,
    pub cancel_reason: Option<String>,
    pub can_cancel: bool,
    /// Réception ou dette de départ : reste à payer.
    pub left: i64,
    /// Ce que la boutique doit après cette ligne (négatif : avance).
    pub balance: i64,
}

#[derive(Debug, Serialize)]
pub struct Statement {
    pub supplier_id: i64,
    pub supplier_name: String,
    pub owed: i64,
    pub advance: i64,
    pub has_opening: bool,
    /// De la plus récente à la plus ancienne.
    pub entries: Vec<Entry>,
}

fn supplier_name(conn: &Connection, id: i64) -> AppResult<String> {
    let found: Option<String> = conn.query_row("SELECT name FROM suppliers WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    found.ok_or(crate::error::AppError::NotFound("Fournisseur"))
}

pub fn statement(conn: &Connection, id: i64) -> AppResult<Statement> {
    let name = supplier_name(conn, id)?;
    let account = account(conn, id)?;
    let mut stmt = conn.prepare(
        "SELECT x.kind, x.id, x.number, x.date, x.amount, x.source, x.note, x.due_on, u.full_name, x.cancelled_at, x.cancel_reason, x.can_cancel
         FROM (
            SELECT p.kind AS kind, p.id AS id, p.number AS number, p.created_at AS date, p.amount AS amount, p.source AS source, p.note AS note,
                   p.due_on AS due_on, p.user_id AS user_id, p.cancelled_at AS cancelled_at, p.cancel_reason AS cancel_reason,
                   p.cancelled_at IS NULL AND (p.cash_movement_id IS NULL OR cs.status = 'open') AS can_cancel,
                   CASE p.kind WHEN 'opening' THEN 0 ELSE 2 END AS rank
              FROM supplier_payments p
              LEFT JOIN cash_movements m ON m.id = p.cash_movement_id
              LEFT JOIN cash_sessions cs ON cs.id = m.session_id
             WHERE p.supplier_id = ?1
            UNION ALL
            SELECT 'purchase', id, number, created_at, total, NULL, COALESCE(invoice_number, note), due_on, user_id, NULL, NULL, 0, 1
              FROM purchases WHERE supplier_id = ?1 AND on_account = 1
            UNION ALL
            SELECT 'return', id, number, created_at, total, NULL, reason, NULL, user_id, NULL, NULL, 0, 3
              FROM purchase_returns WHERE supplier_id = ?1
         ) x JOIN users u ON u.id = x.user_id
         ORDER BY x.date, x.rank, x.id",
    )?;
    let mut entries = stmt
        .query_map([id], |r| {
            Ok(Entry {
                kind: r.get(0)?,
                id: r.get(1)?,
                number: r.get(2)?,
                date: r.get(3)?,
                amount: r.get(4)?,
                source: r.get(5)?,
                note: r.get(6)?,
                due_on: r.get(7)?,
                user_name: r.get(8)?,
                cancelled_at: r.get(9)?,
                cancel_reason: r.get(10)?,
                can_cancel: r.get(11)?,
                left: 0,
                balance: 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut balance = 0;
    for e in entries.iter_mut() {
        if e.cancelled_at.is_none() {
            balance += if matches!(e.kind.as_str(), "payment" | "return") { -e.amount } else { e.amount };
            e.left = match e.kind.as_str() {
                "purchase" => account.charges.iter().find(|c| c.purchase_id == Some(e.id)).map_or(0, |c| c.left),
                "opening" => account.charges.iter().find(|c| c.purchase_id.is_none()).map_or(0, |c| c.left),
                _ => 0,
            };
        }
        e.balance = balance;
    }
    entries.reverse();
    Ok(Statement {
        supplier_id: id,
        supplier_name: name,
        owed: account.owed,
        advance: account.advance,
        has_opening: account.charges.iter().any(|c| c.purchase_id.is_none()),
        entries,
    })
}

// ───────────────────────────── Paiements ─────────────────────────────

/// Écrit un paiement (dans la transaction de l'appelant).
pub fn record_payment(
    conn: &Connection,
    user: &SessionUser,
    supplier_id: i64,
    amount: i64,
    source: &str,
    purchase_id: Option<i64>,
    cash_movement_id: Option<i64>,
    note: Option<&str>,
) -> AppResult<i64> {
    let name = supplier_name(conn, supplier_id)?;
    if amount <= 0 {
        return invalid("Le montant doit être supérieur à zéro.");
    }
    let number = db::next_number(conn, "supplier_payments", "PF")?;
    conn.execute(
        "INSERT INTO supplier_payments (number, supplier_id, kind, amount, source, purchase_id, cash_movement_id, note, user_id, created_at)
         VALUES (?1, ?2, 'payment', ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![number, supplier_id, amount, source, purchase_id, cash_movement_id, note, user.id, db::now()],
    )?;
    let id = conn.last_insert_rowid();
    audit::log(conn, user, "Paiement d'un fournisseur", "supplier", Some(supplier_id), format!("{number} : {name} — {amount}"))?;
    Ok(id)
}

#[derive(Debug, Deserialize)]
pub struct EntryInput {
    pub supplier_id: i64,
    /// payment (la boutique paie), opening (dette de départ) ou refund (le fournisseur rend de l'argent).
    pub kind: String,
    pub amount: i64,
    pub source: Option<String>,
    pub due_on: Option<String>,
    pub note: Option<String>,
}

/// Date facultative « à payer avant ».
pub fn clean_due(due_on: &Option<String>) -> AppResult<Option<String>> {
    match db::clean(due_on) {
        Some(d) if chrono::NaiveDate::parse_from_str(&d, "%Y-%m-%d").is_err() => invalid("Date de paiement prévue invalide."),
        d => Ok(d),
    }
}

/// Paiement hors de la caisse, dette de départ ou remboursement (gestionnaire, PIN vérifié avant).
pub fn add_entry(conn: &mut Connection, user: &SessionUser, input: EntryInput) -> AppResult<Statement> {
    let tx = conn.transaction()?;
    let id = input.supplier_id;
    let name = supplier_name(&tx, id)?;
    let note = db::clean(&input.note);
    let source = input.source.as_deref().unwrap_or("");
    if input.amount <= 0 {
        return invalid("Le montant doit être supérieur à zéro.");
    }
    match input.kind.as_str() {
        "payment" => {
            expenses::check_source(source)?;
            record_payment(&tx, user, id, input.amount, source, None, None, note.as_deref())?;
        }
        "opening" | "refund" => {
            let opening = input.kind == "opening";
            let account = account(&tx, id)?;
            if opening && account.charges.iter().any(|c| c.purchase_id.is_none()) {
                return invalid("Une dette de départ est déjà enregistrée pour ce fournisseur : annulez-la avant d'en saisir une autre.");
            }
            if !opening {
                expenses::check_source(source)?;
                if input.amount > account.advance {
                    return invalid("Le fournisseur ne peut pas rendre plus que votre avance.");
                }
            }
            let number = db::next_number(&tx, "supplier_payments", "PF")?;
            tx.execute(
                "INSERT INTO supplier_payments (number, supplier_id, kind, amount, source, due_on, note, user_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    number,
                    id,
                    input.kind,
                    input.amount,
                    if opening { None } else { Some(source) },
                    if opening { clean_due(&input.due_on)? } else { None },
                    note,
                    user.id,
                    db::now()
                ],
            )?;
            let action = if opening { "Dette de départ d'un fournisseur" } else { "Remboursement d'un fournisseur" };
            audit::log(&tx, user, action, "supplier", Some(id), format!("{number} : {name} — {}", input.amount))?;
        }
        _ => return invalid("Opération inconnue."),
    }
    tx.commit()?;
    statement(conn, id)
}

/// Annule un paiement, une dette de départ ou un remboursement (PIN vérifié avant) ; la ligne reste visible.
pub fn cancel_entry(conn: &mut Connection, user: &SessionUser, id: i64, reason: &str) -> AppResult<Statement> {
    let reason = reason.trim();
    if reason.is_empty() {
        return invalid("Le motif d'annulation est obligatoire.");
    }
    let tx = conn.transaction()?;
    let found: Option<(i64, String, i64, Option<i64>)> = tx
        .query_row(
            "SELECT supplier_id, number, amount, cash_movement_id FROM supplier_payments WHERE id = ?1 AND cancelled_at IS NULL",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((supplier_id, number, amount, movement)) = found else {
        return invalid("Cette ligne est déjà annulée : rechargez la fiche.");
    };
    if let Some(m) = movement {
        cash::reverse_movement(&tx, user, m, &number)?;
    }
    tx.execute(
        "UPDATE supplier_payments SET cancelled_at = ?1, cancelled_by = ?2, cancel_reason = ?3 WHERE id = ?4",
        params![db::now(), user.id, reason, id],
    )?;
    audit::log(&tx, user, "Paiement de fournisseur annulé", "supplier", Some(supplier_id), format!("{number} : {amount} — {reason}"))?;
    tx.commit()?;
    statement(conn, supplier_id)
}

// ───────────────────────────── Rendre au fournisseur ─────────────────────────────

#[derive(Debug, Deserialize)]
pub struct ReturnLine {
    pub purchase_item_id: i64,
    pub quantity: f64,
}

#[derive(Debug, Deserialize)]
pub struct ReturnInput {
    pub purchase_id: i64,
    pub items: Vec<ReturnLine>,
    pub reason: String,
}

/// Marchandises rendues, ou réception mal saisie : le stock et la dette diminuent. Le coût moyen n'est pas recalculé.
pub fn return_goods(conn: &mut Connection, user: &SessionUser, input: ReturnInput) -> AppResult<crate::services::purchases::Purchase> {
    let reason = input.reason.trim();
    if reason.is_empty() {
        return invalid("Indiquez pourquoi vous rendez ces produits.");
    }
    let tx = conn.transaction()?;
    let purchase = crate::services::purchases::get_purchase(&tx, input.purchase_id)?;
    let number = db::next_number(&tx, "purchase_returns", "RF")?;
    tx.execute(
        "INSERT INTO purchase_returns (number, purchase_id, supplier_id, total, reason, user_id, created_at) VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6)",
        params![number, purchase.id, purchase.supplier_id, reason, user.id, db::now()],
    )?;
    let return_id = tx.last_insert_rowid();
    let mut total = 0;
    let mut done: Vec<i64> = Vec::new();
    for line in &input.items {
        let qty = db::round_qty(line.quantity);
        if qty <= 0.0 || !qty.is_finite() {
            continue;
        }
        let Some(item) = purchase.items.iter().find(|i| i.id == line.purchase_item_id) else {
            return invalid("Cet article ne fait pas partie de la réception.");
        };
        if done.contains(&item.id) {
            return invalid("Le même article est saisi deux fois.");
        }
        done.push(item.id);
        let left = db::round_qty(item.quantity - item.returned_quantity);
        if qty > left + 1e-9 {
            return invalid(format!("« {} » : {left} au plus peut encore être rendu.", item.product_name));
        }
        let (track, mut in_stock): (bool, f64) =
            tx.query_row("SELECT track_stock, stock FROM products WHERE id = ?1", [item.product_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        // Couleur ou taille retirée depuis : seul le stock du produit change.
        let variant = item.variant_id.and_then(|v| variants::of(&tx, item.product_id, v).ok());
        if let Some(v) = &variant {
            in_stock = in_stock.min(v.stock);
        }
        if track && qty > in_stock + 1e-9 {
            return invalid(format!("« {} » : il n'en reste que {} en stock.", item.product_name, in_stock.max(0.0)));
        }
        // Part exacte de la ligne : tout rendre en plusieurs fois retombe sur le total payé.
        let part = |q: f64| (item.total as f64 * q / item.quantity).round() as i64;
        let amount = part(item.returned_quantity + qty) - part(item.returned_quantity);
        total += amount;
        let variant_id = variant.map(|v| v.id);
        tx.execute(
            "INSERT INTO purchase_return_items (return_id, purchase_item_id, product_id, variant_id, product_name, quantity, unit_cost, total)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![return_id, item.id, item.product_id, variant_id, item.product_name, qty, item.unit_cost, amount],
        )?;
        stock::apply_change_v(&tx, item.product_id, variant_id, -qty, "purchase", Some(item.unit_cost), Some(&number), Some(reason), user.id)?;
    }
    if done.is_empty() {
        return invalid("Choisissez au moins un article à rendre.");
    }
    tx.execute("UPDATE purchase_returns SET total = ?1 WHERE id = ?2", params![total, return_id])?;
    audit::log(&tx, user, "Marchandises rendues au fournisseur", "purchase", Some(purchase.id), format!("{number} sur {} : {total} — {reason}", purchase.number))?;
    tx.commit()?;
    crate::services::purchases::get_purchase(conn, input.purchase_id)
}
