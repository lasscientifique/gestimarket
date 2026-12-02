// Tournage publicitaire (décembre 2026) : plans propres du vrai logiciel pour la vidéo des réseaux sociaux.
//
// Prérequis (voir .github/workflows/publicite.yml) : GestiMarket en mode serveur sur :7878 (base vide), deux écrans
// virtuels Xvfb 1920x1080 ($PUB_DISPLAY pour la caisse, $PUB_DISPLAY_CLIENT pour l'écran client), ffmpeg.
// Pas de sous-titres ni de voix : le commentaire et la musique sont posés au montage.
//
// Sorties dans pub/out :
//   - caisse.mp4 : la caisse (vente, ticket, remise validée par le PIN d'un responsable), la connexion par code PIN,
//     puis la gestion (tableau de bord, plan 2D/3D, localiser, stock, journal, sécurité, sauvegarde, appareils connectés) ;
//   - ecran-client.mp4 : l'écran client de la même caisse, filmé en même temps (même départ) ;
//   - reperes.json : début de chaque séquence (secondes depuis le départ commun) ;
//   - ticket.png : le ticket de la vente ; telephone-*.png, tablette-*.png : captures nettes.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { chromium } from "playwright";
import { PIN, seedShop } from "./boutique-exemple.mjs";

const SRV = "http://127.0.0.1:7878";
const OUT = "pub/out";
const DISPLAY = process.env.PUB_DISPLAY ?? ":100";
const DISPLAY_CLIENT = process.env.PUB_DISPLAY_CLIENT ?? ":101";
const POSTE = "Caisse 1";
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// ───────────── Repères ─────────────
const reperes = [];
let t0 = 0;
const repere = (nom) => {
  const s = (Date.now() - t0) / 1000;
  reperes.push({ nom, s: Math.round(s * 100) / 100 });
  console.log(`repère ${nom} : ${s.toFixed(2)} s`);
};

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

// Zoom 150 % : l'interface (1280 x 720 en pixels CSS) reste lisible dans une vidéo 1920 x 1080.
async function navigateur(display) {
  return chromium.launch({
    headless: false,
    env: { ...process.env, DISPLAY: display },
    args: ["--window-position=0,0", "--window-size=1920,1080", "--force-device-scale-factor=1.5", "--hide-scrollbars",
      "--disable-infobars", "--no-first-run", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
}

async function pleinEcran(ctx, page) {
  try {
    const cdp = await ctx.newCDPSession(page);
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "fullscreen" } });
  } catch (e) {
    console.log("plein écran :", e.message);
  }
}

function filmer(display, fichier) {
  return spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-video_size", "1920x1080", "-framerate", "30", "-draw_mouse", "0",
    "-i", `${display}.0`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", `${OUT}/${fichier}`],
  { stdio: ["pipe", "inherit", "inherit"] });
}

// ───────────── 1. Boutique d'exemple (la même que les vidéos d'aide) ─────────────
const shop = await seedShop((cmd, args, token) => rpc(cmd, args, token));
console.log("boutique d'exemple prête");

// La caisse et son écran client se présentent comme un PC Windows dans la liste des appareils connectés.
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const ANDROID_TABLETTE = "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// ───────────── 2. Autres appareils de la boutique, connectés au serveur pendant tout le tournage ─────────────
// (hors champ : ils apparaissent dans « Poste & réseau » → « Appareils connectés au serveur »)
const navAppareils = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
for (const [nom, token, chemin, vue, ua] of [
  ["Téléphone d'Awa", shop.admin, "/#/dashboard", { width: 390, height: 844 }, ANDROID],
  ["Tablette rayon", shop.caissiere, "/#/finder", { width: 820, height: 1180 }, ANDROID_TABLETTE],
]) {
  const c = await navAppareils.newContext({ viewport: vue, isMobile: true, hasTouch: true, userAgent: ua, locale: "fr-FR" });
  await c.addInitScript(([t, n]) => {
    if (!sessionStorage.getItem("gm-token")) sessionStorage.setItem("gm-token", t);
    localStorage.setItem("gm-poste-name", n);
    localStorage.setItem("gm-update-dismissed", "99.0.0");
  }, [token, nom]);
  await (await c.newPage()).goto(`${SRV}${chemin}`);
}

// ───────────── 3. Écran client (2ᵉ écran de la caisse) ─────────────
const navClient = await navigateur(DISPLAY_CLIENT);
const ctxClient = await navClient.newContext({ viewport: null, locale: "fr-FR", userAgent: WINDOWS });
const pageClient = await ctxClient.newPage();
pageClient.on("pageerror", (e) => console.log("erreur écran client :", e.message));
await pleinEcran(ctxClient, pageClient);
await pageClient.goto(`${SRV}/#/display?poste=${encodeURIComponent(POSTE)}`);

