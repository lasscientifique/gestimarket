use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::db::{self, Query};
use crate::error::{invalid, AppResult};
use crate::services::{audit, cash, catalog, settings, stock, variants};
use crate::state::SessionUser;

/// Moyens de paiement réels (le crédit est le reste non payé, il n'est pas un « paiement »).
pub const PAYMENT_METHODS: &[&str] = &["cash", "orange_money", "mobile_money", "card", "other"];

/// Moyens de paiement propres au client : fonds de son compte (« account », puis dette dans la limite
/// de son plafond) et bonus du programme client fidèle (« loyalty »).
pub const ACCOUNT_METHODS: &[&str] = &["account", "loyalty"];

/// Opérateur de mobile money configuré en caisse (paramètre « mobile_operators », liste JSON).
/// Ses paiements ont pour mode « mm:<id> » (ex. « mm:wave »).
#[derive(Debug, Deserialize)]
pub struct MobileOperator {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub require_ref: bool,
    #[serde(default = "enabled_default")]
    pub enabled: bool,
}

fn enabled_default() -> bool {
    true
}

/// Vérifie la liste des opérateurs avant enregistrement des paramètres.
pub fn validate_operators(json: &str) -> AppResult<()> {
    if json.trim().is_empty() {
        return Ok(());
    }
    let ops: Vec<MobileOperator> = match serde_json::from_str(json) {
        Ok(v) => v,
        Err(_) => return invalid("Liste des opérateurs de paiement mobile illisible."),
    };
    for (i, op) in ops.iter().enumerate() {
        let id_ok = (1..=20).contains(&op.id.len())
            && op.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-');
        if !id_ok {
            return invalid("Identifiant d'opérateur invalide (lettres minuscules, chiffres, - ou _).");
        }
        if op.name.trim().is_empty() {
            return invalid("Chaque opérateur de paiement mobile doit avoir un nom.");
        }
        if ops[..i].iter().any(|o| o.id == op.id) {
            return invalid("Deux opérateurs de paiement mobile ont le même identifiant.");
        }
    }
    Ok(())
}

fn mobile_operators(conn: &Connection) -> AppResult<Vec<MobileOperator>> {
    let raw = settings::get(conn, "mobile_operators")?;
    Ok(if raw.trim().is_empty() { Vec::new() } else { serde_json::from_str(&raw).unwrap_or_default() })
}

/// Contrôle le mode de paiement (fixe ou opérateur actif « mm:<id> ») et l'ID de transaction
/// lorsque l'opérateur l'exige.
pub fn check_payment(conn: &Connection, method: &str, reference: Option<&str>) -> AppResult<()> {
    if method == "credit_note" {
        if reference.is_none() {
            return invalid("Saisissez ou scannez le code de l'avoir.");
        }
        return Ok(());
    }
    if method == "orange_money" {
        if reference.is_none() && settings::get_bool(conn, "om_require_reference")? {
            return invalid("Saisissez ou scannez l'ID de transaction Orange Money.");
        }
        return Ok(());
    }
    if PAYMENT_METHODS.contains(&method) {
        return Ok(());
    }
    let op = match method.strip_prefix("mm:") {
        Some(id) => mobile_operators(conn)?.into_iter().find(|o| o.id == id && o.enabled),
        None => None,
    };
    match op {
        None => invalid("Mode de paiement invalide."),
        Some(op) if op.require_ref && reference.is_none() => {
            invalid(format!("Saisissez ou scannez l'ID de transaction {}.", op.name))
        }
        Some(_) => Ok(()),
    }
}

#[derive(Debug, Default, Deserialize)]
pub struct SaleItemInput {
    /// Produit vendu (ignoré pour un article libre).
    #[serde(default)]
    pub product_id: i64,
    pub quantity: f64,
    /// Remise sur la ligne (montant total, pas unitaire).
    pub discount: Option<i64>,
    /// Vente par conditionnement (carton, sac…) : `quantity` est alors un nombre de conditionnements.
    pub packaging_id: Option<i64>,
    /// Couleur ou taille vendue (stock et prix propres).
    #[serde(default)]
    pub variant_id: Option<i64>,
    /// Article libre (sans fiche produit) : prix unitaire tapé en caisse. Présent = article libre.
    #[serde(default)]
    pub free_price: Option<i64>,
    /// Article libre : nom tapé en caisse (vide : « Article divers »).
    #[serde(default)]
    pub free_name: Option<String>,
    /// Article libre : code-barres scanné, inconnu du catalogue (repris dans « À enregistrer »).
    #[serde(default)]
    pub free_code: Option<String>,
    /// Prix figé par une commande à l'avance (rempli par `orders::collect`, jamais reçu de l'écran).
    #[serde(skip)]
    pub order_price: Option<i64>,
}

/// Retrait d'une commande à l'avance (rempli par `orders::collect`, jamais reçu de l'écran) :
/// son acompte paie d'abord la vente, et la commande passe à « retirée » dans la même transaction.
#[derive(Debug, Clone)]
pub struct OrderLink {
    pub id: i64,
    pub number: String,
    pub deposit: i64,
}

/// Prix maximal d'un article libre (unités mineures de la devise) : protège des fautes de frappe énormes.
const FREE_PRICE_MAX: i64 = 1_000_000_000_000;

