//! Assistant IA (0.41) : Claude, ChatGPT… lisent la boutique pour la propriétaire, par la passerelle
//! d'Eden Dev (https://mcp.gestimarket.shop/mcp). Lecture seule, désactivé par défaut
//! (Paramètres → Réseau & mobile → Connexion à Claude et ChatGPT, formules PRO et BUSINESS).
//!
//! Chaque question arrive par l'adresse Internet de la boutique, sur `/assistant/{outil}`, avec le jeton
//! que le compte GestiMarket a donné à l'assistant après l'accord de la propriétaire. Ce poste serveur
//! vérifie lui-même, sans croire la passerelle :
//!  - la signature ES256 du jeton (clé publique du compte GestiMarket, gardée en mémoire), son émetteur,
//!    et qu'il vient d'une autorisation donnée à un assistant (`client_id`) ;
//!  - que ce compte est celui de cette boutique (demandé au compte GestiMarket avec le même jeton,
//!    retenu 10 minutes) ;
//!  - que l'assistant est activé et que la catégorie demandée est cochée.
//!
//! Seules les lectures de ce fichier existent : aucune vente, modification ou suppression n'est possible.
//! Les réponses sont courtes : ni téléphone ni adresse des clients. Chaque question est notée au journal.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;
use chrono::{Datelike, NaiveDate};
use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};

use crate::services::{audit, cash, catalog, orders, partners, plan, reports, settings, stock};
use crate::state::AppState;

/// Catégories que la propriétaire coche.
pub const SCOPES: &[&str] = &["sales", "stock", "customers", "orders", "cash"];

/// Outils : nom, catégorie (aucune : permis dès que l'assistant est activé), libellé du journal.
const TOOLS: &[(&str, Option<&str>, &str)] = &[
    ("shop_info", None, "informations de la boutique"),
    ("get_sales_summary", Some("sales"), "résumé des ventes"),
    ("get_top_products", Some("sales"), "meilleures ventes"),
    ("get_stock_alerts", Some("stock"), "alertes de stock"),
    ("search_products", Some("stock"), "recherche de produits"),
    ("list_customer_debts", Some("customers"), "dettes des clients"),
    ("get_customer_statement", Some("customers"), "relevé d'un client"),
    ("list_pickup_orders", Some("orders"), "commandes à retirer"),
    ("get_cash_status", Some("cash"), "état des caisses"),
];

const UNREACHABLE: &str = "Le poste serveur de la boutique n'arrive pas à joindre le compte GestiMarket : réessayez dans un instant.";
const RECONNECT: &str = "Connexion refusée : reconnectez GestiMarket dans votre assistant.";

/// Refus rendu à la passerelle : code HTTP et message en français, lu par l'assistant.
#[derive(Debug, PartialEq)]
pub struct Refusal {
    pub status: u16,
    pub message: String,
}

fn refuse(status: u16, message: impl Into<String>) -> Refusal {
    Refusal { status, message: message.into() }
}

/// Liste de catégories valable (réglage `assistant_scopes`).
pub fn scopes_ok(value: &str) -> bool {
    value.split(',').map(str::trim).filter(|s| !s.is_empty()).all(|s| SCOPES.contains(&s))
}

fn enabled_scopes(conn: &Connection) -> Vec<String> {
    settings::get(conn, "assistant_scopes")
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| SCOPES.contains(&s.as_str()))
        .collect()
}

fn scope_label(scope: &str) -> &'static str {
    match scope {
        "sales" => "les ventes",
        "stock" => "le stock et les produits",
        "customers" => "les clients",
        "orders" => "les commandes",
        _ => "les caisses",
    }
}

// ───────────────────────────── Jeton du compte GestiMarket ─────────────────────────────

/// Clé publique du compte GestiMarket (courbe P-256) : point non compressé 0x04 ‖ x ‖ y.
#[derive(Debug, Clone)]
pub struct Jwk {
    kid: String,
    point: Vec<u8>,
}

fn b64(s: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).ok()
}

