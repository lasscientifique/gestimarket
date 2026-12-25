//! Bénéfice net d'un mois ou d'une année (0.48), réservé à l'administrateur.
//!
//! Ventes nettes hors TVA − coût des marchandises vendues = marge brute (la même que dans les rapports) ; puis on
//! retire les produits perdus, les manquants d'inventaire, les écarts de caisse, les bonus fidélité utilisés et les
//! dépenses. Payer un fournisseur ou verser à la banque ne change rien. Le bénéfice n'est pas l'argent en caisse :
//! les dettes, le stock et les fonds des clients sont donnés à côté.

use chrono::{Datelike, Local, NaiveDate};
use rusqlite::{params, Connection};
use serde::Serialize;

use crate::error::{invalid, AppResult};
use crate::services::{expenses, reports, stock, suppliers};
use crate::state::SessionUser;

/// Chiffres d'une période, du chiffre d'affaires au bénéfice net.
#[derive(Debug, Default, Clone, Serialize)]
pub struct Figures {
    /// Ventes moins retours, taxes comprises.
    pub revenue: i64,
    pub tax_total: i64,
    pub cost_total: i64,
    pub gross_margin: i64,
    /// Casse, péremption, vol : au prix d'achat.
    pub losses: i64,
    /// Écarts d'inventaire au prix d'achat (négatif : manquants).
    pub inventory: i64,
    /// Écarts des caisses clôturées (négatif : manquants).
    pub cash_difference: i64,
    pub loyalty_used: i64,
    pub expenses_total: i64,
    pub net: i64,
}

#[derive(Debug, Serialize)]
pub struct MonthLine {
    pub month: String,
    #[serde(flatten)]
    pub figures: Figures,
}

#[derive(Debug, Serialize)]
pub struct NoCost {
    pub product_id: i64,
    pub name: String,
    pub revenue: i64,
}

#[derive(Debug, Serialize)]
pub struct ProfitReport {
    /// « 2026-12 » ou « 2026 ».
    pub period: String,
    pub from: String,
    pub to: String,
    #[serde(flatten)]
    pub figures: Figures,
    /// Part du coût des ventes due aux articles rendus abîmés.
    pub damaged_cost: i64,
    pub expenses: Vec<expenses::TypeTotal>,
    /// Payé, mais ne diminue pas le bénéfice (TVA reversée : elle est déjà retirée des ventes).
    pub outside: Vec<expenses::TypeTotal>,
    /// Une ligne par mois (année seulement).
    pub months: Vec<MonthLine>,
    /// Vrai : la période est terminée.
    pub finished: bool,
    /// Dépenses habituelles pas encore enregistrées.
    pub missing: Vec<expenses::Reminder>,
    /// Sorties de caisse dont l'usage n'est pas connu.
    pub unclassified_count: i64,
    pub unclassified_total: i64,
    /// Produits vendus sans prix d'achat : le bénéfice est trop haut.
    pub no_cost: Vec<NoCost>,
    pub no_cost_count: i64,
    pub no_cost_total: i64,
    /// Articles libres vendus : leur gain n'est pas connu, le bénéfice est trop bas.
    pub free_total: i64,
    // Situation d'aujourd'hui, à côté du bénéfice.
    pub customers_debt: i64,
    pub customers_funds: i64,
    pub suppliers_owed: i64,
    pub suppliers_advance: i64,
    pub stock_value: i64,
}

fn month_bounds(index: i64) -> AppResult<(NaiveDate, NaiveDate)> {
    let first = |i: i64| NaiveDate::from_ymd_opt(i.div_euclid(12) as i32, i.rem_euclid(12) as u32 + 1, 1);
    match (first(index), first(index + 1)) {
        (Some(a), Some(b)) => Ok((a, b - chrono::Duration::days(1))),
        _ => invalid("Mois invalide."),
    }
}

/// Chiffres des mois `from` à `to` (numéros de mois), et leurs dépenses par type.
fn figures(conn: &Connection, from: i64, to: i64) -> AppResult<(Figures, Vec<expenses::TypeTotal>, i64)> {
    let (start, end) = (month_bounds(from)?.0.to_string(), month_bounds(to)?.1.to_string());
    let sum = |sql: &str| -> AppResult<i64> { Ok(conn.query_row(sql, params![start, end], |r| r.get(0))?) };
    let net = reports::net_figures(conn, &start, &end)?;
    // Le prix d'achat est noté sur chaque perte depuis la 0.48 ; avant, celui d'aujourd'hui.
    let losses = sum(
        "SELECT COALESCE(CAST(ROUND(SUM(-m.quantity * COALESCE(NULLIF(m.unit_cost, 0), p.purchase_price))) AS INTEGER), 0)
         FROM stock_movements m JOIN products p ON p.id = m.product_id
         WHERE m.kind = 'loss' AND m.created_at >= ?1 AND m.created_at < date(?2, '+1 day')",
    )?;
    let inventory = sum(
        "SELECT COALESCE(CAST(ROUND(SUM(x.diff * x.cost)) AS INTEGER), 0) FROM (
            SELECT SUM(c.quantity) - MIN(c.stock_at) AS diff, COALESCE(MIN(c.unit_cost), 0) AS cost
              FROM inventory_counts c JOIN inventories i ON i.id = c.inventory_id
             WHERE c.applied = 1 AND i.status = 'applied' AND i.in_profit = 1 AND i.closed_at >= ?1 AND i.closed_at < date(?2, '+1 day')
             GROUP BY c.inventory_id, c.product_id, c.variant_id) x",
    )?;
    let cash_difference = sum(
        "SELECT COALESCE(SUM(difference), 0) FROM cash_sessions
         WHERE status = 'closed' AND closed_at >= ?1 AND closed_at < date(?2, '+1 day')",
    )?;
    let loyalty_used = sum(
        "SELECT COALESCE(SUM(sp.amount), 0) FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
         WHERE sp.method = 'loyalty' AND s.status = 'completed' AND s.created_at >= ?1 AND s.created_at < date(?2, '+1 day')",
    )? - sum(
        "SELECT COALESCE(SUM(loyalty_refund), 0) FROM returns WHERE created_at >= ?1 AND created_at < date(?2, '+1 day')",
    )?;
    let types = expenses::by_type(conn, from, to, true)?;
    let expenses_total = types.iter().filter(|t| t.in_profit).map(|t| t.amount).sum::<i64>();
    let gross_margin = net.revenue - net.tax - net.cost;
    let f = Figures {
        revenue: net.revenue,
        tax_total: net.tax,
        cost_total: net.cost,
        gross_margin,
        losses,
        inventory,
        cash_difference,
        loyalty_used,
        expenses_total,
        net: gross_margin - losses + inventory + cash_difference - loyalty_used - expenses_total,
    };
    Ok((f, types, net.damaged_cost))
}

