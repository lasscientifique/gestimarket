// Captures pour le site gestimarket.shop : « L'argent de la boutique » (0.48) dans le vrai logiciel, avec une supérette
// d'exemple. Un mois d'activité : réceptions à crédit, ventes, dépenses, paiements. Le bénéfice est calculé par GestiMarket.
//
// Prérequis (voir .github/workflows/captures-site.yml) : GestiMarket en mode serveur sur :7878, base vide.
// Lancé par e2e/captures-restaurant.mjs quand l'étiquette commence par « captures-argent ».
// Sorties dans pub/out : argent-benefice.png, argent-depenses.png, argent-fournisseur.png (1400 px de large, échelle 2)
// et argent-tel-*.png (téléphone, 360 x 780, échelle 3).
import fs from "node:fs";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { PIN, seedShop } from "./boutique-exemple.mjs";

const SRV = "http://127.0.0.1:7878";
const OUT = "pub/out";
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = console.log;
console.log = (...m) => {
  log(...m);
  fs.appendFileSync(`${OUT}/journal.txt`, m.map(String).join(" ") + "\n");
};

async function rpc(cmd, args = {}, token = null) {
  const r = await fetch(`${SRV}/rpc/${cmd}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(args),
  });
  const d = await r.json();
  if (d.error) throw new Error(`${cmd} : ${d.error}`);
  return d.ok;
}
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const jour = (n) => iso(new Date(Date.now() + n * 86400e3));
const debut = `${jour(0).slice(0, 7)}-01`;
/** Il y a `n` jours, sans sortir du mois en cours (le rapport porte sur un mois). */
const passe = (n) => (jour(-n) < debut ? debut : jour(-n));

// ───────────── 1. La supérette d'exemple ─────────────
const { admin, caissiere, ids } = await seedShop(rpc);
const adminId = (await rpc("current_user", {}, admin)).id;
const parAdmin = `${adminId}:${PIN}`;

const fournisseurs = {};
for (const [name, contact, phone, address] of [
  ["Grossiste Exemple", "M. Diarra", "70 00 00 01", "Marché, Bamako"],
  ["Boissons Exemple", null, "70 00 00 02", null],
]) {
  const f = await rpc("save_supplier", { id: null, input: { name, contact, phone, address } }, admin);
  fournisseurs[name] = f.id ?? f;
}

const recevoir = (fournisseur, facture, lignes, paye, source, due_on) => rpc("create_purchase", {
  input: {
    supplier_id: fournisseurs[fournisseur], note: null, update_costs: true, new_sale_prices: [], invoice_number: facture, due_on,
    items: lignes.map(([nom, quantity, unit_cost]) => ({ product_id: ids[nom], quantity, unit_cost, expiry_date: null })),
    payment: { amount: paye, source },
  },
}, admin);
const r1 = await recevoir("Grossiste Exemple", "FC-1184", [["Sucre en poudre 1 kg", 150, 600], ["Pâtes 500 g", 200, 400]], 170000, "safe", null);
const r2 = await recevoir("Grossiste Exemple", "FC-1231", [["Riz parfumé 25 kg", 60, 15000], ["Huile végétale 5 L", 40, 5200], ["Lait en poudre 400 g", 60, 2600]], 700000, "bank", jour(10));
const r3 = await recevoir("Boissons Exemple", "B-0457", [["Soda cola 33 cl", 240, 300], ["Eau minérale 1,5 L", 240, 250], ["Jus d'orange 1 L", 60, 700]], 100000, "mobile_money", jour(4));
await rpc("return_purchase", { input: { purchase_id: r2.id, items: [{ purchase_item_id: r2.items.find((i) => i.product_id === ids["Huile végétale 5 L"]).id, quantity: 3 }], reason: "3 bidons percés" }, pin: PIN }, admin);
await rpc("add_supplier_entry", { input: { supplier_id: fournisseurs["Grossiste Exemple"], kind: "payment", amount: 150000, source: "mobile_money", due_on: null, note: null }, pin: PIN }, admin);

// Ventes du mois (celles de la boutique d'exemple s'y ajoutent).
const panier = (...l) => l;
const ventes = [
  ...Array.from({ length: 26 }, (_, i) => panier(["Riz parfumé 25 kg", 2 + (i % 2)], ["Lait en poudre 400 g", 1 + (i % 3)], ["Sucre en poudre 1 kg", 4])),
  ...Array.from({ length: 24 }, (_, i) => panier(["Soda cola 33 cl", 8], ["Eau minérale 1,5 L", 9], ["Pâtes 500 g", 4 + (i % 4)])),
  ...Array.from({ length: 18 }, (_, i) => panier(["Jus d'orange 1 L", 3], ["Café soluble 50 g", 1], ["Biscuits au chocolat", 2 + (i % 2)], ["Tomate concentrée 400 g", 1])),
  ...Array.from({ length: 12 }, () => panier(["Huile végétale 5 L", 2], ["Thé vert 25 g", 6])),
];
let faites = 0;
for (const [n, p] of ventes.entries()) {
  try {
    const items = p.map(([nom, quantity]) => ({ product_id: ids[nom], quantity, packaging_id: null }));
    const lignes = await rpc("sale_quote", { items, customer_id: null }, caissiere);
    const total = lignes.reduce((s, l, i) => s + l.unit_price * items[i].quantity, 0);
    const payments = n % 4 === 1 ? [{ method: "orange_money", amount: total, reference: `MP2512.${1000 + n}.C${40000 + n}`, phone: null }] : [{ method: "cash", amount: total }];
    await rpc("create_sale", { input: { items, customer_id: null, discount: 0, payments, note: null } }, caissiere);
    faites++;
  } catch (e) {
    console.log(`vente ${n} :`, e.message);
  }
}
console.log("ventes :", faites, "/", ventes.length);

// Dépenses : hors de la caisse, puis une sortie du tiroir faite par la caissière.
const types = await rpc("list_expense_types", { all: false }, admin);
const type = (code) => types.find((t) => t.code === code).id;
const depense = (code, amount, n, source, note = null, months = 1) => rpc("create_expense", {
  input: { type_id: type(code), amount, spent_on: passe(n), first_month: null, months, source, note, photo: null, model_id: null, remind: false },
}, admin);
await depense("rent", 180000, 20, "bank", "Loyer de trois mois", 3);
await depense("power", 24500, 12, "mobile_money", "Facture du mois");
await depense("internet", 10000, 9, "mobile_money", "Forfait de la boutique");
await depense("salaries", 60000, 1, "safe");
await rpc("add_cash_movement", { input: { kind: "out", amount: 7500, reason: "Livraison du marché", purpose: "expense", type_id: type("transport"), months: 1, supplier_id: null }, pin: parAdmin }, caissiere);
await rpc("adjust_stock", { input: { product_id: ids["Lait en poudre 400 g"], mode: "remove", quantity: 2, kind: "loss", note: "Boîtes abîmées" }, pin: PIN }, admin);

// GestiMarket date tout du jour. Pour montrer un mois, les réceptions et les paiements de la boutique d'exemple sont
// répartis sur le mois (dates seulement, aucun montant) directement dans la base de ce serveur jetable.
try {
  const base = `${os.homedir()}/.local/share/com.gestimarket.app/gestimarket.db`;
  const dates = [
    ["purchases", `id = ${r1.id}`, passe(21)], ["supplier_payments", `purchase_id = ${r1.id}`, passe(21)],
    ["purchases", `id = ${r2.id}`, passe(8)], ["supplier_payments", `purchase_id = ${r2.id}`, passe(8)],
    ["purchases", `id = ${r3.id}`, passe(5)], ["supplier_payments", `purchase_id = ${r3.id}`, passe(5)],
    ["purchase_returns", `purchase_id = ${r2.id}`, passe(6)],
    ["supplier_payments", "purchase_id IS NULL AND kind = 'payment'", passe(2)],
  ];
  const py = "import sqlite3,sys,json\nc=sqlite3.connect(sys.argv[1],timeout=30)\n" +
    "for t,w,d in json.loads(sys.argv[2]):\n k=d.replace('-','')\n" +
    " c.execute(f\"UPDATE {t} SET created_at=?||substr(created_at,11), number=replace(number,strftime('%Y%m%d',created_at),?) WHERE {w}\",(d,k))\n" +
    "c.commit()";
  execFileSync("python3", ["-c", py, base, JSON.stringify(dates)], { stdio: "pipe" });
} catch (e) {
  console.log("dates :", (e.stderr?.toString() || e.message).trim().split("\n").pop());
}

// Le calcul affiché doit tomber juste : sinon les captures ne servent pas au site.
const b = await rpc("profit_report", { period: debut.slice(0, 7) }, admin);
const somme = b.gross_margin - b.losses + b.inventory + b.cash_difference - b.loyalty_used - b.expenses_total;
console.log("bénéfice :", JSON.stringify({ ventes: b.revenue, coût: b.cost_total, marge: b.gross_margin, pertes: b.losses, dépenses: b.expenses_total, net: b.net }), b.net === somme ? "juste" : `FAUX (${somme})`);
const compte = await rpc("supplier_statement", { id: fournisseurs["Grossiste Exemple"] }, admin);
console.log("fournisseur :", compte.owed, "·", compte.entries.map((e) => `${e.date.slice(0, 10)} ${e.kind} ${e.amount} → ${e.balance}`).join(" | "));

// ───────────── 2. Captures ─────────────
const nav = await chromium.launch();
const ouvrir = async (options) => {
  const ctx = await nav.newContext({ locale: "fr-FR", ...options });
  await ctx.addInitScript((t) => {
    sessionStorage.setItem("gm-token", t);
    localStorage.setItem("gm-lang", "fr");
    localStorage.setItem("gm-update-dismissed", "99.0.0");
  }, admin);
  const page = await ctx.newPage();
  page.setDefaultTimeout(60_000);
  page.on("pageerror", (e) => console.log("erreur page :", e.message));
  return page;
};
const ecrans = [
  ["benefice", "#/reports", async (p) => {
    await p.locator(".tabs").getByRole("button", { name: "Bénéfice", exact: true }).click();
    await p.getByText("Le calcul").first().waitFor();
  }],
  ["depenses", "#/expenses", (p) => p.getByText("Par type").first().waitFor()],
  ["fournisseur", "#/suppliers", async (p) => {
    await p.locator("td .link-btn", { hasText: "Grossiste Exemple" }).click();
    await p.locator(".modal").getByText("FC-1231").waitFor();
  }],
];
for (const [prefixe, options] of [
  ["argent-", { viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 }],
  ["argent-tel-", { viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }],
]) {
  const page = await ouvrir(options);
  for (const [nom, chemin, attendre] of ecrans) {
    try {
      await page.goto("about:blank");
      await page.goto(`${SRV}/${chemin}`);
      await attendre(page);
      await sleep(2500);
      await page.screenshot({ path: `${OUT}/${prefixe}${nom}.png` });
      console.log("capture :", prefixe + nom);
    } catch (e) {
      console.log(`capture ${prefixe}${nom} : ${e.message.split("\n")[0]}`);
      await page.screenshot({ path: `${OUT}/echec-${prefixe}${nom}.png` }).catch(() => {});
    }
  }
}
await nav.close();
console.log(fs.readdirSync(OUT).join("\n"));