// ───────────── 4. Caisse ─────────────
const nav = await navigateur(DISPLAY);
const ctx = await nav.newContext({ viewport: null, locale: "fr-FR", userAgent: WINDOWS });
await ctx.addInitScript(([t, poste]) => {
  // Une seule fois : après la déconnexion filmée, la page de connexion doit rester affichée.
  if (!sessionStorage.getItem("pub-init")) {
    sessionStorage.setItem("pub-init", "1");
    sessionStorage.setItem("gm-token", t);
  }
  localStorage.setItem("gm-lang", "fr");
  localStorage.setItem("gm-update-dismissed", "99.0.0");
  // L'écran client suit la caisse « Caisse 1 » (dans un navigateur, la caisse a sinon un nom propre à l'appareil).
  window.__GM_DISPLAY_POSTE__ = poste;
}, [shop.caissiere, POSTE]);
await ctx.addInitScript({ content: curseur });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("erreur page :", e.message));
await pleinEcran(ctx, page);
await page.goto(`${SRV}/#/pos`);
const recherche = page.locator(".pos-search input");
await recherche.waitFor({ timeout: 45_000 });
await sleep(2500);

async function aller(x, y, etapes = 10) {
  await page.mouse.move(x, y, { steps: etapes });
}
async function cliquer(loc, pause = 250) {
  const l = loc.first();
  await l.waitFor({ state: "visible", timeout: 20_000 });
  await l.scrollIntoViewIfNeeded().catch(() => {});
  const b = await l.boundingBox();
  await aller(b.x + b.width / 2, b.y + b.height / 2);
  await sleep(pause);
  await page.mouse.down();
  await sleep(70);
  await page.mouse.up();
}
async function taper(loc, texte, delai = 95) {
  await cliquer(loc);
  await loc.first().fill("");
  await page.keyboard.type(texte, { delay: delai });
}
async function sequence(nom, fn) {
  repere(nom);
  try {
    await fn();
  } catch (e) {
    console.log(`séquence ${nom} : ${e.message.split("\n")[0]}`);
  }
}
async function allerA(hash, attente = 2800) {
  await page.goto(`${SRV}/${hash}`);
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await sleep(attente);
}

const caisse = filmer(DISPLAY, "caisse.mp4");
const client = filmer(DISPLAY_CLIENT, "ecran-client.mp4");
t0 = Date.now();
await sleep(600);

