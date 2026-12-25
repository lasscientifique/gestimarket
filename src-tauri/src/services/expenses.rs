//! Dépenses de la boutique (0.48) : loyer, salaires, électricité, transport…
//!
//! Une dépense compte dans le bénéfice du mois choisi, ou se répartit sur plusieurs mois (loyer d'avance, frigo).
//! Rien ne s'efface : une erreur s'annule avec un code PIN et reste visible. Les types privés (salaires) ne sont
//! vus que par l'administrateur : le filtre est fait ici, pas à l'écran. Une dépense payée avec le tiroir-caisse est
//! enregistrée par la personne qui tient cette caisse (`cash::add_movement`).

use std::collections::BTreeMap;

use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::db;
use crate::error::{invalid, AppResult};
use crate::services::{audit, cash, media};
use crate::state::SessionUser;

/// D'où vient l'argent, hors tiroir-caisse.
pub const SOURCES: [&str; 3] = ["safe", "mobile_money", "bank"];

/// Une dépense se répartit sur 60 mois au plus.
const MAX_MONTHS: i64 = 60;

/// Vérifie d'où vient l'argent quand un responsable enregistre un paiement hors de la caisse.
pub fn check_source(source: &str) -> AppResult<()> {
    if source == "till" {
        return invalid(
            "Un paiement fait avec le tiroir-caisse est enregistré par la personne qui tient cette caisse : bouton « Entrée / sortie ».",
        );
    }
    if !SOURCES.contains(&source) {
        return invalid("Choisissez avec quel argent c'est payé.");
    }
    Ok(())
}

// ───────────────────────────── Mois ─────────────────────────────

/// Numéro d'un mois « AAAA-MM » (année × 12 + mois), pour compter et comparer.
pub fn month_index(month: &str) -> AppResult<i64> {
    let parsed = month
        .split_once('-')
        .filter(|(y, m)| y.len() == 4 && m.len() == 2)
        .and_then(|(y, m)| Some((y.parse::<i64>().ok()?, m.parse::<i64>().ok()?)));
    match parsed {
        Some((y, m)) if (2000..=2200).contains(&y) && (1..=12).contains(&m) => Ok(y * 12 + m - 1),
        _ => invalid("Mois invalide."),
    }
}

pub fn month_name(index: i64) -> String {
    format!("{:04}-{:02}", index.div_euclid(12), index.rem_euclid(12) + 1)
}

pub fn this_month() -> String {
    chrono::Local::now().format("%Y-%m").to_string()
}

/// Part d'une somme répartie sur `months` mois, pour le mois numéro `k` (0 : le premier). La somme des parts est exacte.
pub fn share(amount: i64, months: i64, k: i64) -> i64 {
    if k < 0 || k >= months {
        return 0;
    }
    amount * (k + 1) / months - amount * k / months
}

// ───────────────────────────── Types ─────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct ExpenseType {
    pub id: i64,
    /// Type proposé par GestiMarket (son nom est traduit tant que la boutique ne l'a pas changé).
    pub code: Option<String>,
    pub name: String,
    pub private: bool,
    pub in_profit: bool,
    pub active: bool,
}

fn type_from_row(r: &Row) -> rusqlite::Result<ExpenseType> {
    Ok(ExpenseType { id: r.get(0)?, code: r.get(1)?, name: r.get(2)?, private: r.get(3)?, in_profit: r.get(4)?, active: r.get(5)? })
}

const TYPE_SELECT: &str = "SELECT id, code, name, private, in_profit, active FROM expense_types";

