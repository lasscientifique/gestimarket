// Messages WhatsApp prêts à envoyer (0.46) : ticket, retour, avoir, rappel de dette et bilan du soir.
// La boutique les envoie elle-même, avec son propre WhatsApp. Textes dans la langue de la boutique (comme le ticket).
import type { CreditNote, Customer, DaySummary, Sale, SaleReturn, Settings, ZData } from "../types";
import { customerLines, dateOnly, dateTime, money, paymentLabelShop, qty } from "./format";
import { ts } from "./i18n";

/** Texte simple : espaces ordinaires (les espaces insécables allongent l'adresse), pas de caractère de contrôle. */
export const plain = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/[\u00a0\u202f\u2009]/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(/[^\P{Cc}\n]/gu, "")
    .trim();

const bold = (s: string) => `*${plain(s).replace(/\*/g, "")}*`;
const cash = (n: number, symbol = true) => plain(money(n, symbol));
const line = (label: string, value: string) => `${label} : ${value}`;
/** Montant d'un article : jamais coupé en fin de ligne (« 2 / 250 ») sur un petit écran. */
const itemTotal = (n: number) => cash(n, false).replace(/ /g, "\u00a0");
/** « 3 × Savon », et « 5 kg × Riz » pour ce qui se pèse ou se mesure. */
const itemLabel = (i: { quantity: number; unit?: string; product_name: string }) =>
  `${qty(i.quantity)}${/^(kg|g|gr|l|cl|ml|m|cm|kilo|gramme|litre|mètre)s?$/i.test((i.unit ?? "").trim()) ? ` ${plain(i.unit)}` : ""} × ${plain(i.product_name)}`;

