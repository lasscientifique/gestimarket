import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, Printer } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { monthLabel, thisMonth, typeName } from "../lib/expenses";
import { exportCsv } from "../lib/files";
import { csvMoney, dateOnly, fromMinor, money, percent, toCsv } from "../lib/format";
import { printHtml } from "../lib/receipt";
import type { ProfitFigures, ProfitReport } from "../types";
import { locale, tl } from "../lib/i18n";
import { PeriodPicker } from "./Money";
import { Loading, StatCard } from "./ui";

const htmlEsc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Une ligne du calcul : libellé, montant signé, explication. */
type Row = { label: string; amount: number; strong?: boolean; hint?: string; sub?: boolean };

function rows(r: ProfitReport): Row[] {
  const f: ProfitFigures = r;
  return [
    { label: tl("Ventes, retours déduits"), amount: f.revenue },
    ...(f.tax_total ? [{ label: tl("TVA facturée aux clients"), amount: -f.tax_total, hint: tl("Elle revient à l'État.") }] : []),
    { label: tl("Coût des marchandises vendues"), amount: -f.cost_total, hint: r.damaged_cost ? tl("dont articles rendus abîmés : {0}", [money(r.damaged_cost)]) : undefined },
    { label: tl("Marge brute"), amount: f.gross_margin, strong: true },
    ...(f.losses ? [{ label: tl("Produits perdus (casse, péremption, vol)"), amount: -f.losses, hint: tl("Au prix d'achat.") }] : []),
    ...(f.inventory ? [{ label: tl("Écarts d'inventaire"), amount: f.inventory, hint: tl("Au prix d'achat.") }] : []),
    ...(f.cash_difference ? [{ label: tl("Écarts de caisse"), amount: f.cash_difference }] : []),
    ...(f.loyalty_used ? [{ label: tl("Bonus fidélité utilisés"), amount: -f.loyalty_used }] : []),
    { label: tl("Dépenses"), amount: -f.expenses_total },
    ...r.expenses.map((e) => ({ label: typeName(e.name, e.code), amount: -e.amount, sub: true })),
    { label: f.net < 0 ? tl("Perte") : tl("Bénéfice net"), amount: f.net, strong: true },
  ];
}