fn all_types(conn: &Connection) -> AppResult<Vec<ExpenseType>> {
    let mut stmt = conn.prepare(&format!("{TYPE_SELECT} ORDER BY sort, name COLLATE NOCASE, id"))?;
    let list = stmt.query_map([], type_from_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(list)
}

/// Types de la page Dépenses : les types privés ne sont montrés qu'à l'administrateur.
pub fn list_types(conn: &Connection, user: &SessionUser, all: bool) -> AppResult<Vec<ExpenseType>> {
    let admin = user.is_admin();
    Ok(all_types(conn)?.into_iter().filter(|t| (t.active || (all && admin)) && (admin || !t.private)).collect())
}

/// Types d'une sortie de caisse : tous, pour tout le monde. Chacun sait ce qu'il paie avec son propre tiroir ;
/// les montants des dépenses privées restent réservés à l'administrateur.
pub fn till_types(conn: &Connection) -> AppResult<Vec<ExpenseType>> {
    Ok(all_types(conn)?.into_iter().filter(|t| t.active).collect())
}

/// Type choisi pour une dépense. `till` : payée avec le tiroir-caisse par la personne qui le tient.
fn pick_type(conn: &Connection, user: &SessionUser, id: i64, till: bool) -> AppResult<ExpenseType> {
    let found = conn.query_row(&format!("{TYPE_SELECT} WHERE id = ?1"), [id], type_from_row).optional()?;
    match found {
        Some(t) if t.active && (!t.private || user.is_admin() || till) => Ok(t),
        _ => invalid("Choisissez un type de dépense."),
    }
}

#[derive(Debug, Deserialize)]
pub struct TypeInput {
    pub name: String,
    #[serde(default)]
    pub private: bool,
    pub active: Option<bool>,
}

/// Ajoute ou modifie un type (administrateur).
pub fn save_type(conn: &Connection, user: &SessionUser, id: Option<i64>, input: TypeInput) -> AppResult<i64> {
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return invalid("Donnez un nom au type de dépense (60 caractères au plus).");
    }
    let twin: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM expense_types WHERE name = ?1 COLLATE NOCASE AND active = 1 AND id <> ?2)",
        params![name, id.unwrap_or(0)],
        |r| r.get(0),
    )?;
    if twin && input.active.unwrap_or(true) {
        return invalid("Un type de dépense porte déjà ce nom.");
    }
    let id = match id {
        Some(id) => {
            let changed = conn.execute(
                "UPDATE expense_types SET name = ?1, private = ?2, active = ?3 WHERE id = ?4",
                params![name, input.private, input.active.unwrap_or(true), id],
            )?;
            if changed == 0 {
                return invalid("Choisissez un type de dépense.");
            }
            id
        }
        None => {
            conn.execute("INSERT INTO expense_types (name, private) VALUES (?1, ?2)", params![name, input.private])?;
            conn.last_insert_rowid()
        }
    };
    audit::log(conn, user, "Type de dépense", "expense_type", Some(id), name)?;
    Ok(id)
}

// ───────────────────────────── Dépenses ─────────────────────────────

#[derive(Debug, Serialize)]
pub struct Expense {
    pub id: i64,
    pub number: String,
    pub type_id: i64,
    pub type_code: Option<String>,
    pub type_name: String,
    pub private: bool,
    pub in_profit: bool,
    pub amount: i64,
    pub spent_on: String,
    pub first_month: String,
    pub months: i64,
    pub source: String,
    pub note: Option<String>,
    pub has_photo: bool,
    pub user_name: String,
    pub created_at: String,
    pub cancelled_at: Option<String>,
    pub cancelled_by_name: Option<String>,
    pub cancel_reason: Option<String>,
    /// Faux : payée avec une caisse déjà clôturée, elle ne s'annule plus.
    pub can_cancel: bool,
    /// Part comptée dans le mois affiché.
    pub counted: i64,
}

const SELECT: &str = "SELECT e.id, e.number, e.type_id, t.code, t.name, t.private, t.in_profit, e.amount, e.spent_on, e.first_month,
        e.months, e.source, e.note, e.photo_id IS NOT NULL, u.full_name, e.created_at, e.cancelled_at, cu.full_name, e.cancel_reason,
        e.cancelled_at IS NULL AND (e.cash_movement_id IS NULL OR cs.status = 'open')
    FROM expenses e
    JOIN expense_types t ON t.id = e.type_id
    JOIN users u ON u.id = e.user_id
    LEFT JOIN users cu ON cu.id = e.cancelled_by
    LEFT JOIN cash_movements m ON m.id = e.cash_movement_id
    LEFT JOIN cash_sessions cs ON cs.id = m.session_id";

