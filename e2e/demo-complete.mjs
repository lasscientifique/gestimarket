// Tournage de la « démo complète » restaurant et pâtisserie (environ 3 min 30, 19 phrases) : vrai logiciel, restaurant
// décrit par un fichier de scénario (nom, carte, plan, équipe, clients, commandes, gestes filmés, commentaire).
//
// Scénario : $DEMO_SCENARIO, sinon e2e/scenarios/complet-exemple.json (restaurant fictif « Le Fleuve ») ; en anglais :
// e2e/scenarios/complet-example-en.json ("langue": "en" : interface, tickets et écran client en anglais). Un scénario
// privé (vrai commerce, avant son accord) entre dans le dépôt chiffré ; le workflow le déchiffre, et chiffre tout ce
// qui sort du tournage (voir .github/workflows/demo-complete.yml). Ce script n'écrit donc rien du scénario dans la
// sortie standard : tout va dans pub/out/journal.txt.
//
// Déroulé : le rez-de-chaussée en 3D → l'assistant dessine l'étage (lounge : fauteuils et coins salon) → des fauteuils
// club à une table et un canapé → couverts et liste des tables → la carte importée (CSV) → l'équipe et ses droits →
// une promotion sur les jus → la caisse (burger, plat du jour en article libre, jus en promotion), l'écran client,
// Orange Money, le ticket → un gâteau commandé pour samedi avec acompte → la commande du jour prête (WhatsApp, fiche)
// → le retrait (acompte déduit) → la fidélité (étoiles, carte QR) → une livraison avec date de péremption → alertes
// de stock et de péremption → la clôture de caisse → le rapport du jour → le téléphone de la direction → fin.
//
// La vidéo ne montre pas ce que le logiciel ne fait pas : prise de commande à table par les serveurs, écran de
// cuisine, recettes, réservations de tables.
//
// Sorties dans pub/out : film.mp4, reperes.json, telephone-apres(-bas).png, ecran-client-*.png, commentaire.json,
// voix-NN.wav (voix de synthèse provisoire), journal.txt.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { PIN, testLicense } from "./boutique-exemple.mjs";

