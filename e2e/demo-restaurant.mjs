// Tournage de la vidéo « Restaurant et pâtisserie » (décembre 2026) : environ 85 s, vrai logiciel, restaurant fictif
// « Le Fleuve ». Découpage (11 phrases du commentaire) : la salle en 3D → l'assistant dessine une salle (couverts,
// terrasse, bar, sièges « mixte ») → des fauteuils à une table et un canapé posé → les couverts et la liste des tables
// imprimée → la caisse (plat du jour en article libre, bissap, Orange Money, ticket) → une commande de gâteau pour
// samedi avec acompte → la commande du jour prête, message WhatsApp, fiche de préparation → le retrait (acompte
// déduit) → l'alerte de stock du bissap → le téléphone du gérant → fin.
//
// La vidéo ne montre pas ce que le logiciel ne fait pas : prise de commande à table par les serveurs, écran de
// cuisine, stock des ingrédients et recettes.
//
// Prérequis (voir .github/workflows/demo-restaurant.yml) : GestiMarket en mode serveur sur :7878 (base vide), écran
// virtuel Xvfb 1920x1080 ($PUB_DISPLAY), ffmpeg ; Piper (facultatif) pour la voix provisoire.
//
// Sorties dans pub/out :
//   - restaurant.mp4 : le film de l'écran (1920x1080, 30 i/s) ;
//   - reperes.json : début de chaque séquence (secondes depuis le départ du film) ;
//   - telephone-apres.png, telephone-apres-bas.png : le tableau de bord du téléphone du gérant à la fin ;
//   - commentaire.json et voix-NN.wav : le commentaire (voix de synthèse provisoire) ;
//   - journal.txt : le journal du script.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { chromium } from "playwright";
import { PIN, testLicense } from "./boutique-exemple.mjs";