fn from_row(r: &Row) -> rusqlite::Result<Expense> {
    Ok(Expense {
        id: r.get(0)?,
        number: r.get(1)?,
        type_id: r.get(2)?,
        type_code: r.get(3)?,
        type_name: r.get(4)?,
        private: r.get(5)?,
        in_profit: r.get(6)?,
        amount: r.get(7)?,
        spent_on: r.get(8)?,
        first_month: r.get(9)?,
        months: r.get(10)?,
        source: r.get(11)?,
        note: r.get(12)?,
        has_photo: r.get(13)?,
        user_name: r.get(14)?,
        created_at: r.get(15)?,
        cancelled_at: r.get(16)?,
        cancelled_by_name: r.get(17)?,
        cancel_reason: r.get(18)?,
        can_cancel: r.get(19)?,
        counted: 0,
    })
}

/// Une dépense que cette personne a le droit de voir.
fn get(conn: &Connection, user: &SessionUser, id: i64) -> AppResult<Expense> {
    let found = conn.query_row(&format!("{SELECT} WHERE e.id = ?1"), [id], from_row).optional()?;
    match found {
        Some(e) if !e.private || user.is_admin() => Ok(e),
        _ => Err(crate::error::AppError::NotFound("Dépense")),
    }
}

/// Dépense à écrire : tout est déjà vérifié sauf les mois.
pub struct NewExpense<'a> {
    pub type_id: i64,
    pub amount: i64,
    pub spent_on: &'a str,
    pub first_month: Option<&'a str>,
    pub months: Option<i64>,
    pub source: &'a str,
    pub note: Option<&'a str>,
    pub photo_id: Option<i64>,
    pub model_id: Option<i64>,
    pub cash_movement_id: Option<i64>,
}

/// Premier mois et nombre de mois : le mois du paiement par défaut, à deux ans près.
fn check_spread(spent_on: &str, first_month: Option<&str>, months: Option<i64>) -> AppResult<(String, i64)> {
    let paid = month_index(spent_on.get(..7).unwrap_or(""))?;
    let first = match first_month.map(str::trim).filter(|m| !m.is_empty()) {
        Some(m) => month_index(m)?,
        None => paid,
    };
    if (first - paid).abs() > 24 {
        return invalid("Le premier mois est trop loin de la date du paiement (2 ans au plus).");
    }
    let months = months.unwrap_or(1);
    if !(1..=MAX_MONTHS).contains(&months) {
        return invalid("Une dépense se répartit sur 1 à 60 mois.");
    }
    Ok((month_name(first), months))
}

/// Écrit une dépense (dans la transaction de l'appelant).
pub fn record(conn: &Connection, user: &SessionUser, e: NewExpense) -> AppResult<i64> {
    let till = e.source == "till";
    let kind = pick_type(conn, user, e.type_id, till)?;
    if e.amount <= 0 {
        return invalid("Le montant doit être supérieur à zéro.");
    }
    let (first_month, months) = check_spread(e.spent_on, e.first_month, e.months)?;
    let number = db::next_number(conn, "expenses", "D")?;
    conn.execute(
        "INSERT INTO expenses (number, type_id, amount, spent_on, first_month, months, source, note, photo_id, model_id, cash_movement_id, user_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![number, kind.id, e.amount, e.spent_on, first_month, months, e.source, e.note, e.photo_id, e.model_id, e.cash_movement_id, user.id, db::now()],
    )?;
    let id = conn.last_insert_rowid();
    let what = match e.note {
        Some(n) => format!("{number} : {} — {} ({n})", kind.name, e.amount),
        None => format!("{number} : {} — {}", kind.name, e.amount),
    };
    audit::log(conn, user, "Dépense", "expense", Some(id), what)?;
    Ok(id)
}

#[derive(Debug, Deserialize)]
pub struct PhotoInput {
    pub mime: String,
    pub data: String,
}