/** Longueur de l'adresse wa.me une fois le texte encodé (un caractère accentué en prend 6). */
export function urlLength(text: string): number {
  let n = 40; // https://wa.me/<numéro>?text=
  for (const b of new TextEncoder().encode(text)) n += (b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b === 45 || b === 46 || b === 95 || b === 126 ? 1 : 3;
  return n;
}

const MAX_LINES = 40;

/** Assemble le message ; trop d'articles pour l'adresse : la liste est raccourcie, jamais les totaux. */
function assemble(head: string[], lines: string[], foot: string[], budget: number): string {
  const build = (n: number) =>
    [...head, "", ...lines.slice(0, n), ...(n < lines.length ? [ts("… et {0} autre(s) article(s)", [lines.length - n])] : []), "", ...foot].join("\n");
  let n = Math.min(lines.length, MAX_LINES);
  while (n > 0 && urlLength(build(n)) > budget) n--;
  return build(n);
}

export function ticketText(sale: Sale, settings: Settings, budget: number): string {
  const head = [bold(settings.shop_name), `${ts("Ticket")} ${sale.number}`, dateTime(sale.created_at)];
  if (sale.status === "cancelled") head.push(bold(ts("VENTE ANNULÉE")));
  const lines = sale.items.map((i) => line(itemLabel(i), itemTotal(i.total)));
  const foot: string[] = [];
  if (sale.discount > 0) foot.push(line(ts("Sous-total"), cash(sale.subtotal)), line(ts("Remise"), `-${cash(sale.discount)}`));
  foot.push(bold(line(ts("TOTAL"), cash(sale.total))));
  if (sale.tax_total > 0) foot.push(line(settings.prices_include_tax === "0" ? ts("Taxe") : ts("dont TVA"), cash(sale.tax_total)));
  for (const p of sale.payments) foot.push(line(paymentLabelShop(p.method), cash(p.method === "cash" ? p.tendered : p.amount)));
  if (sale.change_due > 0) foot.push(line(ts("Monnaie rendue"), cash(sale.change_due)));
  if (sale.credit_amount > 0) foot.push(line(ts("Reste à crédit"), cash(sale.credit_amount)));
  if (sale.returned_total > 0) foot.push(line(ts("Rendu au client"), `-${cash(sale.returned_total)}`));
  for (const [label, value] of customerLines(sale)) foot.push(line(label, plain(value)));
  if (settings.receipt_footer) foot.push("", plain(settings.receipt_footer));
  return assemble(head, lines, foot, budget);
}

const noteLines = (n: CreditNote): string[] => [
  bold(line(ts("AVOIR"), cash(n.balance))),
  line(ts("Code"), n.code),
  line(ts("Valable jusqu'au"), dateOnly(n.expires_on)),
  ts("À présenter en caisse : utilisable en une ou plusieurs fois, non remboursable en espèces."),
];

export const creditNoteText = (n: CreditNote, settings: Settings): string => [bold(settings.shop_name), "", ...noteLines(n)].join("\n");

export function returnText(r: SaleReturn, settings: Settings, budget: number): string {
  const head = [bold(settings.shop_name), `${ts("Retour")} ${r.number}`, line(ts("Ticket d'origine"), r.sale_number), dateTime(r.created_at)];
  const lines = r.items.map((i) => line(itemLabel(i), `-${itemTotal(i.total)}`));
  const foot = [bold(line(ts("Montant rendu"), cash(r.total))), line(ts("Remboursement"), paymentLabelShop(r.refund_method))];
  if (r.credit_note) foot.push("", ...noteLines(r.credit_note));
  return assemble(head, lines, foot, budget);
}

/** Texte proposé pour le rappel de dette (langue de la boutique) ; la boutique peut écrire le sien. */
export const defaultDebtText = (): string =>
  ts("Bonjour {client}, petit rappel de la boutique {boutique} : il reste {montant} sur votre compte. {paiement} Merci de votre confiance.");

export function debtText(c: Customer, settings: Settings): string {
  const merchant = settings.om_enabled !== "0" ? plain(settings.om_merchant_number) : "";
  const pay = merchant
    ? ts("Vous pouvez passer à la boutique ou payer par Orange Money (numéro marchand {0}).", [merchant])
    : ts("Vous pouvez passer à la boutique.");
  const values: Record<string, string> = { client: plain(c.name), boutique: plain(settings.shop_name), montant: cash(c.balance), paiement: pay };
  return (plain(settings.debt_reminder_text) || defaultDebtText()).replace(/\{(client|boutique|montant|paiement)\}/g, (_, k: string) => values[k]).replace(/ {2,}/g, " ");
}

/** Bilan d'une journée, avec la marge : pour l'administrateur seulement. */
export function dayText(d: DaySummary, settings: Settings, today: boolean): string {
  const out = [bold(settings.shop_name), ts("Bilan du {0}", [dateOnly(d.date)]), "", line(ts("Ventes"), ts("{0} ({1} tickets)", [cash(d.gross_sales), d.sales_count]))];
  if (d.returns_total > 0) out.push(line(ts("Retours"), `-${cash(d.returns_total)}`));
  out.push(bold(line(ts("Net"), cash(d.revenue))), line(ts("Marge"), cash(d.margin)), "");
  for (const p of d.payments) out.push(line(paymentLabelShop(p.label), cash(p.amount)));
  for (const r of d.refunds) out.push(line(ts("Rendu ({0})", [paymentLabelShop(r.label)]), `-${cash(r.amount)}`));
  if (d.customer_payments > 0) out.push(line(ts("Versements des clients"), cash(d.customer_payments)));
  if (d.closed_sessions > 0) out.push(line(ts("Écart de caisse"), d.cash_difference === 0 ? ts("aucun") : cash(d.cash_difference)));
  if (d.open_sessions > 0) out.push(ts("Attention : {0} caisse(s) encore ouverte(s).", [d.open_sessions]));
  if (d.expenses_total) out.push(line(ts("Dépenses payées"), ts("{0} ({1})", [cash(d.expenses_total), d.expenses_count ?? 0])));
  const due = today ? d.suppliers_due : undefined;
  if (due?.late_count) out.push("", ts("Fournisseurs à payer en retard : {0}", [cash(due.late_total)]));
  if (due?.soon_count) out.push(...(due.late_count ? [] : [""]), ts("Fournisseurs à payer dans les 7 jours : {0}", [cash(due.soon_total)]));
  if (today && d.out_of_stock_count > 0) {
    const more = d.out_of_stock_count > d.out_of_stock.length ? "…" : "";
    out.push("", line(ts("En rupture"), `${d.out_of_stock_count} (${d.out_of_stock.map(plain).join(", ")}${more})`));
  }
  return out.join("\n");
}

/** Bilan d'une caisse clôturée (chiffres du rapport Z), sans la marge : envoyé par la personne en caisse. */
export function zText(d: ZData, settings: Settings): string {
  const out = [
    bold(settings.shop_name),
    ts("Caisse de {0}, rapport Z n° {1}", [plain(d.cashier), d.number ?? "—"]),
    dateTime(d.closed_at ?? d.opened_at),
    "",
    line(ts("Ventes"), ts("{0} ({1} tickets)", [cash(d.sales.total), d.sales.count])),
  ];
  if (d.returns.total > 0) out.push(line(ts("Retours"), `-${cash(d.returns.total)}`));
  out.push(bold(line(ts("Net"), cash(d.net_total))), "");
  for (const p of d.payments) out.push(line(paymentLabelShop(p.method), cash(p.amount)));
  if (d.sales.credit > 0) out.push(line(ts("Crédit client"), cash(d.sales.credit)));
  for (const r of d.returns.by_method) out.push(line(ts("Rendu ({0})", [paymentLabelShop(r.method)]), `-${cash(r.amount)}`));
  const paid = d.customer_payments.cash + d.customer_payments.electronic;
  if (paid > 0) out.push(line(ts("Règlements clients"), cash(paid)));
  if (d.cash.difference != null) out.push(line(ts("Écart de caisse"), d.cash.difference === 0 ? ts("aucun") : cash(d.cash.difference)));
  return out.join("\n");
}