const SRV = "http://127.0.0.1:7878";
const OUT = "pub/out";
const DISPLAY = process.env.PUB_DISPLAY ?? ":100";
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Journal du script dans pub/out (publié avec le film : les journaux de la CI demandent un compte).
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
const jour = (decalage) => iso(new Date(Date.now() + decalage * 86400e3));
// Heure de retrait d'aujourd'hui, `delai` minutes après le début du tournage (arrondie au quart d'heure, au plus
// tard à `max`) : une commande du jour ne doit pas paraître « En retard » quand on tourne le soir.
const heure = (delai, max) => {
  const d = new Date();
  const m = Math.min(Math.ceil((d.getHours() * 60 + d.getMinutes() + delai) / 15) * 15, max);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
// Samedi prochain (dans 1 à 7 jours).
const samedi = (() => {
  const d = new Date();
  d.setDate(d.getDate() + (((6 - d.getDay() + 7) % 7) || 7));
  return iso(d);
})();

// ───────────── Repères ─────────────
const reperes = [];
let t0 = 0;
const repere = (nom) => {
  const s = (Date.now() - t0) / 1000;
  reperes.push({ nom, s: Math.round(s * 100) / 100 });
  console.log(`repère ${nom} : ${s.toFixed(2)} s`);
};

// ───────────── 1. Le restaurant d'exemple ─────────────
const setup = await rpc("initial_setup", {
  input: {
    shop_name: "Restaurant Le Fleuve", shop_phone: "76 00 00 00", shop_address: "Bamako, Badalabougou",
    currency_symbol: "FCFA", currency_decimals: 0, full_name: "Kadiatou Sangaré", username: "admin", pin: PIN,
    terms_version: (await rpc("terms_status")).current,
  },
});
const admin = setup.token;
const lic = await rpc("license_status", {}, admin);
await rpc("license_import", { text: await testLicense(lic.pc_id) }, admin);
await rpc("set_business_type", { ids: ["restaurant"], id: "restaurant", features: null, seed: false, pin: PIN }, admin).catch((e) => console.log("métier :", e.message));
await rpc("update_settings", {
  values: { om_merchant_number: "70 12 34 56", om_merchant_name: "Le Fleuve", om_qr_payload: "GESTIMARKET-DEMO-OM-70123456" },
  pin: PIN,
}, admin).catch((e) => console.log("réglages :", e.message));

const cats = {};
for (const [name, color] of [["Plats", "#ea580c"], ["Boissons", "#0ea5e9"], ["Pâtisseries", "#db2777"]]) {
  cats[name] = await rpc("save_category", { id: null, input: { name, color, image_id: null, parent_id: null } }, admin);
}
// [nom, catégorie, achat, vente, stock (null : pas de stock suivi), seuil]
const produits = [
  ["Poulet braisé et alloco", "Plats", 1500, 3000, null, 0],
  ["Capitaine braisé", "Plats", 2500, 5000, null, 0],
  ["Riz sauce arachide", "Plats", 900, 2000, null, 0],
  ["Jus de bissap 50 cl", "Boissons", 250, 500, 20, 10],
  ["Jus de gingembre 50 cl", "Boissons", 250, 500, 30, 10],
  ["Eau minérale 1,5 L", "Boissons", 300, 600, 48, 12],
  ["Soda 33 cl", "Boissons", 350, 700, 60, 12],
  ["Gâteau d'anniversaire (20 parts)", "Pâtisseries", 12000, 25000, null, 0],
  ["Fraisier (10 parts)", "Pâtisseries", 7000, 15000, null, 0],
  ["Croissant", "Pâtisseries", 150, 300, 60, 20],
];
const ids = {};
for (const [name, cat, achat, vente, stock, min] of produits) {
  const input = {
    barcode: null, name, description: null, category_id: cats[cat], supplier_id: null, unit: "pièce", purchase_price: achat, sale_price: vente,
    tax_rate: 0, min_stock: min, track_stock: stock !== null, active: true, image_id: null, location_id: null, expiry_date: null, brand: null, sku: null,
    initial_stock: stock ?? 0,
  };
  ids[name] = (await rpc("save_product", { id: null, input, pin: PIN }, admin)).id;
}
const clients = {};
for (const [name, phone] of [["Aïssata Coulibaly", "76 12 34 56"], ["Seydou Traoré", "66 23 45 67"], ["Fanta Diallo", "79 34 56 78"], ["Moussa Keïta", "65 45 67 89"]]) {
  clients[name] = (await rpc("save_customer", { id: null, input: { name, phone, credit_limit: 0 } }, admin)).id;
}

// Le plan d'ouverture, niveau « Le Fleuve » : salle à table, terrasse, bar, cuisine, fauteuils en rotin. Le niveau
// vide créé à l'installation (« Rez-de-chaussée ») reste pour l'assistant, filmé.
await rpc("plan_generate_layout", {
  input: { floor_id: null, name: "Le Fleuve", width: 15, depth: 11, height: 3.2, entry: "bottom", storage_room: false,
    activities: ["restaurant"], format: "table", covers: 0, terrace: 3.5, kitchen: true, bar: true, seat: "rotin" },
}, admin).catch((e) => console.log("plan Le Fleuve :", e.message));

// La caissière ouvre sa caisse ; quelques ventes du midi (le tableau de bord n'est pas vide).
const caisse = setup.team.find((m) => m.username === "caisse1");
const caissiere = (await rpc("login", { username: "caisse1", pin: caisse.pin })).token;
await rpc("open_cash_session", { amount: 25000 }, caissiere).catch((e) => console.log("caisse :", e.message));
const midi = [
  [["Poulet braisé et alloco", 2], ["Jus de bissap 50 cl", 2]],
  [["Capitaine braisé", 1], ["Eau minérale 1,5 L", 1]],
  [["Riz sauce arachide", 3], ["Jus de gingembre 50 cl", 3]],
  [["Poulet braisé et alloco", 1], ["Soda 33 cl", 2], ["Jus de bissap 50 cl", 2]],
];
let n = 0;
for (const panier of midi) {
  try {
    const items = panier.map(([nom, q]) => ({ product_id: ids[nom], quantity: q, packaging_id: null }));
    const lignes = await rpc("sale_quote", { items, customer_id: null }, caissiere);
    const total = lignes.reduce((s, l, i) => s + l.unit_price * items[i].quantity, 0);
    const payments = n % 2 === 1
      ? [{ method: "orange_money", amount: total, reference: `MP2612${String(10 + n).padStart(2, "0")}.12${n}5.C${42310 + n}`, phone: null }]
      : [{ method: "cash", amount: Math.ceil(total / 1000) * 1000 }];
    await rpc("create_sale", { input: { items, customer_id: null, discount: 0, payments, note: null } }, caissiere);
    n++;
  } catch (e) {
    console.log("vente :", e.message);
  }
}
// Commandes à l'avance déjà prises : celle de Fanta (aujourd'hui, retirée pendant le tournage), deux autres.
const commandes = [
  { client: "Fanta Diallo", due: `${jour(0)} ${heure(90, 23 * 60 + 30)}`, description: "Fiançailles : 2 fraisiers et le bissap",
    items: [{ product_id: ids["Fraisier (10 parts)"], quantity: 2, note: "Écrire : Félicitations Fanta et Ibrahim" }, { product_id: ids["Jus de bissap 50 cl"], quantity: 6 }],
    acompte: { amount: 20000, method: "cash" } },
  { client: "Seydou Traoré", due: `${jour(0)} ${heure(150, 23 * 60 + 50)}`, description: "Repas d'équipe, à emporter",
    items: [{ product_id: ids["Poulet braisé et alloco"], quantity: 8 }, { product_id: ids["Soda 33 cl"], quantity: 8 }],
    acompte: { amount: 10000, method: "orange_money", reference: "MP261217.0915.C48213", phone: "66 23 45 67" } },
  { client: "Moussa Keïta", due: `${jour(1)} 08:30`, description: "Petit-déjeuner de réunion",
    items: [{ product_id: ids["Croissant"], quantity: 20 }],
    acompte: { amount: 3000, method: "cash" } },
];
let faites = 0;
for (const c of commandes) {
  await rpc("save_order", {
    id: null,
    input: { customer_id: clients[c.client], due_at: c.due, delivery: false, address: null, description: c.description,
      items: c.items, client_ref: crypto.randomUUID(), deposit: c.acompte },
  }, caissiere).then(() => faites++, (e) => console.log("commande :", e.message));
}
console.log("restaurant prêt ; commandes :", faites, "/", commandes.length);

// Table où l'on met des fauteuils club pendant le tournage : une table de la salle dessinée par l'assistant qui
// peut grandir sans toucher ses voisines (essai par le serveur, puis remise en place).
async function tableAgrandissable(nomNiveau) {
  const plan = await rpc("plan_get", {}, admin);
  const niveau = plan.floors.find((f) => f.name === nomNiveau);
  if (!niveau) return null;
  const tables = plan.fixtures
    .filter((f) => f.floor_id === niveau.id && /^table_(carree_4|rect_4|rect_6)/.test(f.model))
    // Les tables carrées de 4 d'abord (elles grandissent le moins), puis par numéro.
    .sort((a, b) => (b.model === "table_carree_4") - (a.model === "table_carree_4") || a.code.localeCompare(b.code, undefined, { numeric: true }));
  for (const t of tables) {
    const m = 0.45;
    const essai = await rpc("plan_save_fixture", { id: t.id, input: { x: t.x - m, y: t.y - m, w: t.w + 2 * m, h: t.h + 2 * m } }, admin).then(() => true, () => false);
    if (!essai) continue;
    await rpc("plan_save_fixture", { id: t.id, input: { x: t.x, y: t.y, w: t.w, h: t.h } }, admin).catch((e) => console.log("remise en place :", e.message));
    return t.code;
  }
  return null;
}

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const GPU = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];

