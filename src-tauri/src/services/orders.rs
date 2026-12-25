//! Commandes à l'avance (0.40) : gâteaux, traiteur, plats réservés pour une date et une heure.
//!
//! - L'acompte est un règlement client relié à la commande (`customer_payments.kind = 'deposit'`) :
//!   il entre dans la caisse, le Z et les rapports comme un versement, sans changer le solde du compte
//!   du client. Il reste réservé à la commande et ne rembourse aucune dette (décision D14).
//! - Le retrait est une vente normale (`sales::create_sale_approved`) aux prix figés à la commande,
//!   payée d'abord par l'acompte (moyen « deposit »). Stock, marge, fidélité, ticket et Z restent justes.
//! - Annuler une commande payée en partie : l'acompte reste en fonds sur le compte du client, est rendu,
//!   ou est gardé par la boutique (vente « Acompte conservé ») ; les deux derniers cas sont validés par
//!   un responsable (décision D16).

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::db::{self, Query};
use crate::error::{invalid, AppResult};
use crate::services::{audit, cash, catalog, sales, settings, variants};
use crate::state::{role_level, SessionUser};

/// Prix maximal d'une ligne (unités mineures de la devise) : protège des fautes de frappe énormes.
const PRICE_MAX: i64 = 1_000_000_000_000;

#[derive(Debug, Serialize)]
pub struct OrderItem {
    pub id: i64,
    /// Produit du catalogue ; vide pour un article libre (gâteau sur mesure…).
    pub product_id: Option<i64>,
    pub variant_id: Option<i64>,
    pub packaging_id: Option<i64>,
    pub name: String,
    pub unit: String,
    pub quantity: f64,
    /// Prix figé à la commande.
    pub unit_price: i64,
    pub discount: i64,
    pub total: i64,
    pub note: Option<String>,
}