#[derive(Debug, Deserialize)]
pub struct ExpenseInput {
    pub type_id: i64,
    pub amount: i64,
    /// Jour du paiement (aujourd'hui par défaut).
    pub spent_on: Option<String>,
    pub first_month: Option<String>,
    pub months: Option<i64>,
    pub source: String,
    pub note: Option<String>,
    /// Photo du reçu : enregistrée avec la dépense, jamais servie comme une photo de produit.
    pub photo: Option<PhotoInput>,
    /// Rappel auquel répond cette dépense.
    pub model_id: Option<i64>,
    /// La rappeler chaque mois (ou à la fin des mois couverts).
    #[serde(default)]
    pub remind: bool,
}

/// Nouvelle dépense payée hors de la caisse (gestionnaire ou administrateur).
pub fn create(conn: &mut Connection, user: &SessionUser, input: ExpenseInput) -> AppResult<Expense> {
    check_source(&input.source)?;
    let today = chrono::Local::now().date_naive();
    let spent_on = match db::clean(&input.spent_on) {
        Some(d) => match chrono::NaiveDate::parse_from_str(&d, "%Y-%m-%d") {
            Ok(d) if d <= today => d,
            Ok(_) => return invalid("La date du paiement est dans le futur."),
            Err(_) => return invalid("Date du paiement invalide."),
        },
        None => today,
    }
    .to_string();
    let note = db::clean(&input.note);
    let tx = conn.transaction()?;
    let photo_id = match &input.photo {
        Some(p) => Some(media::save(&tx, &p.mime, &p.data)?),
        None => None,
    };
    let (first_month, months) = check_spread(&spent_on, input.first_month.as_deref(), input.months)?;
    let kind = pick_type(&tx, user, input.type_id, false)?;
    let mut model_id = match input.model_id {
        Some(id) => tx
            .query_row("SELECT id FROM expense_models WHERE id = ?1 AND type_id = ?2 AND active = 1", params![id, kind.id], |r| r.get(0))
            .optional()?,
        None => None,
    };
    match model_id {
        // Le rappel suivant propose le dernier montant payé.
        Some(id) => {
            tx.execute(
                "UPDATE expense_models SET amount = ?1, months = ?2, source = ?3 WHERE id = ?4",
                params![input.amount.max(1), months, input.source, id],
            )?;
        }
        None if input.remind => {
            tx.execute(
                "INSERT INTO expense_models (type_id, label, amount, months, source, since, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![kind.id, note, input.amount.max(1), months, input.source, first_month, user.id, db::now()],
            )?;
            model_id = Some(tx.last_insert_rowid());
        }
        None => {}
    }
    let id = record(
        &tx,
        user,
        NewExpense {
            type_id: kind.id,
            amount: input.amount,
            spent_on: &spent_on,
            first_month: Some(&first_month),
            months: Some(months),
            source: &input.source,
            note: note.as_deref(),
            photo_id,
            model_id,
            cash_movement_id: None,
        },
    )?;
    tx.commit()?;
    get(conn, user, id)
}

#[derive(Debug, Deserialize)]
pub struct ExpenseUpdate {
    pub type_id: i64,
    pub first_month: Option<String>,
    pub months: Option<i64>,
    pub note: Option<String>,
}

/// Change le type, les mois ou la note. Le montant et l'argent utilisé ne changent pas : on annule et on refait.
pub fn update(conn: &Connection, user: &SessionUser, id: i64, input: ExpenseUpdate) -> AppResult<Expense> {
    let old = get(conn, user, id)?;
    if old.cancelled_at.is_some() {
        return invalid("Cette dépense est annulée.");
    }
    let type_id = if input.type_id == old.type_id { old.type_id } else { pick_type(conn, user, input.type_id, false)?.id };
    let (first_month, months) = check_spread(&old.spent_on, input.first_month.as_deref(), input.months)?;
    conn.execute(
        "UPDATE expenses SET type_id = ?1, first_month = ?2, months = ?3, note = ?4 WHERE id = ?5",
        params![type_id, first_month, months, db::clean(&input.note), id],
    )?;
    let new = get(conn, user, id)?;
    audit::log(
        conn,
        user,
        "Dépense modifiée",
        "expense",
        Some(id),
        format!("{} : {} → {}, {} mois à partir de {}", new.number, old.type_name, new.type_name, new.months, new.first_month),
    )?;
    Ok(new)
}