// Curseur visible (Playwright ne déplace pas le vrai curseur de l'écran virtuel) et onde au clic.
const curseur = `
  addEventListener("DOMContentLoaded", () => {
    const c = document.createElement("div");
    c.id = "pub-curseur";
    c.innerHTML = '<svg width="34" height="34" viewBox="0 0 24 24"><path d="M4 2l15 11.5-6.6 1.2 3.9 6.9-2.9 1.6-3.9-7L4 20z" fill="#0f172a" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(c.style, { position: "fixed", left: "0", top: "0", zIndex: 2147483647, pointerEvents: "none", transform: "translate(-200px,-200px)", filter: "drop-shadow(0 2px 3px rgba(0,0,0,.35))" });
    document.body.appendChild(c);
    addEventListener("mousemove", (e) => { c.style.transform = "translate(" + (e.clientX - 5) + "px," + (e.clientY - 3) + "px)"; }, true);
    addEventListener("mousedown", (e) => {
      const o = document.createElement("div");
      Object.assign(o.style, { position: "fixed", left: e.clientX - 24 + "px", top: e.clientY - 24 + "px", width: "48px", height: "48px", borderRadius: "50%",
        border: "4px solid rgba(20,184,166,.9)", zIndex: 2147483646, pointerEvents: "none", transition: "transform .45s ease-out, opacity .45s ease-out" });
      document.body.appendChild(o);
      requestAnimationFrame(() => { o.style.transform = "scale(1.8)"; o.style.opacity = "0"; });
      setTimeout(() => o.remove(), 500);
    }, true);
  });`;

