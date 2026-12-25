use std::collections::HashMap;

use chrono::{Duration, Local, NaiveDate};
use rusqlite::{params, Connection};
use serde::Serialize;

use crate::error::{invalid, AppResult};
use crate::services::sales::{self, Sale, SaleFilter};
use crate::services::{expenses, stock, suppliers};
use crate::state::SessionUser;

#[derive(Debug, Serialize)]
pub struct DayPoint {
    pub date: String,
    pub revenue: i64,
    pub margin: i64,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct TopProduct {
    pub product_id: i64,
    pub name: String,
    pub unit: String,
    pub quantity: f64,
    pub revenue: i64,
    pub margin: i64,
}

#[derive(Debug, Serialize)]
pub struct LowStockItem {
    pub id: i64,
    pub name: String,
    pub unit: String,
    pub stock: f64,
    pub min_stock: f64,
}

#[derive(Debug, Serialize)]
pub struct Dashboard {
    /// Chiffres nets : les retours du jour (ou du mois) sont déjà déduits. Les marges sont hors TVA.
    pub today_revenue: i64,
    pub today_margin: i64,
    pub today_count: i64,
    pub yesterday_revenue: i64,
    pub month_revenue: i64,
    pub month_margin: i64,
    pub month_count: i64,
    /// TVA du mois, comprise dans le chiffre d'affaires et déjà retirée de la marge.
    pub month_tax: i64,
    /// Montant rendu aux clients, déjà déduit ci-dessus.
    pub today_returns: i64,
    pub month_returns: i64,
    pub customers_debt: i64,
    /// Fonds déposés par les clients (argent gardé pour eux).
    pub customers_funds: i64,
    pub stock: stock::StockSummary,
    pub daily: Vec<DayPoint>,
    pub top_products: Vec<TopProduct>,
    pub low_stock: Vec<LowStockItem>,
    pub expiring: Vec<ExpiringItem>,
    pub today_payments: Vec<Breakdown>,
    /// Argent rendu aujourd'hui par moyen de remboursement (les encaissements ci-dessus restent bruts).
    pub today_refunds: Vec<Breakdown>,
    pub recent_sales: Vec<Sale>,
    /// Ce que la boutique doit aux fournisseurs, en retard ou à payer dans les 7 jours.
    pub suppliers_due: suppliers::Due,
    /// Dépenses habituelles pas encore enregistrées ce mois-ci.
    pub expense_reminders: Vec<expenses::Reminder>,
}

#[derive(Debug, Serialize)]
pub struct ExpiringItem {
    pub id: i64,
    pub name: String,
    pub unit: String,
    pub stock: f64,
    pub expiry_date: String,
    pub days_left: i64,
}

/// Retours d'une période, comptés le jour où l'article est rendu (comme le rapport Z).
#[derive(Debug, Default, Clone, Copy)]
struct ReturnTotals {
    count: i64,
    total: i64,
    tax: i64,
    /// Coût des articles remis en rayon : ils peuvent être revendus.
    cost_back: i64,
    /// Coût des articles abîmés : perdu pour la boutique.
    damaged_cost: i64,
}

fn return_totals(conn: &Connection, from: &str, to: &str) -> AppResult<ReturnTotals> {
    let (count, total, tax) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(total), 0), COALESCE(SUM(tax_total), 0)
         FROM returns WHERE created_at >= ?1 AND created_at < date(?2, '+1 day')",
        params![from, to],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let (cost_back, damaged_cost) = conn.query_row(
        "SELECT COALESCE(SUM(CASE WHEN ri.restock = 1 THEN ri.cost ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN ri.restock = 1 THEN 0 ELSE ri.cost END), 0)
         FROM returns r JOIN return_items ri ON ri.return_id = r.id
         WHERE r.created_at >= ?1 AND r.created_at < date(?2, '+1 day')",
        params![from, to],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(ReturnTotals { count, total, tax, cost_back, damaged_cost })
}

/// Chiffres nets d'une période pour le calcul du bénéfice : retours déduits, coût hors TVA.
pub(crate) struct NetFigures {
    pub revenue: i64,
    pub tax: i64,
    pub cost: i64,
    pub damaged_cost: i64,
}

pub(crate) fn net_figures(conn: &Connection, from: &str, to: &str) -> AppResult<NetFigures> {
    let (total, tax, cost): (i64, i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(total), 0), COALESCE(SUM(tax_total), 0), COALESCE(SUM(cost_total), 0)
         FROM sales WHERE status = 'completed' AND created_at >= ?1 AND created_at < date(?2, '+1 day')",
        params![from, to],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let back = return_totals(conn, from, to)?;
    Ok(NetFigures { revenue: total - back.total, tax: tax - back.tax, cost: cost - back.cost_back, damaged_cost: back.damaged_cost })
}

/// Chiffres nets d'une période [from, to] (dates incluses). La marge est hors TVA : la taxe payée par le client
/// revient à l'État, elle n'est pas un gain.
struct Totals {
    revenue: i64,
    margin: i64,
    count: i64,
    returns: i64,
}

fn totals(conn: &Connection, from: &str, to: &str) -> AppResult<Totals> {
    let (gross, gross_margin, count): (i64, i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(total), 0), COALESCE(SUM(total - tax_total - cost_total), 0), COUNT(*)
         FROM sales WHERE status = 'completed' AND created_at >= ?1 AND created_at < date(?2, '+1 day')",
        params![from, to],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let back = return_totals(conn, from, to)?;
    Ok(Totals {
        revenue: gross - back.total,
        margin: gross_margin - (back.total - back.tax - back.cost_back),
        count,
        returns: back.total,
    })
}

/// Marge perdue par un retour `r` : tout le montant rendu hors TVA, moins le coût des articles remis en rayon.
const RETURN_MARGIN: &str =
    "(r.total - r.tax_total - COALESCE((SELECT SUM(ri.cost) FROM return_items ri WHERE ri.return_id = r.id AND ri.restock = 1), 0))";

fn by_day(conn: &Connection, from: NaiveDate, to: NaiveDate) -> AppResult<Vec<DayPoint>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT day, SUM(amount), SUM(margin), SUM(n) FROM (
            SELECT date(s.created_at) AS day, s.total AS amount, s.total - s.tax_total - s.cost_total AS margin, 1 AS n
              FROM sales s WHERE s.status = 'completed' AND s.created_at >= ?1 AND s.created_at < date(?2, '+1 day')
            UNION ALL
            SELECT date(r.created_at), -r.total, -{RETURN_MARGIN}, 0
              FROM returns r WHERE r.created_at >= ?1 AND r.created_at < date(?2, '+1 day')
         ) GROUP BY day"
    ))?;
    let mut map: HashMap<String, (i64, i64, i64)> = HashMap::new();
    let rows = stmt.query_map(params![from.to_string(), to.to_string()], |r| {
        Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?, r.get(3)?)))
    })?;
    for row in rows {
        let (d, v) = row?;
        map.insert(d, v);
    }
    let mut out = Vec::new();
    let mut d = from;
    while d <= to {
        let key = d.to_string();
        let (revenue, margin, count) = map.get(&key).copied().unwrap_or((0, 0, 0));
        out.push(DayPoint { date: key, revenue, margin, count });
        d += Duration::days(1);
    }
    Ok(out)
}