/// Annule une dépense (PIN vérifié avant). Payée avec le tiroir : l'argent revient dans la caisse, tant qu'elle est ouverte.
pub fn cancel(conn: &mut Connection, user: &SessionUser, id: i64, reason: &str) -> AppResult<Expense> {
    let reason = reason.trim();
    if reason.is_empty() {
        return invalid("Le motif d'annulation est obligatoire.");
    }
    let e = get(conn, user, id)?;
    if e.cancelled_at.is_some() {
        return invalid("Cette dépense est annulée.");
    }
    let tx = conn.transaction()?;
    let movement: Option<i64> = tx.query_row("SELECT cash_movement_id FROM expenses WHERE id = ?1", [id], |r| r.get(0))?;
    if let Some(m) = movement {
        cash::reverse_movement(&tx, user, m, &e.number)?;
    }
    tx.execute(
        "UPDATE expenses SET cancelled_at = ?1, cancelled_by = ?2, cancel_reason = ?3 WHERE id = ?4",
        params![db::now(), user.id, reason, id],
    )?;
    audit::log(&tx, user, "Dépense annulée", "expense", Some(id), format!("{} : {} — {reason}", e.number, e.amount))?;
    tx.commit()?;
    get(conn, user, id)
}

/// Photo du reçu, lue avec les droits de la dépense : « data:image/jpeg;base64,… ».
pub fn photo(conn: &Connection, user: &SessionUser, id: i64) -> AppResult<Option<String>> {
    get(conn, user, id)?;
    let found: Option<(String, Vec<u8>)> = conn
        .query_row("SELECT m.mime, m.data FROM expenses e JOIN media m ON m.id = e.photo_id WHERE e.id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    Ok(found.map(|(mime, data)| format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(data))))
}

// ───────────────────────────── Totaux ─────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct TypeTotal {
    pub type_id: i64,
    pub code: Option<String>,
    pub name: String,
    pub private: bool,
    pub in_profit: bool,
    pub amount: i64,
}

/// Ce qui compte dans les mois `from` à `to` (numéros de mois), par type, du plus gros au plus petit.
pub fn by_type(conn: &Connection, from: i64, to: i64, with_private: bool) -> AppResult<Vec<TypeTotal>> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.code, t.name, t.private, t.in_profit, e.amount, e.first_month, e.months
         FROM expenses e JOIN expense_types t ON t.id = e.type_id
         WHERE e.cancelled_at IS NULL AND e.first_month <= ?1 AND e.first_month >= ?2",
    )?;
    let rows = stmt.query_map(params![month_name(to), month_name(from - MAX_MONTHS)], |r| {
        let t = TypeTotal { type_id: r.get(0)?, code: r.get(1)?, name: r.get(2)?, private: r.get(3)?, in_profit: r.get(4)?, amount: r.get(5)? };
        Ok((t, r.get::<_, String>(6)?, r.get::<_, i64>(7)?))
    })?;
    let mut map: BTreeMap<i64, TypeTotal> = BTreeMap::new();
    for row in rows {
        let (t, first, months) = row?;
        if t.private && !with_private {
            continue;
        }
        let first = month_index(&first)?;
        let counted: i64 = (from.max(first)..=to.min(first + months - 1)).map(|m| share(t.amount, months, m - first)).sum();
        if counted > 0 {
            map.entry(t.type_id).or_insert(TypeTotal { amount: 0, ..t }).amount += counted;
        }
    }
    let mut list: Vec<TypeTotal> = map.into_values().collect();
    list.sort_by_key(|t| std::cmp::Reverse(t.amount));
    Ok(list)
}

#[derive(Debug, Serialize)]
pub struct ExpenseMonth {
    pub month: String,
    /// Payées ce mois-ci, ou payées avant et encore réparties sur ce mois.
    pub items: Vec<Expense>,
    /// Argent sorti ce mois-ci, et part qui compte dans le bénéfice du mois (loyer d'avance réparti).
    pub paid_total: i64,
    pub counted_total: i64,
    pub by_type: Vec<TypeTotal>,
    pub reminders: Vec<Reminder>,
    /// Vrai : les types privés ne sont pas montrés à cette personne.
    pub private_hidden: bool,
}