// Impression : pas de fenêtre du système pendant le tournage ; la page imprimée est montrée à l'écran par
// montrerImpression, posée comme une feuille sur un fond gris.
const impression = `window.print = () => { window.__imprime = Date.now(); };
  // Pas de soulignement rouge du correcteur sous les textes tapés (ID de transaction, plat du jour).
  addEventListener("focusin", (e) => { if (e.target && "spellcheck" in e.target) e.target.spellcheck = false; }, true);`;

function filmer(display, fichier) {
  return spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-video_size", "1920x1080", "-framerate", "30", "-draw_mouse", "0",
    "-i", `${display}.0`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", `${OUT}/${fichier}`],
  { stdio: ["pipe", "inherit", "inherit"] });
}

// ───────────── 2. Téléphone du gérant (sur le Wi-Fi du restaurant) ─────────────
// Champs date et heure du système en français (sous Linux, Chromium suit LANGUAGE, pas la langue du contexte).
const FR = { LANG: "fr_FR.UTF-8", LANGUAGE: "fr" };
const navTel = await chromium.launch({ args: ["--lang=fr-FR", ...GPU], env: { ...process.env, ...FR } });
const ctxTel = await navTel.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: ANDROID, locale: "fr-FR" });
await ctxTel.addInitScript((t) => {
  sessionStorage.setItem("gm-token", t);
  localStorage.setItem("gm-lang", "fr");
  localStorage.setItem("gm-poste-name", "Téléphone de Kadiatou");
  localStorage.setItem("gm-update-dismissed", "99.0.0");
}, admin);
const tel = await ctxTel.newPage();
async function capturerTelephone(fichier) {
  try {
    await tel.goto(`${SRV}/#/dashboard`);
    await tel.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    const actualiser = tel.getByRole("button", { name: "Actualiser" });
    await actualiser.first().waitFor({ timeout: 30_000 });
    await actualiser.first().click();
    await tel.waitForTimeout(3500);
    await tel.screenshot({ path: `${OUT}/${fichier}.png` });
    // Plus bas : produits à réapprovisionner.
    await tel.getByText("Produits à réapprovisionner").first().scrollIntoViewIfNeeded().catch(() => {});
    await tel.waitForTimeout(1200);
    await tel.screenshot({ path: `${OUT}/${fichier}-bas.png` });
    console.log("capture", fichier);
  } catch (e) {
    console.log(`capture ${fichier} :`, e.message);
  }
}

// ───────────── 3. PC du restaurant, filmé ─────────────
const nav = await chromium.launch({
  headless: false,
  env: { ...process.env, ...FR, DISPLAY },
  // Zoom 150 % : l'interface (1280 x 720 en pixels CSS) reste lisible dans une vidéo 1920 x 1080.
  args: ["--window-position=0,0", "--window-size=1920,1080", "--force-device-scale-factor=1.5", "--hide-scrollbars",
    "--disable-infobars", "--no-first-run", "--lang=fr-FR", ...GPU],
});
const ctx = await nav.newContext({ viewport: null, locale: "fr-FR", userAgent: WINDOWS });
await ctx.addInitScript((t) => {
  // Le compte change pendant le tournage (la caissière à la caisse) : on ne remet pas celui de l'administratrice.
  if (!sessionStorage.getItem("gm-token")) sessionStorage.setItem("gm-token", t);
  localStorage.setItem("gm-lang", "fr");
  localStorage.setItem("gm-update-dismissed", "99.0.0");
  // La 3D reste en « Réaliste » pendant le tournage (le rendu logiciel de Xvfb est lent).
  localStorage.setItem("gm-plan3d", JSON.stringify({ quality: "realistic", products: true, photos: false, highWalls: false }));
  localStorage.setItem("gm-plan3d-auto-simple", "1");
}, admin);
await ctx.addInitScript({ content: curseur });
await ctx.addInitScript({ content: impression });
const page = await ctx.newPage();
// La 3D « Réaliste » est rendue sans carte graphique (SwiftShader) : la page répond lentement.
page.setDefaultTimeout(60_000);
page.on("pageerror", (e) => console.log("erreur page :", e.message));
try {
  const cdp = await ctx.newCDPSession(page);
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "fullscreen" } });
} catch (e) {
  console.log("plein écran :", e.message);
}