/// Clés ES256 d'un document JWKS (les autres sont ignorées).
pub fn parse_jwks(v: &Value) -> Vec<Jwk> {
    let Some(keys) = v["keys"].as_array() else { return Vec::new() };
    keys.iter()
        .filter_map(|k| {
            if k["kty"].as_str()? != "EC" || k["crv"].as_str()? != "P-256" {
                return None;
            }
            let (x, y) = (b64(k["x"].as_str()?)?, b64(k["y"].as_str()?)?);
            if x.len() != 32 || y.len() != 32 {
                return None;
            }
            let mut point = vec![4u8];
            point.extend(x);
            point.extend(y);
            Some(Jwk { kid: k["kid"].as_str().unwrap_or_default().to_string(), point })
        })
        .collect()
}

/// Ce que le jeton dit de la personne connectée.
#[derive(Debug, Clone, PartialEq)]
pub struct Claims {
    pub sub: String,
}

#[derive(Debug, PartialEq)]
pub enum TokenError {
    Malformed,
    UnknownKey,
    BadSignature,
    WrongIssuer,
    /// Jeton d'une session ordinaire, pas d'une autorisation donnée à un assistant.
    NotAssistant,
    /// Expiré selon l'horloge de ce poste (qui peut être fausse) : le compte GestiMarket tranche.
    Expired(Claims),
}

/// Vérifie la signature ES256 et les informations du jeton, hors ligne.
pub fn verify(token: &str, keys: &[Jwk], issuer: &str, now: i64) -> Result<Claims, TokenError> {
    let mut parts = token.split('.');
    let (Some(h), Some(p), Some(s), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err(TokenError::Malformed);
    };
    let header: Value = b64(h).and_then(|b| serde_json::from_slice(&b).ok()).ok_or(TokenError::Malformed)?;
    if header["alg"].as_str() != Some("ES256") {
        return Err(TokenError::Malformed);
    }
    let kid = header["kid"].as_str().unwrap_or_default();
    let key = keys.iter().find(|k| k.kid == kid).ok_or(TokenError::UnknownKey)?;
    let signature = b64(s).ok_or(TokenError::Malformed)?;
    let signed = &token[..h.len() + 1 + p.len()];
    ring::signature::UnparsedPublicKey::new(&ring::signature::ECDSA_P256_SHA256_FIXED, &key.point)
        .verify(signed.as_bytes(), &signature)
        .map_err(|_| TokenError::BadSignature)?;
    let claims: Value = b64(p).and_then(|b| serde_json::from_slice(&b).ok()).ok_or(TokenError::Malformed)?;
    if claims["iss"].as_str() != Some(issuer) {
        return Err(TokenError::WrongIssuer);
    }
    let sub = claims["sub"].as_str().unwrap_or_default();
    let client_id = claims["client_id"].as_str().unwrap_or_default();
    if sub.is_empty() || client_id.is_empty() || claims["role"].as_str() != Some("authenticated") {
        return Err(TokenError::NotAssistant);
    }
    let exp = claims["exp"].as_i64().ok_or(TokenError::Malformed)?;
    let c = Claims { sub: sub.to_string() };
    if exp < now - 60 {
        return Err(TokenError::Expired(c));
    }
    Ok(c)
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(8))
        .timeout(Duration::from_secs(15))
        .user_agent(&crate::account::user_agent())
        .build()
}

struct KeyCache {
    keys: Vec<Jwk>,
    fetched: Option<Instant>,
}

static KEYS: Mutex<KeyCache> = Mutex::new(KeyCache { keys: Vec::new(), fetched: None });

/// Clés publiques du compte GestiMarket, gardées 6 heures. `renew` : clé inconnue (changement de clé),
/// relues au plus une fois par minute.
fn keys(renew: bool) -> Result<Vec<Jwk>, Refusal> {
    let mut cache = KEYS.lock().unwrap_or_else(|e| e.into_inner());
    let age = cache.fetched.map(|t| t.elapsed());
    let fresh = age.is_some_and(|a| a < Duration::from_secs(6 * 3600));
    let recent = age.is_some_and(|a| a < Duration::from_secs(60));
    if !cache.keys.is_empty() && fresh && (!renew || recent) {
        return Ok(cache.keys.clone());
    }
    let url = format!("{}/auth/v1/.well-known/jwks.json", crate::license::supabase_url());
    let v: Value = agent()
        .get(&url)
        .call()
        .map_err(|_| refuse(503, UNREACHABLE))?
        .into_json()
        .map_err(|_| refuse(503, UNREACHABLE))?;
    cache.keys = parse_jwks(&v);
    cache.fetched = Some(Instant::now());
    Ok(cache.keys.clone())
}