/// Dépenses d'un mois (« AAAA-MM »), sans les types privés pour un gestionnaire.
pub fn month(conn: &Connection, user: &SessionUser, month: &str) -> AppResult<ExpenseMonth> {
    let index = month_index(month)?;
    let mut stmt = conn.prepare(&format!(
        "{SELECT} WHERE substr(e.spent_on, 1, 7) = ?1 OR (e.months > 1 AND e.cancelled_at IS NULL AND e.first_month <= ?1 AND e.first_month >= ?2)
                     OR (e.cancelled_at IS NULL AND e.first_month = ?1)
         ORDER BY e.spent_on DESC, e.id DESC"
    ))?;
    let all = stmt.query_map(params![month, month_name(index - MAX_MONTHS)], from_row)?.collect::<Result<Vec<_>, _>>()?;
    let mut out = ExpenseMonth {
        month: month.to_string(),
        items: Vec::new(),
        paid_total: 0,
        counted_total: 0,
        by_type: by_type(conn, index, index, user.is_admin())?,
        reminders: reminders(conn, user, month)?,
        private_hidden: !user.is_admin(),
    };
    for mut e in all {
        if e.private && !user.is_admin() {
            continue;
        }
        let paid_here = e.spent_on.starts_with(month);
        if e.cancelled_at.is_none() {
            e.counted = share(e.amount, e.months, index - month_index(&e.first_month)?);
            if e.in_profit {
                out.counted_total += e.counted;
            }
            if paid_here {
                out.paid_total += e.amount;
            }
        }
        if paid_here || e.counted > 0 {
            out.items.push(e);
        }
    }
    Ok(out)
}

/// Dépenses payées un jour donné : nombre et montant (bilan du soir de l'administrateur).
pub fn paid_on(conn: &Connection, day: &str) -> AppResult<(i64, i64)> {
    Ok(conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(amount), 0) FROM expenses WHERE cancelled_at IS NULL AND spent_on = ?1",
        [day],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

// ───────────────────────────── Rappels ─────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct Reminder {
    pub model_id: i64,
    /// Mois sans cette dépense.
    pub month: String,
    pub type_id: i64,
    pub type_code: Option<String>,
    pub type_name: String,
    pub label: Option<String>,
    pub amount: i64,
    pub months: i64,
    pub source: String,
}