async function aller(x, y, etapes = 10) {
  await page.mouse.move(x, y, { steps: etapes });
}
async function survoler(loc, pause = 250) {
  const l = loc.first();
  await l.waitFor({ state: "visible", timeout: 60_000 });
  await l.scrollIntoViewIfNeeded().catch(() => {});
  const b = await l.boundingBox();
  await aller(b.x + b.width / 2, b.y + b.height / 2);
  await sleep(pause);
}
async function cliquer(loc, pause = 250) {
  await survoler(loc, pause);
  await page.mouse.down();
  await sleep(70);
  await page.mouse.up();
}
async function taper(loc, texte, delai = 110) {
  await cliquer(loc);
  await loc.first().fill("");
  await page.keyboard.type(texte, { delay: delai });
}
async function choisir(select, valeur) {
  await survoler(select);
  await page.mouse.down();
  await sleep(70);
  await page.mouse.up();
  await sleep(500);
  // La liste du système (fenêtre à part) se ferme ; la valeur est choisie comme au clavier.
  await page.keyboard.press("Escape");
  await select.first().selectOption(valeur);
}
async function sequence(nom, fn) {
  repere(nom);
  try {
    await fn();
  } catch (e) {
    console.log(`séquence ${nom} : ${e.message.split("\n")[0]}`);
    await page.keyboard.press("Escape").catch(() => {});
  }
}
async function allerA(hash, attente = 2500) {
  await page.goto(`${SRV}/${hash}`);
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await sleep(attente);
}
async function compte(token, hash) {
  await page.evaluate((t) => sessionStorage.setItem("gm-token", t), token);
  await page.goto(`${SRV}/${hash}`);
  await page.reload();
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await sleep(2200);
}
// Montre la page imprimée (appel à window.print juste avant) pendant `ms`, puis revient à l'écran : une copie de
// #print-root dans un calque, à la largeur du papier (ticket) ou d'une page A4. Le média « print » émulé ne tenait
// pas à l'écran (ticket montré une seconde au tournage 1).
async function montrerImpression(ms, defiler = 0) {
  await page.waitForFunction(() => window.__imprime, null, { timeout: 15_000 });
  await page.evaluate(() => {
    window.__imprime = 0;
    const papier = /#print-root \{ width: ([\d.]+)mm/.exec(document.getElementById("print-page-style")?.textContent || "");
    const calque = document.createElement("div");
    calque.id = "demo-impression";
    calque.style.cssText = "position:fixed;inset:0;z-index:99999;background:#e5e7eb;overflow:auto;padding:28px 0 60px;";
    const feuille = document.createElement("div");
    feuille.style.cssText = "background:#fff;color:#000;margin:0 auto;padding:22px 26px;box-shadow:0 10px 34px rgba(15,23,42,.28);"
      + `border-radius:4px;zoom:1.25;max-width:210mm;width:${papier ? `${papier[1]}mm` : "210mm"};box-sizing:content-box;`;
    feuille.innerHTML = document.getElementById("print-root")?.innerHTML || "";
    calque.appendChild(feuille);
    document.body.appendChild(calque);
  });
  await sleep(defiler ? ms / 2 : ms);
  if (defiler) {
    await page.mouse.wheel(0, defiler);
    await sleep(ms / 2);
  }
  await page.evaluate(() => document.getElementById("demo-impression")?.remove());
}
// Fait monter la vue du plan (boutons Dessus / 3D / Visite) en haut de l'écran : la 3D prend toute la hauteur.
const planEnHaut = () => page.locator(".plan-views").first().evaluate((e) => e.scrollIntoView({ block: "start", behavior: "smooth" })).catch(() => {});
// Glisser dans la vue 3D pour la faire tourner.
async function tourner3d(sens = 1, etapes = 60) {
  const c = await page.locator(".plan3d canvas").first().boundingBox().catch(() => null);
  if (!c) return;
  const y = c.y + Math.min(c.height, 720 - c.y) * 0.5;
  const [a, b] = sens > 0 ? [0.72, 0.3] : [0.3, 0.72];
  await aller(c.x + c.width * a, y);
  await page.mouse.down();
  await aller(c.x + c.width * b, y + 25, etapes);
  await page.mouse.up();
}
const niveau = (nom) => page.locator(".plan-floors button.chip").filter({ hasText: new RegExp(`^\\s*${nom}\\s*$`) });
const vues = page.locator(".plan-views button");
const fenetre = (titre) => page.locator(".modal").filter({ hasText: titre });
const champ = (racine, etiquette) => racine.locator("label.field").filter({ hasText: etiquette });

await page.goto(`${SRV}/#/locations`);
await page.getByRole("button", { name: "Modifier le plan" }).waitFor({ timeout: 60_000 });
if (await niveau("Le Fleuve").count()) await niveau("Le Fleuve").first().click();
await vues.nth(1).click().catch(() => {});
await sleep(6000);
await planEnHaut();
await sleep(1500);