/// Bénéfice d'un mois (« AAAA-MM ») ou d'une année (« AAAA »).
pub fn report(conn: &Connection, user: &SessionUser, period: &str) -> AppResult<ProfitReport> {
    let year = period.len() == 4;
    let first = expenses::month_index(&if year { format!("{period}-01") } else { period.to_string() })?;
    let last = if year { first + 11 } else { first };
    let (start, end) = (month_bounds(first)?.0, month_bounds(last)?.1);
    let today = Local::now().date_naive();
    let current = today.year() as i64 * 12 + today.month0() as i64;
    let (from, to) = (start.to_string(), end.to_string());

    // Année en cours : jusqu'à ce mois-ci (un loyer payé d'avance ne pèse pas avant l'heure).
    let (figures_total, types, damaged_cost) = figures(conn, first, last.min(current).max(first))?;
    let mut months = Vec::new();
    let mut missing = Vec::new();
    for m in first..=last.min(current) {
        let month = expenses::month_name(m);
        missing.extend(expenses::reminders(conn, user, &month)?);
        if year {
            months.push(MonthLine { month, figures: figures(conn, m, m)?.0 });
        }
    }
    let (unclassified_count, unclassified_total) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(amount), 0) FROM cash_movements
         WHERE kind = 'out' AND purpose IS NULL AND created_at >= ?1 AND created_at < date(?2, '+1 day')",
        params![from, to],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut stmt = conn.prepare(
        "SELECT si.product_id, p.name, SUM(si.total) FROM sale_items si
         JOIN sales s ON s.id = si.sale_id JOIN products p ON p.id = si.product_id
         WHERE s.status = 'completed' AND si.unit_cost = 0 AND si.total > 0 AND p.is_system = 0
           AND s.created_at >= ?1 AND s.created_at < date(?2, '+1 day')
         GROUP BY si.product_id ORDER BY 3 DESC",
    )?;
    let mut no_cost = stmt
        .query_map(params![from, to], |r| Ok(NoCost { product_id: r.get(0)?, name: r.get(1)?, revenue: r.get(2)? }))?
        .collect::<Result<Vec<_>, _>>()?;
    let (no_cost_count, no_cost_total) = (no_cost.len() as i64, no_cost.iter().map(|n| n.revenue).sum());
    no_cost.truncate(20);
    let free_total: i64 = conn.query_row(
        "SELECT (SELECT COALESCE(SUM(si.total), 0) FROM sale_items si JOIN sales s ON s.id = si.sale_id
                  WHERE s.status = 'completed' AND si.unit_cost > 0 AND si.product_id IN (SELECT id FROM products WHERE is_system = 1)
                    AND s.created_at >= ?1 AND s.created_at < date(?2, '+1 day'))
              - (SELECT COALESCE(SUM(ri.total), 0) FROM return_items ri JOIN returns r ON r.id = ri.return_id
                  WHERE ri.cost > 0 AND ri.product_id IN (SELECT id FROM products WHERE is_system = 1)
                    AND r.created_at >= ?1 AND r.created_at < date(?2, '+1 day'))",
        params![from, to],
        |r| r.get(0),
    )?;
    let (customers_debt, customers_funds) = conn.query_row(
        "SELECT COALESCE(SUM(CASE WHEN balance > 0 THEN balance END), 0), COALESCE(SUM(CASE WHEN balance < 0 THEN -balance END), 0) FROM customers",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let due = suppliers::due(conn)?;
    let (expenses, outside) = types.into_iter().partition(|t| t.in_profit);
    Ok(ProfitReport {
        period: period.to_string(),
        from,
        to,
        figures: figures_total,
        damaged_cost,
        expenses,
        outside,
        months,
        finished: end < today,
        missing,
        unclassified_count,
        unclassified_total,
        no_cost,
        no_cost_count,
        no_cost_total,
        free_total: free_total.max(0),
        customers_debt,
        customers_funds,
        suppliers_owed: due.owed,
        suppliers_advance: due.advance,
        stock_value: stock::summary(conn)?.value_cost,
    })
}