/// Dépenses habituelles pas encore enregistrées pour ce mois. Une dépense répartie compte pour tous ses mois ; une
/// dépense du même type et du même montant payée avec le tiroir-caisse répond aussi au rappel.
pub fn reminders(conn: &Connection, user: &SessionUser, month: &str) -> AppResult<Vec<Reminder>> {
    let index = month_index(month)?;
    let mut stmt = conn.prepare(
        "SELECT m.id, m.type_id, t.code, t.name, m.label, m.amount, m.months, m.source, t.private
         FROM expense_models m JOIN expense_types t ON t.id = m.type_id
         WHERE m.active = 1 AND m.since <= ?1 ORDER BY t.sort, m.id",
    )?;
    let models = stmt
        .query_map([month], |r| {
            Ok((
                Reminder {
                    model_id: r.get(0)?,
                    month: month.to_string(),
                    type_id: r.get(1)?,
                    type_code: r.get(2)?,
                    type_name: r.get(3)?,
                    label: r.get(4)?,
                    amount: r.get(5)?,
                    months: r.get(6)?,
                    source: r.get(7)?,
                },
                r.get::<_, bool>(8)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut paid = conn.prepare(
        "SELECT first_month, months FROM expenses
         WHERE cancelled_at IS NULL AND (model_id = ?1 OR (model_id IS NULL AND type_id = ?2 AND amount = ?3)) AND first_month <= ?4 AND first_month >= ?5",
    )?;
    let mut out = Vec::new();
    for (m, private) in models {
        if private && !user.is_admin() {
            continue;
        }
        let covers = paid
            .query_map(params![m.model_id, m.type_id, m.amount, month, month_name(index - MAX_MONTHS)], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut covered = false;
        for (first, months) in covers {
            covered |= index < month_index(&first)? + months;
        }
        if !covered {
            out.push(m);
        }
    }
    Ok(out)
}

/// Ne plus rappeler cette dépense.
pub fn stop_reminder(conn: &Connection, user: &SessionUser, id: i64) -> AppResult<()> {
    let found: Option<(String, bool)> = conn
        .query_row(
            "SELECT COALESCE(m.label, t.name), t.private FROM expense_models m JOIN expense_types t ON t.id = m.type_id WHERE m.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((label, _)) = found.filter(|(_, private)| !private || user.is_admin()) else {
        return Err(crate::error::AppError::NotFound("Rappel"));
    };
    conn.execute("UPDATE expense_models SET active = 0 WHERE id = ?1", [id])?;
    audit::log(conn, user, "Rappel de dépense arrêté", "expense", Some(id), label)
}

// ───────────────────────────── Sorties de caisse à classer ─────────────────────────────

#[derive(Debug, Serialize)]
pub struct UnclassifiedOut {
    pub id: i64,
    pub amount: i64,
    pub reason: String,
    pub user_name: Option<String>,
    pub created_at: String,
}

/// Sorties d'espèces dont l'usage n'est pas connu, entre deux dates (administrateur).
pub fn unclassified(conn: &Connection, from: &str, to: &str) -> AppResult<Vec<UnclassifiedOut>> {
    let mut stmt = conn.prepare(
        "SELECT m.id, m.amount, m.reason, u.full_name, m.created_at
         FROM cash_movements m LEFT JOIN users u ON u.id = m.user_id
         WHERE m.kind = 'out' AND m.purpose IS NULL AND m.created_at >= ?1 AND m.created_at < date(?2, '+1 day')
         ORDER BY m.id DESC LIMIT 500",
    )?;
    let rows = stmt.query_map(params![from, to], |r| {
        Ok(UnclassifiedOut { id: r.get(0)?, amount: r.get(1)?, reason: r.get(2)?, user_name: r.get(3)?, created_at: r.get(4)? })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

#[derive(Debug, Deserialize)]
pub struct ClassifyInput {
    pub movement_id: i64,
    pub purpose: String,
    pub type_id: Option<i64>,
    pub months: Option<i64>,
}

/// Donne son usage à une ancienne sortie. Seule une dépense compte dans le bénéfice ; un paiement de fournisseur classé
/// ainsi ne change pas la dette, car les réceptions de l'époque sont déjà considérées comme payées.
pub fn classify(conn: &mut Connection, user: &SessionUser, input: ClassifyInput) -> AppResult<()> {
    if !cash::PURPOSES.contains(&input.purpose.as_str()) {
        return invalid("Choisissez à quoi sert cette sortie.");
    }
    let tx = conn.transaction()?;
    let found: Option<(i64, String, String)> = tx
        .query_row(
            "SELECT amount, reason, created_at FROM cash_movements WHERE id = ?1 AND kind = 'out' AND purpose IS NULL",
            [input.movement_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((amount, reason, created_at)) = found else {
        return invalid("Cette sortie est déjà classée : rechargez la liste.");
    };
    tx.execute("UPDATE cash_movements SET purpose = ?1 WHERE id = ?2", params![input.purpose, input.movement_id])?;
    if input.purpose == "expense" {
        record(
            &tx,
            user,
            NewExpense {
                type_id: input.type_id.unwrap_or(0),
                amount,
                spent_on: created_at.get(..10).unwrap_or(""),
                first_month: None,
                months: input.months,
                source: "till",
                note: Some(&reason),
                photo_id: None,
                model_id: None,
                cash_movement_id: Some(input.movement_id),
            },
        )?;
    } else {
        audit::log(&tx, user, "Sortie de caisse classée", "cash_movement", Some(input.movement_id), format!("{amount} — {reason}"))?;
    }
    tx.commit()?;
    Ok(())
}