try {
  await aller(640, 360, 1);
  await sequence("caisse", async () => {
    await sleep(1500);
  });

  await sequence("scan", async () => {
    // Douchette : le code arrive d'un coup, suivi d'Entrée.
    for (const code of ["6130234000012", "6130234000029"]) {
      await recherche.click();
      await recherche.pressSequentially(code, { delay: 18 });
      await recherche.press("Enter");
      await sleep(1300);
    }
  });

  await sequence("quantite", async () => {
    // 6 sodas d'un coup : quantité, étoile, code-barres.
    await taper(recherche, "6*5449000000996", 80);
    await recherche.press("Enter");
    await sleep(1400);
  });

  await sequence("tuile", async () => {
    await taper(recherche, "Sucre", 110);
    await sleep(900);
    await cliquer(page.locator(".product-tile").filter({ hasText: "Sucre en poudre 1 kg" }));
    await sleep(900);
    await recherche.fill("");
    await sleep(600);
  });

  await sequence("ticket-plein", async () => {
    // La souris parcourt le ticket : lignes, prix de gros, total.
    await aller(1100, 140, 30);
    await sleep(500);
    await aller(1100, 420, 40);
    await sleep(700);
    await aller(1180, 630, 30);
    await sleep(1200);
  });

  await sequence("encaissement", async () => {
    await page.keyboard.press("F9");
    await page.locator(".method-grid .method").first().waitFor({ timeout: 10_000 });
    await sleep(1500);
  });

  await sequence("orange-money", async () => {
    await cliquer(page.locator(".method-grid .method").filter({ hasText: "Orange" }));
    await sleep(3800);
  });

  await sequence("especes", async () => {
    await cliquer(page.locator(".method-grid .method").first());
    await sleep(1000);
    const montants = page.locator(".quick-amounts button");
    if (await montants.count()) await cliquer(montants.nth(Math.min(2, (await montants.count()) - 1)));
    await sleep(2200);
  });

  await sequence("vente-ok", async () => {
    await cliquer(page.locator(".modal-footer .btn-primary").filter({ hasText: "Valider la vente" }));
    await page.locator(".sale-done").waitFor({ timeout: 20_000 });
    await sleep(2200);
  });

  await sequence("ticket", async () => {
    // La boîte d'impression du système ne se filme pas : le ticket rempli par l'application est montré à l'écran,
    // comme sorti de l'imprimante, puis capturé net (ticket.png).
    await page.evaluate(() => { window.print = () => {}; });
    await cliquer(page.getByRole("button", { name: "Imprimer le ticket" }));
    await sleep(1900);
    const ok = await page.evaluate(() => {
      const src = document.getElementById("print-root");
      if (!src || !src.innerHTML.trim()) return false;
      const voile = document.createElement("div");
      voile.id = "pub-ticket-voile";
      Object.assign(voile.style, { position: "fixed", inset: "0", background: "rgba(15,23,42,.55)", zIndex: 2147483640, display: "flex",
        alignItems: "flex-start", justifyContent: "center", overflow: "hidden" });
      const papier = document.createElement("div");
      papier.id = "pub-ticket";
      papier.innerHTML = src.innerHTML;
      Object.assign(papier.style, { width: "300px", background: "#fff", color: "#000", padding: "18px 16px 26px", marginTop: "0",
        boxShadow: "0 18px 50px rgba(0,0,0,.45)", transform: "translateY(-105%)", transition: "transform 2.2s cubic-bezier(.2,.7,.2,1)" });
      voile.appendChild(papier);
      document.body.appendChild(voile);
      requestAnimationFrame(() => requestAnimationFrame(() => { papier.style.transform = "translateY(24px)"; }));
      return true;
    });
    if (!ok) throw new Error("ticket vide");
    await sleep(5200);
    await page.locator("#pub-ticket").screenshot({ path: `${OUT}/ticket.png` }).catch((e) => console.log("ticket.png :", e.message));
    await page.evaluate(() => document.getElementById("pub-ticket-voile")?.remove());
    await sleep(400);
    await cliquer(page.getByRole("button", { name: "Nouvelle vente" }));
    await sleep(1500);
  });

  // Code PIN tapé sur le pavé de la fenêtre ouverte (connexion ou validation par un responsable).
  async function pavePin(zone, code) {
    for (const d of code) {
      await cliquer(page.locator(`${zone} .numpad-key`).filter({ hasText: new RegExp(`^${d}$`) }), 90);
      await sleep(160);
    }
  }

  // Sécurité : la caissière fait une remise de 10 % (au-delà des 5 % permis) ; Awa la valide avec son code PIN.
  await sequence("remise", async () => {
    for (const code of ["6130234000012", "6130234000029"]) {
      await recherche.click();
      await recherche.pressSequentially(code, { delay: 18 });
      await recherche.press("Enter");
      await sleep(1000);
    }
    await cliquer(page.locator("button.link-btn").filter({ hasText: "Remise" }));
    await sleep(1000);
    await cliquer(page.getByRole("button", { name: "10 %", exact: true }));
    await sleep(900);
    await cliquer(page.getByRole("button", { name: "Appliquer", exact: true }));
    await page.locator(".pin-dialog").waitFor({ timeout: 10_000 });
    repere("remise-pin");
    await sleep(1600);
    const awa = page.locator(".pin-dialog .user-tile").filter({ hasText: "Awa" });
    if (await awa.count()) {
      await cliquer(awa);
      await sleep(1000);
    }
    await pavePin(".pin-dialog", PIN);
    await sleep(400);
    await cliquer(page.locator(".pin-dialog button").filter({ hasText: "Valider" }));
    await page.locator(".pin-dialog").waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
    repere("remise-ok");
    await aller(1180, 560, 30);
    await sleep(2500);
  });

  // Sécurité : la caissière se déconnecte, Awa (administratrice) se connecte avec son code PIN.
  await sequence("connexion", async () => {
    await cliquer(page.getByTitle("Se déconnecter (changer de caissier)"));
    await sleep(900);
    await cliquer(page.getByRole("button", { name: "Se déconnecter", exact: true }));
    await page.locator(".user-tile").first().waitFor({ timeout: 15_000 });
    await sleep(2200);
    repere("connexion-pin");
    await cliquer(page.locator(".user-tile").filter({ hasText: "Awa" }));
    await sleep(1000);
    await pavePin(".auth-card", PIN);
    await sleep(500);
    await cliquer(page.getByRole("button", { name: "Se connecter" }));
    await sleep(2500);
  });
  // Si la déconnexion ou la connexion filmée n'a pas abouti, session de l'administratrice posée hors champ.
  const jeton = await page.evaluate(() => sessionStorage.getItem("gm-token")).catch(() => null);
  if (!jeton || jeton === shop.caissiere || (await page.locator(".auth-card").count())) {
    console.log("connexion filmée : échec, session posée directement");
    repere("coupure");
    await page.evaluate((t) => sessionStorage.setItem("gm-token", t), shop.admin);
    await page.goto(`${SRV}/#/dashboard`);
    await page.reload();
  }

  await sequence("tableau-de-bord", async () => {
    await allerA("#/dashboard", 3500);
    await aller(800, 500);
    for (let k = 0; k < 6; k++) {
      await page.mouse.wheel(0, 90);
      await sleep(140);
    }
    await sleep(2500);
  });

  // Fait défiler doucement pour mettre l'élément en haut de l'écran (le plan est sous la ligne de flottaison).
  const enHaut = (loc) => loc.first().evaluate((e) => e.scrollIntoView({ block: "start", behavior: "smooth" })).catch(() => {});
  // Glisser dans la vue 3D pour la faire tourner.
  async function tourner3d() {
    const c = await page.locator("canvas").first().boundingBox().catch(() => null);
    if (!c) return;
    const y = c.y + Math.min(c.height, 1080 - c.y) * 0.5;
    await aller(c.x + c.width * 0.72, y);
    await page.mouse.down();
    await aller(c.x + c.width * 0.32, y + 30, 45);
    await page.mouse.up();
  }

  await sequence("plan-dessus", async () => {
    await allerA("#/locations", 3000);
    // le plan exemple est sur le niveau « Magasin » (le « Rez-de-chaussée » créé d'office est vide)
    const magasin = page.locator("button.chip").filter({ hasText: /^\s*Magasin\s*$/ });
    if (await magasin.count()) await cliquer(magasin);
    await sleep(1200);
    await enHaut(page.locator(".plan-views"));
    await sleep(1200);
    const dessus = page.locator(".plan-views button").first();
    if (await dessus.count()) await cliquer(dessus);
    await sleep(3500);
  });

  await sequence("plan-ventes", async () => {
    const ventes = page.getByRole("button", { name: "Ventes", exact: true });
    if (await ventes.count()) {
      await cliquer(ventes);
      await sleep(3200);
      await cliquer(page.getByRole("button", { name: "Plan", exact: true }));
      await sleep(800);
    }
  });

  await sequence("plan-3d", async () => {
    await cliquer(page.locator(".plan-views button").nth(1));
    await sleep(4500);
    await tourner3d();
    await sleep(2500);
  });

  await sequence("plan-visite", async () => {
    await cliquer(page.locator(".plan-views button").nth(2));
    await sleep(6000);
  });

  await sequence("localiser", async () => {
    await allerA("#/finder", 2200);
    await taper(page.locator(".finder-search input"), "Riz", 120);
    await sleep(1800);
    const vues = page.locator(".finder-views button");
    if (await vues.count()) {
      await enHaut(vues);
      await sleep(1200);
      await cliquer(vues.first());
      await sleep(2800);
      repere("localiser-3d");
      await cliquer(vues.nth(1));
      await sleep(4500);
      await tourner3d();
      await sleep(1500);
      repere("localiser-visite");
      await cliquer(vues.nth(2));
      await sleep(5000);
    }
  });

  await sequence("stock", async () => {
    await allerA("#/stock", 3500);
  });

  await sequence("stock-bas", async () => {
    await allerA("#/products", 2200);
    await cliquer(page.getByText("Stock bas", { exact: true }));
    await sleep(2800);
  });

  await sequence("journal", async () => {
    await allerA("#/audit", 3000);
    await aller(900, 330, 30);
    await sleep(800);
    await aller(900, 560, 30);
    await sleep(2000);
  });

  await sequence("securite", async () => {
    await allerA("#/settings?tab=security", 2500);
    await enHaut(page.locator(".card").filter({ hasText: "Actions toujours confirmées par PIN" }));
    await sleep(1500);
    await aller(700, 400, 30);
    await sleep(2500);
  });

  await sequence("sauvegarde", async () => {
    const onglet = page.getByRole("tab", { name: "Sauvegarde" });
    if (await onglet.count()) await cliquer(onglet);
    else await allerA("#/settings?tab=backup", 0);
    await sleep(4000);
  });

  await sequence("poste", async () => {
    await allerA("#/poste", 3500);
    repere("poste-appareils");
    await enHaut(page.locator(".card").filter({ hasText: "Appareils connectés au serveur" }));
    await sleep(1500);
    await aller(640, 330, 30);
    await sleep(3500);
  });

  await sequence("clients", async () => {
    await allerA("#/customers", 3200);
    await aller(700, 260, 30);
    await sleep(800);
  });

  await sequence("rapports", async () => {
    await allerA("#/reports", 3500);
  });
  repere("fin");
} catch (e) {
  console.log("tournage :", e.message);
}
await sleep(500);
for (const f of [caisse, client]) f.stdin.write("q");
await Promise.all([caisse, client].map((f) => new Promise((r) => f.on("close", r))));
fs.writeFileSync(`${OUT}/reperes.json`, JSON.stringify(reperes, null, 2));
await nav.close();
await navClient.close();
await navAppareils.close();