static OWNERS: Mutex<Option<HashMap<String, (bool, Instant)>>> = Mutex::new(None);

/// Ce compte est-il celui de cette boutique ? Demandé au compte GestiMarket avec le jeton lui-même
/// (« mes boutiques »), retenu 10 minutes. `remember` faux : réponse fraîche, rien de retenu.
fn owns_shop(token: &str, sub: &str, store_code: &str, remember: bool) -> Result<bool, Refusal> {
    if remember {
        let owners = OWNERS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((ok, at)) = owners.as_ref().and_then(|m| m.get(sub)) {
            if at.elapsed() < Duration::from_secs(600) {
                return Ok(*ok);
            }
        }
    }
    let url = format!("{}/rest/v1/rpc/gm_my_stores", crate::license::supabase_url());
    let stores: Value = match agent()
        .post(&url)
        .set("apikey", crate::license::SUPABASE_KEY)
        .set("Authorization", &format!("Bearer {token}"))
        .set("Content-Type", "application/json")
        .send_string("{}")
    {
        Ok(r) => r.into_json().map_err(|_| refuse(503, UNREACHABLE))?,
        Err(ureq::Error::Status(401 | 403, _)) => return Err(refuse(401, RECONNECT)),
        Err(_) => return Err(refuse(503, UNREACHABLE)),
    };
    let ok = stores
        .as_array()
        .is_some_and(|list| list.iter().any(|s| s["code"].as_str().is_some_and(|c| c.trim().eq_ignore_ascii_case(store_code.trim()))));
    if remember {
        let mut owners = OWNERS.lock().unwrap_or_else(|e| e.into_inner());
        owners.get_or_insert_with(HashMap::new).insert(sub.to_string(), (ok, Instant::now()));
    }
    Ok(ok)
}

/// Question d'un assistant : contrôles, lecture, ligne au journal.
pub fn handle(state: &AppState, token: Option<&str>, tool: &str, args: &Value) -> Result<Value, Refusal> {
    let Some(&(_, scope, label)) = TOOLS.iter().find(|(name, _, _)| *name == tool) else {
        return Err(refuse(404, format!("Outil inconnu : {tool}.")));
    };
    let token = token.map(str::trim).filter(|t| !t.is_empty()).ok_or_else(|| refuse(401, RECONNECT))?;
    let store_code = {
        let conn = state.conn();
        settings::get(&conn, "account_store_code").unwrap_or_default()
    };
    if store_code.trim().is_empty() {
        return Err(refuse(403, "Ce poste serveur n'est relié à aucun compte GestiMarket."));
    }
    let issuer = format!("{}/auth/v1", crate::license::supabase_url());
    let now = chrono::Utc::now().timestamp();
    let checked = match verify(token, &keys(false)?, &issuer, now) {
        Err(TokenError::UnknownKey) => verify(token, &keys(true)?, &issuer, now),
        r => r,
    };
    let owner = match checked {
        Ok(c) => owns_shop(token, &c.sub, &store_code, true)?,
        // Horloge de ce poste en retard ou en avance : le compte GestiMarket dit si le jeton vaut encore.
        Err(TokenError::Expired(c)) => owns_shop(token, &c.sub, &store_code, false)?,
        Err(_) => return Err(refuse(401, RECONNECT)),
    };
    if !owner {
        return Err(refuse(403, "Ce compte GestiMarket n'est pas celui de cette boutique."));
    }
    if !crate::license::allows("internet") {
        return Err(refuse(403, "L'assistant IA est inclus dans les formules PRO et BUSINESS de GestiMarket."));
    }
    let conn = state.conn();
    if !settings::get_bool(&conn, "assistant_enabled").unwrap_or(false) {
        return Err(refuse(
            403,
            "L'assistant IA est désactivé dans cette boutique : la propriétaire l'active dans GestiMarket, \
             Paramètres → Réseau & mobile → Connexion à Claude et ChatGPT.",
        ));
    }
    if let Some(scope) = scope {
        if !enabled_scopes(&conn).iter().any(|s| s == scope) {
            return Err(refuse(
                403,
                format!(
                    "La propriétaire n'a pas autorisé l'assistant à voir {} (Paramètres → Réseau & mobile → Connexion à Claude et ChatGPT).",
                    scope_label(scope)
                ),
            ));
        }
    }
    let out = run(&conn, tool, args).map_err(|m| refuse(400, m))?;
    let _ = audit::log_system(&conn, "Assistant IA", "assistant", None, label);
    Ok(out)
}