const S = JSON.parse(fs.readFileSync(process.env.DEMO_SCENARIO || "e2e/scenarios/complet-exemple.json", "utf8"));
const F = S.film;
// Langue du tournage. En anglais, les gestes cherchent les textes anglais de l'application elle-même
// (src/i18n/en.ts et en-messages.ts) : T("Enregistrer") → « Save ». TX : un morceau de texte (filtre « contient »).
const LANGUE = S.langue === "en" ? "en" : "fr";
function lireDico(fichier) {
  const t = fs.readFileSync(fichier, "utf8");
  const debut = t.indexOf("{", t.indexOf("export const"));
  return new Function(`return ${t.slice(debut, t.lastIndexOf("}") + 1)};`)();
}
const DICO = LANGUE === "en" ? { ...lireDico("src/i18n/en-messages.ts"), ...lireDico("src/i18n/en.ts") } : {};
const sansTraduction = new Set();
const T = (fr) => {
  if (LANGUE === "fr") return fr;
  if (fr in DICO) return DICO[fr];
  sansTraduction.add(fr);
  return fr;
};
const TX = (fr, en) => (LANGUE === "fr" ? fr : en);
const SRV = "http://127.0.0.1:7878";
const OUT = "pub/out";
const DISPLAY = process.env.PUB_DISPLAY ?? ":100";
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Tout le journal va dans pub/out/journal.txt (chiffré avec le reste pour un scénario privé), rien à l'écran.
console.log = (...m) => fs.appendFileSync(`${OUT}/journal.txt`, m.map(String).join(" ") + "\n");
console.error = console.log;
process.on("unhandledRejection", (e) => console.log("rejet :", e?.message ?? e));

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
// Heure de retrait d'aujourd'hui, `delai` minutes après le début du tournage (au quart d'heure, au plus tard `max`).
const heure = (delai, max = 23 * 60 + 30) => {
  const d = new Date();
  const m = Math.min(Math.ceil((d.getHours() * 60 + d.getMinutes() + delai) / 15) * 15, max);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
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

// ───────────── 1. Le restaurant du scénario ─────────────
const B = S.boutique;
const setup = await rpc("initial_setup", {
  input: {
    shop_name: B.nom, shop_phone: B.telephone, shop_address: B.adresse,
    currency_symbol: "FCFA", currency_decimals: 0, full_name: B.direction, username: "admin", pin: PIN,
    terms_version: (await rpc("terms_status")).current, lang: LANGUE,
  },
});
const admin = setup.token;
const lic = await rpc("license_status", {}, admin);
await rpc("license_import", { text: await testLicense(lic.pc_id) }, admin);
await rpc("set_business_type", { ids: ["restaurant", "bakery"], id: "restaurant", features: null, seed: false, pin: PIN }, admin).catch((e) => console.log("métier :", e.message));
// Un appel par réglage : un réglage refusé ne fait pas perdre les autres.
for (const values of [
  { om_merchant_number: B.om_numero, om_merchant_name: B.om_nom, om_qr_payload: "GESTIMARKET-DEMO-OM-70123456" },
  { mobile_operators: JSON.stringify(B.operateurs ?? []) },
  { loyalty_enabled: "1" },
]) {
  await rpc("update_settings", { values, pin: PIN }, admin).catch((e) => console.log("réglages :", e.message));
}

const cats = {};
for (const [name, color] of [...S.categories, ["Burgers", "#dc2626"]]) {
  cats[name] = await rpc("save_category", { id: null, input: { name, color, image_id: null, parent_id: null } }, admin).catch((e) => console.log("catégorie :", e.message));
}
// [nom, catégorie, achat, vente, stock (null : pas de stock suivi), seuil]
const ids = {};
for (const [name, cat, achat, vente, stock, min] of S.produits) {
  const input = {
    barcode: null, name, description: null, category_id: cats[cat], supplier_id: null, unit: S.unite ?? "pièce", purchase_price: achat, sale_price: vente,
    tax_rate: 0, min_stock: min, track_stock: stock !== null, active: true, image_id: null, location_id: null, expiry_date: null, brand: null, sku: null,
    initial_stock: stock ?? 0,
  };
  ids[name] = (await rpc("save_product", { id: null, input, pin: PIN }, admin)).id;
}
for (const [name, phone] of S.fournisseurs) {
  await rpc("save_supplier", { id: null, input: { name, contact: null, phone, email: null, address: null, notes: null } }, admin).catch((e) => console.log("fournisseur :", e.message));
}
// L'équipe : les comptes créés à l'installation (caisse1, gestionnaire) prennent un nom ; les autres sont créés.
const comptes = await rpc("list_users", {}, admin).catch(() => []);
for (const [full_name, username, role, pin] of S.equipe) {
  const existant = comptes.find((u) => u.username === username);
  await (existant
    ? rpc("save_user", { id: existant.id, input: { full_name, role }, pin: PIN }, admin)
    : rpc("save_user", { id: null, input: { username, full_name, role, pin }, pin: PIN }, admin)
  ).catch((e) => console.log("équipe :", e.message));
}
const clients = {};
for (const [name, phone] of S.clients) {
  clients[name] = (await rpc("save_customer", { id: null, input: { name, phone, credit_limit: 0 } }, admin)).id;
}

// Le rez-de-chaussée (pâtisserie avec salle et terrasse) remplace le niveau vide de l'installation ; l'étage est
// créé vide : l'assistant le dessine pendant le tournage.
const R = S.plan.rdc;
const E = S.plan.etage;
try {
  const plan = await rpc("plan_get", {}, admin);
  const rdc = plan.floors[0];
  await rpc("plan_generate_layout", {
    input: { floor_id: rdc?.id ?? null, name: R.nom, width: R.largeur, depth: R.profondeur, height: R.hauteur, entry: "bottom", storage_room: false,
      activities: [R.activite], format: R.format, covers: 0, terrace: R.terrasse, kitchen: true, bar: false, seat: R.sieges },
  }, admin);
  await rpc("plan_save_floor", { id: null, input: { name: E.nom, width: Number(E.largeur), depth: Number(E.profondeur) } }, admin);
} catch (e) {
  console.log("plan :", e.message);
}

// La caissière ouvre sa caisse ; ventes de la matinée, et achats des clients fidèles (leurs étoiles).
const caisse = setup.team.find((m) => m.username === "caisse1");
const caissiere = (await rpc("login", { username: "caisse1", pin: caisse.pin })).token;
await rpc("open_cash_session", { amount: 25000 }, caissiere).catch((e) => console.log("caisse :", e.message));
async function vendre(panier, client = null, n = 0) {
  try {
    const items = panier.map(([nom, q]) => ({ product_id: ids[nom], quantity: q, packaging_id: null }));
    const lignes = await rpc("sale_quote", { items, customer_id: client }, caissiere);
    const total = lignes.reduce((s, l, i) => s + l.unit_price * items[i].quantity, 0);
    const payments = n % 2 === 1
      ? [{ method: "orange_money", amount: total, reference: `MP2612${String(10 + (n % 80)).padStart(2, "0")}.12${n % 10}5.C${42310 + n}`, phone: null }]
      : [{ method: "cash", amount: Math.ceil(total / 1000) * 1000 }];
    await rpc("create_sale", { input: { items, customer_id: client, discount: 0, payments, note: null } }, caissiere);
  } catch (e) {
    console.log("vente :", e.message);
  }
}
let n = 0;
for (const panier of S.ventes_avant) await vendre(panier, null, n++);
const platFidele = S.produits.find((p) => p[4] === null && p[1] === S.categories[0][0])[0];
for (const [name, , achats] of S.clients) {
  for (let i = 0; i < achats; i++) await vendre([[platFidele, 1]], clients[name], n++);
}
// Commandes à l'avance déjà prises.
let faites = 0;
for (const c of S.commandes_avant) {
  const [montant, mode] = c.acompte;
  await rpc("save_order", {
    id: null,
    input: {
      customer_id: clients[c.client], due_at: `${jour(c.jour)} ${c.heure ?? heure(c.delai)}`, delivery: false, address: null, description: c.description,
      items: c.items.map(([nom, q, note]) => ({ product_id: ids[nom], quantity: q, ...(note ? { note } : {}) })), client_ref: crypto.randomUUID(),
      deposit: mode === "orange_money" ? { amount: montant, method: mode, reference: "MP261218.0915.C48213", phone: null } : { amount: montant, method: mode },
    },
  }, caissiere).then(() => faites++, (e) => console.log("commande :", e.message));
}
console.log("restaurant prêt ; commandes :", faites, "/", S.commandes_avant.length);

// La carte importée pendant le tournage (fichier CSV, séparateur point-virgule, comme un enregistrement d'Excel).
const csv = path.join(os.tmpdir(), S.carte_importee.fichier);
fs.writeFileSync(csv, `\ufeff${TX("Désignation;Catégorie;Prix d'achat;Prix de vente", "Name;Category;Purchase price;Sale price")}\n`
  + S.carte_importee.lignes.map((l) => l.join(";")).join("\n") + "\n");

// Table où l'on met des fauteuils club : une table du niveau qui peut grandir sans toucher ses voisines.
async function tableAgrandissable(nomNiveau) {
  const plan = await rpc("plan_get", {}, admin);
  const niveau = plan.floors.find((f) => f.name === nomNiveau);
  if (!niveau) return null;
  const tables = plan.fixtures
    .filter((f) => f.floor_id === niveau.id && /^table_(carree_4|rect_4|rect_6)/.test(f.model))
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
const POSTE = T("Caisse 1");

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

// Impression montrée à l'écran (pas de fenêtre du système) ; pas de soulignement du correcteur sous les textes tapés.
const impression = `window.print = () => { window.__imprime = Date.now(); };
  addEventListener("focusin", (e) => { if (e.target && "spellcheck" in e.target) e.target.spellcheck = false; }, true);`;

function filmer(display, fichier) {
  return spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-video_size", "1920x1080", "-framerate", "30", "-draw_mouse", "0",
    "-i", `${display}.0`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", `${OUT}/${fichier}`],
  { stdio: ["pipe", "ignore", "ignore"] });
}

// ───────────── 2. Téléphone de la direction et écran client (captures, posées au montage) ─────────────
const LOC = LANGUE === "en" ? "en-GB" : "fr-FR";
const FR = LANGUE === "en" ? { LANG: "en_GB.UTF-8", LANGUAGE: "en" } : { LANG: "fr_FR.UTF-8", LANGUAGE: "fr" };
const navTel = await chromium.launch({ args: [`--lang=${LOC}`, ...GPU], env: { ...process.env, ...FR } });
const ctxTel = await navTel.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: ANDROID, locale: LOC });
await ctxTel.addInitScript(([t, poste, langue]) => {
  sessionStorage.setItem("gm-token", t);
  localStorage.setItem("gm-lang", langue);
  localStorage.setItem("gm-poste-name", poste);
  localStorage.setItem("gm-update-dismissed", "99.0.0");
}, [admin, B.poste_telephone, LANGUE]);
const tel = await ctxTel.newPage();
async function capturerTelephone(fichier) {
  try {
    await tel.goto(`${SRV}/#/dashboard`);
    await tel.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    const actualiser = tel.getByRole("button", { name: T("Actualiser") });
    await actualiser.first().waitFor({ timeout: 30_000 });
    await actualiser.first().click();
    await tel.waitForTimeout(3500);
    await tel.screenshot({ path: `${OUT}/${fichier}.png` });
    await tel.getByText(T("Produits à réapprovisionner")).first().scrollIntoViewIfNeeded().catch(() => {});
    await tel.waitForTimeout(1200);
    await tel.screenshot({ path: `${OUT}/${fichier}-bas.png` });
    console.log("capture", fichier);
  } catch (e) {
    console.log(`capture ${fichier} :`, e.message);
  }
}
// Écran client (2ᵉ écran ou TV tourné vers le client) de la caisse filmée.
const ctxEcran = await navTel.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5, locale: LOC, userAgent: WINDOWS });
await ctxEcran.addInitScript((langue) => localStorage.setItem("gm-lang", langue), LANGUE);
const ecran = await ctxEcran.newPage();
await ecran.goto(`${SRV}/#/display?poste=${encodeURIComponent(POSTE)}`).catch((e) => console.log("écran client :", e.message));
function capturerEcran(fichier, attente = 1500) {
  // Sans attendre : le film continue pendant la capture.
  sleep(attente)
    .then(() => ecran.screenshot({ path: `${OUT}/${fichier}.png` }))
    .then(() => console.log("capture", fichier), (e) => console.log(`capture ${fichier} :`, e.message));
}