// ───────────── 5. Téléphone et tablette (captures nettes) ─────────────
const headless = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const android = "Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
for (const [nom, token, chemin, vue] of [
  ["telephone-caisse", shop.caissiere, "/#/pos", { width: 390, height: 844 }],
  ["telephone-tableau", shop.admin, "/#/dashboard", { width: 390, height: 844 }],
  ["telephone-stock", shop.admin, "/#/stock", { width: 390, height: 844 }],
  ["telephone-poste", shop.admin, "/#/poste", { width: 390, height: 844 }],
  ["tablette-caisse", shop.caissiere, "/#/pos", { width: 820, height: 1180 }],
]) {
  const c = await headless.newContext({ viewport: vue, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: android, locale: "fr-FR" });
  await c.addInitScript((t) => {
    sessionStorage.setItem("gm-token", t);
    localStorage.setItem("gm-update-dismissed", "99.0.0");
  }, token);
  const p = await c.newPage();
  await p.goto(`${SRV}${chemin}`);
  await p.waitForTimeout(4000);
  await p.screenshot({ path: `${OUT}/${nom}.png` });
  await c.close();
}
await headless.close();
console.log("tournage terminé :", reperes.length, "repères");

// ───────────── 5. Commentaire provisoire (voix de synthèse Piper SIWIS, CC BY 4.0) ─────────────
// Remplacé au montage par une vraie voix quand elle est enregistrée (mêmes phrases, mêmes numéros).
const COMMENTAIRE = [
  "Vous avez une boutique ? GestiMarket est la caisse simple, faite pour vous.",
  "Scannez les articles : le prix s'affiche, et le total se calcule tout seul.",
  "Sur l'écran client, votre client voit chaque article et le total. Tout est clair.",
  "Il paie en espèces, ou par Orange Money, Moov et PI-SPI, avec le QR code.",
  "La monnaie est calculée, et la vente est enregistrée.",
  "Le ticket s'imprime, au nom de votre boutique.",
  "Dessinez le plan de votre boutique, en deux D et en trois D,",
  "et retrouvez n'importe quel produit en une seconde.",
  "Le stock baisse à chaque vente : GestiMarket vous prévient avant la rupture.",
  "Votre boutique est protégée. Chaque employé entre avec son propre code PIN.",
  "Une remise trop forte ? Un responsable la valide avec son code, et tout est noté dans le journal.",
  "Vos données restent chez vous, et une sauvegarde est faite chaque jour.",
  "Un ordinateur sert de serveur. Pas d'ordinateur ? Un téléphone peut le remplacer.",
  "Caisses, tablettes, téléphones et écran client se connectent par le Wi-Fi de la boutique, même sans Internet.",
  "Avec Internet, suivez vos ventes et vos bénéfices de partout, sur votre téléphone.",
  "GestiMarket, par Eden Dev. Essai gratuit de quatorze jours. Écrivez-nous sur WhatsApp, au quatre-vingt-dix-sept, douze, soixante-deux, zéro deux.",
];
fs.writeFileSync(`${OUT}/commentaire.json`, JSON.stringify(COMMENTAIRE, null, 2));
if (process.env.PIPER_VOICES) {
  const { spawnSync } = await import("node:child_process");
  COMMENTAIRE.forEach((texte, i) => {
    const fichier = `${OUT}/voix-${String(i + 1).padStart(2, "0")}.wav`;
    const r = spawnSync("piper", ["--model", `${process.env.PIPER_VOICES}/fr_FR-siwis-medium.onnx`, "--length_scale", "1.04", "--output_file", fichier],
      { input: texte, encoding: "utf8" });
    console.log(r.status === 0 ? `voix ${fichier}` : `voix ${i + 1} : ${r.stderr?.slice(0, 200)}`);
  });
}