// ───────────────────────────── Lectures ─────────────────────────────

/// Montants : unités de la monnaie de la boutique (les prix sont gardés en unités mineures).
pub(crate) struct Money {
    decimals: i32,
    code: String,
}

impl Money {
    pub(crate) fn of(conn: &Connection) -> Money {
        Money {
            decimals: settings::get_i64(conn, "currency_decimals").unwrap_or(0).clamp(0, 3) as i32,
            code: settings::get(conn, "currency_code").unwrap_or_default(),
        }
    }
    pub(crate) fn v(&self, minor: &Value) -> Value {
        match minor.as_i64() {
            Some(n) if self.decimals == 0 => json!(n),
            Some(n) => json!(n as f64 / 10f64.powi(self.decimals)),
            None => Value::Null,
        }
    }
}

/// Copie des champs choisis ; ceux de `amounts` sont des montants convertis.
fn pick(v: &Value, keys: &[&str], amounts: &[&str], m: &Money) -> Value {
    let mut o = Map::new();
    for k in keys {
        let x = &v[*k];
        if x.is_null() {
            continue;
        }
        o.insert((*k).to_string(), if amounts.contains(k) { m.v(x) } else { x.clone() });
    }
    Value::Object(o)
}

fn pick_all(v: &Value, keys: &[&str], amounts: &[&str], m: &Money, max: usize) -> Value {
    Value::Array(v.as_array().map(|a| a.iter().take(max).map(|x| pick(x, keys, amounts, m)).collect()).unwrap_or_default())
}