const film = filmer(DISPLAY, "restaurant.mp4");
t0 = Date.now();
await sleep(500);

try {
  // 1. Le restaurant en 3D : salle, terrasse, bar, cuisine.
  await sequence("ouverture-3d", async () => {
    await sleep(1500);
    await tourner3d(1, 35);
    await sleep(1800);
  });

  // 2. L'assistant dessine une salle : dimensions, couverts, terrasse, bar, sièges « mixte ».
  await sequence("assistant", async () => {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
    await sleep(900);
    await cliquer(niveau("Rez-de-chaussée"));
    await sleep(800);
    await cliquer(page.getByRole("button", { name: "Modifier le plan" }));
    await sleep(800);
    await cliquer(page.getByRole("button", { name: "Créer ma boutique" }));
    const modal = fenetre("Créer ma boutique");
    const champs = modal.locator(".proposal-form input");
    await champs.nth(1).waitFor({ timeout: 60_000 });
    await modal.getByText("Chargement de la 3D").waitFor({ state: "detached", timeout: 60_000 }).catch(() => {});
    await sleep(1000);
    await taper(champs.nth(1), "14");
    await sleep(300);
    await taper(champs.nth(2), "10");
    await sleep(300);
    await taper(champ(modal, "Couverts souhaités").locator("input"), "40");
    await sleep(300);
    await taper(champ(modal, "Terrasse devant").locator("input"), "3");
    await sleep(300);
    const bar = modal.locator("label.check").filter({ hasText: "comptoir de bar" }).locator("input");
    if (!(await bar.isChecked())) await cliquer(bar);
    await sleep(300);
    await choisir(champ(modal, "Sièges").locator("select"), "mixte");
    await sleep(1200);
    // Le formulaire a défilé jusqu'aux sièges : on remonte à l'aperçu, avec ses coins salon près de l'entrée.
    await modal.locator(".proposal-preview").first().evaluate((e) => e.scrollIntoView({ block: "start", behavior: "smooth" })).catch(() => {});
    await modal.locator(".proposal-busy").waitFor({ state: "detached", timeout: 60_000 }).catch(() => {});
    await sleep(4500);
    repere("assistant-garder");
    await cliquer(modal.getByRole("button", { name: "Garder ce plan" }));
    await fenetre("Créer ma boutique").waitFor({ state: "detached", timeout: 90_000 });
    await sleep(3000);
    await tourner3d(-1, 25);
    await sleep(1000);
  });

  // 3. Des fauteuils club à une table (elle s'agrandit), puis un canapé posé depuis la palette.
  await sequence("fauteuils", async () => {
    const code = await tableAgrandissable("Rez-de-chaussée");
    console.log("table aux fauteuils :", code);
    await cliquer(vues.first());
    await sleep(1600);
    if (code) {
      await page.locator(".map-floor").first().evaluate((e) => e.ownerSVGElement?.scrollIntoView({ block: "center", behavior: "smooth" })).catch(() => {});
      await sleep(900);
      await cliquer(page.locator(`.map-fixture[data-code="${code}"] rect`));
      await sleep(1200);
      const panneau = page.locator(".fixture-panel");
      await choisir(champ(panneau, "Sièges").locator("select"), "club");
      await sleep(900);
      await cliquer(panneau.getByRole("button", { name: "Enregistrer", exact: true }));
      await sleep(2000);
    }
    repere("fauteuils-canape");
    await taper(page.locator(".palette-search input"), "canapé", 120);
    await sleep(900);
    await cliquer(page.locator(".palette-item").filter({ hasText: /Canapé 3 places/ }));
    await sleep(2500);
    // La salle en 3D : la table aux fauteuils club et le canapé.
    repere("fauteuils-3d");
    await cliquer(vues.nth(1));
    await sleep(1200);
    await planEnHaut();
    await page.locator(".plan3d canvas").first().waitFor({ timeout: 60_000 }).catch(() => {});
    await sleep(5000);
    await tourner3d(1, 45);
    await sleep(2500);
  });

  // 4. Les couverts du niveau, puis la liste des tables imprimée.
  await sequence("couverts", async () => {
    await cliquer(page.getByRole("button", { name: "Terminer la modification" }));
    await sleep(600);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
    await sleep(900);
    await survoler(page.locator(".stat-card").filter({ hasText: "Couverts du niveau" }), 1500);
    await cliquer(page.getByRole("button", { name: "Imprimer le plan" }));
    await montrerImpression(6000, 700);
    await sleep(600);
  });

  // 5. La caisse : le plat du jour en article libre, deux bissap, Orange Money, le ticket.
  await sequence("caisse", async () => {
    await compte(caissiere, "#/pos");
    await cliquer(page.locator('button[title^="Article libre"]'));
    const libre = fenetre("Article libre");
    await libre.locator("input").first().waitFor();
    await sleep(500);
    await taper(libre.locator("input").first(), "Plat du jour : poisson au four", 70);
    await taper(libre.locator("input.input-lg"), "3500", 130);
    await sleep(300);
    await taper(libre.locator("input").nth(2), "2", 130);
    await sleep(500);
    await cliquer(libre.getByRole("button", { name: "Ajouter au ticket" }));
    await sleep(800);
    await taper(page.locator(".pos-search input"), "Bissap", 110);
    await sleep(900);
    const bissap = page.locator(".product-tile").filter({ hasText: "Jus de bissap" });
    await cliquer(bissap);
    await sleep(500);
    await cliquer(bissap);
    await sleep(1000);
    repere("caisse-paiement");
    await page.keyboard.press("F9");
    await page.locator(".method-grid .method").first().waitFor({ timeout: 30_000 });
    await sleep(700);
    await cliquer(page.locator(".method-grid .method").filter({ hasText: "Orange Money" }));
    await sleep(1200);
    await taper(page.locator('input[placeholder^="Ex. MP"]'), "MP261217.1342.A57391", 60);
    await sleep(900);
    await cliquer(page.getByRole("button", { name: "Valider la vente (Entrée)" }));
    await page.locator(".sale-done").waitFor({ timeout: 60_000 });
    await sleep(1600);
    await cliquer(page.getByRole("button", { name: "Imprimer le ticket" }));
    await montrerImpression(3500);
    await cliquer(page.getByRole("button", { name: "Nouvelle vente" }));
    await sleep(500);
  });

  // 6. Une commande à l'avance : gâteau d'anniversaire pour samedi, acompte de 15 000 FCFA.
  await sequence("commande", async () => {
    await allerA("#/orders", 1800);
    await cliquer(page.getByRole("button", { name: "Nouvelle commande" }));
    const modal = fenetre("Nouvelle commande");
    await taper(modal.getByPlaceholder("Nom ou téléphone du client…"), "Aïss", 120);
    await sleep(900);
    await cliquer(modal.locator(".order-customer-results .list-btn").filter({ hasText: "Aïssata" }));
    await sleep(500);
    await cliquer(modal.locator('input[type="date"]'));
    await modal.locator('input[type="date"]').fill(samedi);
    await sleep(300);
    await cliquer(modal.locator('input[type="time"]'));
    await modal.locator('input[type="time"]').fill("16:00");
    await sleep(300);
    await taper(modal.getByPlaceholder("Ajouter un produit…"), "Gâteau d'anni", 90);
    await sleep(1000);
    await cliquer(modal.locator(".picker-menu .picker-item").first());
    await sleep(600);
    await taper(modal.locator(".order-line-note").first(), "Joyeux anniversaire Awa", 70);
    await sleep(300);
    await taper(modal.locator("textarea"), "Décor rose, bougies 1 et 0", 60);
    await sleep(300);
    repere("commande-acompte");
    await taper(champ(modal, "Montant reçu").locator("input"), "15000", 130);
    await sleep(1400);
    await cliquer(modal.getByRole("button", { name: "Enregistrer la commande" }));
    await fenetre("Nouvelle commande").waitFor({ state: "detached", timeout: 30_000 });
    await sleep(1800);
  });

  // 7. La commande du jour (Fanta) est prête : le message WhatsApp, la fiche de préparation sans les prix.
  await sequence("prete", async () => {
    const carte = page.locator(".order-card").filter({ hasText: "Fanta Diallo" });
    await carte.first().scrollIntoViewIfNeeded();
    await sleep(600);
    await cliquer(carte.getByRole("button", { name: "Prête" }));
    await sleep(1500);
    // Le lien « Prévenir » ouvre WhatsApp avec le message prêt : survolé seulement (pas de WhatsApp dans le film).
    await survoler(carte.getByRole("link", { name: "Prévenir" }), 1800);
    await cliquer(carte.getByRole("button", { name: "Fiche" }));
    await montrerImpression(3500);
  });

  // 8. Le retrait à la caisse : l'acompte est déduit, le reste payé en espèces.
  await sequence("retrait", async () => {
    await allerA("#/pos", 1800);
    await cliquer(page.locator('button[title^="Commandes à l\'avance"]'));
    const liste = fenetre("Commandes à retirer");
    const carte = liste.locator(".order-card").filter({ hasText: "Fanta Diallo" });
    await carte.first().waitFor();
    await sleep(1000);
    await cliquer(carte.getByRole("button", { name: "Retrait" }));
    // Fenêtre du retrait (dans celle de la liste) : la dernière qui parle du reste à payer.
    const retrait = page.locator(".modal").filter({ hasText: "Reste à payer" }).last();
    await retrait.waitFor();
    await sleep(2200);
    await taper(retrait.locator("input.input-lg"), "15000", 140);
    await sleep(1500);
    await cliquer(retrait.getByRole("button", { name: "Valider le retrait" }));
    await page.locator(".order-done").waitFor({ timeout: 60_000 });
    await sleep(2200);
    await cliquer(page.getByRole("button", { name: "Terminer" }));
    await sleep(400);
    await page.keyboard.press("Escape").catch(() => {});
  });

  // 9. Le stock a suivi : le bissap passe sous son seuil (tableau de bord de la gérante).
  await sequence("stock", async () => {
    await compte(admin, "#/dashboard");
    await survoler(page.locator(".stat-card").filter({ hasText: "Alertes stock" }), 1200);
    const carte = page.locator(".card").filter({ hasText: "Produits à réapprovisionner" });
    await carte.first().evaluate((e) => e.scrollIntoView({ block: "center", behavior: "smooth" }));
    await sleep(1200);
    await survoler(carte.locator("tr").filter({ hasText: "bissap" }), 2500);
  });

  // 10. Le téléphone de la gérante (capture prise maintenant ; posée au montage).
  await sequence("telephone", async () => {
    await capturerTelephone("telephone-apres");
  });
  repere("fin");
} catch (e) {
  console.log("tournage :", e.message);
}
await sleep(500);
film.stdin.write("q");
await new Promise((r) => film.on("close", r));
fs.writeFileSync(`${OUT}/reperes.json`, JSON.stringify(reperes, null, 2));
await nav.close();
await navTel.close();
console.log("tournage terminé :", reperes.length, "repères");