// ───────────── 3. PC du restaurant, filmé ─────────────
const nav = await chromium.launch({
  headless: false,
  env: { ...process.env, ...FR, DISPLAY },
  // Zoom 150 % : l'interface (1280 x 720 en pixels CSS) reste lisible dans une vidéo 1920 x 1080.
  args: ["--window-position=0,0", "--window-size=1920,1080", "--force-device-scale-factor=1.5", "--hide-scrollbars",
    "--disable-infobars", "--no-first-run", `--lang=${LOC}`, ...GPU],
});
const ctx = await nav.newContext({ viewport: null, locale: LOC, userAgent: WINDOWS });
await ctx.addInitScript(([t, poste, langue]) => {
  if (!sessionStorage.getItem("gm-token")) sessionStorage.setItem("gm-token", t);
  localStorage.setItem("gm-lang", langue);
  localStorage.setItem("gm-poste-name", poste);
  localStorage.setItem("gm-update-dismissed", "99.0.0");
  localStorage.setItem("gm-plan3d", JSON.stringify({ quality: "realistic", products: true, photos: false, highWalls: false }));
  localStorage.setItem("gm-plan3d-auto-simple", "1");
}, [admin, POSTE, LANGUE]);
await ctx.addInitScript({ content: curseur });
await ctx.addInitScript({ content: impression });
const page = await ctx.newPage();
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
  await page.keyboard.press("Escape");
  await select.first().selectOption(valeur);
}
async function cocher(case_, voulu = true) {
  const c = case_.first();
  if ((await c.isChecked()) !== voulu) await cliquer(c);
}
// Code PIN tapé au clavier dans la fenêtre du code (chiffres affichés en points).
async function codePin(pin) {
  await page.locator(".pin-dialog").waitFor({ timeout: 30_000 });
  await sleep(700);
  await page.keyboard.type(pin, { delay: 180 });
  await sleep(300);
  await page.keyboard.press("Enter");
  await page.locator(".pin-dialog").waitFor({ state: "detached", timeout: 30_000 }).catch(() => {});
}
async function sequence(nom, fn) {
  repere(nom);
  try {
    await fn();
  } catch (e) {
    console.log(`séquence ${nom} : ${e.message.split("\n")[0]}`);
    await page.keyboard.press("Escape").catch(() => {});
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
  // Page rechargée de zéro : sinon l'app voit encore l'ancien compte, qui n'a pas forcément le droit d'ouvrir `hash`
  // (une caissière renvoyée à l'accueil au lieu des rapports, prise 3).
  await page.goto("about:blank");
  await page.goto(`${SRV}/${hash}`);
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await sleep(2200);
}
// Montre la page imprimée (window.print appelé juste avant) pendant `ms` : une copie de #print-root posée comme une
// feuille sur un fond gris, à la largeur du papier.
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
const planEnHaut = () => page.locator(".plan-views").first().evaluate((e) => e.scrollIntoView({ block: "start", behavior: "smooth" })).catch(() => {});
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
const echappe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const niveau = (nom) => page.locator(".plan-floors button.chip").filter({ hasText: new RegExp(`^\\s*${echappe(nom)}\\s*$`) });
const vues = page.locator(".plan-views button");
const fenetre = (titre) => page.locator(".modal").filter({ hasText: titre });
const champ = (racine, etiquette) => racine.locator("label.field").filter({ hasText: etiquette });

await page.goto(`${SRV}/#/locations`);
await page.getByRole("button", { name: T("Modifier le plan") }).waitFor({ timeout: 60_000 });
if (await niveau(R.nom).count()) await niveau(R.nom).first().click();
await vues.nth(1).click().catch(() => {});
await sleep(6000);
await planEnHaut();
await sleep(1500);

const film = filmer(DISPLAY, "film.mp4");
t0 = Date.now();
await sleep(500);

try {
  // 1. Le rez-de-chaussée en 3D : pâtisserie, salle, terrasse.
  await sequence("ouverture-3d", async () => {
    await sleep(1500);
    await tourner3d(1, 35);
    await sleep(1800);
  });

  // 2. L'assistant dessine l'étage : dimensions, niveau à l'étage, couverts, bar, sièges « mixte » (coins salon).
  await sequence("etage", async () => {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
    await sleep(900);
    await cliquer(niveau(E.nom));
    await sleep(800);
    await cliquer(page.getByRole("button", { name: T("Modifier le plan") }));
    await sleep(800);
    await cliquer(page.getByRole("button", { name: T("Créer ma boutique") }));
    const modal = fenetre(T("Créer ma boutique"));
    const champs = modal.locator(".proposal-form input");
    await champs.nth(1).waitFor({ timeout: 60_000 });
    await modal.getByText(T("Chargement de la 3D…")).waitFor({ state: "detached", timeout: 60_000 }).catch(() => {});
    await sleep(1000);
    // L'étage est seulement la salle du restaurant : sans la vitrine de la pâtisserie (activités de ce plan).
    await cliquer(modal.locator(".wizard-activities .link-btn"));
    await sleep(700);
    await cliquer(modal.locator(".biz-card.active").filter({ hasText: TX("Boulangerie", "Bakery") }));
    await sleep(700);
    await cliquer(modal.locator(".wizard-activities .link-btn"));
    await sleep(900);
    await taper(champs.nth(1), E.largeur);
    await sleep(300);
    await taper(champs.nth(2), E.profondeur);
    await sleep(300);
    await cocher(modal.locator("label.check").filter({ hasText: TX("Niveau à l'étage", "Upper level") }).locator("input"));
    await sleep(500);
    // Pas de réserve à l'étage : la réserve est en bas.
    await cocher(modal.locator("label.check").filter({ hasText: TX("réserve au fond", "stockroom at the back") }).locator("input"), false);
    await sleep(300);
    await taper(champ(modal, T("Couverts souhaités")).locator("input"), E.couverts);
    await sleep(300);
    const cuisine = modal.locator("label.check").filter({ hasText: TX("cuisine", "kitchen") }).locator("input");
    if (await cuisine.count()) await cocher(cuisine, false);
    if (E.bar) await cocher(modal.locator("label.check").filter({ hasText: TX("comptoir de bar", "bar counter") }).locator("input"));
    await sleep(300);
    await choisir(champ(modal, T("Sièges")).locator("select"), E.sieges);
    await sleep(1200);
    await modal.locator(".proposal-preview").first().evaluate((e) => e.scrollIntoView({ block: "start", behavior: "smooth" })).catch(() => {});
    await modal.locator(".proposal-busy").waitFor({ state: "detached", timeout: 60_000 }).catch(() => {});
    await sleep(4500);
    repere("etage-garder");
    await cliquer(modal.getByRole("button", { name: T("Garder ce plan") }));
    await fenetre(T("Créer ma boutique")).waitFor({ state: "detached", timeout: 90_000 });
    await sleep(3000);
    await tourner3d(-1, 25);
    await sleep(1000);
  });

  // 3. Des fauteuils club à une table de l'étage (elle s'agrandit), puis un canapé posé depuis la palette.
  await sequence("fauteuils", async () => {
    const code = await tableAgrandissable(E.nom);
    console.log("table aux fauteuils :", code);
    await cliquer(vues.first());
    await sleep(1600);
    if (code) {
      await page.locator(".map-floor").first().evaluate((e) => e.ownerSVGElement?.scrollIntoView({ block: "center", behavior: "smooth" })).catch(() => {});
      await sleep(900);
      await cliquer(page.locator(`.map-fixture[data-code="${code}"] rect`));
      await sleep(1200);
      const panneau = page.locator(".fixture-panel");
      await choisir(champ(panneau, T("Sièges")).locator("select"), "club");
      await sleep(900);
      await cliquer(panneau.getByRole("button", { name: T("Enregistrer"), exact: true }));
      await sleep(2000);
    }
    repere("fauteuils-canape");
    await taper(page.locator(".palette-search input"), TX("canapé", "sofa"), 120);
    await sleep(900);
    await cliquer(page.locator(".palette-item").filter({ hasText: T("Canapé 3 places") }));
    await sleep(2500);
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
    await cliquer(page.getByRole("button", { name: T("Terminer la modification") }));
    await sleep(600);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
    await sleep(900);
    await survoler(page.locator(".stat-card").filter({ hasText: T("Couverts du niveau") }), 1500);
    await cliquer(page.getByRole("button", { name: T("Imprimer le plan") }));
    await montrerImpression(6000, 700);
    await sleep(600);
  });

  // 5. La carte importée : un fichier CSV (Excel), le contrôle des colonnes, le code PIN, les burgers dans la liste.
  await sequence("carte", async () => {
    await allerA("#/products", 1800);
    await cliquer(page.getByRole("button", { name: T("Importer"), exact: true }));
    const modal = fenetre(T("Importer des produits (Excel / CSV)"));
    await modal.locator(".file-drop").waitFor();
    await sleep(1200);
    const [choix] = await Promise.all([page.waitForEvent("filechooser", { timeout: 15_000 }), cliquer(modal.locator(".file-drop"))]);
    await choix.setFiles(csv);
    await modal.locator(".mapping").waitFor({ timeout: 15_000 });
    await sleep(800);
    await modal.locator(".mapping").evaluate((e) => e.scrollIntoView({ block: "start", behavior: "smooth" })).catch(() => {});
    await sleep(2500);
    repere("carte-importer");
    await cliquer(modal.getByRole("button", { name: new RegExp(`^${T("Importer")} \\d+`) }));
    await codePin(PIN);
    await modal.getByText(T("Import terminé")).waitFor({ timeout: 30_000 });
    await sleep(2200);
    await cliquer(modal.getByRole("button", { name: T("Terminer") }));
    // Restaurant : les plats importés sans stock ne suivent pas de stock (sinon « en rupture », invendables).
    const importes = await rpc("list_products", { filter: { category_id: cats["Burgers"] } }, admin).catch(() => []);
    console.log("plats importés :", importes.length, "; avec stock suivi :", importes.filter((p) => p.track_stock).length);
    await sleep(800);
    await taper(page.locator(".toolbar .search-box input").first(), "Burger", 120);
    await sleep(2500);
  });

  // 6. L'équipe : un compte et un code PIN par personne, des droits selon le rôle.
  await sequence("equipe", async () => {
    await allerA("#/users", 1800);
    for (const [nom] of S.equipe) {
      await survoler(page.locator(".staff-table tr").filter({ hasText: nom }), 900);
    }
    await page.mouse.wheel(0, 500);
    await sleep(2500);
  });

  // 7. Une promotion sur une catégorie : la caisse l'applique toute seule.
  await sequence("promotion", async () => {
    await allerA("#/promotions", 1500);
    await cliquer(page.getByRole("button", { name: T("Nouvelle promotion") }));
    const modal = fenetre(T("Nouvelle promotion"));
    await taper(champ(modal, T("Nom")).locator("input"), S.promotion.nom, 80);
    await sleep(300);
    // exact : dans le <label> du champ, le 1ᵉʳ bouton (« Un article ») porte le nom de tout le champ.
    await cliquer(modal.getByRole("button", { name: T("Une catégorie"), exact: true }));
    await sleep(400);
    await choisir(champ(modal, T("Catégorie")).locator("select"), String(cats[S.promotion.categorie]));
    await sleep(400);
    await taper(champ(modal, TX("Remise (%)", "Discount (%)")).locator("input"), String(S.promotion.pourcent), 150);
    await sleep(1200);
    await cliquer(modal.getByRole("button", { name: T("Enregistrer") }));
    await fenetre(T("Nouvelle promotion")).waitFor({ state: "detached", timeout: 30_000 });
    await sleep(1500);
    await survoler(page.locator("tr").filter({ hasText: S.promotion.nom }), 1500);
  });

  // 8. La caisse : un burger importé, le plat du jour en article libre, deux jus en promotion ; l'écran client ;
  //    Orange Money ; le ticket.
  await sequence("caisse", async () => {
    await compte(caissiere, "#/pos");
    await taper(page.locator(".pos-search input"), F.burger_recherche, 110);
    await sleep(900);
    await cliquer(page.locator(".product-tile").filter({ hasText: F.burger }));
    await sleep(700);
    await cliquer(page.locator(`button[title^="${T("Article libre")}"]`));
    const libre = fenetre(T("Article libre"));
    await libre.locator("input").first().waitFor();
    await sleep(500);
    const [nomPlat, prixPlat, qtePlat] = F.plat_du_jour;
    await taper(libre.locator("input").first(), nomPlat, 70);
    await taper(libre.locator("input.input-lg"), prixPlat, 130);
    await sleep(300);
    await taper(libre.locator("input").nth(2), qtePlat, 130);
    await sleep(500);
    await cliquer(libre.getByRole("button", { name: T("Ajouter au ticket") }));
    await sleep(800);
    await taper(page.locator(".pos-search input"), F.jus_recherche, 110);
    await sleep(900);
    const jus = page.locator(".product-tile").filter({ hasText: F.jus });
    await cliquer(jus);
    await sleep(500);
    await cliquer(jus);
    await sleep(1500);
    capturerEcran("ecran-client-panier");
    await sleep(1500);
    repere("caisse-paiement");
    await page.keyboard.press("F9");
    await page.locator(".method-grid .method").first().waitFor({ timeout: 30_000 });
    await sleep(700);
    await cliquer(page.locator(".method-grid .method").filter({ hasText: "Orange Money" }));
    await sleep(1200);
    capturerEcran("ecran-client-paiement", 800);
    await taper(page.locator('input[placeholder*="MP25"]'), F.ref_om, 60);
    await sleep(900);
    await cliquer(page.getByRole("button", { name: T("Valider la vente (Entrée)") }));
    await page.locator(".sale-done").waitFor({ timeout: 60_000 });
    capturerEcran("ecran-client-fin", 1200);
    await sleep(1600);
    await cliquer(page.getByRole("button", { name: T("Imprimer le ticket") }));
    await montrerImpression(3500);
    await cliquer(page.getByRole("button", { name: T("Nouvelle vente") }));
    await sleep(500);
  });

  // 9. Une commande à l'avance : gâteau d'anniversaire pour samedi, acompte.
  await sequence("commande", async () => {
    const C = F.commande;
    await allerA("#/orders", 1800);
    await cliquer(page.getByRole("button", { name: T("Nouvelle commande") }));
    const modal = fenetre(T("Nouvelle commande"));
    await taper(modal.getByPlaceholder(T("Nom ou téléphone du client…")), C.recherche, 120);
    await sleep(900);
    await cliquer(modal.locator(".order-customer-results .list-btn").filter({ hasText: C.client }));
    await sleep(500);
    await cliquer(modal.locator('input[type="date"]'));
    await modal.locator('input[type="date"]').fill(samedi);
    await sleep(300);
    await cliquer(modal.locator('input[type="time"]'));
    await modal.locator('input[type="time"]').fill(C.heure);
    await sleep(300);
    await taper(modal.getByPlaceholder(T("Ajouter un produit…")), C.produit, 90);
    await sleep(1000);
    await cliquer(modal.locator(".picker-menu .picker-item").first());
    await sleep(600);
    await taper(modal.locator(".order-line-note").first(), C.note, 70);
    await sleep(300);
    await taper(modal.locator("textarea"), C.description, 60);
    await sleep(300);
    repere("commande-acompte");
    await taper(champ(modal, TX("Montant reçu", "Amount received")).locator("input"), C.acompte, 130);
    await sleep(1400);
    await cliquer(modal.getByRole("button", { name: T("Enregistrer la commande") }));
    await fenetre(T("Nouvelle commande")).waitFor({ state: "detached", timeout: 30_000 });
    await sleep(1800);
  });

  // 10. La commande du jour est prête : le message WhatsApp (survolé), la fiche de préparation.
  await sequence("prete", async () => {
    const carte = page.locator(".order-card").filter({ hasText: F.commande_du_jour });
    await carte.first().scrollIntoViewIfNeeded();
    await sleep(600);
    await cliquer(carte.getByRole("button", { name: T("Prête") }));
    await sleep(1500);
    await survoler(carte.getByRole("link", { name: T("Prévenir") }), 1800);
    await cliquer(carte.getByRole("button", { name: T("Fiche") }));
    await montrerImpression(3500);
  });

  // 11. Le retrait à la caisse : l'acompte est déduit, le reste payé en espèces.
  await sequence("retrait", async () => {
    await allerA("#/pos", 1800);
    await cliquer(page.locator(`button[title^="${T("Commandes à l'avance")}"]`));
    const liste = fenetre(T("Commandes à retirer"));
    const carte = liste.locator(".order-card").filter({ hasText: F.commande_du_jour });
    await carte.first().waitFor();
    await sleep(1000);
    await cliquer(carte.getByRole("button", { name: T("Retrait") }));
    const retrait = page.locator(".modal").filter({ hasText: T("Reste à payer") }).last();
    await retrait.waitFor();
    await sleep(2200);
    await taper(retrait.locator("input.input-lg"), F.retrait_donne, 140);
    await sleep(1500);
    await cliquer(retrait.getByRole("button", { name: T("Valider le retrait") }));
    await page.locator(".order-done").waitFor({ timeout: 60_000 });
    await sleep(2200);
    await cliquer(page.getByRole("button", { name: T("Terminer") }));
    await sleep(400);
    await page.keyboard.press("Escape").catch(() => {});
  });

  // 12. La fidélité : les étoiles des clients, la carte QR.
  await sequence("fidelite", async () => {
    await compte(admin, "#/customers");
    const ligne = page.locator("tr").filter({ hasText: F.fidelite_client });
    await survoler(ligne.locator("td").nth(4), 1800);
    await cliquer(ligne.locator(`button[title="${T("Carte de fidélité")}"]`));
    await page.locator(".modal").last().waitFor();
    await sleep(3500);
    await page.keyboard.press("Escape");
    await sleep(500);
  });

  // 13. Une livraison : le produit, la quantité, le coût et la date de péremption du lot.
  await sequence("reception", async () => {
    const L = F.reception;
    await allerA("#/purchases", 1500);
    await cliquer(page.getByRole("button", { name: T("Nouvelle réception") }));
    const modal = fenetre(T("Nouvelle réception de marchandises"));
    await modal.waitFor();
    await sleep(600);
    await choisir(champ(modal, T("Fournisseur")).locator("select"), { label: L.fournisseur });
    await sleep(500);
    await taper(modal.getByPlaceholder(T("Ajouter un produit (recherche ou douchette)…")), L.recherche, 110);
    await sleep(900);
    await cliquer(modal.locator(".picker-menu .picker-item").filter({ hasText: L.produit }));
    await sleep(700);
    const ligne = modal.locator("tbody tr").filter({ hasText: L.produit });
    const saisies = ligne.locator('input[inputmode="decimal"]');
    await taper(saisies.nth(0), L.quantite, 140);
    await sleep(300);
    if ((await saisies.count()) > 1) await taper(saisies.nth(1), L.cout, 140);
    await sleep(300);
    await cliquer(ligne.locator('input[type="date"]'));
    await ligne.locator('input[type="date"]').fill(jour(L.peremption_jours));
    await sleep(1200);
    await cliquer(modal.getByRole("button", { name: T("Valider la réception") }));
    await sleep(900);
    await cliquer(page.getByRole("button", { name: T("Valider"), exact: true }).last());
    await fenetre(T("Nouvelle réception de marchandises")).waitFor({ state: "detached", timeout: 30_000 }).catch(() => {});
    await sleep(1800);
  });

  // 14. Les alertes : le jus presque fini, les produits à vendre avant leur date.
  await sequence("alertes", async () => {
    await allerA("#/dashboard", 1500);
    await survoler(page.locator(".stat-card").filter({ hasText: T("Alertes stock") }), 1200);
    const reappro = page.locator(".card").filter({ hasText: T("Produits à réapprovisionner") });
    await reappro.first().evaluate((e) => e.scrollIntoView({ block: "center", behavior: "smooth" }));
    await sleep(1200);
    await survoler(reappro.locator("tr").filter({ hasText: F.stock_alerte }), 2200);
    repere("alertes-peremption");
    const peremption = page.locator(".card").filter({ hasText: T("Péremption proche") });
    await peremption.first().evaluate((e) => e.scrollIntoView({ block: "center", behavior: "smooth" }));
    await sleep(1200);
    await survoler(peremption.locator("tr, li").filter({ hasText: F.reception.produit }), 2500);
  });

  // 15. Le soir : la caissière clôture sa caisse (espèces comptées = attendues), avec son code PIN.
  await sequence("cloture", async () => {
    const session = await rpc("current_cash_session", {}, caissiere).catch(() => null);
    await compte(caissiere, "#/cash");
    await cliquer(page.getByRole("button", { name: T("Clôturer ma caisse") }));
    const modal = fenetre(T("Clôture de caisse"));
    await modal.waitFor();
    await sleep(2500);
    await taper(modal.locator("input.input-lg"), String(session?.expected_now ?? 0), 130);
    await sleep(2200);
    await cliquer(modal.getByRole("button", { name: T("Clôturer la caisse") }));
    await codePin(caisse.pin);
    await sleep(3500);
    await page.keyboard.press("Escape").catch(() => {});
  });

  // 16. Le rapport du jour : chiffre d'affaires, marge, moyens de paiement, catégories.
  await sequence("rapport", async () => {
    await compte(admin, "#/reports");
    const auj = page.getByRole("button", { name: T("Aujourd'hui") });
    if (await auj.count()) await cliquer(auj);
    await sleep(2200);
    await survoler(page.getByText(T("Chiffre d'affaires TTC")).first(), 1500);
    await survoler(page.getByText(T("Par mode de paiement")).first(), 2000);
    await survoler(page.getByText(T("Par catégorie")).first(), 2200);
  });

  // 17. Le téléphone de la direction (capture prise maintenant ; posée au montage).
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
if (sansTraduction.size) console.log("textes sans traduction anglaise :", [...sansTraduction].join(" | "));

// ───────────── 4. Commentaire provisoire (voix de synthèse Piper : SIWIS en français, Lessac en anglais) ─────────────
fs.writeFileSync(`${OUT}/commentaire.json`, JSON.stringify(S.commentaire, null, 2));
if (process.env.PIPER_VOICES) {
  S.commentaire.forEach((texte, i) => {
    const fichier = `${OUT}/voix-${String(i + 1).padStart(2, "0")}.wav`;
    const r = spawnSync("piper", ["--model", `${process.env.PIPER_VOICES}/${LANGUE === "en" ? "en_US-lessac-medium" : "fr_FR-siwis-medium"}.onnx`,
      "--length_scale", "1.04", "--output_file", fichier],
      { input: texte, encoding: "utf8" });
    console.log(r.status === 0 ? `voix ${i + 1}` : `voix ${i + 1} : ${r.stderr?.slice(0, 200)}`);
  });
}