fn val<T: serde::Serialize>(r: crate::error::AppResult<T>) -> Result<Value, String> {
    serde_json::to_value(r.map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn limit(a: &Value, default: i64, max: i64) -> i64 {
    a["limit"].as_i64().unwrap_or(default).clamp(1, max)
}

fn text_arg(a: &Value, key: &str) -> Result<String, String> {
    let s = a[key].as_str().unwrap_or_default().trim().to_string();
    if s.chars().count() < 2 {
        return Err(format!("Indiquez « {key} » (2 lettres au moins)."));
    }
    Ok(s.chars().take(80).collect())
}

/// Période demandée : today, yesterday, last_7_days, last_30_days, this_month, last_month, ou custom
/// avec from et to (AAAA-MM-JJ, un an au plus).
fn period(a: &Value, today: NaiveDate) -> Result<(String, String), String> {
    let first_of = |d: NaiveDate| d.with_day(1).unwrap_or(d);
    let (from, to) = match a["period"].as_str().unwrap_or("today") {
        "today" => (today, today),
        "yesterday" => {
            let y = today.pred_opt().unwrap_or(today);
            (y, y)
        }
        "last_7_days" => (today - chrono::Duration::days(6), today),
        "last_30_days" => (today - chrono::Duration::days(29), today),
        "this_month" => (first_of(today), today),
        "last_month" => {
            let end = first_of(today).pred_opt().unwrap_or(today);
            (first_of(end), end)
        }
        "custom" => {
            let date = |k: &str| {
                NaiveDate::parse_from_str(a[k].as_str().unwrap_or_default().trim(), "%Y-%m-%d")
                    .map_err(|_| format!("Date « {k} » attendue au format AAAA-MM-JJ."))
            };
            let (from, to) = (date("from")?, date("to")?);
            if from > to {
                return Err("La date de début doit précéder la date de fin.".into());
            }
            if (to - from).num_days() > 366 {
                return Err("Période trop longue : un an au plus.".into());
            }
            (from, to)
        }
        other => return Err(format!("Période inconnue : {other}.")),
    };
    Ok((from.to_string(), to.to_string()))
}

/// Lecture demandée (outil déjà contrôlé). Erreur : message pour l'assistant.
pub(crate) fn run(conn: &Connection, tool: &str, a: &Value) -> Result<Value, String> {
    let m = Money::of(conn);
    let today = chrono::Local::now().date_naive();
    let mut out = match tool {
        "shop_info" => json!({
            "shop_name": settings::get(conn, "shop_name").unwrap_or_default(),
            "country": settings::get(conn, "country").unwrap_or_default(),
            "today": today.to_string(),
            "categories_allowed": enabled_scopes(conn),
            "gestimarket_version": env!("CARGO_PKG_VERSION"),
        }),
        "get_sales_summary" => {
            let (from, to) = period(a, today)?;
            let r = val(reports::sales_report(conn, &from, &to))?;
            let amounts = ["revenue", "gross_sales", "returns_total", "margin", "discount_total", "credit_total", "cancelled_total", "customer_payments_total", "purchases_total"];
            let mut o = pick(
                &r,
                &["from", "to", "revenue", "gross_sales", "returns_total", "returns_count", "sales_count", "margin", "discount_total", "credit_total", "cancelled_count",
                  "cancelled_total", "customer_payments_total", "purchases_total"],
                &amounts,
                &m,
            );
            o["by_payment_method"] = pick_all(&r["by_payment"], &["label", "count", "amount"], &["amount"], &m, 20);
            if from != to {
                o["by_day"] = pick_all(&r["by_day"], &["date", "revenue", "count"], &["revenue"], &m, 62);
            }
            o["notes"] = json!("revenue : ventes moins retours (gross_sales - returns_total) ; margin (hors TVA) et by_day tiennent compte des retours ; credit_total : part vendue à crédit ; customer_payments_total : dettes payées par les clients ; purchases_total : achats aux fournisseurs.");
            o
        }
        "get_top_products" => {
            let (from, to) = period(a, today)?;
            let r = val(reports::sales_report(conn, &from, &to))?;
            let n = limit(a, 10, 30) as usize;
            json!({
                "from": from, "to": to,
                "products": pick_all(&r["top_products"], &["name", "unit", "quantity", "revenue", "margin"], &["revenue", "margin"], &m, n),
            })
        }
        "get_stock_alerts" => stock_alerts(conn, a, &m)?,
        "search_products" => {
            let q = text_arg(a, "query")?;
            let f = catalog::ProductFilter { search: Some(q), limit: Some(limit(a, 5, 10)), ..Default::default() };
            let found = val(catalog::list_products(conn, &f))?;
            let mut list = Vec::new();
            for p in found.as_array().cloned().unwrap_or_default() {
                let mut o = pick(
                    &p,
                    &["name", "barcode", "unit", "sale_price", "purchase_price", "stock", "min_stock", "track_stock",
                      "category_name", "supplier_name", "location_label"],
                    &["sale_price", "purchase_price"],
                    &m,
                );
                if let Some(id) = p["id"].as_i64() {
                    let places = val(plan::product_places(conn, id))?;
                    o["places_in_shop"] = pick_all(&places, &["fixture_code", "fixture_name", "type_name", "floor_name", "etage", "rangee", "primary"], &[], &m, 5);
                }
                list.push(o);
            }
            json!({ "products": list })
        }
        "list_customer_debts" => {
            let f = partners::CustomerFilter { with_debt: Some(true), ..Default::default() };
            let mut found = val(partners::list_customers(conn, &f))?.as_array().cloned().unwrap_or_default();
            found.sort_by_key(|c| -c["balance"].as_i64().unwrap_or(0));
            let total: i64 = found.iter().map(|c| c["balance"].as_i64().unwrap_or(0)).sum();
            let (funds_count, funds): (i64, i64) = conn
                .query_row("SELECT COUNT(*), COALESCE(SUM(-balance), 0) FROM customers WHERE balance < 0", [], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            let n = limit(a, 30, 100) as usize;
            let customers: Vec<Value> = found
                .iter()
                .take(n)
                .map(|c| json!({ "name": c["name"], "debt": m.v(&c["balance"]), "credit_limit": m.v(&c["credit_limit"]), "last_purchase_at": c["last_purchase_at"] }))
                .collect();
            json!({
                "customers_with_debt": found.len(), "total_debt": m.v(&json!(total)), "customers": customers,
                "customers_with_deposited_funds": funds_count, "deposited_funds_total": m.v(&json!(funds)),
                "notes": "Montants dus à la boutique ; les fonds déposés sont de l'argent gardé pour les clients.",
            })
        }
        "get_customer_statement" => customer_statement(conn, a, &m)?,
        "list_pickup_orders" => {
            let view = a["view"].as_str().unwrap_or("open").trim().to_string();
            if !matches!(view.as_str(), "today" | "tomorrow" | "late" | "ready" | "upcoming" | "open") {
                return Err(format!("Liste inconnue : {view} (today, tomorrow, late, ready, upcoming ou open)."));
            }
            let summary = val(orders::summary(conn))?;
            let f = orders::OrderFilter { view: Some(view.clone()), limit: Some(limit(a, 20, 50)), ..Default::default() };
            let list = val(orders::list(conn, &f))?;
            let mut found = pick_all(
                &list,
                &["number", "kind", "customer_name", "status", "due_at", "delivery", "description", "total", "deposit", "balance_due"],
                &["total", "deposit", "balance_due"],
                &m,
                50,
            );
            if let Some(items) = found.as_array_mut() {
                for o in items {
                    if let Some(d) = o["description"].as_str() {
                        o["description"] = json!(d.chars().take(160).collect::<String>());
                    }
                }
            }
            json!({
                "counts": pick(&summary, &["due", "today", "tomorrow", "late", "ready", "open", "deposits_held"], &["deposits_held"], &m),
                "view": view, "orders": found,
            })
        }
        "get_cash_status" => {
            let (from, to) = period(a, today)?;
            let f = cash::SessionFilter { from: Some(from.clone()), to: Some(to.clone()), limit: Some(30), ..Default::default() };
            let sessions = val(cash::list_sessions(conn, &f))?;
            let amounts = ["opening_amount", "sales_total", "cash_sales", "orange_money_sales", "mobile_money_sales", "card_sales",
                           "expected_amount", "counted_amount", "difference"];
            let open = sessions.as_array().map(|s| s.iter().filter(|x| x["status"] == "open").count()).unwrap_or(0);
            json!({
                "from": from, "to": to, "open_sessions": open,
                "sessions": pick_all(
                    &sessions,
                    &["user_name", "status", "opened_at", "closed_at", "opening_amount", "sales_count", "sales_total", "cash_sales",
                      "orange_money_sales", "mobile_money_sales", "card_sales", "expected_amount", "counted_amount", "difference"],
                    &amounts, &m, 30,
                ),
                "notes": "difference : écart entre l'argent compté et l'attendu à la clôture (négatif : il manque de l'argent).",
            })
        }
        other => return Err(format!("Outil inconnu : {other}.")),
    };
    out["currency"] = json!(m.code);
    Ok(out)
}

/// Lignes produit (nom, unité, stock, minimum, péremption) d'une requête d'alerte.
fn product_rows(conn: &Connection, sql: &str, p: &[&dyn rusqlite::ToSql]) -> Result<Vec<Value>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let found = stmt
        .query_map(p, |r| {
            Ok(json!({ "name": r.get::<_, String>(0)?, "unit": r.get::<_, String>(1)?, "stock": r.get::<_, f64>(2)?,
                       "min_stock": r.get::<_, f64>(3)?, "expiry_date": r.get::<_, Option<String>>(4)? }))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(found)
}

fn stock_alerts(conn: &Connection, a: &Value, m: &Money) -> Result<Value, String> {
    let summary = val(stock::summary(conn))?;
    let n = limit(a, 30, 100);
    const BASE: &str = "SELECT name, unit, stock, min_stock, expiry_date FROM products WHERE active = 1 AND is_system = 0";
    let out_of_stock = product_rows(conn, &format!("{BASE} AND track_stock = 1 AND stock <= 0 ORDER BY name LIMIT ?1"), &[&n])?;
    let low = product_rows(conn, &format!("{BASE} AND track_stock = 1 AND stock > 0 AND stock <= min_stock ORDER BY (stock - min_stock), name LIMIT ?1"), &[&n])?;
    let days = a["expiry_days"]
        .as_i64()
        .unwrap_or_else(|| settings::get_i64(conn, "expiry_alert_days").unwrap_or(30))
        .clamp(0, 365);
    let expiring = product_rows(
        conn,
        &format!(
            "{BASE} AND stock > 0 AND expiry_date IS NOT NULL AND expiry_date <> ''
               AND expiry_date <= date('now', 'localtime', ?2) ORDER BY expiry_date LIMIT ?1"
        ),
        &[&n, &format!("+{days} days")],
    )?;
    let strip = |list: Vec<Value>, keep_expiry: bool| -> Vec<Value> {
        list.into_iter()
            .map(|mut v| {
                if !keep_expiry {
                    if let Some(o) = v.as_object_mut() {
                        o.remove("expiry_date");
                    }
                }
                v
            })
            .collect()
    };
    Ok(json!({
        "summary": pick(&summary, &["product_count", "value_cost", "value_sale", "low_stock_count", "out_of_stock_count"], &["value_cost", "value_sale"], m),
        "out_of_stock": strip(out_of_stock, false),
        "low_stock": strip(low, false),
        "expiring_within_days": days,
        "expiring": strip(expiring, true),
    }))
}

fn customer_statement(conn: &Connection, a: &Value, m: &Money) -> Result<Value, String> {
    let name = text_arg(a, "name")?;
    let f = partners::CustomerFilter { search: Some(name.clone()), ..Default::default() };
    let found = val(partners::list_customers(conn, &f))?.as_array().cloned().unwrap_or_default();
    if found.is_empty() {
        return Ok(json!({ "found": false, "notes": format!("Aucun client ne correspond à « {name} ».") }));
    }
    let exact: Vec<&Value> = found.iter().filter(|c| c["name"].as_str().is_some_and(|n| n.trim().eq_ignore_ascii_case(&name))).collect();
    let chosen = match (found.len(), exact.len()) {
        (1, _) => &found[0],
        (_, 1) => exact[0],
        _ => {
            let several: Vec<Value> = found.iter().take(10).map(|c| json!({ "name": c["name"], "balance": m.v(&c["balance"]) })).collect();
            return Ok(json!({ "found": false, "several_customers": several,
                              "notes": "Plusieurs clients correspondent : redemandez avec le nom complet." }));
        }
    };
    let id = chosen["id"].as_i64().ok_or("Client introuvable.")?;
    let lines = val(partners::statement(conn, id))?.as_array().cloned().unwrap_or_default();
    let n = limit(a, 20, 50) as usize;
    let recent: Vec<Value> = lines
        .iter()
        .rev()
        .take(n)
        .rev()
        .map(|l| pick(l, &["date", "kind", "reference", "total", "debt_change", "method"], &["total", "debt_change"], m))
        .collect();
    Ok(json!({
        "found": true, "customer": chosen["name"], "balance": m.v(&chosen["balance"]), "lines": recent,
        "notes": "balance positif : le client doit cette somme ; négatif : fonds déposés par le client. debt_change : effet de la ligne sur la dette.",
    }))
}

/// Adresse du connecteur à ajouter dans Claude, ChatGPT…
pub const MCP_URL: &str = "https://mcp.gestimarket.shop/mcp";

/// État affiché dans Paramètres → Réseau & mobile → Connexion à Claude et ChatGPT.
pub fn status(conn: &Connection) -> Value {
    let last: Option<(String, String)> = conn
        .query_row(
            "SELECT created_at, details FROM audit_log WHERE action = 'Assistant IA' ORDER BY id DESC LIMIT 1",
            params![],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM audit_log WHERE action = 'Assistant IA' AND created_at >= ?1",
            params![(chrono::Local::now() - chrono::Duration::days(30)).format("%Y-%m-%d").to_string()],
            |r| r.get(0),
        )
        .unwrap_or(0);
    json!({
        "allowed": crate::license::allows("internet"),
        "linked": !settings::get(conn, "account_store_code").unwrap_or_default().trim().is_empty(),
        "enabled": settings::get_bool(conn, "assistant_enabled").unwrap_or(false),
        "scopes": enabled_scopes(conn),
        "mcp_url": MCP_URL,
        "questions_30_days": count,
        "last_question": last.map(|(at, what)| json!({ "at": at, "what": what })),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};

    const ISS: &str = "https://exemple.supabase.co/auth/v1";

    fn enc(bytes: &[u8]) -> String {
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
    }

    fn new_pair() -> (EcdsaKeyPair, Value) {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap();
        let point = pair.public_key().as_ref().to_vec();
        let jwks = json!({ "keys": [
            { "kty": "RSA", "kid": "autre", "n": "x", "e": "AQAB" },
            { "kty": "EC", "crv": "P-256", "kid": "cle-1", "alg": "ES256", "x": enc(&point[1..33]), "y": enc(&point[33..65]) },
        ] });
        (pair, jwks)
    }

    fn token(pair: &EcdsaKeyPair, kid: &str, claims: Value) -> String {
        let input = format!("{}.{}", enc(json!({ "alg": "ES256", "kid": kid, "typ": "JWT" }).to_string().as_bytes()), enc(claims.to_string().as_bytes()));
        let sig = pair.sign(&SystemRandom::new(), input.as_bytes()).unwrap();
        format!("{input}.{}", enc(sig.as_ref()))
    }

    fn claims(exp: i64) -> Value {
        json!({ "iss": ISS, "sub": "1b2c-uid", "role": "authenticated", "client_id": "client-claude", "exp": exp, "aud": "authenticated" })
    }

    #[test]
    fn jeton_de_l_assistant_verifie_hors_ligne() {
        let (pair, jwks) = new_pair();
        let keys = parse_jwks(&jwks);
        assert_eq!(keys.len(), 1);
        let now = 1_800_000_000;
        let ok = verify(&token(&pair, "cle-1", claims(now + 3600)), &keys, ISS, now).unwrap();
        assert_eq!(ok, Claims { sub: "1b2c-uid".into() });

        // Clé inconnue (la boutique relira les clés), émetteur étranger, session ordinaire sans client_id.
        assert_eq!(verify(&token(&pair, "cle-2", claims(now + 3600)), &keys, ISS, now), Err(TokenError::UnknownKey));
        let mut other = claims(now + 3600);
        other["iss"] = json!("https://pirate.example/auth/v1");
        assert_eq!(verify(&token(&pair, "cle-1", other), &keys, ISS, now), Err(TokenError::WrongIssuer));
        let mut session = claims(now + 3600);
        session.as_object_mut().unwrap().remove("client_id");
        assert_eq!(verify(&token(&pair, "cle-1", session), &keys, ISS, now), Err(TokenError::NotAssistant));

        // Expiré selon l'horloge du poste : le compte GestiMarket tranchera.
        assert!(matches!(verify(&token(&pair, "cle-1", claims(now - 3600)), &keys, ISS, now), Err(TokenError::Expired(_))));

        // Signature d'une autre clé, ou contenu modifié après signature.
        let (pirate, _) = new_pair();
        assert_eq!(verify(&token(&pirate, "cle-1", claims(now + 3600)), &keys, ISS, now), Err(TokenError::BadSignature));
        let good = token(&pair, "cle-1", claims(now + 3600));
        let parts: Vec<&str> = good.split('.').collect();
        let mut changed = claims(now + 3600);
        changed["sub"] = json!("autre-compte");
        let forged = format!("{}.{}.{}", parts[0], enc(changed.to_string().as_bytes()), parts[2]);
        assert_eq!(verify(&forged, &keys, ISS, now), Err(TokenError::BadSignature));
        assert_eq!(verify("pas-un-jeton", &keys, ISS, now), Err(TokenError::Malformed));
    }

    #[test]
    fn categories_et_periodes() {
        assert!(scopes_ok("sales,stock,customers,orders,cash"));
        assert!(scopes_ok(""));
        assert!(!scopes_ok("sales,mots_de_passe"));
        let d = NaiveDate::from_ymd_opt(2026, 3, 1).unwrap();
        let p = |v: Value| period(&v, d);
        assert_eq!(p(json!({})).unwrap(), ("2026-03-01".into(), "2026-03-01".into()));
        assert_eq!(p(json!({ "period": "yesterday" })).unwrap(), ("2026-02-28".into(), "2026-02-28".into()));
        assert_eq!(p(json!({ "period": "last_month" })).unwrap(), ("2026-02-01".into(), "2026-02-28".into()));
        assert_eq!(p(json!({ "period": "last_7_days" })).unwrap(), ("2026-02-23".into(), "2026-03-01".into()));
        assert_eq!(p(json!({ "period": "custom", "from": "2026-01-05", "to": "2026-01-31" })).unwrap(), ("2026-01-05".into(), "2026-01-31".into()));
        assert!(p(json!({ "period": "custom", "from": "2026-02-01", "to": "2026-01-01" })).is_err());
        assert!(p(json!({ "period": "custom", "from": "2024-01-01", "to": "2026-01-01" })).is_err());
        assert!(p(json!({ "period": "demain" })).is_err());
    }
}