// ───────────── 4. Commentaire provisoire (voix de synthèse Piper SIWIS, CC BY 4.0) ─────────────
// Remplacé au montage par la voix de Tony (ElevenLabs) quand elle est enregistrée : mêmes phrases, mêmes numéros.
const COMMENTAIRE = [
  "Voici le restaurant Le Fleuve dans GestiMarket : la salle, la terrasse, le bar et la cuisine, en trois D.",
  "Pour dessiner votre salle, donnez ses dimensions et vos couverts : l'assistant propose le plan, avec des chaises, des fauteuils ou des coins salon.",
  "Des fauteuils à une table, un canapé en plus : vous arrangez la salle comme elle est.",
  "GestiMarket compte vos couverts, et imprime la liste des tables.",
  "À la caisse, le plat du jour se vend même sans fiche, avec les boissons, et le client paie par Orange Money.",
  "Un gâteau d'anniversaire pour samedi ? Notez la commande et l'acompte.",
  "La commande du jour est prête : un clic prépare le message WhatsApp au client.",
  "Au retrait, l'acompte est déduit : la caisse encaisse seulement le reste.",
  "Le stock suit chaque vente : le bissap sera bientôt fini, GestiMarket vous prévient.",
  "Et sur votre téléphone, vous suivez les ventes et les commandes du jour, par le Wi-Fi du restaurant, même sans Internet.",
  "GestiMarket, par Eden Dev. Demandez votre démonstration sur WhatsApp, au quatre-vingt-dix-sept, douze, soixante-deux, zéro deux.",
];
fs.writeFileSync(`${OUT}/commentaire.json`, JSON.stringify(COMMENTAIRE, null, 2));
if (process.env.PIPER_VOICES) {
  COMMENTAIRE.forEach((texte, i) => {
    const fichier = `${OUT}/voix-${String(i + 1).padStart(2, "0")}.wav`;
    const r = spawnSync("piper", ["--model", `${process.env.PIPER_VOICES}/fr_FR-siwis-medium.onnx`, "--length_scale", "1.04", "--output_file", fichier],
      { input: texte, encoding: "utf8" });
    console.log(r.status === 0 ? `voix ${fichier}` : `voix ${i + 1} : ${r.stderr?.slice(0, 200)}`);
  });
}