/// Part du total payé d'une ligne de vente (remise du ticket répartie au prorata des lignes).
const ALLOCATED: &str = "si.total * CASE WHEN s.subtotal > 0 THEN CAST(s.total AS REAL) / s.subtotal ELSE 0 END";

/// Coût d'une ligne vendue, hors TVA. Article libre : son prix d'achat est inconnu, son coût vaut ce que le client
/// a payé hors TVA (sa marge n'est pas comptée).
const LINE_COST: &str = "CASE WHEN si.unit_cost > 0 AND si.product_id IN (SELECT id FROM products WHERE is_system = 1)
                          THEN si.total * 100.0 / (100.0 + si.tax_rate)
                          ELSE COALESCE(si.base_quantity, si.quantity) * si.unit_cost END";

/// Lignes vendues, et lignes rendues en négatif, de la période ?1 à ?2 : product_id, sale_id (vide pour un
/// retour), price_kind, qty (unités de base), amount (TVA comprise), margin (hors TVA).
pub(crate) fn net_lines() -> String {
    format!(
        "SELECT si.product_id AS product_id, s.id AS sale_id, si.price_kind AS price_kind,
                COALESCE(si.base_quantity, si.quantity) AS qty, {ALLOCATED} AS amount,
                ({ALLOCATED}) * 100.0 / (100.0 + si.tax_rate) - {LINE_COST} AS margin
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
          WHERE s.status = 'completed' AND s.created_at >= ?1 AND s.created_at < date(?2, '+1 day')
         UNION ALL
         SELECT ri.product_id, NULL, si.price_kind, -ri.base_quantity, -ri.total,
                -(ri.total - ri.tax - CASE WHEN ri.restock = 1 THEN ri.cost ELSE 0 END)
           FROM returns r
           JOIN return_items ri ON ri.return_id = r.id
           JOIN sale_items si ON si.id = ri.sale_item_id
          WHERE r.created_at >= ?1 AND r.created_at < date(?2, '+1 day')"
    )
}