#[derive(Debug, Clone, Deserialize)]
pub struct PaymentInput {
    pub method: String,
    /// Espèces : montant remis par le client. Autres : montant encaissé.
    pub amount: i64,
    /// ID de transaction (Orange Money / Sarali, mobile money, ticket carte).
    pub reference: Option<String>,
    /// Numéro de téléphone du payeur.
    pub phone: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SaleInput {
    pub items: Vec<SaleItemInput>,
    pub customer_id: Option<i64>,
    /// Remise globale sur le ticket.
    pub discount: Option<i64>,
    pub payments: Vec<PaymentInput>,
    pub note: Option<String>,
    /// Numéro unique du ticket, choisi par la caisse : la même vente reçue deux fois (réseau coupé
    /// pendant l'encaissement, nouvel essai) n'est enregistrée qu'une fois.
    #[serde(default)]
    pub client_ref: Option<String>,
    /// Code PIN qui valide une remise au-delà du seuil (« PIN » ou « id:PIN »), vérifié par `rpc`.
    #[serde(default)]
    pub discount_pin: Option<String>,
    /// Code PIN qui valide les articles libres quand le réglage « free_item_level » l'exige, vérifié par `rpc`.
    #[serde(default)]
    pub free_pin: Option<String>,
    /// Retrait d'une commande à l'avance (jamais reçu de l'écran).
    #[serde(skip)]
    pub order: Option<OrderLink>,
}

#[derive(Debug, Serialize)]
pub struct SaleItem {
    pub id: i64,
    pub product_id: i64,
    pub product_name: String,
    pub unit: String,
    pub quantity: f64,
    pub unit_price: i64,
    pub discount: i64,
    pub tax_rate: f64,
    pub total: i64,
    /// Quantité en unités de base (différente de `quantity` pour une vente par conditionnement).
    pub base_quantity: f64,
    pub packaging_id: Option<i64>,
    /// Prix appliqué : « retail » (normal), « wholesale » (gros) ou « promo ».
    pub price_kind: String,
    /// Prix normal quand un prix de gros ou une promotion s'applique (économie sur le ticket).
    pub regular_price: Option<i64>,
    /// Quantité déjà retournée (unités de vente).
    pub returned_quantity: f64,
    /// Couleur ou taille vendue.
    pub variant_id: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct SalePayment {
    pub id: i64,
    pub method: String,
    pub amount: i64,
    pub tendered: i64,
    pub reference: Option<String>,
    pub phone: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Sale {
    pub id: i64,
    pub number: String,
    pub customer_id: Option<i64>,
    pub customer_name: Option<String>,
    /// Téléphone de la fiche du client (ticket par WhatsApp).
    pub customer_phone: Option<String>,
    pub user_id: i64,
    pub user_name: String,
    pub session_id: Option<i64>,
    pub subtotal: i64,
    pub discount: i64,
    pub tax_total: i64,
    pub total: i64,
    pub cost_total: i64,
    pub amount_paid: i64,
    pub change_due: i64,
    pub credit_amount: i64,
    pub payment_method: String,
    pub status: String,
    pub note: Option<String>,
    pub created_at: String,
    pub cancelled_at: Option<String>,
    pub cancel_reason: Option<String>,
    pub items_count: f64,
    /// Montant déjà rendu par des retours.
    pub returned_total: i64,
    /// Part payée avec les fonds du compte client (la part mise en dette est `credit_amount`).
    pub account_amount: i64,
    /// Programme client fidèle : bonus gagné sur cette vente.
    pub loyalty_earned: i64,
    /// Compte du client aujourd'hui (ticket) : solde (> 0 dette, < 0 fonds), bonus disponible, étoiles.
    pub customer_balance: Option<i64>,
    pub customer_bonus: Option<i64>,
    pub customer_stars: Option<i64>,
    pub items: Vec<SaleItem>,
    pub payments: Vec<SalePayment>,
}

const SALE_SELECT: &str = "SELECT s.id, s.number, s.customer_id, c.name, s.user_id, u.full_name, s.session_id,
        s.subtotal, s.discount, s.tax_total, s.total, s.cost_total, s.amount_paid, s.change_due,
        s.credit_amount, s.payment_method, s.status, s.note, s.created_at, s.cancelled_at, s.cancel_reason,
        (SELECT COALESCE(SUM(quantity), 0) FROM sale_items si WHERE si.sale_id = s.id),
        (SELECT COALESCE(SUM(total), 0) FROM returns rt WHERE rt.sale_id = s.id),
        s.account_amount, s.loyalty_earned, c.balance, c.loyalty_bonus, c.phone
    FROM sales s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN customers c ON c.id = s.customer_id";

fn sale_from_row(r: &Row) -> rusqlite::Result<Sale> {
    Ok(Sale {
        id: r.get(0)?,
        number: r.get(1)?,
        customer_id: r.get(2)?,
        customer_name: r.get(3)?,
        customer_phone: r.get(27)?,
        user_id: r.get(4)?,
        user_name: r.get(5)?,
        session_id: r.get(6)?,
        subtotal: r.get(7)?,
        discount: r.get(8)?,
        tax_total: r.get(9)?,
        total: r.get(10)?,
        cost_total: r.get(11)?,
        amount_paid: r.get(12)?,
        change_due: r.get(13)?,
        credit_amount: r.get(14)?,
        payment_method: r.get(15)?,
        status: r.get(16)?,
        note: r.get(17)?,
        created_at: r.get(18)?,
        cancelled_at: r.get(19)?,
        cancel_reason: r.get(20)?,
        items_count: r.get(21)?,
        returned_total: r.get(22)?,
        account_amount: r.get(23)?,
        loyalty_earned: r.get(24)?,
        customer_balance: r.get(25)?,
        customer_bonus: r.get(26)?,
        customer_stars: None,
        items: Vec::new(),
        payments: Vec::new(),
    })
}

pub fn get_sale(conn: &Connection, id: i64) -> AppResult<Sale> {
    let mut sale = conn.query_row(&format!("{SALE_SELECT} WHERE s.id = ?1"), [id], sale_from_row)?;
    let mut stmt = conn.prepare(
        "SELECT si.id, si.product_id, si.product_name, si.unit, si.quantity, si.unit_price, si.discount, si.tax_rate, si.total,
                COALESCE(si.base_quantity, si.quantity), si.packaging_id, si.price_kind, si.regular_price,
                (SELECT COALESCE(SUM(ri.quantity), 0) FROM return_items ri WHERE ri.sale_item_id = si.id), si.variant_id
         FROM sale_items si WHERE si.sale_id = ?1 ORDER BY si.id",
    )?;
    sale.items = stmt
        .query_map([id], |r| {
            Ok(SaleItem {
                id: r.get(0)?,
                product_id: r.get(1)?,
                product_name: r.get(2)?,
                unit: r.get(3)?,
                quantity: r.get(4)?,
                unit_price: r.get(5)?,
                discount: r.get(6)?,
                tax_rate: r.get(7)?,
                total: r.get(8)?,
                base_quantity: r.get(9)?,
                packaging_id: r.get(10)?,
                price_kind: r.get(11)?,
                regular_price: r.get(12)?,
                returned_quantity: r.get(13)?,
                variant_id: r.get(14)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut stmt = conn.prepare(
        "SELECT id, method, amount, tendered, reference, phone FROM sale_payments WHERE sale_id = ?1 ORDER BY id",
    )?;
    sale.payments = stmt
        .query_map([id], |r| {
            Ok(SalePayment {
                id: r.get(0)?,
                method: r.get(1)?,
                amount: r.get(2)?,
                tendered: r.get(3)?,
                reference: r.get(4)?,
                phone: r.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(customer_id) = sale.customer_id {
        let program = crate::services::loyalty::Program::load(conn)?;
        if program.enabled {
            sale.customer_stars = Some(crate::services::loyalty::stars(conn, &program, customer_id)?);
        }
    }
    Ok(sale)
}

/// Vérifie qu'un ID de transaction n'a pas déjà été utilisé (protection contre la fraude
/// consistant à présenter deux fois la même confirmation de paiement).
pub fn ensure_reference_unused(conn: &Connection, reference: &str) -> AppResult<()> {
    let used: Option<String> = conn
        .query_row(
            "SELECT s.number FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
             WHERE sp.reference = ?1 COLLATE NOCASE AND s.status = 'completed' LIMIT 1",
            [reference],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(number) = used {
        return invalid(format!("L'ID de transaction « {reference} » a déjà été utilisé (vente {number})."));
    }
    let used_payment: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM customer_payments WHERE reference = ?1 COLLATE NOCASE)",
        [reference],
        |r| r.get(0),
    )?;
    if used_payment {
        return invalid(format!("L'ID de transaction « {reference} » a déjà été utilisé pour un règlement client."));
    }
    Ok(())
}

/// Nettoie et contrôle un numéro de téléphone (chiffres, espaces, +).
pub fn clean_phone(p: &Option<String>) -> AppResult<Option<String>> {
    match db::clean(p) {
        None => Ok(None),
        Some(s) => {
            if !s.chars().all(|c| c.is_ascii_digit() || c == ' ' || c == '+' || c == '-' || c == '.') {
                return invalid("Numéro de téléphone invalide.");
            }
            Ok(Some(s))
        }
    }
}

// ───────────────────────────── Prix de gros et promotions ─────────────────────────────

/// Prix d'une ligne : normal, de gros (quantité atteinte ou client grossiste) ou promotion du jour,
/// le plus bas des trois. `unit_price` est le prix d'une unité de vente (le carton s'il est vendu au carton).
#[derive(Debug, Clone, Serialize)]
pub struct LinePrice {
    pub unit_price: i64,
    pub regular_price: i64,
    pub kind: &'static str,
    pub promotion_id: Option<i64>,
    pub promotion_name: Option<String>,
    #[serde(skip)]
    pub packaging_name: Option<String>,
    /// Unités de base dans une unité de vente (1, ou le contenu du carton).
    #[serde(skip)]
    pub pack_quantity: f64,
}

pub fn is_wholesale_customer(conn: &Connection, customer_id: Option<i64>) -> AppResult<bool> {
    let Some(id) = customer_id else {
        return Ok(false);
    };
    let flag: Option<i64> = conn.query_row("SELECT wholesale FROM customers WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    Ok(flag == Some(1))
}

/// Une couleur ou taille qui a son propre prix le remplace pour la vente à l'unité.
#[allow(clippy::too_many_arguments)]
pub fn price_line(
    conn: &Connection,
    product_id: i64,
    packaging_id: Option<i64>,
    variant_id: Option<i64>,
    qty: f64,
    wholesale_customer: bool,
    today: &str,
) -> AppResult<LinePrice> {
    let (mut price, w_price, w_min, category_id): (i64, i64, f64, Option<i64>) = conn.query_row(
        "SELECT sale_price, wholesale_price, wholesale_min_qty, category_id FROM products WHERE id = ?1",
        [product_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    if let Some(v) = variant_id {
        let own: Option<Option<i64>> = conn
            .query_row("SELECT price FROM product_variants WHERE id = ?1 AND product_id = ?2", params![v, product_id], |r| r.get(0))
            .optional()?;
        if let Some(p) = own.flatten().filter(|p| *p > 0) {
            price = p;
        }
    }
    let (regular, w_price, w_min, pack_name, pack_qty) = match packaging_id {
        Some(pack_id) => {
            let (name, quantity, sale_price, wp, wm): (String, f64, i64, i64, f64) = conn.query_row(
                "SELECT name, quantity, sale_price, wholesale_price, wholesale_min_qty FROM product_packagings
                 WHERE id = ?1 AND product_id = ?2",
                params![pack_id, product_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?;
            (sale_price, wp, wm, Some(name), quantity)
        }
        None => (price, w_price, w_min, None, 1.0),
    };
    let mut best = LinePrice {
        unit_price: regular,
        regular_price: regular,
        kind: "retail",
        promotion_id: None,
        promotion_name: None,
        packaging_name: pack_name,
        pack_quantity: pack_qty,
    };
    if w_price > 0 && w_price < best.unit_price && (wholesale_customer || (w_min > 0.0 && qty + 1e-9 >= w_min)) {
        best.unit_price = w_price;
        best.kind = "wholesale";
    }
    // Promotions du jour sur l'article, sa catégorie ou une catégorie parente.
    let mut stmt = conn.prepare(
        "WITH RECURSIVE chain(id) AS (
             SELECT ?2 WHERE ?2 IS NOT NULL
             UNION ALL
             SELECT c.parent_id FROM categories c JOIN chain ON c.id = chain.id WHERE c.parent_id IS NOT NULL
         )
         SELECT id, name, kind, value FROM promotions
         WHERE active = 1 AND starts_on <= ?3 AND ends_on >= ?3
           AND (product_id = ?1 OR category_id IN (SELECT id FROM chain))
         ORDER BY id",
    )?;
    let promos = stmt
        .query_map(params![product_id, category_id, today], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (id, name, kind, value) in promos {
        let promo = if kind == "percent" {
            (regular as f64 * (100 - value.clamp(0, 100)) as f64 / 100.0).round() as i64
        } else {
            (value as f64 * pack_qty).round() as i64
        };
        if promo < best.unit_price {
            best.unit_price = promo;
            best.kind = "promo";
            best.promotion_id = Some(id);
            best.promotion_name = Some(name);
        }
    }
    Ok(best)
}

#[derive(Debug, Deserialize)]
pub struct QuoteItem {
    pub product_id: i64,
    pub quantity: f64,
    pub packaging_id: Option<i64>,
    #[serde(default)]
    pub variant_id: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct QuoteLine {
    pub product_id: i64,
    pub packaging_id: Option<i64>,
    pub variant_id: Option<i64>,
    #[serde(flatten)]
    pub price: LinePrice,
}

/// Prix que la caisse affiche avant l'encaissement (mêmes règles que l'enregistrement de la vente).
pub fn quote(conn: &Connection, items: &[QuoteItem], customer_id: Option<i64>) -> AppResult<Vec<QuoteLine>> {
    let wholesale_customer = is_wholesale_customer(conn, customer_id)?;
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    items
        .iter()
        .map(|i| {
            Ok(QuoteLine {
                product_id: i.product_id,
                packaging_id: i.packaging_id,
                variant_id: i.variant_id,
                price: price_line(conn, i.product_id, i.packaging_id, i.variant_id, db::round_qty(i.quantity.max(0.0)), wholesale_customer, &today)?,
            })
        })
        .collect()
}

// ───────────────────────────── Avoirs ─────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct CreditNote {
    pub id: i64,
    pub number: String,
    pub code: String,
    pub customer_id: Option<i64>,
    pub customer_name: Option<String>,
    pub customer_phone: Option<String>,
    pub amount: i64,
    pub balance: i64,
    pub status: String,
    pub expires_on: String,
    pub created_at: String,
    pub return_number: Option<String>,
}

const CREDIT_NOTE_SELECT: &str = "SELECT cn.id, cn.number, cn.code, cn.customer_id, c.name, cn.amount, cn.balance, cn.status,
        cn.expires_on, cn.created_at, r.number, c.phone
    FROM credit_notes cn
    LEFT JOIN customers c ON c.id = cn.customer_id
    LEFT JOIN returns r ON r.id = cn.return_id";

fn credit_note_from_row(r: &Row) -> rusqlite::Result<CreditNote> {
    Ok(CreditNote {
        id: r.get(0)?,
        number: r.get(1)?,
        code: r.get(2)?,
        customer_id: r.get(3)?,
        customer_name: r.get(4)?,
        customer_phone: r.get(11)?,
        amount: r.get(5)?,
        balance: r.get(6)?,
        status: r.get(7)?,
        expires_on: r.get(8)?,
        created_at: r.get(9)?,
        return_number: r.get(10)?,
    })
}

/// Avoir retrouvé par son code complet (imprimé sur le bon), jamais par son seul numéro.
pub fn credit_note_by_code(conn: &Connection, code: &str) -> AppResult<CreditNote> {
    let code = code.trim().to_uppercase().replace(' ', "");
    let found = conn
        .query_row(&format!("{CREDIT_NOTE_SELECT} WHERE cn.code = ?1"), [&code], credit_note_from_row)
        .optional()?;
    match found {
        Some(n) => Ok(n),
        None => invalid("Avoir introuvable : vérifiez le code imprimé sur le bon."),
    }
}

pub fn get_credit_note(conn: &Connection, id: i64) -> AppResult<CreditNote> {
    Ok(conn.query_row(&format!("{CREDIT_NOTE_SELECT} WHERE cn.id = ?1"), [id], credit_note_from_row)?)
}

/// Un avoir paie au plus son reste, jusqu'à sa date de validité incluse.
pub fn usable_credit_note(note: &CreditNote, amount: i64) -> AppResult<()> {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    if note.status == "cancelled" {
        return invalid(format!("L'avoir {} a été annulé.", note.number));
    }
    if note.balance <= 0 || note.status == "used" {
        return invalid(format!("L'avoir {} a déjà été entièrement utilisé.", note.number));
    }
    if note.expires_on.as_str() < today.as_str() {
        return invalid(format!("L'avoir {} a expiré le {}.", note.number, note.expires_on));
    }
    if amount > note.balance {
        return invalid(format!("Il ne reste que {} sur l'avoir {}.", note.balance, note.number));
    }
    Ok(())
}

#[derive(Debug, Default, Deserialize)]
pub struct CreditNoteFilter {
    pub search: Option<String>,
    pub status: Option<String>,
    pub customer_id: Option<i64>,
}

pub fn list_credit_notes(conn: &Connection, f: &CreditNoteFilter) -> AppResult<Vec<CreditNote>> {
    let mut q = Query::new(CREDIT_NOTE_SELECT);
    if let Some(s) = db::clean(&f.search) {
        let like = format!("%{s}%");
        q.and("(cn.number LIKE ? OR cn.code LIKE ? OR c.name LIKE ?)", vec![db::text(&like), db::text(&like), db::text(&like)]);
    }
    if let Some(st) = db::clean(&f.status) {
        q.and("cn.status = ?", vec![db::text(st)]);
    }
    if let Some(c) = f.customer_id {
        q.and("cn.customer_id = ?", vec![db::int(c)]);
    }
    q.tail("ORDER BY cn.id DESC LIMIT ?", vec![db::int(1000)]);
    let mut stmt = conn.prepare(&q.sql)?;
    let rows = stmt.query_map(q.params(), credit_note_from_row)?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

struct Line {
    product_id: i64,
    name: String,
    unit: String,
    quantity: f64,
    unit_price: i64,
    unit_cost: i64,
    discount: i64,
    tax_rate: f64,
    total: i64,
    tax: i64,
    cost: i64,
    track_stock: bool,
    base_quantity: f64,
    packaging_id: Option<i64>,
    price_kind: &'static str,
    regular_price: Option<i64>,
    promotion_id: Option<i64>,
    variant_id: Option<i64>,
    /// Article libre : code-barres scanné (inconnu du catalogue).
    free_code: Option<String>,
}

/// Enregistre une vente : contrôle des stocks, calcul des totaux, paiements (éventuellement multiples),
/// crédit client, mouvements de stock et points de fidélité — dans une seule transaction.
#[cfg(test)]
pub fn create_sale(conn: &mut Connection, user: &SessionUser, input: SaleInput) -> AppResult<Sale> {
    create_sale_with(conn, user, input, None)
}

/// Qui peut valider un article libre (message d'erreur).
fn free_validator(level: u8) -> &'static str {
    match level {
        3 => "l'administrateur",
        _ => "un gestionnaire ou l'administrateur",
    }
}

/// Taux de remise lisible : « 12,5 », « 20 ».
fn percent_text(part: i64, whole: i64) -> String {
    let p = if whole > 0 { part as f64 * 100.0 / whole as f64 } else { 0.0 };
    format!("{p:.1}").replace('.', ",").trim_end_matches(",0").to_string()
}

/// Qui peut valider une remise au-delà du seuil (message d'erreur).
fn discount_validator(level: u8) -> &'static str {
    match level {
        3 => "l'administrateur",
        2 => "un gestionnaire ou l'administrateur",
        _ => "un responsable",
    }
}

/// Vente, avec le responsable qui a validé la remise par son code PIN (vérifié par `rpc`), s'il y en a un.
/// Les remises (lignes et ticket) au-delà du seuil « discount_free_percent » sont refusées sans validation,
/// quel que soit l'écran qui envoie la vente.
#[cfg(test)]
pub fn create_sale_with(conn: &mut Connection, user: &SessionUser, input: SaleInput, approver: Option<&SessionUser>) -> AppResult<Sale> {
    create_sale_approved(conn, user, input, approver, None)
}

/// Vente, avec en plus le responsable qui a validé les articles libres par son code PIN (vérifié par `rpc`),
/// quand le réglage « free_item_level » l'exige.
pub fn create_sale_approved(
    conn: &mut Connection,
    user: &SessionUser,
    input: SaleInput,
    approver: Option<&SessionUser>,
    free_approver: Option<&SessionUser>,
) -> AppResult<Sale> {
    if input.items.is_empty() {
        return invalid("Le panier est vide.");
    }
    // Même ticket déjà enregistré (nouvel essai après une coupure) : on renvoie la vente faite.
    let client_ref = db::clean(&input.client_ref);
    if let Some(r) = &client_ref {
        if r.len() > 80 {
            return invalid("Numéro de ticket invalide.");
        }
        let existing: Option<(i64, i64)> = conn
            .query_row("SELECT id, user_id FROM sales WHERE client_ref = ?1", [r], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        if let Some((id, owner)) = existing {
            if owner != user.id {
                return invalid("Ce numéro de ticket appartient à une autre vente.");
            }
            return get_sale(conn, id);
        }
    }
    let free_percent = settings::get_i64(conn, "discount_free_percent")?.clamp(0, 100);
    let discount_level = crate::state::role_level(&settings::get(conn, "pin_discount_level")?);
    let allow_negative = settings::get_bool(conn, "allow_negative_stock")?;
    let require_session = settings::get_bool(conn, "require_cash_session")?;
    let loyalty_step = settings::get_i64(conn, "loyalty_step")?;
    let program = crate::services::loyalty::Program::load(conn)?;
    let free_level = settings::get(conn, "free_item_level")?;
    let default_tax = settings::get(conn, "default_tax_rate")?.trim().replace(',', ".").parse::<f64>().unwrap_or(0.0).clamp(0.0, 100.0);

    cash::ensure_cashier(user)?;
    let tx = conn.transaction()?;
    let session_id = cash::open_session_id(&tx, user.id)?;
    if require_session && session_id.is_none() {
        return invalid("Aucune session de caisse ouverte. Ouvrez la caisse avant d'encaisser.");
    }

    // 1. Lignes : prix toujours relus en base (le frontend ne fixe pas les prix).
    let wholesale_customer = is_wholesale_customer(&tx, input.customer_id)?;
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut lines: Vec<Line> = Vec::with_capacity(input.items.len());
    let mut free_product: Option<i64> = None;
    for item in &input.items {
        let qty = db::round_qty(item.quantity);
        if qty <= 0.0 || !qty.is_finite() {
            return invalid("Les quantités doivent être supérieures à zéro.");
        }
        // Article libre : vendu sans fiche produit, au prix tapé en caisse, sans mouvement de stock.
        // Son prix d'achat est inconnu : sa marge n'est pas comptée (coût = montant vendu hors TVA).
        if let Some(price) = item.free_price {
            if !(1..=FREE_PRICE_MAX).contains(&price) {
                return invalid("Le prix de l'article libre doit être supérieur à zéro.");
            }
            let name = db::clean(&item.free_name).unwrap_or_else(|| "Article divers".to_string());
            if name.chars().count() > 80 {
                return invalid("Nom de l'article libre trop long (80 caractères maximum).");
            }
            let code = db::clean(&item.free_code);
            if code.as_ref().is_some_and(|c| c.chars().count() > 200) {
                return invalid("Code-barres trop long (200 caractères maximum).");
            }
            let product_id = match free_product {
                Some(id) => id,
                None => {
                    let id = catalog::free_product_id(&tx)?;
                    free_product = Some(id);
                    id
                }
            };
            let gross = (qty * price as f64).round() as i64;
            let discount = item.discount.unwrap_or(0).clamp(0, gross);
            let total = gross - discount;
            let tax = if default_tax > 0.0 { (total as f64 * default_tax / (100.0 + default_tax)).round() as i64 } else { 0 };
            lines.push(Line {
                product_id,
                name,
                unit: "pce".to_string(),
                quantity: qty,
                unit_price: price,
                unit_cost: ((price as f64 * 100.0 / (100.0 + default_tax)).round() as i64).max(1),
                discount,
                tax_rate: default_tax,
                total,
                tax,
                cost: total - tax,
                track_stock: false,
                base_quantity: qty,
                packaging_id: None,
                // Ligne d'une commande : prix et article libre déjà validés à la prise de commande.
                price_kind: if item.order_price.is_some() { "order" } else { "free" },
                regular_price: None,
                promotion_id: None,
                variant_id: None,
                free_code: code,
            });
            continue;
        }
        let (name, unit, cost, tax_rate, stock_qty, track, active): (String, String, i64, f64, f64, bool, bool) = tx.query_row(
            "SELECT name, unit, purchase_price, tax_rate, stock, track_stock, active FROM products WHERE id = ?1",
            [item.product_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )?;
        // Ligne d'une commande à l'avance : prix figé à la commande, même si le produit a été archivé depuis.
        let ordered = item.order_price.is_some();
        if !active && !ordered {
            return invalid(format!("Le produit « {name} » est archivé."));
        }
        // Prix normal, de gros ou promotion du jour (le plus bas), relu en base.
        // Conditionnement : prix du carton / sac, stock décompté en unités de base.
        let variant = variants::check_line(&tx, item.product_id, item.variant_id, !ordered)?;
        let mut priced = price_line(&tx, item.product_id, item.packaging_id, item.variant_id, qty, wholesale_customer, &today)?;
        if let Some(p) = item.order_price {
            priced.unit_price = p;
            priced.kind = "order";
            priced.promotion_id = None;
        }
        // « Robe wax (Rouge, M) — Lot de 3 »
        let full = match &variant {
            Some(v) => format!("{name} ({})", v.label),
            None => name.clone(),
        };
        let (line_name, line_unit) = match &priced.packaging_name {
            Some(pname) => (format!("{full} — {pname}"), pname.clone()),
            None => (full.clone(), unit.clone()),
        };
        let unit_price = priced.unit_price;
        let base_qty = db::round_qty(qty * priced.pack_quantity);
        let already: f64 = lines.iter().filter(|l| l.product_id == item.product_id).map(|l| l.base_quantity).sum();
        if track && !allow_negative && already + base_qty > stock_qty + 1e-9 {
            return invalid(format!("Stock insuffisant pour « {name} » (disponible : {stock_qty} {unit})."));
        }
        if let (Some(v), true) = (&variant, track && !allow_negative) {
            let already_v: f64 = lines.iter().filter(|l| l.variant_id == Some(v.id)).map(|l| l.base_quantity).sum();
            if already_v + base_qty > v.stock + 1e-9 {
                return invalid(format!("Stock insuffisant pour « {full} » (disponible : {} {unit}).", v.stock));
            }
        }
        let price = unit_price;
        let gross = (qty * price as f64).round() as i64;
        let discount = item.discount.unwrap_or(0).clamp(0, gross);
        let total = gross - discount;
        let tax = if tax_rate > 0.0 { (total as f64 * tax_rate / (100.0 + tax_rate)).round() as i64 } else { 0 };
        lines.push(Line {
            product_id: item.product_id,
            name: line_name,
            unit: line_unit,
            quantity: qty,
            unit_price: price,
            unit_cost: cost,
            discount,
            tax_rate,
            total,
            tax,
            cost: (base_qty * cost as f64).round() as i64,
            track_stock: track,
            base_quantity: base_qty,
            packaging_id: item.packaging_id,
            price_kind: priced.kind,
            regular_price: (priced.kind != "retail" && priced.kind != "order").then_some(priced.regular_price),
            promotion_id: priced.promotion_id,
            variant_id: item.variant_id,
            free_code: None,
        });
    }

    // Articles libres : permis à tout le monde, à un responsable (ou avec son code PIN), ou désactivés.
    if lines.iter().any(|l| l.price_kind == "free") {
        if free_level.trim() == "off" {
            return invalid("La vente d'articles libres est désactivée (Paramètres → Sécurité).");
        }
        let needed = crate::state::role_level(free_level.trim());
        let allowed = |u: &SessionUser| crate::state::role_level(&u.role) >= needed;
        if !allowed(user) && !free_approver.is_some_and(allowed) {
            return invalid(format!("Article libre : il doit être validé par {} (code PIN).", free_validator(needed)));
        }
    }

    // 2. Totaux
    let subtotal: i64 = lines.iter().map(|l| l.total).sum();
    let discount = input.discount.unwrap_or(0).clamp(0, subtotal);
    let total = subtotal - discount;
    let line_tax: i64 = lines.iter().map(|l| l.tax).sum();
    let tax_total = if subtotal > 0 { (line_tax as f64 * total as f64 / subtotal as f64).round() as i64 } else { 0 };
    let cost_total: i64 = lines.iter().map(|l| l.cost).sum();

    // Remises (lignes + ticket) au-delà du seuil : validation par un responsable, contrôlée ici.
    let gross_total: i64 = lines.iter().map(|l| l.total + l.discount).sum();
    let all_discount: i64 = lines.iter().map(|l| l.discount).sum::<i64>() + discount;
    let mut discount_approved_by: Option<i64> = None;
    let mut discount_note = String::new();
    // Retrait d'une commande : ses remises ont été validées à la prise de commande.
    if input.order.is_none() && all_discount > 0 && all_discount * 100 > free_percent * gross_total {
        let level_ok = |u: &SessionUser| crate::state::role_level(&u.role) >= discount_level;
        let approved = if level_ok(user) { Some(user) } else { approver.filter(|a| level_ok(a)) };
        let Some(a) = approved else {
            return invalid(format!(
                "Remise de {} % : au-delà de {free_percent} %, elle doit être validée par {} (code PIN).",
                percent_text(all_discount, gross_total),
                discount_validator(discount_level)
            ));
        };
        discount_approved_by = Some(a.id);
        if a.id != user.id {
            discount_note = format!(" — validée par {}", a.full_name);
        }
    }

    // 3. Paiements
    let mut payments: Vec<PaymentInput> = Vec::new();
    // Compte client (fonds, puis dette) et bonus fidélité : réservés au client choisi, contrôlés plus bas.
    let mut account_explicit: i64 = 0;
    let mut loyalty_amount: i64 = 0;
    for p in input.payments.iter().filter(|p| p.amount > 0) {
        match p.method.as_str() {
            "account" => {
                account_explicit += p.amount;
                continue;
            }
            "loyalty" => {
                loyalty_amount += p.amount;
                continue;
            }
            _ => {}
        }
        let reference = db::clean(&p.reference);
        let phone = clean_phone(&p.phone)?;
        check_payment(&tx, &p.method, reference.as_deref())?;
        if p.method == "credit_note" {
            let note = credit_note_by_code(&tx, reference.as_deref().unwrap_or_default())?;
            let used: i64 = payments
                .iter()
                .filter(|x| x.method == "credit_note" && x.reference.as_deref() == Some(note.code.as_str()))
                .map(|x| x.amount)
                .sum();
            usable_credit_note(&note, used + p.amount)?;
            payments.push(PaymentInput { method: p.method.clone(), amount: p.amount, reference: Some(note.code), phone: None });
            continue;
        }
        if let Some(r) = &reference {
            if payments.iter().any(|x| x.reference.as_deref() == Some(r.as_str())) {
                return invalid("Le même ID de transaction est saisi deux fois.");
            }
            ensure_reference_unused(&tx, r)?;
        }
        payments.push(PaymentInput { method: p.method.clone(), amount: p.amount, reference, phone });
    }
    if (account_explicit > 0 || loyalty_amount > 0) && input.customer_id.is_none() {
        return invalid("Choisissez le client pour payer avec son compte ou son bonus fidélité.");
    }
    // Retrait d'une commande : son acompte (déjà encaissé, réservé à la commande) paie d'abord.
    // S'il dépasse le montant de la vente, le surplus devient des fonds sur le compte du client.
    let deposit_paid = input.order.as_ref().map_or(0, |o| o.deposit.clamp(0, total));
    let deposit_extra = input.order.as_ref().map_or(0, |o| (o.deposit - deposit_paid).max(0));
    let non_cash: i64 =
        payments.iter().filter(|p| p.method != "cash").map(|p| p.amount).sum::<i64>() + account_explicit + loyalty_amount + deposit_paid;
    if non_cash > total {
        return invalid("Les paiements électroniques dépassent le montant à payer (la monnaie ne se rend qu'en espèces).");
    }
    let cash_tendered: i64 = payments.iter().filter(|p| p.method == "cash").map(|p| p.amount).sum();
    let cash_applied = cash_tendered.min(total - non_cash);
    let change_due = cash_tendered - cash_applied;
    let paid = non_cash + cash_applied;
    // Le reste non payé va sur le compte du client, comme un paiement « Compte client » :
    // d'abord ses fonds, puis une dette dans la limite de son plafond de crédit.
    let account_total = account_explicit + (total - paid);
    let mut funds_used: i64 = 0;
    let mut credit_amount: i64 = 0;

    if account_total > 0 {
        let Some(customer_id) = input.customer_id else {
            return invalid("Montant payé insuffisant. Sélectionnez un client pour enregistrer le reste à crédit.");
        };
        let (cname, limit, balance): (String, i64, i64) = tx.query_row(
            "SELECT name, credit_limit, balance FROM customers WHERE id = ?1 AND active = 1",
            [customer_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let funds = (-balance).max(0);
        funds_used = account_total.min(funds);
        credit_amount = account_total - funds_used;
        if credit_amount > 0 {
            if limit <= 0 {
                return invalid(if funds > 0 {
                    format!("Fonds insuffisants sur le compte de « {cname} » (disponible : {funds}) ; ce client n'est pas autorisé à acheter à crédit.")
                } else {
                    format!("Le client « {cname} » n'est pas autorisé à acheter à crédit.")
                });
            }
            if balance + account_total > limit {
                return invalid(format!(
                    "Plafond de crédit dépassé pour « {cname} » (dette actuelle : {}, plafond : {limit}).",
                    balance.max(0)
                ));
            }
        }
    }

    // Bonus fidélité : programme en marche, bonus suffisant (après expiration éventuelle).
    let mut stars: i64 = 0;
    if let Some(customer_id) = input.customer_id {
        if program.active() {
            crate::services::loyalty::expire_customer(&tx, &program, customer_id)?;
            stars = crate::services::loyalty::stars(&tx, &program, customer_id)?;
        }
        if loyalty_amount > 0 {
            if !program.active() {
                return invalid("Le programme client fidèle n'est pas activé : le bonus ne peut pas servir à payer.");
            }
            let bonus: i64 = tx.query_row("SELECT loyalty_bonus FROM customers WHERE id = ?1", [customer_id], |r| r.get(0))?;
            if loyalty_amount > bonus {
                return invalid(format!("Bonus fidélité insuffisant : {bonus} disponible."));
            }
        }
    }

    // Mode de paiement résumé : le seul moyen utilisé, « mixed » s'il y en a plusieurs, « credit » si rien n'est payé.
    let mut methods: Vec<&str> = Vec::new();
    for p in &payments {
        let applied = if p.method == "cash" { cash_applied } else { p.amount };
        if applied > 0 && !methods.contains(&p.method.as_str()) {
            methods.push(p.method.as_str());
        }
    }
    for (method, amount) in [("account", funds_used), ("loyalty", loyalty_amount), ("deposit", deposit_paid)] {
        if amount > 0 {
            methods.push(method);
        }
    }
    let payment_method = match methods.len() {
        0 => "credit".to_string(),
        1 => methods[0].to_string(),
        _ => "mixed".to_string(),
    };

    // 4. Écritures
    let number = db::next_number(&tx, "sales", "V")?;
    let now = db::now();
    tx.execute(
        "INSERT INTO sales (number, customer_id, user_id, session_id, subtotal, discount, tax_total, total, cost_total,
            amount_paid, change_due, credit_amount, payment_method, status, note, created_at, discount_approved_by, client_ref,
            account_amount)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'completed', ?14, ?15, ?16, ?17, ?18)",
        params![
            number,
            input.customer_id,
            user.id,
            session_id,
            subtotal,
            discount,
            tax_total,
            total,
            cost_total,
            non_cash - account_explicit + funds_used + cash_tendered,
            change_due,
            credit_amount,
            payment_method,
            db::clean(&input.note),
            now,
            discount_approved_by,
            client_ref,
            funds_used
        ],
    )?;
    let sale_id = tx.last_insert_rowid();
    for l in lines.iter().filter(|l| l.price_kind == "free") {
        let code = l.free_code.as_deref().map(|c| format!(", code {c}")).unwrap_or_default();
        let by = match free_approver {
            Some(a) if a.id != user.id => format!(" — validé par {}", a.full_name),
            _ => String::new(),
        };
        audit::log(&tx, user, "Article libre", "sale", Some(sale_id), format!("{number} : « {} » × {} à {}{code}{by}", l.name, l.quantity, l.unit_price))?;
    }
    if all_discount > 0 {
        audit::log(
            &tx,
            user,
            "Remise",
            "sale",
            Some(sale_id),
            format!("{number} : remise de {all_discount} ({} %){discount_note}", percent_text(all_discount, gross_total)),
        )?;
    }

    // Les espèces sont regroupées en une seule ligne (montant imputé + montant remis).
    if cash_tendered > 0 {
        tx.execute(
            "INSERT INTO sale_payments (sale_id, method, amount, tendered, created_at) VALUES (?1, 'cash', ?2, ?3, ?4)",
            params![sale_id, cash_applied, cash_tendered, now],
        )?;
    }
    for (method, amount) in [("account", funds_used), ("loyalty", loyalty_amount)] {
        if amount > 0 {
            tx.execute(
                "INSERT INTO sale_payments (sale_id, method, amount, tendered, created_at) VALUES (?1, ?2, ?3, ?3, ?4)",
                params![sale_id, method, amount, now],
            )?;
        }
    }
    if let Some(o) = &input.order {
        if deposit_paid > 0 {
            tx.execute(
                "INSERT INTO sale_payments (sale_id, method, amount, tendered, reference, created_at) VALUES (?1, 'deposit', ?2, ?2, ?3, ?4)",
                params![sale_id, deposit_paid, o.number, now],
            )?;
        }
        let done = tx.execute(
            "UPDATE orders SET status = 'collected', sale_id = ?1, collected_at = ?2, updated_at = ?2,
                    deposit_outcome = CASE WHEN ?3 > 0 THEN 'funds' ELSE deposit_outcome END,
                    deposit_outcome_amount = deposit_outcome_amount + ?3
             WHERE id = ?4 AND status IN ('todo', 'ready')",
            params![sale_id, now, deposit_extra, o.id],
        )?;
        if done != 1 {
            return invalid("Cette commande est déjà retirée ou annulée.");
        }
        if deposit_extra > 0 {
            if let Some(customer_id) = input.customer_id {
                tx.execute("UPDATE customers SET balance = balance - ?1 WHERE id = ?2", params![deposit_extra, customer_id])?;
            }
        }
        audit::log(&tx, user, "Retrait de commande", "order", Some(o.id), format!("{} : vente {number}", o.number))?;
    }
    for p in payments.iter().filter(|p| p.method != "cash") {
        tx.execute(
            "INSERT INTO sale_payments (sale_id, method, amount, tendered, reference, phone, created_at)
             VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6)",
            params![sale_id, p.method, p.amount, p.reference, p.phone, now],
        )?;
        if p.method == "credit_note" {
            tx.execute(
                "UPDATE credit_notes SET balance = balance - ?1,
                        status = CASE WHEN balance - ?1 <= 0 THEN 'used' ELSE status END
                 WHERE code = ?2",
                params![p.amount, p.reference],
            )?;
        }
    }

    for l in &lines {
        tx.execute(
            "INSERT INTO sale_items (sale_id, product_id, product_name, unit, quantity, unit_price, unit_cost, discount, tax_rate, total,
                                     base_quantity, packaging_id, price_kind, regular_price, promotion_id, variant_id, free_code)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![sale_id, l.product_id, l.name, l.unit, l.quantity, l.unit_price, l.unit_cost, l.discount, l.tax_rate, l.total,
                    l.base_quantity, l.packaging_id, l.price_kind, l.regular_price, l.promotion_id, l.variant_id, l.free_code],
        )?;
        if l.track_stock {
            stock::apply_change_v(&tx, l.product_id, l.variant_id, -l.base_quantity, "sale", Some(l.unit_cost), Some(&number), None, user.id)?;
        }
    }

    if let Some(customer_id) = input.customer_id {
        // Anciens points : seulement si le programme client fidèle n'est pas activé.
        let points = if loyalty_step > 0 && !program.enabled { total / loyalty_step } else { 0 };
        tx.execute(
            "UPDATE customers SET balance = balance + ?1, loyalty_points = loyalty_points + ?2 WHERE id = ?3",
            params![funds_used + credit_amount, points, customer_id],
        )?;
        if loyalty_amount > 0 {
            crate::services::loyalty::add_move(&tx, customer_id, "spend", -loyalty_amount, Some(sale_id), None, None, Some(user.id))?;
        }
        if program.active() {
            // Bonus sur la part réellement payée : ni le bonus dépensé, ni la part mise en dette.
            let earned = program.bonus_for(stars, total - loyalty_amount - credit_amount);
            let earned = crate::services::loyalty::add_move(&tx, customer_id, "earn", earned, Some(sale_id), None, None, Some(user.id))?;
            tx.execute("UPDATE sales SET loyalty_earned = ?1 WHERE id = ?2", params![earned, sale_id])?;
        }
    }

    tx.commit()?;
    get_sale(conn, sale_id)
}

/// Annule une vente : remise en stock, annulation de la dette et des points de fidélité.
pub fn cancel_sale(conn: &mut Connection, user: &SessionUser, id: i64, reason: &str) -> AppResult<Sale> {
    if reason.trim().is_empty() {
        return invalid("Le motif d'annulation est obligatoire.");
    }
    let loyalty_step = settings::get_i64(conn, "loyalty_step")?;
    let sale = get_sale(conn, id)?;
    if sale.status != "completed" {
        return invalid("Cette vente est déjà annulée.");
    }
    if sale.returned_total > 0 || sale.items.iter().any(|i| i.returned_quantity > 0.0) {
        return invalid("Des articles de cette vente ont déjà été retournés : elle ne peut plus être annulée.");
    }
    // Commande liée : retirée (elle redevient « prête », son acompte lui revient) ou annulée avec
    // l'acompte conservé (cette vente garde l'acompte : elle ne s'annule pas).
    let order: Option<(i64, String, String, Option<String>, i64)> = conn
        .query_row(
            "SELECT id, number, status, deposit_outcome, deposit_outcome_amount FROM orders WHERE sale_id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    if order.as_ref().is_some_and(|o| o.2 == "cancelled") {
        return invalid("Cette vente garde l'acompte d'une commande annulée : elle ne peut pas être annulée.");
    }
    let tx = conn.transaction()?;
    if let Some((order_id, order_number, _, outcome, extra)) = &order {
        tx.execute(
            "UPDATE orders SET status = 'ready', sale_id = NULL, collected_at = NULL, updated_at = ?1,
                    deposit_outcome = NULL, deposit_outcome_amount = 0
             WHERE id = ?2",
            params![db::now(), order_id],
        )?;
        // Surplus d'acompte mis en fonds au retrait : il revient à la commande.
        if outcome.as_deref() == Some("funds") && *extra > 0 {
            if let Some(customer_id) = sale.customer_id {
                tx.execute("UPDATE customers SET balance = balance + ?1 WHERE id = ?2", params![extra, customer_id])?;
            }
        }
        audit::log(&tx, user, "Commande à retirer de nouveau", "order", Some(*order_id), format!("{order_number} : vente {} annulée", sale.number))?;
    }
    for p in sale.payments.iter().filter(|p| p.method == "credit_note") {
        tx.execute(
            "UPDATE credit_notes SET balance = balance + ?1, status = CASE WHEN status = 'used' THEN 'active' ELSE status END WHERE code = ?2",
            params![p.amount, p.reference],
        )?;
    }
    for item in &sale.items {
        let track: bool = tx.query_row("SELECT track_stock FROM products WHERE id = ?1", [item.product_id], |r| r.get(0))?;
        if track {
            // Couleur ou taille retirée depuis la vente : le stock revient au produit seulement.
            let variant = item.variant_id.filter(|v| variants::of(&tx, item.product_id, *v).is_ok());
            stock::apply_change_v(&tx, item.product_id, variant, item.base_quantity, "sale_cancel", None, Some(&sale.number), Some(reason.trim()), user.id)?;
        }
    }
    if let Some(customer_id) = sale.customer_id {
        let points = if loyalty_step > 0 { sale.total / loyalty_step } else { 0 };
        tx.execute(
            "UPDATE customers SET balance = balance - ?1, loyalty_points = MAX(0, loyalty_points - ?2) WHERE id = ?3",
            params![sale.credit_amount + sale.account_amount, points, customer_id],
        )?;
        let spent: i64 = sale.payments.iter().filter(|p| p.method == "loyalty").map(|p| p.amount).sum();
        let note = format!("Vente {} annulée", sale.number);
        crate::services::loyalty::add_move(&tx, customer_id, "cancel", spent, Some(sale.id), None, Some(&note), Some(user.id))?;
        crate::services::loyalty::add_move(&tx, customer_id, "cancel", -sale.loyalty_earned, Some(sale.id), None, Some(&note), Some(user.id))?;
    }
    tx.execute(
        "UPDATE sales SET status = 'cancelled', cancelled_at = ?1, cancelled_by = ?2, cancel_reason = ?3 WHERE id = ?4",
        params![db::now(), user.id, reason.trim(), id],
    )?;
    audit::log(&tx, user, "Annulation de vente", "sale", Some(id), format!("{} — {}", sale.number, reason.trim()))?;
    tx.commit()?;
    get_sale(conn, id)
}

#[derive(Debug, Default, Deserialize)]
pub struct SaleFilter {
    pub from: Option<String>,
    pub to: Option<String>,
    pub search: Option<String>,
    pub status: Option<String>,
    pub payment_method: Option<String>,
    pub user_id: Option<i64>,
    pub customer_id: Option<i64>,
    pub session_id: Option<i64>,
    pub limit: Option<i64>,
}

pub fn list_sales(conn: &Connection, f: &SaleFilter) -> AppResult<Vec<Sale>> {
    let mut q = Query::new(SALE_SELECT);
    if let Some(from) = db::clean(&f.from) {
        q.and("s.created_at >= ?", vec![db::text(from)]);
    }
    if let Some(to) = db::clean(&f.to) {
        q.and("s.created_at < date(?, '+1 day')", vec![db::text(to)]);
    }
    if let Some(s) = db::clean(&f.search) {
        let like = format!("%{s}%");
        q.and(
            "(s.number LIKE ? OR c.name LIKE ? OR EXISTS (SELECT 1 FROM sale_payments sp WHERE sp.sale_id = s.id AND (sp.reference LIKE ? OR sp.phone LIKE ?)))",
            vec![db::text(&like), db::text(&like), db::text(&like), db::text(&like)],
        );
    }
    if let Some(st) = db::clean(&f.status) {
        q.and("s.status = ?", vec![db::text(st)]);
    }
    if let Some(m) = db::clean(&f.payment_method) {
        if m == "credit" {
            q.and("s.credit_amount > 0", vec![]);
        } else {
            q.and(
                "(s.payment_method = ? OR EXISTS (SELECT 1 FROM sale_payments sp WHERE sp.sale_id = s.id AND sp.method = ? AND sp.amount > 0))",
                vec![db::text(&m), db::text(&m)],
            );
        }
    }
    if let Some(u) = f.user_id {
        q.and("s.user_id = ?", vec![db::int(u)]);
    }
    if let Some(c) = f.customer_id {
        q.and("s.customer_id = ?", vec![db::int(c)]);
    }
    if let Some(sid) = f.session_id {
        q.and("s.session_id = ?", vec![db::int(sid)]);
    }
    q.tail("ORDER BY s.id DESC LIMIT ?", vec![db::int(f.limit.unwrap_or(500).clamp(1, 10000))]);
    let mut stmt = conn.prepare(&q.sql)?;
    let rows = stmt.query_map(q.params(), sale_from_row)?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

// ───────────────────────────── Paiements électroniques (rapprochement) ─────────────────────────────

#[derive(Debug, Serialize)]
pub struct ElectronicPayment {
    pub date: String,
    pub source: String, // "sale" | "customer_payment"
    pub sale_id: Option<i64>,
    pub document: String,
    pub method: String,
    pub amount: i64,
    pub reference: Option<String>,
    pub phone: Option<String>,
    pub customer_name: Option<String>,
    pub user_name: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct ElectronicFilter {
    pub from: Option<String>,
    pub to: Option<String>,
    pub method: Option<String>,
    pub search: Option<String>,
}

/// Liste des encaissements Orange Money / mobile money / carte pour le rapprochement
/// avec le relevé de l'opérateur.
pub fn list_electronic(conn: &Connection, f: &ElectronicFilter) -> AppResult<Vec<ElectronicPayment>> {
    let from = db::clean(&f.from).unwrap_or_else(|| "0000-01-01".into());
    let to = db::clean(&f.to).unwrap_or_else(|| "9000-12-31".into());
    let method = db::clean(&f.method);
    let search = db::clean(&f.search).map(|s| format!("%{s}%"));
    let mut stmt = conn.prepare(
        "SELECT * FROM (
            SELECT sp.created_at AS d, 'sale' AS src, s.id, s.number, sp.method, sp.amount, sp.reference, sp.phone, c.name, u.full_name
              FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
              JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
             WHERE s.status = 'completed' AND sp.method NOT IN ('cash', 'credit_note', 'account', 'loyalty', 'deposit')
            UNION ALL
            SELECT cp.created_at, 'customer_payment', NULL,
                   CASE WHEN cp.kind IN ('deposit', 'deposit_refund') THEN 'Acompte de commande' ELSE 'Règlement client' END,
                   cp.method, cp.amount, cp.reference, cp.phone, c.name, u.full_name
              FROM customer_payments cp JOIN customers c ON c.id = cp.customer_id LEFT JOIN users u ON u.id = cp.user_id
             WHERE cp.method <> 'cash'
         )
         WHERE d >= ?1 AND d < date(?2, '+1 day')
           AND (?3 IS NULL OR method = ?3)
           AND (?4 IS NULL OR reference LIKE ?4 OR phone LIKE ?4 OR number LIKE ?4)
         ORDER BY d DESC LIMIT 5000",
    )?;
    let rows = stmt.query_map(params![from, to, method, search], |r| {
        Ok(ElectronicPayment {
            date: r.get(0)?,
            source: r.get(1)?,
            sale_id: r.get(2)?,
            document: r.get(3)?,
            method: r.get(4)?,
            amount: r.get(5)?,
            reference: r.get(6)?,
            phone: r.get(7)?,
            customer_name: r.get(8)?,
            user_name: r.get(9)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}