/** Bénéfice d'un mois ou d'une année (administrateur). */
export function ProfitTab() {
  const { toast, settings } = useApp();
  const [period, setPeriod] = useState(thisMonth());
  const [r, setR] = useState<ProfitReport | null>(null);
  const year = period.length === 4;
  useEffect(() => {
    let live = true;
    api.profitReport(period).then((x) => live && setR(x)).catch(toast.error);
    return () => { live = false; };
  }, [period, toast]);

  if (!r) return <Loading />;
  const net = r.revenue - r.tax_total;
  const lines = rows(r);
  const name = year ? r.period : monthLabel(r.period);
  const chart = r.months.map((m) => ({ label: monthLabel(m.month, true).split(" ")[0], net: fromMinor(m.net) }));

  // Ce qui rend le chiffre incertain : chaque point dit quoi faire.
  const doubts: ReactNode[] = [
    ...(!r.finished ? [year ? tl("L'année n'est pas finie : ce chiffre va encore changer.") : tl("Le mois n'est pas fini : ce chiffre va encore changer.")] : []),
    ...(r.missing.length
      ? [<>{tl("Dépenses habituelles pas encore enregistrées : {0}.", [r.missing.slice(0, 5).map((m) => `${typeName(m.type_name, m.type_code)} (${monthLabel(m.month, true)})`).join(", ") + (r.missing.length > 5 ? "…" : "")])} <Link to="/expenses">{tl("Ouvrir les dépenses")}</Link></>]
      : []),
    ...(r.expenses.length === 0 && !r.missing.length ? [<>{tl("Aucune dépense enregistrée : ce chiffre est la marge, pas encore le vrai bénéfice.")} <Link to="/expenses">{tl("Ouvrir les dépenses")}</Link></>] : []),
    ...(r.unclassified_count ? [<>{tl("{0} sortie(s) de caisse sans usage connu ({1}) : elles ne sont pas comptées.", [r.unclassified_count, money(r.unclassified_total)])} <Link to="/expenses">{tl("Les classer")}</Link></>] : []),
    ...(r.no_cost_count
      ? [<>{tl("{0} produit(s) vendu(s) sans prix d'achat ({1} de ventes) : le bénéfice affiché est trop haut.", [r.no_cost_count, money(r.no_cost_total)])} <span className="muted">{r.no_cost.slice(0, 5).map((p) => p.name).join(", ")}{r.no_cost_count > 5 ? "…" : ""}</span></>]
      : []),
    ...(r.free_total ? [tl("{0} d'articles libres vendus : leur gain n'est pas connu, il n'est pas compté.", [money(r.free_total)])] : []),
  ];

  const doExport = async () => {
    const out: (string | number)[][] = lines.map((l) => [l.sub ? `  ${l.label}` : l.label, csvMoney(l.amount)]);
    if (r.months.length) {
      out.push([], [tl("Mois"), tl("Ventes"), tl("Marge brute"), tl("Dépenses"), tl("Bénéfice net")]);
      out.push(...r.months.map((m) => [monthLabel(m.month), csvMoney(m.revenue), csvMoney(m.gross_margin), csvMoney(m.expenses_total), csvMoney(m.net)]));
    }
    try {
      if (await exportCsv(`benefice-${r.period}.csv`, toCsv([tl("Bénéfice : {0}", [name]), ""], out))) toast.success(tl("Export terminé."));
    } catch (e) {
      toast.error(e);
    }
  };
  const doPrint = () =>
    printHtml(`
      <div class="report-print">
        <h1>${htmlEsc(settings.shop_name)} — ${tl("Bénéfice : {0}", [name])}</h1>
        <p>${tl("Période du {0} au {1} · édité le {2}", [dateOnly(r.from), dateOnly(r.to), new Date().toLocaleString(locale())])}</p>
        <table><tbody>${lines.map((l) => `<tr><td>${l.sub ? "&nbsp;&nbsp;&nbsp;" : ""}${l.strong ? "<strong>" : ""}${htmlEsc(l.label)}${l.strong ? "</strong>" : ""}</td><td>${l.strong ? "<strong>" : ""}${money(l.amount)}${l.strong ? "</strong>" : ""}</td></tr>`).join("")}</tbody></table>
        ${r.months.length ? `<h3>${tl("Mois par mois")}</h3><table><thead><tr><th>${tl("Mois")}</th><th>${tl("Ventes")}</th><th>${tl("Marge brute")}</th><th>${tl("Dépenses")}</th><th>${tl("Bénéfice net")}</th></tr></thead><tbody>${r.months.map((m) => `<tr><td>${monthLabel(m.month)}</td><td>${money(m.revenue)}</td><td>${money(m.gross_margin)}</td><td>${money(m.expenses_total)}</td><td>${money(m.net)}</td></tr>`).join("")}</tbody></table>` : ""}
      </div>`);

  return (
    <>
      <div className="toolbar">
        <div className="segmented small inline-seg">
          <button className={!year ? "active" : ""} onClick={() => year && setPeriod(period === thisMonth().slice(0, 4) ? thisMonth() : `${period}-12`)}>{tl("Mois")}</button>
          <button className={year ? "active" : ""} onClick={() => !year && setPeriod(period.slice(0, 4))}>{tl("Année")}</button>
        </div>
        <PeriodPicker value={period} onChange={setPeriod} />
        <div className="spacer" />
        <button className="btn" onClick={doPrint}><Printer size={16} />  {tl("Imprimer")}</button>
        <button className="btn" onClick={doExport}><Download size={16} />  {tl("Exporter (Excel)")}</button>
      </div>

      <div className="stats">
        <StatCard label={r.net < 0 ? tl("Perte") : tl("Bénéfice net")} value={money(r.net)} tone={r.net < 0 ? "danger" : "success"} hint={net > 0 ? tl("{0} des ventes", [percent((r.net / net) * 100)]) : name} />
        <StatCard label={r.tax_total ? tl("Marge brute (hors TVA)") : tl("Marge brute")} value={money(r.gross_margin)} hint={net > 0 ? tl("Taux de marge : {0}", [percent((r.gross_margin / net) * 100)]) : undefined} />
        <StatCard label={tl("Dépenses")} value={money(r.expenses_total)} hint={<Link to="/expenses">{tl("Voir les dépenses")}</Link>} />
      </div>

      {doubts.length > 0 && (
        <div className="alert alert-warning">
          <strong>{tl("À savoir avant de se fier à ce chiffre")}</strong>
          <ul>{doubts.map((d, i) => <li key={i}>{d}</li>)}</ul>
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <div className="card-header"><h3>{tl("Le calcul")}</h3></div>
          {lines.map((l, i) => (
            <div key={i} className={`kv ${l.strong ? "kv-strong" : ""} ${l.sub ? "kv-sub" : ""}`}>
              <span>{l.label}{l.hint && <span className="muted small"> — {l.hint}</span>}</span>
              <span className={`nowrap ${l.strong && l.amount < 0 ? "text-danger" : ""}`}>{money(l.amount)}</span>
            </div>
          ))}
          {r.outside.length > 0 && <p className="muted small">{tl("Payé aussi, sans changer le bénéfice : {0}.", [r.outside.map((o) => `${typeName(o.name, o.code)} ${money(o.amount)}`).join(", ")])}</p>}
        </div>
        <div className="card">
          <div className="card-header"><h3>{tl("À côté du bénéfice, aujourd'hui")}</h3></div>
          <div className="kv"><span>{tl("Ce que les clients vous doivent")}</span><span>{money(r.customers_debt)}</span></div>
          <div className="kv"><span>{tl("Argent que les clients ont déposé")}</span><span>{money(r.customers_funds)}</span></div>
          <div className="kv"><span>{tl("Ce que vous devez aux fournisseurs")}</span><span>{money(r.suppliers_owed)}</span></div>
          {r.suppliers_advance > 0 && <div className="kv"><span>{tl("Avances chez les fournisseurs")}</span><span>{money(r.suppliers_advance)}</span></div>}
          <div className="kv"><span>{tl("Valeur du stock (prix d'achat)")}</span><span>{money(r.stock_value)}</span></div>
          <p className="muted small">{tl("Le bénéfice n'est pas l'argent en caisse : une partie peut être en stock, ou chez des clients qui n'ont pas encore payé.")}</p>
        </div>
      </div>

      {r.months.length > 0 && (
        <div className="card">
          <div className="card-header"><h3>{tl("Mois par mois")}</h3></div>
          <div style={{ height: 230 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ top: 10, right: 16, left: 8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: "var(--muted)" }} tickLine={false} axisLine={false} />
                <YAxis tick={{ fontSize: 11, fill: "var(--muted)" }} tickLine={false} axisLine={false} width={70} tickFormatter={(v) => Number(v).toLocaleString(locale())} />
                <Tooltip formatter={(v) => [Number(v).toLocaleString(locale()), tl("Bénéfice net")]} />
                <Bar dataKey="net" radius={[4, 4, 0, 0]} maxBarSize={46}>
                  {chart.map((m, i) => <Cell key={i} fill={m.net < 0 ? "var(--danger)" : "var(--success)"} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="table-wrap">
            <table className="table compact">
              <thead><tr><th>{tl("Mois")}</th><th className="num">{tl("Ventes")}</th><th className="num">{tl("Marge brute")}</th><th className="num">{tl("Dépenses")}</th><th className="num">{tl("Bénéfice net")}</th></tr></thead>
              <tbody>
                {r.months.map((m) => (
                  <tr key={m.month}>
                    <td><button className="link-btn" onClick={() => setPeriod(m.month)}>{monthLabel(m.month)}</button></td>
                    <td className="num">{money(m.revenue)}</td>
                    <td className="num">{money(m.gross_margin)}</td>
                    <td className="num">{money(m.expenses_total)}</td>
                    <td className={`num ${m.net < 0 ? "text-danger" : ""}`}><strong>{money(m.net)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
