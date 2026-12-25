// Captures pour le site (gestimarket.shop/logiciel-restaurant-patisserie/) : une pâtisserie d'exemple dans le vrai
// logiciel, avec son plan (vue de dessus et 3D) et ses commandes à l'avance.
//
// Prérequis (voir .github/workflows/captures-site.yml) : GestiMarket en mode serveur sur :7878, base vide.
// Sorties dans pub/out : patisserie-dessus.png, patisserie-3d.png, patisserie-3d-vue.png (la vue 3D seule),
// patisserie-commandes.png. Captures en 1400 x 860 pixels CSS, à l'échelle 2 (images de 2800 x 1720).
import fs from "node:fs";
import { chromium } from "playwright";
import { PIN, testLicense } from "./boutique-exemple.mjs";

// Étiquette « captures-argent-* » : captures des dépenses, des fournisseurs et du bénéfice à la place.
if ((process.env.GITHUB_REF_NAME ?? "").startsWith("captures-argent")) {
  await import("./captures-argent.mjs");
  process.exit(0);
}

const SRV = "http://127.0.0.1:7878";
const OUT = "pub/out";
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Journal du script dans pub/out (publié avec les images : les journaux de la CI demandent un compte).
const log = console.log;
console.log = (...m) => {
  log(...m);
  fs.appendFileSync(`${OUT}/journal.txt`, m.map(String).join(" ") + "\n");
};
const GPU = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];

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
const jour = (decalage) => {
  const d = new Date(Date.now() + decalage * 86400e3);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// ───────────── 1. La pâtisserie d'exemple ─────────────
const setup = await rpc("initial_setup", {
  input: {
    shop_name: "Pâtisserie Les Délices", shop_phone: "76 00 00 00", shop_address: "Bamako, Badalabougou",
    currency_symbol: "FCFA", currency_decimals: 0, full_name: "Mariam Koné", username: "admin", pin: PIN,
    terms_version: (await rpc("terms_status")).current,
  },
});
const admin = setup.token;
const lic = await rpc("license_status", {}, admin);
await rpc("license_import", { text: await testLicense(lic.pc_id) }, admin);
await rpc("set_business_type", { ids: ["bakery"], id: "bakery", features: null, seed: false, pin: PIN }, admin).catch((e) => console.log("métier :", e.message));

const cats = {};
for (const [name, color] of [["Gâteaux", "#db2777"], ["Viennoiseries", "#f59e0b"], ["Boissons", "#0ea5e9"]]) {
  cats[name] = await rpc("save_category", { id: null, input: { name, color, image_id: null, parent_id: null } }, admin);
}
const produits = [
  ["Gâteau au chocolat (8 parts)", "Gâteaux", 7000, 12000, 6, 2],
  ["Fraisier (10 parts)", "Gâteaux", 9000, 15000, 4, 2],
  ["Tarte aux fruits (part)", "Gâteaux", 700, 1500, 24, 6],
  ["Croissant", "Viennoiseries", 150, 300, 60, 20],
  ["Pain au chocolat", "Viennoiseries", 180, 350, 50, 20],
  ["Jus de bissap 50 cl", "Boissons", 250, 500, 40, 10],
  ["Café", "Boissons", 150, 500, 100, 20],
];
const ids = {};
for (const [name, cat, achat, vente, stock, min] of produits) {
  const input = {
    barcode: null, name, description: null, category_id: cats[cat], supplier_id: null, unit: "pièce", purchase_price: achat, sale_price: vente,
    tax_rate: 0, min_stock: min, track_stock: true, active: true, image_id: null, location_id: null, expiry_date: null, brand: null, sku: null,
    initial_stock: stock,
  };
  ids[name] = (await rpc("save_product", { id: null, input, pin: PIN }, admin)).id;
}
const clients = {};
for (const [name, phone] of [["Aïssata Coulibaly", "76 12 34 56"], ["Seydou Traoré", "66 23 45 67"], ["Fanta Diallo", "79 34 56 78"]]) {
  clients[name] = (await rpc("save_customer", { id: null, input: { name, phone, credit_limit: 0 } }, admin)).id;
}

// Le plan : pâtisserie avec salon de thé, tables et couverts, laboratoire au fond. Il remplace le niveau vide créé à
// l'installation (sinon un « Rez-de-chaussée » vide reste à côté).
const layout = { name: "Pâtisserie", width: 12, depth: 9, height: 3.2, entry: "bottom", storage_room: false,
  activities: ["bakery"], format: "salon", kitchen: true };
const vide = (await rpc("plan_get", {}, admin)).floors[0];
await rpc("plan_generate_layout", { input: { ...layout, floor_id: vide?.id ?? null } }, admin)
  .catch(async (e) => {
    console.log("plan (niveau existant) :", e.message);
    await rpc("plan_generate_layout", { input: { ...layout, floor_id: null } }, admin).catch((e2) => console.log("plan :", e2.message));
  });
// Les gâteaux dans les vitrines, les viennoiseries sur les étagères, le bissap au frigo.
try {
  const plan = await rpc("plan_get", {}, admin);
  const ranger = [["VG1", "Gâteau au chocolat (8 parts)"], ["VG2", "Fraisier (10 parts)"], ["VG3", "Tarte aux fruits (part)"],
    ["ET1", "Croissant"], ["ET2", "Pain au chocolat"], ["FR1", "Jus de bissap 50 cl"]];
  let k = 0;
  for (const [code, nom] of ranger) {
    const f = plan.fixtures.find((x) => x.code === code);
    if (!f) continue;
    const slots = (await rpc("plan_fixture_contents", { id: f.id }, admin).catch(() => ({ slots: [] }))).slots ?? [];
    if (!slots.length) continue;
    await rpc("plan_put", { input: { product_id: ids[nom], location_id: slots[Math.floor(slots.length / 2)].id } }, admin)
      .then(() => k++, (e) => console.log(`rangement ${code} :`, e.message));
  }
  console.log("produits rangés :", k, "/", ranger.length, "· meubles :", plan.fixtures.map((f) => f.code).join(" "));
} catch (e) {
  console.log("rangement :", e.message);
}

// Commandes à l'avance, prises par la caissière : l'acompte en espèces entre dans sa caisse ouverte.
const caisse = setup.team.find((m) => m.username === "caisse1");
const caissiere = (await rpc("login", { username: "caisse1", pin: caisse.pin })).token;
await rpc("open_cash_session", { amount: 20000 }, caissiere).catch((e) => console.log("caisse :", e.message));
const commandes = [
  { client: "Aïssata Coulibaly", due: `${jour(0)} 17:00`, description: "Gâteau d'anniversaire, 20 parts, décor rose",
    items: [{ product_id: ids["Fraisier (10 parts)"], quantity: 2, note: "Écrire : Joyeux anniversaire Awa" }, { free_name: "Bougies chiffres 1 et 0", free_price: 1000, quantity: 1 }],
    acompte: { amount: 15000, method: "cash" }, prete: true },
  { client: "Seydou Traoré", due: `${jour(1)} 10:30`, description: "Plateau pour une réunion de 30 personnes", delivery: true, address: "ACI 2000, immeuble Kanaga",
    items: [{ product_id: ids["Croissant"], quantity: 30 }, { product_id: ids["Pain au chocolat"], quantity: 30 }, { product_id: ids["Jus de bissap 50 cl"], quantity: 30 }],
    acompte: { amount: 10000, method: "orange_money", reference: "MP2512.1610.C48213", phone: "66 23 45 67" } },
  { client: "Fanta Diallo", due: `${jour(3)} 15:00`, description: "Gâteau de mariage, 3 étages",
    items: [{ free_name: "Pièce montée 3 étages (60 parts)", free_price: 90000, quantity: 1, note: "Fleurs en sucre blanches" }],
    acompte: { amount: 40000, method: "cash" } },
];
let faites = 0;
for (const c of commandes) {
  try {
    const o = await rpc("save_order", {
      id: null,
      input: { customer_id: clients[c.client], due_at: c.due, delivery: !!c.delivery, address: c.address ?? null, description: c.description,
        items: c.items, client_ref: crypto.randomUUID(), deposit: c.acompte,
        // Article libre pris par la caissière : validé par l'administratrice (« numéro:PIN », comme l'écran de caisse).
        ...(c.items.some((i) => i.free_price) ? { free_pin: `${setup.user.id}:${PIN}` } : {}) },
    }, caissiere);
    faites++;
    if (c.prete) await rpc("order_set_ready", { id: o.id, ready: true }, caissiere).catch((e) => console.log("prête :", e.message));
  } catch (e) {
    console.log("commande :", e.message);
  }
}
console.log("commandes :", faites, "/", commandes.length);

// ───────────── 2. Captures ─────────────
const nav = await chromium.launch({ args: GPU });
const ctx = await nav.newContext({ viewport: { width: 1400, height: 860 }, deviceScaleFactor: 2, locale: "fr-FR" });
await ctx.addInitScript((t) => {
  sessionStorage.setItem("gm-token", t);
  localStorage.setItem("gm-lang", "fr");
  localStorage.setItem("gm-update-dismissed", "99.0.0");
  localStorage.setItem("gm-plan3d", JSON.stringify({ quality: "realistic", products: true, photos: false, highWalls: false }));
  localStorage.setItem("gm-plan3d-auto-simple", "1");
}, admin);
const page = await ctx.newPage();
page.setDefaultTimeout(90_000);
page.on("pageerror", (e) => console.log("erreur page :", e.message));

async function capture(nom, fn) {
  try {
    await fn();
    console.log("capture :", nom);
  } catch (e) {
    console.log(`capture ${nom} : ${e.message.split("\n")[0]}`);
    await page.screenshot({ path: `${OUT}/echec-${nom}.png` }).catch(() => {});
  }
}

await capture("plan", async () => {
  await page.goto(`${SRV}/#/locations`);
  await page.getByRole("button", { name: "Modifier le plan" }).waitFor();
  const niveau = page.locator(".plan-floors button.chip").filter({ hasText: /^\s*Pâtisserie\s*$/ });
  if (await niveau.count()) await niveau.first().click();
  await page.locator(".plan-views button").nth(0).click();
  await sleep(3000);
  await page.screenshot({ path: `${OUT}/patisserie-dessus.png` });
  await page.locator(".plan-views").first().evaluate((e) => e.closest(".plan-floors")?.nextElementSibling?.scrollIntoView({ block: "start" })).catch(() => {});
  await page.locator(".plan-views button").nth(1).click();
  // Rendu « Réaliste » sans carte graphique (SwiftShader) : lent, on laisse le temps aux ombres et aux produits.
  await page.locator(".plan3d canvas").first().waitFor();
  await sleep(25_000);
  await page.screenshot({ path: `${OUT}/patisserie-3d.png` });
  await page.locator(".plan3d").first().screenshot({ path: `${OUT}/patisserie-3d-vue.png` });
});

await capture("commandes", async () => {
  await page.goto(`${SRV}/#/orders`);
  await page.locator(".order-card").first().waitFor();
  await sleep(2500);
  await page.screenshot({ path: `${OUT}/patisserie-commandes.png` });
  // La commande prête ouverte : articles, note, acompte et reste à payer.
  await page.locator(".order-card").filter({ hasText: "Aïssata" }).first().click().catch(() => {});
  await sleep(2000);
  await page.screenshot({ path: `${OUT}/patisserie-commande-detail.png` });
});

await nav.close();
console.log(fs.readdirSync(OUT).join("\n"));