/// Acompte reçu (montant positif) ou rendu (négatif).
#[derive(Debug, Serialize)]
pub struct OrderPayment {
    pub id: i64,
    pub kind: String,
    pub amount: i64,
    pub method: String,
    pub reference: Option<String>,
    pub user_name: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct Order {
    pub id: i64,
    pub number: String,
    pub kind: String,
    pub customer_id: Option<i64>,
    pub customer_name: Option<String>,
    pub customer_phone: Option<String>,
    /// « todo » (à faire), « ready » (prête), « collected » (retirée), « cancelled » (annulée).
    pub status: String,
    /// Date et heure de retrait « AAAA-MM-JJ HH:MM ».
    pub due_at: Option<String>,
    pub delivery: bool,
    pub address: Option<String>,
    pub description: Option<String>,
    pub photo_id: Option<i64>,
    pub note: Option<String>,
    pub subtotal: i64,
    pub discount: i64,
    pub total: i64,
    /// Acomptes reçus, moins les acomptes rendus.
    pub deposit: i64,
    /// Reste à payer au retrait (0 pour une commande retirée ou annulée).
    pub balance_due: i64,
    pub sale_id: Option<i64>,
    pub sale_number: Option<String>,
    pub created_by: i64,
    pub created_by_name: String,
    pub created_at: String,
    pub ready_at: Option<String>,
    pub collected_at: Option<String>,
    pub cancelled_at: Option<String>,
    pub cancel_reason: Option<String>,
    /// Acompte d'une commande annulée (ou en trop au retrait) : « funds », « refund » ou « kept ».
    pub deposit_outcome: Option<String>,
    pub deposit_outcome_amount: i64,
    pub items: Vec<OrderItem>,
    pub payments: Vec<OrderPayment>,
}

const ORDER_SELECT: &str = "SELECT o.id, o.number, o.kind, o.customer_id, c.name, c.phone, o.status, o.due_at, o.delivery, o.address,
        o.description, o.photo_id, o.note, o.subtotal, o.discount, o.total,
        (SELECT COALESCE(SUM(cp.amount), 0) FROM customer_payments cp WHERE cp.order_id = o.id),
        o.sale_id, s.number, o.created_by, u.full_name, o.created_at, o.ready_at, o.collected_at, o.cancelled_at,
        o.cancel_reason, o.deposit_outcome, o.deposit_outcome_amount
    FROM orders o
    JOIN users u ON u.id = o.created_by
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN sales s ON s.id = o.sale_id";

fn order_from_row(r: &Row) -> rusqlite::Result<Order> {
    let status: String = r.get(6)?;
    let total: i64 = r.get(15)?;
    let deposit: i64 = r.get(16)?;
    let open = status == "todo" || status == "ready";
    Ok(Order {
        id: r.get(0)?,
        number: r.get(1)?,
        kind: r.get(2)?,
        customer_id: r.get(3)?,
        customer_name: r.get(4)?,
        customer_phone: r.get(5)?,
        status,
        due_at: r.get(7)?,
        delivery: r.get(8)?,
        address: r.get(9)?,
        description: r.get(10)?,
        photo_id: r.get(11)?,
        note: r.get(12)?,
        subtotal: r.get(13)?,
        discount: r.get(14)?,
        total,
        deposit,
        balance_due: if open { (total - deposit).max(0) } else { 0 },
        sale_id: r.get(17)?,
        sale_number: r.get(18)?,
        created_by: r.get(19)?,
        created_by_name: r.get(20)?,
        created_at: r.get(21)?,
        ready_at: r.get(22)?,
        collected_at: r.get(23)?,
        cancelled_at: r.get(24)?,
        cancel_reason: r.get(25)?,
        deposit_outcome: r.get(26)?,
        deposit_outcome_amount: r.get(27)?,
        items: Vec::new(),
        payments: Vec::new(),
    })
}

/// Lignes et acomptes de la commande.
fn fill(conn: &Connection, o: &mut Order) -> AppResult<()> {
    let mut stmt = conn.prepare(
        "SELECT id, product_id, variant_id, packaging_id, name, unit, quantity, unit_price, discount, total, note
         FROM order_items WHERE order_id = ?1 ORDER BY id",
    )?;
    o.items = stmt
        .query_map([o.id], |r| {
            Ok(OrderItem {
                id: r.get(0)?,
                product_id: r.get(1)?,
                variant_id: r.get(2)?,
                packaging_id: r.get(3)?,
                name: r.get(4)?,
                unit: r.get(5)?,
                quantity: r.get(6)?,
                unit_price: r.get(7)?,
                discount: r.get(8)?,
                total: r.get(9)?,
                note: r.get(10)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut stmt = conn.prepare(
        "SELECT cp.id, cp.kind, cp.amount, cp.method, cp.reference, u.full_name, cp.created_at
         FROM customer_payments cp LEFT JOIN users u ON u.id = cp.user_id
         WHERE cp.order_id = ?1 ORDER BY cp.id",
    )?;
    o.payments = stmt
        .query_map([o.id], |r| {
            Ok(OrderPayment {
                id: r.get(0)?,
                kind: r.get(1)?,
                amount: r.get(2)?,
                method: r.get(3)?,
                reference: r.get(4)?,
                user_name: r.get(5)?,
                created_at: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(())
}

pub fn get(conn: &Connection, id: i64) -> AppResult<Order> {
    let mut o = conn.query_row(&format!("{ORDER_SELECT} WHERE o.id = ?1"), [id], order_from_row)?;
    fill(conn, &mut o)?;
    Ok(o)
}

#[derive(Debug, Default, Deserialize)]
pub struct OrderFilter {
    /// « today », « tomorrow », « upcoming », « late », « ready », « open » (défaut), « collected »,
    /// « cancelled » ou « all ».
    pub view: Option<String>,
    pub search: Option<String>,
    pub customer_id: Option<i64>,
    pub limit: Option<i64>,
}

/// Commande en cours (« à faire » ou « prête »).
const OPEN: &str = "o.status <> 'collected' AND o.status <> 'cancelled'";

pub fn list(conn: &Connection, f: &OrderFilter) -> AppResult<Vec<Order>> {
    let mut q = Query::new(ORDER_SELECT);
    let view = db::clean(&f.view).unwrap_or_else(|| "open".to_string());
    let mut newest_first = false;
    let now = chrono::Local::now();
    let today = now.format("%Y-%m-%d").to_string();
    let tomorrow = (now + chrono::Duration::days(1)).format("%Y-%m-%d").to_string();
    match view.as_str() {
        "today" => {
            q.and(&format!("{OPEN} AND substr(o.due_at, 1, 10) = ?"), vec![db::text(today)]);
        }
        "tomorrow" => {
            q.and(&format!("{OPEN} AND substr(o.due_at, 1, 10) = ?"), vec![db::text(tomorrow)]);
        }
        "upcoming" => {
            q.and(&format!("{OPEN} AND substr(o.due_at, 1, 10) > ?"), vec![db::text(tomorrow)]);
        }
        "late" => {
            q.and(&format!("{OPEN} AND o.due_at < ?"), vec![db::text(now.format("%Y-%m-%d %H:%M").to_string())]);
        }
        "ready" => {
            q.and("o.status = 'ready'", vec![]);
        }
        "collected" | "cancelled" => {
            q.and("o.status = ?", vec![db::text(view.as_str())]);
            newest_first = true;
        }
        "all" => newest_first = true,
        _ => {
            q.and(OPEN, vec![]);
        }
    }
    if let Some(s) = db::clean(&f.search) {
        let like = format!("%{s}%");
        q.and(
            "(o.number LIKE ? OR c.name LIKE ? OR c.phone LIKE ? OR o.description LIKE ?)",
            vec![db::text(&like), db::text(&like), db::text(&like), db::text(&like)],
        );
    }
    if let Some(c) = f.customer_id {
        q.and("o.customer_id = ?", vec![db::int(c)]);
    }
    let order = if newest_first { "ORDER BY o.id DESC" } else { "ORDER BY o.due_at, o.id" };
    q.tail(&format!("{order} LIMIT ?"), vec![db::int(f.limit.unwrap_or(300).clamp(1, 2000))]);
    let mut stmt = conn.prepare(&q.sql)?;
    let mut list = stmt.query_map(q.params(), order_from_row)?.collect::<Result<Vec<_>, _>>()?;
    for o in &mut list {
        fill(conn, o)?;
    }
    Ok(list)
}

/// Bandeau du tableau de bord et de la caisse : commandes en cours à retirer aujourd'hui, demain,
/// en retard, prêtes, et acomptes reçus pour des commandes pas encore retirées.
#[derive(Debug, Default, Serialize)]
pub struct OrderSummary {
    /// À retirer aujourd'hui ou déjà en retard (pastille de la caisse).
    pub due: i64,
    pub today: i64,
    pub tomorrow: i64,
    pub late: i64,
    pub ready: i64,
    pub open: i64,
    pub deposits_held: i64,
}

pub fn summary(conn: &Connection) -> AppResult<OrderSummary> {
    Ok(conn.query_row(
        "SELECT COALESCE(SUM(CASE WHEN substr(o.due_at, 1, 10) <= date('now', 'localtime') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN substr(o.due_at, 1, 10) = date('now', 'localtime') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN substr(o.due_at, 1, 10) = date('now', 'localtime', '+1 day') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.due_at < strftime('%Y-%m-%d %H:%M', 'now', 'localtime') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.status = 'ready' THEN 1 ELSE 0 END), 0),
                COUNT(*),
                COALESCE(SUM((SELECT COALESCE(SUM(cp.amount), 0) FROM customer_payments cp WHERE cp.order_id = o.id)), 0)
         FROM orders o WHERE o.status IN ('todo', 'ready')",
        [],
        |r| {
            Ok(OrderSummary {
                due: r.get(0)?,
                today: r.get(1)?,
                tomorrow: r.get(2)?,
                late: r.get(3)?,
                ready: r.get(4)?,
                open: r.get(5)?,
                deposits_held: r.get(6)?,
            })
        },
    )?)
}

#[derive(Debug, Default, Deserialize)]
pub struct OrderItemInput {
    /// Ligne déjà enregistrée (modification) : elle garde son prix figé.
    #[serde(default)]
    pub id: Option<i64>,
    /// Produit du catalogue (vide ou 0 : article libre).
    #[serde(default)]
    pub product_id: Option<i64>,
    pub quantity: f64,
    #[serde(default)]
    pub packaging_id: Option<i64>,
    #[serde(default)]
    pub variant_id: Option<i64>,
    /// Remise sur la ligne (montant total, pas unitaire).
    #[serde(default)]
    pub discount: Option<i64>,
    /// Article libre : prix unitaire tapé. Présent = article libre.
    #[serde(default)]
    pub free_price: Option<i64>,
    #[serde(default)]
    pub free_name: Option<String>,
    /// « Écrire : Joyeux anniversaire Awa », « sans piment »…
    #[serde(default)]
    pub note: Option<String>,
}

/// Acompte : espèces (caisse ouverte) ou paiement mobile avec sa référence.
#[derive(Debug, Deserialize)]
pub struct DepositInput {
    pub amount: i64,
    pub method: String,
    #[serde(default)]
    pub reference: Option<String>,
    #[serde(default)]
    pub phone: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct OrderInput {
    pub customer_id: i64,
    /// Date et heure de retrait : « AAAA-MM-JJ HH:MM » (ou « AAAA-MM-JJTHH:MM »).
    pub due_at: String,
    #[serde(default)]
    pub delivery: bool,
    #[serde(default)]
    pub address: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub photo_id: Option<i64>,
    #[serde(default)]
    pub note: Option<String>,
    /// Remise sur toute la commande.
    #[serde(default)]
    pub discount: Option<i64>,
    pub items: Vec<OrderItemInput>,
    /// Numéro unique choisi par l'écran : la même commande reçue deux fois (réseau coupé) n'est
    /// enregistrée qu'une fois.
    #[serde(default)]
    pub client_ref: Option<String>,
    /// Acompte encaissé en même temps que la commande (création seulement).
    #[serde(default)]
    pub deposit: Option<DepositInput>,
    /// Codes PIN des articles libres et des remises au-delà du seuil, vérifiés par `rpc`.
    #[serde(default)]
    pub free_pin: Option<String>,
    #[serde(default)]
    pub discount_pin: Option<String>,
}

/// « 2026-12-24T16:30 », « 2026-12-24 16:30 » ou « 2026-12-24 16:30:00 » → « 2026-12-24 16:30 ».
pub fn clean_due(raw: &str) -> AppResult<String> {
    let s = raw.trim().replace('T', " ");
    let s: String = s.chars().take(16).collect();
    match chrono::NaiveDateTime::parse_from_str(&s, "%Y-%m-%d %H:%M") {
        Ok(d) => Ok(d.format("%Y-%m-%d %H:%M").to_string()),
        Err(_) => invalid("Indiquez la date et l'heure de retrait."),
    }
}

struct Line {
    product_id: Option<i64>,
    variant_id: Option<i64>,
    packaging_id: Option<i64>,
    name: String,
    unit: String,
    quantity: f64,
    unit_price: i64,
    discount: i64,
    total: i64,
    note: Option<String>,
    free: bool,
}

/// Qui peut valider (message d'erreur).
fn validator(level: u8) -> &'static str {
    match level {
        3 => "l'administrateur",
        2 => "un gestionnaire ou l'administrateur",
        _ => "un responsable",
    }
}

/// Lignes de la commande : prix relus en base au moment de la commande, puis figés.
/// Une ligne déjà enregistrée (même produit, couleur et conditionnement) garde son prix.
fn build_lines(tx: &Connection, order_id: Option<i64>, customer_id: i64, items: &[OrderItemInput]) -> AppResult<Vec<Line>> {
    if items.is_empty() {
        return invalid("Ajoutez au moins une ligne : un produit, ou un article libre avec son prix (gâteau sur mesure…).");
    }
    if items.len() > 200 {
        return invalid("Trop de lignes dans la commande (200 au maximum).");
    }
    let wholesale = sales::is_wholesale_customer(tx, Some(customer_id))?;
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut lines = Vec::with_capacity(items.len());
    for item in items {
        let qty = db::round_qty(item.quantity);
        if qty <= 0.0 || !qty.is_finite() {
            return invalid("Les quantités doivent être supérieures à zéro.");
        }
        let note = db::clean(&item.note);
        if note.as_ref().is_some_and(|n| n.chars().count() > 300) {
            return invalid("Note de ligne trop longue (300 caractères maximum).");
        }
        let product = item.product_id.filter(|p| *p > 0);
        let (product, free_price) = match (product, item.free_price) {
            (None, Some(price)) => (None, price),
            (None, None) => return invalid("Choisissez un produit ou tapez le prix de l'article libre."),
            (Some(p), _) => (Some(p), 0),
        };
        let Some(product_id) = product else {
            if !(1..=PRICE_MAX).contains(&free_price) {
                return invalid("Le prix de l'article libre doit être supérieur à zéro.");
            }
            let name = db::clean(&item.free_name).unwrap_or_else(|| "Article sur mesure".to_string());
            if name.chars().count() > 80 {
                return invalid("Nom de l'article libre trop long (80 caractères maximum).");
            }
            let gross = (qty * free_price as f64).round() as i64;
            let discount = item.discount.unwrap_or(0).clamp(0, gross);
            lines.push(Line {
                product_id: None,
                variant_id: None,
                packaging_id: None,
                name,
                unit: "pce".to_string(),
                quantity: qty,
                unit_price: free_price,
                discount,
                total: gross - discount,
                note,
                free: true,
            });
            continue;
        };
        let (name, unit, active, system): (String, String, bool, bool) = tx
            .query_row(
                "SELECT name, unit, active, is_system FROM products WHERE id = ?1",
                [product_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or_else(|| crate::error::AppError::Validation("Produit introuvable.".into()))?;
        if system {
            return invalid("Produit introuvable.");
        }
        // Prix déjà figé : ligne existante de cette commande, même produit, couleur et conditionnement.
        let kept: Option<(i64, String, String)> = match (order_id, item.id) {
            (Some(oid), Some(line_id)) => tx
                .query_row(
                    "SELECT unit_price, name, unit FROM order_items
                     WHERE id = ?1 AND order_id = ?2 AND product_id = ?3
                       AND variant_id IS ?4 AND packaging_id IS ?5",
                    params![line_id, oid, product_id, item.variant_id, item.packaging_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?,
            _ => None,
        };
        let (unit_price, line_name, line_unit) = match kept {
            Some(k) => k,
            None => {
                if !active {
                    return invalid(format!("Le produit « {name} » est archivé."));
                }
                let variant = variants::check_line(tx, product_id, item.variant_id, true)?;
                let priced = sales::price_line(tx, product_id, item.packaging_id, item.variant_id, qty, wholesale, &today)?;
                let full = match &variant {
                    Some(v) => format!("{name} ({})", v.label),
                    None => name.clone(),
                };
                match &priced.packaging_name {
                    Some(pname) => (priced.unit_price, format!("{full} — {pname}"), pname.clone()),
                    None => (priced.unit_price, full, unit.clone()),
                }
            }
        };
        let gross = (qty * unit_price as f64).round() as i64;
        let discount = item.discount.unwrap_or(0).clamp(0, gross);
        lines.push(Line {
            product_id: Some(product_id),
            variant_id: item.variant_id,
            packaging_id: item.packaging_id,
            name: line_name,
            unit: line_unit,
            quantity: qty,
            unit_price,
            discount,
            total: gross - discount,
            note,
            free: false,
        });
    }
    Ok(lines)
}

/// Encaisse un acompte (dans la transaction de l'appelant).
fn add_deposit_tx(tx: &Connection, user: &SessionUser, order_id: i64, d: &DepositInput) -> AppResult<i64> {
    if d.amount <= 0 {
        return invalid("Le montant de l'acompte doit être supérieur à zéro.");
    }
    if sales::ACCOUNT_METHODS.contains(&d.method.as_str()) || d.method == "credit_note" || d.method == "deposit" {
        return invalid("Un acompte se paie en espèces ou par un paiement mobile.");
    }
    let (number, customer_id, status, total, paid): (String, Option<i64>, String, i64, i64) = tx.query_row(
        "SELECT number, customer_id, status, total,
                (SELECT COALESCE(SUM(amount), 0) FROM customer_payments WHERE order_id = orders.id)
         FROM orders WHERE id = ?1",
        [order_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    if status != "todo" && status != "ready" {
        return invalid("Cette commande est déjà retirée ou annulée.");
    }
    let Some(customer_id) = customer_id else {
        return invalid("Cette commande n'a pas de client.");
    };
    if paid + d.amount > total {
        return invalid(format!("L'acompte dépasse le montant de la commande (reste à payer : {}).", (total - paid).max(0)));
    }
    let reference = db::clean(&d.reference);
    let phone = sales::clean_phone(&d.phone)?;
    sales::check_payment(tx, &d.method, reference.as_deref())?;
    if let Some(r) = &reference {
        sales::ensure_reference_unused(tx, r)?;
    }
    let session_id = cash::open_session_id(tx, user.id)?;
    if d.method == "cash" && session_id.is_none() {
        return invalid("Ouvrez votre caisse avant d'encaisser un acompte en espèces (l'argent entre dans son tiroir).");
    }
    tx.execute(
        "INSERT INTO customer_payments (customer_id, amount, method, reference, phone, note, user_id, session_id, created_at, kind, order_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'deposit', ?10)",
        params![customer_id, d.amount, d.method, reference, phone, format!("Acompte {number}"), user.id, session_id, db::now(), order_id],
    )?;
    let payment_id = tx.last_insert_rowid();
    audit::log(tx, user, "Acompte de commande", "order", Some(order_id), format!("{number} : {}", d.amount))?;
    Ok(payment_id)
}

/// Crée (`id` vide) ou modifie une commande à faire ou prête. Les articles libres et les remises
/// au-delà du seuil suivent les mêmes règles qu'en caisse, avec le responsable qui les a validés.
pub fn save(
    conn: &mut Connection,
    user: &SessionUser,
    id: Option<i64>,
    input: OrderInput,
    free_approver: Option<&SessionUser>,
    discount_approver: Option<&SessionUser>,
) -> AppResult<Order> {
    // Même commande déjà reçue (nouvel essai après une coupure) : on renvoie celle qui existe.
    let client_ref = if id.is_none() { db::clean(&input.client_ref) } else { None };
    if let Some(r) = &client_ref {
        if r.len() > 80 {
            return invalid("Numéro de commande invalide.");
        }
        let existing: Option<(i64, i64)> = conn
            .query_row("SELECT id, created_by FROM orders WHERE client_ref = ?1", [r], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        if let Some((oid, owner)) = existing {
            if owner != user.id {
                return invalid("Ce numéro de commande appartient à une autre commande.");
            }
            return get(conn, oid);
        }
    }
    let due = clean_due(&input.due_at)?;
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    if id.is_none() && &due[..10] < today.as_str() {
        return invalid("La date de retrait est déjà passée.");
    }
    let description = db::clean(&input.description);
    if description.as_ref().is_some_and(|d| d.chars().count() > 2000) {
        return invalid("Description trop longue (2 000 caractères maximum).");
    }
    let address = if input.delivery { db::clean(&input.address) } else { None };
    if input.delivery && address.is_none() {
        return invalid("Indiquez l'adresse de livraison.");
    }
    let free_percent = settings::get_i64(conn, "discount_free_percent")?.clamp(0, 100);
    let discount_level = role_level(&settings::get(conn, "pin_discount_level")?);
    let free_level = settings::get(conn, "free_item_level")?;

    let tx = conn.transaction()?;
    let (cname, active): (String, bool) = tx
        .query_row("SELECT name, active FROM customers WHERE id = ?1", [input.customer_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| crate::error::AppError::Validation("Choisissez le client de la commande.".into()))?;
    if !active {
        return invalid(format!("Le client « {cname} » est archivé."));
    }
    if let Some(oid) = id {
        let status: String = tx.query_row("SELECT status FROM orders WHERE id = ?1", [oid], |r| r.get(0))?;
        if status != "todo" && status != "ready" {
            return invalid("Cette commande est déjà retirée ou annulée : elle ne se modifie plus.");
        }
    }
    let lines = build_lines(&tx, id, input.customer_id, &input.items)?;

    // Articles libres : mêmes règles qu'en caisse (réglage « free_item_level »).
    if lines.iter().any(|l| l.free) {
        if free_level.trim() == "off" {
            return invalid("La vente d'articles libres est désactivée (Paramètres → Sécurité).");
        }
        let needed = role_level(free_level.trim());
        let allowed = |u: &SessionUser| role_level(&u.role) >= needed;
        if !allowed(user) && !free_approver.is_some_and(allowed) {
            return invalid(format!("Article libre : il doit être validé par {} (code PIN).", validator(needed)));
        }
    }

    let subtotal: i64 = lines.iter().map(|l| l.total).sum();
    let discount = input.discount.unwrap_or(0).clamp(0, subtotal);
    let total = subtotal - discount;
    if total <= 0 {
        return invalid("Le montant de la commande doit être supérieur à zéro.");
    }
    // Remises au-delà du seuil : validées par un responsable (contrôlées ici, pas au retrait).
    let gross: i64 = lines.iter().map(|l| l.total + l.discount).sum();
    let all_discount: i64 = lines.iter().map(|l| l.discount).sum::<i64>() + discount;
    if all_discount > 0 && all_discount * 100 > free_percent * gross {
        let ok = |u: &SessionUser| role_level(&u.role) >= discount_level;
        if !ok(user) && !discount_approver.is_some_and(ok) {
            return invalid(format!(
                "Remise au-delà de {free_percent} % : elle doit être validée par {} (code PIN).",
                validator(discount_level)
            ));
        }
    }

    let now = db::now();
    let photo_id = input.photo_id.filter(|p| *p > 0);
    let note = db::clean(&input.note);
    let order_id = match id {
        Some(oid) => {
            tx.execute(
                "UPDATE orders SET customer_id = ?1, due_at = ?2, delivery = ?3, address = ?4, description = ?5, photo_id = ?6,
                        note = ?7, subtotal = ?8, discount = ?9, total = ?10, updated_at = ?11
                 WHERE id = ?12",
                params![input.customer_id, due, input.delivery, address, description, photo_id, note, subtotal, discount, total, now, oid],
            )?;
            // Client corrigé : l'acompte déjà reçu suit la commande (relevé du bon client, fonds au bon compte).
            tx.execute(
                "UPDATE customer_payments SET customer_id = ?1 WHERE order_id = ?2 AND customer_id <> ?1",
                params![input.customer_id, oid],
            )?;
            let paid: i64 =
                tx.query_row("SELECT COALESCE(SUM(amount), 0) FROM customer_payments WHERE order_id = ?1", [oid], |r| r.get(0))?;
            if paid > total {
                return invalid(format!("L'acompte déjà reçu ({paid}) dépasse le nouveau montant de la commande ({total})."));
            }
            tx.execute("DELETE FROM order_items WHERE order_id = ?1", [oid])?;
            oid
        }
        None => {
            let number = db::next_number(&tx, "orders", "CMD")?;
            tx.execute(
                "INSERT INTO orders (number, kind, customer_id, status, due_at, delivery, address, description, photo_id, note,
                                     subtotal, discount, total, client_ref, created_by, created_at)
                 VALUES (?1, 'advance', ?2, 'todo', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![number, input.customer_id, due, input.delivery, address, description, photo_id, note, subtotal, discount, total,
                        client_ref, user.id, now],
            )?;
            tx.last_insert_rowid()
        }
    };
    for l in &lines {
        tx.execute(
            "INSERT INTO order_items (order_id, product_id, variant_id, packaging_id, name, unit, quantity, unit_price, discount, total, note)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![order_id, l.product_id, l.variant_id, l.packaging_id, l.name, l.unit, l.quantity, l.unit_price, l.discount, l.total, l.note],
        )?;
    }
    let number: String = tx.query_row("SELECT number FROM orders WHERE id = ?1", [order_id], |r| r.get(0))?;
    audit::log(
        &tx,
        user,
        if id.is_some() { "Modification de commande" } else { "Nouvelle commande" },
        "order",
        Some(order_id),
        format!("{number} : {cname}, retrait le {due}, total {total}"),
    )?;
    if id.is_none() {
        if let Some(d) = input.deposit.as_ref().filter(|d| d.amount > 0) {
            add_deposit_tx(&tx, user, order_id, d)?;
        }
    }
    tx.commit()?;
    get(conn, order_id)
}

/// Acompte reçu plus tard (ou complément).
pub fn add_deposit(conn: &mut Connection, user: &SessionUser, id: i64, input: DepositInput) -> AppResult<Order> {
    let tx = conn.transaction()?;
    add_deposit_tx(&tx, user, id, &input)?;
    tx.commit()?;
    get(conn, id)
}

/// « Prête » (le client peut venir) ou retour à « À faire ».
pub fn set_ready(conn: &Connection, user: &SessionUser, id: i64, ready: bool) -> AppResult<Order> {
    let (number, status): (String, String) =
        conn.query_row("SELECT number, status FROM orders WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    if status != "todo" && status != "ready" {
        return invalid("Cette commande est déjà retirée ou annulée.");
    }
    if ready {
        conn.execute("UPDATE orders SET status = 'ready', ready_at = ?1, updated_at = ?1 WHERE id = ?2", params![db::now(), id])?;
    } else {
        conn.execute("UPDATE orders SET status = 'todo', ready_at = NULL, updated_at = ?1 WHERE id = ?2", params![db::now(), id])?;
    }
    audit::log(conn, user, if ready { "Commande prête" } else { "Commande à refaire" }, "order", Some(id), number)?;
    get(conn, id)
}

#[derive(Debug, Deserialize)]
pub struct CollectInput {
    /// Paiement du reste (espèces, mobile, « account » pour le compte du client) ; vide : le reste va sur le
    /// compte du client (fonds puis crédit dans la limite de son plafond), comme en caisse.
    #[serde(default)]
    pub payments: Vec<sales::PaymentInput>,
    #[serde(default)]
    pub client_ref: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

/// Retrait : une vente normale aux prix figés à la commande, payée d'abord par l'acompte.
pub fn collect(conn: &mut Connection, user: &SessionUser, id: i64, input: CollectInput) -> AppResult<sales::Sale> {
    // Même retrait déjà enregistré (nouvel essai après une coupure) : on renvoie la vente faite.
    if let Some(r) = db::clean(&input.client_ref) {
        let existing: Option<(i64, i64)> = conn
            .query_row("SELECT id, user_id FROM sales WHERE client_ref = ?1", [&r], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        if let Some((sale_id, owner)) = existing {
            if owner == user.id {
                return sales::get_sale(conn, sale_id);
            }
        }
    }
    let o = get(conn, id)?;
    if o.status != "todo" && o.status != "ready" {
        return invalid("Cette commande est déjà retirée ou annulée.");
    }
    let items = o
        .items
        .iter()
        .map(|i| sales::SaleItemInput {
            product_id: i.product_id.unwrap_or(0),
            quantity: i.quantity,
            discount: Some(i.discount),
            packaging_id: i.packaging_id,
            variant_id: i.variant_id,
            free_price: if i.product_id.is_none() { Some(i.unit_price) } else { None },
            free_name: if i.product_id.is_none() { Some(i.name.clone()) } else { None },
            free_code: None,
            order_price: Some(i.unit_price),
        })
        .collect();
    let note = db::clean(&input.note).unwrap_or_else(|| format!("Commande {}", o.number));
    let sale = sales::SaleInput {
        items,
        customer_id: o.customer_id,
        discount: Some(o.discount),
        payments: input.payments,
        note: Some(note),
        client_ref: input.client_ref,
        discount_pin: None,
        free_pin: None,
        order: Some(sales::OrderLink { id: o.id, number: o.number.clone(), deposit: o.deposit }),
    };
    sales::create_sale_approved(conn, user, sale, None, None)
}

#[derive(Debug, Deserialize)]
pub struct CancelInput {
    pub reason: String,
    /// Acompte reçu : « funds » (laissé en fonds sur le compte du client), « refund » (rendu) ou « kept »
    /// (gardé par la boutique). Ignoré sans acompte.
    #[serde(default)]
    pub outcome: Option<String>,
    /// Acompte rendu : espèces (caisse ouverte) ou paiement mobile avec sa référence.
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub reference: Option<String>,
    #[serde(default)]
    pub phone: Option<String>,
}

/// L'acompte « rendu » ou « gardé » demande la validation d'un responsable (PIN vérifié par `rpc`).
pub fn needs_approval(input: &CancelInput) -> bool {
    matches!(input.outcome.as_deref(), Some("refund") | Some("kept"))
}

/// Vente « Acompte conservé » : la boutique garde l'acompte d'une commande annulée, qui passe en
/// chiffre d'affaires (payé par l'acompte, sans stock, coût nul).
fn keep_deposit_sale(tx: &Connection, user: &SessionUser, o: &Order, amount: i64) -> AppResult<i64> {
    let product_id = catalog::free_product_id(tx)?;
    let number = db::next_number(tx, "sales", "V")?;
    let now = db::now();
    let session_id = cash::open_session_id(tx, user.id)?;
    let tax_rate = settings::get(tx, "default_tax_rate")?.trim().replace(',', ".").parse::<f64>().unwrap_or(0.0).clamp(0.0, 100.0);
    let tax = if tax_rate > 0.0 { (amount as f64 * tax_rate / (100.0 + tax_rate)).round() as i64 } else { 0 };
    tx.execute(
        "INSERT INTO sales (number, customer_id, user_id, session_id, subtotal, discount, tax_total, total, cost_total,
            amount_paid, change_due, credit_amount, payment_method, status, note, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?5, 0, ?5, 0, 0, 'deposit', 'completed', ?7, ?8)",
        params![number, o.customer_id, user.id, session_id, amount, tax, format!("Commande {} annulée : acompte conservé", o.number), now],
    )?;
    let sale_id = tx.last_insert_rowid();
    tx.execute(
        "INSERT INTO sale_items (sale_id, product_id, product_name, unit, quantity, unit_price, unit_cost, discount, tax_rate, total,
                                 base_quantity, price_kind)
         VALUES (?1, ?2, ?3, 'pce', 1, ?4, 0, 0, ?5, ?4, 1, 'order')",
        params![sale_id, product_id, format!("Acompte conservé — {}", o.number), amount, tax_rate],
    )?;
    tx.execute(
        "INSERT INTO sale_payments (sale_id, method, amount, tendered, reference, created_at) VALUES (?1, 'deposit', ?2, ?2, ?3, ?4)",
        params![sale_id, amount, o.number, now],
    )?;
    Ok(sale_id)
}

/// Annule une commande à faire ou prête. Avec un acompte, le gérant choisit ce qu'il devient (D16).
pub fn cancel(conn: &mut Connection, user: &SessionUser, approver: Option<&SessionUser>, id: i64, input: CancelInput) -> AppResult<Order> {
    let reason = input.reason.trim().to_string();
    if reason.is_empty() {
        return invalid("Le motif d'annulation est obligatoire.");
    }
    let o = get(conn, id)?;
    if o.status != "todo" && o.status != "ready" {
        return invalid("Cette commande est déjà retirée ou annulée.");
    }
    let tx = conn.transaction()?;
    let deposit = o.deposit.max(0);
    let mut outcome: Option<&str> = None;
    let mut kept_sale: Option<i64> = None;
    if deposit > 0 {
        let customer_id = o.customer_id.unwrap_or_default();
        let choice = input.outcome.as_deref().unwrap_or_default();
        if matches!(choice, "refund" | "kept") && approver.is_none() {
            return invalid("Rendre ou garder l'acompte doit être validé par un gestionnaire ou l'administrateur (code PIN).");
        }
        match choice {
            "funds" => {
                tx.execute("UPDATE customers SET balance = balance - ?1 WHERE id = ?2", params![deposit, customer_id])?;
                outcome = Some("funds");
            }
            "refund" => {
                let method = input.method.as_deref().map(str::trim).unwrap_or("cash").to_string();
                if sales::ACCOUNT_METHODS.contains(&method.as_str()) || method == "credit_note" || method == "deposit" {
                    return invalid("L'acompte se rend en espèces ou par un paiement mobile.");
                }
                let reference = db::clean(&input.reference);
                let phone = sales::clean_phone(&input.phone)?;
                if method != "cash" {
                    sales::check_payment(&tx, &method, reference.as_deref())?;
                }
                if let Some(r) = &reference {
                    sales::ensure_reference_unused(&tx, r)?;
                }
                let session_id = cash::open_session_id(&tx, user.id)?;
                if method == "cash" {
                    let Some(sid) = session_id else {
                        return invalid("Ouvrez votre caisse avant de rendre un acompte en espèces (l'argent sort de son tiroir).");
                    };
                    if deposit > cash::get_session(&tx, sid)?.expected_now {
                        return invalid("Pas assez d'espèces dans la caisse pour rendre l'acompte.");
                    }
                }
                tx.execute(
                    "INSERT INTO customer_payments (customer_id, amount, method, reference, phone, note, user_id, session_id, created_at, kind, order_id)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'deposit_refund', ?10)",
                    params![customer_id, -deposit, method, reference, phone, format!("Acompte rendu {}", o.number), user.id, session_id, db::now(), id],
                )?;
                outcome = Some("refund");
            }
            "kept" => {
                kept_sale = Some(keep_deposit_sale(&tx, user, &o, deposit)?);
                outcome = Some("kept");
            }
            _ => return invalid("Choisissez ce que devient l'acompte : laissé sur le compte du client, rendu ou gardé."),
        }
    }
    tx.execute(
        "UPDATE orders SET status = 'cancelled', cancelled_at = ?1, cancelled_by = ?2, cancel_reason = ?3, updated_at = ?1,
                deposit_outcome = ?4, deposit_outcome_amount = ?5, sale_id = COALESCE(?6, sale_id)
         WHERE id = ?7",
        params![db::now(), user.id, reason, outcome, if outcome.is_some() { deposit } else { 0 }, kept_sale, id],
    )?;
    let what = match outcome {
        Some("funds") => format!(" — acompte de {deposit} laissé sur le compte du client"),
        Some("refund") => format!(" — acompte de {deposit} rendu"),
        Some("kept") => format!(" — acompte de {deposit} conservé"),
        _ => String::new(),
    };
    let by = match approver {
        Some(a) if a.id != user.id => format!(" — validé par {}", a.full_name),
        _ => String::new(),
    };
    audit::log(&tx, user, "Annulation de commande", "order", Some(id), format!("{} — {reason}{what}{by}", o.number))?;
    tx.commit()?;
    get(conn, id)
}