fn top_products(conn: &Connection, from: &str, to: &str, limit: i64) -> AppResult<Vec<TopProduct>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT l.product_id, (SELECT name FROM products WHERE id = l.product_id), (SELECT unit FROM products WHERE id = l.product_id),
                SUM(l.qty), CAST(ROUND(SUM(l.amount)) AS INTEGER), CAST(ROUND(SUM(l.margin)) AS INTEGER)
         FROM ({}) l
         WHERE l.price_kind <> 'free'
         GROUP BY l.product_id HAVING SUM(l.qty) > 0.0001 ORDER BY 5 DESC LIMIT ?3",
        net_lines()
    ))?;
    let rows = stmt.query_map(params![from, to, limit], |r| {
        Ok(TopProduct {
            product_id: r.get(0)?,
            name: r.get(1)?,
            unit: r.get(2)?,
            quantity: r.get(3)?,
            revenue: r.get(4)?,
            margin: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// Encaissements par moyen de paiement (le crédit apparaît comme une ligne à part).
fn payments_breakdown(conn: &Connection, from: &str, to: &str) -> AppResult<Vec<Breakdown>> {
    breakdown(
        conn,
        "SELECT method, COUNT(DISTINCT sale_id), SUM(amount), 0 FROM (
            SELECT sp.method, sp.sale_id, sp.amount FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
             WHERE s.status = 'completed' AND s.created_at >= ?1 AND s.created_at < date(?2, '+1 day') AND sp.amount > 0
            UNION ALL
            SELECT 'credit', s.id, s.credit_amount FROM sales s
             WHERE s.status = 'completed' AND s.created_at >= ?1 AND s.created_at < date(?2, '+1 day') AND s.credit_amount > 0
         ) GROUP BY method ORDER BY 3 DESC",
        from,
        to,
    )
}

/// Argent rendu par moyen de remboursement (la part payée en bonus fidélité revient en bonus).
fn refunds_breakdown(conn: &Connection, from: &str, to: &str) -> AppResult<Vec<Breakdown>> {
    breakdown(
        conn,
        "SELECT method, COUNT(*), SUM(amount), 0 FROM (
            SELECT r.refund_method AS method, r.total - r.loyalty_refund AS amount FROM returns r
             WHERE r.created_at >= ?1 AND r.created_at < date(?2, '+1 day')
            UNION ALL
            SELECT 'loyalty', r.loyalty_refund FROM returns r
             WHERE r.created_at >= ?1 AND r.created_at < date(?2, '+1 day')
         ) WHERE amount > 0 GROUP BY method ORDER BY 3 DESC",
        from,
        to,
    )
}

pub fn dashboard(conn: &Connection, user: &SessionUser) -> AppResult<Dashboard> {
    let today = Local::now().date_naive();
    let today_s = today.to_string();
    let yesterday = (today - Duration::days(1)).to_string();
    let month_start = today.format("%Y-%m-01").to_string();

    let day = totals(conn, &today_s, &today_s)?;
    let month = totals(conn, &month_start, &today_s)?;
    let customers_debt: i64 = conn.query_row(
        "SELECT COALESCE(SUM(balance), 0) FROM customers WHERE balance > 0",
        [],
        |r| r.get(0),
    )?;
    // Fonds déposés par les clients : argent gardé pour eux (pas du chiffre d'affaires).
    let customers_funds: i64 = conn.query_row(
        "SELECT COALESCE(SUM(-balance), 0) FROM customers WHERE balance < 0",
        [],
        |r| r.get(0),
    )?;

    let mut stmt = conn.prepare(
        "SELECT id, name, unit, stock, min_stock FROM products
         WHERE active = 1 AND track_stock = 1 AND stock <= min_stock
         ORDER BY (stock - min_stock), name LIMIT 10",
    )?;
    let low_stock = stmt
        .query_map([], |r| {
            Ok(LowStockItem { id: r.get(0)?, name: r.get(1)?, unit: r.get(2)?, stock: r.get(3)?, min_stock: r.get(4)? })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let alert_days = crate::services::settings::get_i64(conn, "expiry_alert_days")?.max(0);
    let mut stmt = conn.prepare(
        "SELECT id, name, unit, stock, expiry_date, CAST(julianday(expiry_date) - julianday(date('now', 'localtime')) AS INTEGER)
         FROM products
         WHERE active = 1 AND stock > 0 AND expiry_date IS NOT NULL AND expiry_date <> ''
           AND expiry_date <= date('now', 'localtime', ?1)
         ORDER BY expiry_date LIMIT 10",
    )?;
    let expiring = stmt
        .query_map([format!("+{alert_days} days")], |r| {
            Ok(ExpiringItem { id: r.get(0)?, name: r.get(1)?, unit: r.get(2)?, stock: r.get(3)?, expiry_date: r.get(4)?, days_left: r.get(5)? })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let seven_days_ago = (today - Duration::days(6)).to_string();
    Ok(Dashboard {
        today_revenue: day.revenue,
        today_margin: day.margin,
        today_count: day.count,
        yesterday_revenue: totals(conn, &yesterday, &yesterday)?.revenue,
        month_revenue: month.revenue,
        month_margin: month.margin,
        month_count: month.count,
        month_tax: net_figures(conn, &month_start, &today_s)?.tax,
        today_returns: day.returns,
        month_returns: month.returns,
        customers_debt,
        customers_funds,
        stock: stock::summary(conn)?,
        daily: by_day(conn, today - Duration::days(13), today)?,
        top_products: top_products(conn, &seven_days_ago, &today_s, 6)?,
        low_stock,
        expiring,
        today_payments: payments_breakdown(conn, &today_s, &today_s)?,
        today_refunds: refunds_breakdown(conn, &today_s, &today_s)?,
        recent_sales: sales::list_sales(conn, &SaleFilter { limit: Some(8), ..Default::default() })?,
        suppliers_due: suppliers::due(conn)?,
        expense_reminders: expenses::reminders(conn, user, &expenses::this_month())?,
    })
}

#[derive(Debug, Serialize)]
pub struct Breakdown {
    pub label: String,
    pub count: i64,
    pub amount: i64,
    pub margin: i64,
}

/// Bilan d'une journée, envoyé le soir au propriétaire.
#[derive(Debug, Serialize)]
pub struct DaySummary {
    pub date: String,
    pub gross_sales: i64,
    pub sales_count: i64,
    pub returns_count: i64,
    pub returns_total: i64,
    /// Chiffres nets des retours.
    pub revenue: i64,
    pub margin: i64,
    pub payments: Vec<Breakdown>,
    pub refunds: Vec<Breakdown>,
    /// Versements reçus des clients (dettes remboursées, fonds déposés).
    pub customer_payments: i64,
    /// Caisses clôturées ce jour et total de leurs écarts ; caisses encore ouvertes.
    pub closed_sessions: i64,
    pub cash_difference: i64,
    pub open_sessions: i64,
    /// Ruptures de stock à l'instant présent : nombre, et les 5 plus récentes.
    pub out_of_stock_count: i64,
    pub out_of_stock: Vec<String>,
    /// Dépenses payées ce jour (salaires compris : ce bilan est pour l'administrateur).
    pub expenses_count: i64,
    pub expenses_total: i64,
    pub suppliers_due: suppliers::Due,
}

pub fn day_summary(conn: &Connection, date: &str) -> AppResult<DaySummary> {
    let Ok(day) = NaiveDate::parse_from_str(date, "%Y-%m-%d") else {
        return invalid("Dates invalides.");
    };
    let day = day.to_string();
    let t = totals(conn, &day, &day)?;
    let back = return_totals(conn, &day, &day)?;
    let customer_payments = conn.query_row(
        "SELECT COALESCE(SUM(amount), 0) FROM customer_payments
         WHERE kind = 'payment' AND created_at >= ?1 AND created_at < date(?1, '+1 day')",
        [&day],
        |r| r.get(0),
    )?;
    let (closed_sessions, cash_difference) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(difference), 0) FROM cash_sessions
         WHERE status = 'closed' AND closed_at >= ?1 AND closed_at < date(?1, '+1 day')",
        [&day],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let open_sessions = conn.query_row(
        "SELECT COUNT(*) FROM cash_sessions WHERE status = 'open' AND opened_at < date(?1, '+1 day')",
        [&day],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT name FROM products WHERE active = 1 AND is_system = 0 AND track_stock = 1 AND stock <= 0
         ORDER BY updated_at DESC, id DESC LIMIT 5",
    )?;
    let out_of_stock = stmt.query_map([], |r| r.get(0))?.collect::<Result<Vec<String>, _>>()?;
    let (expenses_count, expenses_total) = expenses::paid_on(conn, &day)?;
    Ok(DaySummary {
        expenses_count,
        expenses_total,
        suppliers_due: suppliers::due(conn)?,
        gross_sales: t.revenue + back.total,
        sales_count: t.count,
        returns_count: back.count,
        returns_total: back.total,
        revenue: t.revenue,
        margin: t.margin,
        payments: payments_breakdown(conn, &day, &day)?,
        refunds: refunds_breakdown(conn, &day, &day)?,
        customer_payments,
        closed_sessions,
        cash_difference,
        open_sessions,
        out_of_stock_count: stock::summary(conn)?.out_of_stock_count,
        out_of_stock,
        date: day,
    })
}

/// Remises d'un caissier sur la période : ventes concernées, montant (lignes + ticket), validées par un responsable.
#[derive(Debug, Serialize)]
pub struct DiscountRow {
    pub label: String,
    pub count: i64,
    pub amount: i64,
    pub approved: i64,
}

#[derive(Debug, Serialize)]
pub struct SalesReport {
    pub from: String,
    pub to: String,
    /// Ventes de la période, avant les retours.
    pub gross_sales: i64,
    /// Retours enregistrés dans la période (même pour une vente plus ancienne).
    pub returns_count: i64,
    pub returns_total: i64,
    /// Coût d'achat des articles rendus abîmés (perdu).
    pub damaged_cost: i64,
    /// Chiffre d'affaires net : ventes moins retours. TVA, coût et marge sont nets aussi.
    pub revenue: i64,
    pub sales_count: i64,
    pub discount_total: i64,
    pub tax_total: i64,
    pub cost_total: i64,
    pub margin: i64,
    pub credit_total: i64,
    pub cancelled_count: i64,
    pub cancelled_total: i64,
    pub purchases_total: i64,
    pub customer_payments_total: i64,
    /// Articles libres (vendus sans fiche produit) : montant et nombre de lignes ; leur marge n'est pas comptée.
    pub free_total: i64,
    pub free_lines: i64,
    pub by_day: Vec<DayPoint>,
    /// Encaissements bruts ; l'argent rendu est dans `refunds`.
    pub by_payment: Vec<Breakdown>,
    pub refunds: Vec<Breakdown>,
    pub by_category: Vec<Breakdown>,
    pub by_user: Vec<Breakdown>,
    pub discounts_by_user: Vec<DiscountRow>,
    pub top_products: Vec<TopProduct>,
}

fn breakdown(conn: &Connection, sql: &str, from: &str, to: &str) -> AppResult<Vec<Breakdown>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params![from, to], |r| {
        Ok(Breakdown { label: r.get(0)?, count: r.get(1)?, amount: r.get(2)?, margin: r.get(3)? })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn sales_report(conn: &Connection, from: &str, to: &str) -> AppResult<SalesReport> {
    let parse = |s: &str| NaiveDate::parse_from_str(s, "%Y-%m-%d");
    let (Ok(from_d), Ok(to_d)) = (parse(from), parse(to)) else {
        return invalid("Dates invalides.");
    };
    if from_d > to_d {
        return invalid("La date de début doit précéder la date de fin.");
    }
    if (to_d - from_d).num_days() > 366 * 3 {
        return invalid("Période trop longue (3 ans maximum).");
    }
    let period = "s.created_at >= ?1 AND s.created_at < date(?2, '+1 day')";

    let (gross_sales, sales_count, discount_total, tax_total, cost_total, credit_total): (i64, i64, i64, i64, i64, i64) =
        conn.query_row(
            &format!(
                "SELECT COALESCE(SUM(total), 0), COUNT(*), COALESCE(SUM(discount), 0), COALESCE(SUM(tax_total), 0),
                        COALESCE(SUM(cost_total), 0), COALESCE(SUM(credit_amount), 0)
                 FROM sales s WHERE s.status = 'completed' AND {period}"
            ),
            params![from, to],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )?;
    let back = return_totals(conn, from, to)?;
    let revenue = gross_sales - back.total;
    let tax_total = tax_total - back.tax;
    // Un article abîmé ne revient pas en rayon : son coût reste une charge.
    let cost_total = cost_total - back.cost_back;
    // Remises sur les lignes (en plus de la remise du ticket, comptée ci-dessus).
    let line_discounts: i64 = conn.query_row(
        &format!(
            "SELECT COALESCE(SUM(si.discount), 0) FROM sale_items si JOIN sales s ON s.id = si.sale_id
             WHERE s.status = 'completed' AND {period}"
        ),
        params![from, to],
        |r| r.get(0),
    )?;
    let discount_total = discount_total + line_discounts;
    let mut stmt = conn.prepare(&format!(
        "SELECT u.full_name, COUNT(*),
                SUM(s.discount + COALESCE((SELECT SUM(si.discount) FROM sale_items si WHERE si.sale_id = s.id), 0)),
                SUM(CASE WHEN s.discount_approved_by IS NOT NULL AND s.discount_approved_by <> s.user_id THEN 1 ELSE 0 END)
         FROM sales s JOIN users u ON u.id = s.user_id
         WHERE s.status = 'completed' AND {period}
           AND (s.discount > 0 OR EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.discount > 0))
         GROUP BY s.user_id ORDER BY 3 DESC"
    ))?;
    let discounts_by_user = stmt
        .query_map(params![from, to], |r| Ok(DiscountRow { label: r.get(0)?, count: r.get(1)?, amount: r.get(2)?, approved: r.get(3)? }))?
        .collect::<Result<Vec<_>, _>>()?;
    let (cancelled_count, cancelled_total): (i64, i64) = conn.query_row(
        &format!("SELECT COUNT(*), COALESCE(SUM(total), 0) FROM sales s WHERE s.status = 'cancelled' AND {period}"),
        params![from, to],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let purchases_total: i64 = conn.query_row(
        "SELECT COALESCE(SUM(total - (SELECT COALESCE(SUM(r.total), 0) FROM purchase_returns r WHERE r.purchase_id = s.id)), 0)
         FROM purchases s WHERE s.created_at >= ?1 AND s.created_at < date(?2, '+1 day')",
        params![from, to],
        |r| r.get(0),
    )?;
    let customer_payments_total: i64 = conn.query_row(
        "SELECT COALESCE(SUM(amount), 0) FROM customer_payments s WHERE s.created_at >= ?1 AND s.created_at < date(?2, '+1 day')",
        params![from, to],
        |r| r.get(0),
    )?;

    let (free_total, free_lines): (i64, i64) = conn.query_row(
        &format!(
            "SELECT COALESCE(SUM(si.total), 0), COUNT(*) FROM sale_items si JOIN sales s ON s.id = si.sale_id
             WHERE s.status = 'completed' AND si.price_kind = 'free' AND {period}"
        ),
        params![from, to],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let free_back: i64 = conn.query_row(
        "SELECT COALESCE(SUM(ri.total), 0) FROM returns r
         JOIN return_items ri ON ri.return_id = r.id
         JOIN sale_items si ON si.id = ri.sale_item_id
         WHERE si.price_kind = 'free' AND r.created_at >= ?1 AND r.created_at < date(?2, '+1 day')",
        params![from, to],
        |r| r.get(0),
    )?;

    let by_payment = payments_breakdown(conn, from, to)?;
    let by_category = breakdown(
        conn,
        &format!(
            "SELECT COALESCE(c.name, CASE WHEN p.is_system = 1 THEN 'Articles libres' ELSE 'Sans catégorie' END), COUNT(DISTINCT l.sale_id),
                    CAST(ROUND(SUM(l.amount)) AS INTEGER), CAST(ROUND(SUM(l.margin)) AS INTEGER)
             FROM ({}) l
             LEFT JOIN products p ON p.id = l.product_id
             LEFT JOIN categories c ON c.id = p.category_id
             GROUP BY c.id, p.is_system ORDER BY 3 DESC",
            net_lines()
        ),
        from,
        to,
    )?;
    let by_user = breakdown(
        conn,
        &format!(
            // Un retour est retiré au caissier qui avait fait la vente.
            "SELECT u.full_name, SUM(x.n), SUM(x.amount), SUM(x.margin) FROM (
                SELECT s.user_id AS user_id, 1 AS n, s.total AS amount, s.total - s.tax_total - s.cost_total AS margin
                  FROM sales s WHERE s.status = 'completed' AND {period}
                UNION ALL
                SELECT s.user_id, 0, -r.total, -{RETURN_MARGIN}
                  FROM returns r JOIN sales s ON s.id = r.sale_id
                 WHERE r.created_at >= ?1 AND r.created_at < date(?2, '+1 day')
             ) x JOIN users u ON u.id = x.user_id
             GROUP BY x.user_id ORDER BY 3 DESC"
        ),
        from,
        to,
    )?;

    Ok(SalesReport {
        from: from.to_string(),
        to: to.to_string(),
        gross_sales,
        returns_count: back.count,
        returns_total: back.total,
        damaged_cost: back.damaged_cost,
        revenue,
        sales_count,
        discount_total,
        tax_total,
        cost_total,
        margin: revenue - tax_total - cost_total,
        credit_total,
        cancelled_count,
        cancelled_total,
        purchases_total,
        customer_payments_total,
        free_total: free_total - free_back,
        free_lines,
        by_day: by_day(conn, from_d, to_d)?,
        by_payment,
        refunds: refunds_breakdown(conn, from, to)?,
        by_category,
        by_user,
        discounts_by_user,
        top_products: top_products(conn, from, to, 30)?,
    })
}
