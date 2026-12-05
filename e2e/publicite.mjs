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
//   - ticket.png : le ticket de la vente ; telephone-*.png, tablette-*.png : captures nettes ;
//   - Sugu Eden (démo) : dans caisse.mp4, la boutique se publie, choisit ses produits et les envoie ; puis
//     vitrine.mp4 (téléphone 780 x 1688, $PUB_DISPLAY_PHONE) : la vraie vitrine (dist-sugu) avec les produits de la
//     boutique, recherche « riz », fiche produit, « Commander sur WhatsApp » ; vitrine-reperes.json,
//     vitrine-message.txt (le message WhatsApp préparé par la vitrine), vitrine-*.png.
//     Le poste filmé n'est relié à aucun compte : l'état « Sugu Eden » et les données de la vitrine sont simulés dans
//     les navigateurs filmés. Rien n'est envoyé à Sugu Eden, et la vitrine n'interroge pas la vraie base.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { PIN, seedShop } from "./boutique-exemple.mjs";

const SRV = "http://127.0.0.1:7878";
const OUT = "pub/out";
const DISPLAY = process.env.PUB_DISPLAY ?? ":100";
const DISPLAY_CLIENT = process.env.PUB_DISPLAY_CLIENT ?? ":101";
const DISPLAY_PHONE = process.env.PUB_DISPLAY_PHONE ?? ":102";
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
let liste = reperes;     // repères du film en cours (caisse, puis vitrine)
let t0 = 0;
const repere = (nom) => {
  const s = (Date.now() - t0) / 1000;
  liste.push({ nom, s: Math.round(s * 100) / 100 });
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

function filmer(display, fichier, taille = "1920x1080") {
  return spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-video_size", taille, "-framerate", "30", "-draw_mouse", "0",
    "-i", `${display}.0`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", `${OUT}/${fichier}`],
  { stdio: ["pipe", "inherit", "inherit"] });
}

// ───────────── 1. Boutique d'exemple (la même que les vidéos d'aide) ─────────────
// Avec Sugu Eden dans la licence de test, et les photos des produits de la démo Sugu Eden (e2e/sugu-demo/<code>.jpg).
const PHOTOS = "e2e/sugu-demo";
const MIMES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const photos = {};
for (const f of fs.existsSync(PHOTOS) ? fs.readdirSync(PHOTOS) : []) {
  const m = f.match(/^(\d+)\.(jpe?g|png|webp)$/i);
  if (m) photos[m[1]] = { mime: MIMES[m[2].toLowerCase()], data: fs.readFileSync(path.join(PHOTOS, f)).toString("base64"), fichier: f };
}
const shop = await seedShop((cmd, args, token) => rpc(cmd, args, token), {
  sugu: true,
  photos: Object.fromEntries(Object.entries(photos).map(([code, p]) => [code, { mime: p.mime, data: p.data }])),
});
console.log("boutique d'exemple prête :", Object.keys(photos).length, "photo(s) de produits");

// ───────────── Sugu Eden (démo) ─────────────
// Produits publiés (dans l'ordre de la liste des produits) : nom, code-barres, rayon montré sur la vitrine.
const SUGU_PRODUITS = [
  ["Café soluble 50 g", "6130234000067", "Alimentation"],
  ["Huile végétale 5 L", "6130234000029", "Alimentation"],
  ["Jus d'orange 1 L", "6130234000081", "Boissons"],
  ["Lait en poudre 400 g", "6130234000043", "Alimentation"],
  ["Riz parfumé 25 kg", "6130234000012", "Alimentation"],
  ["Sucre en poudre 1 kg", "6130234000036", "Alimentation"],
];
// Le numéro de la boutique d'exemple (déjà dans ses réglages), et sa présentation.
const SUGU_WHATSAPP = "76 00 00 00";
const SUGU_PRESENTATION = "Supérette de quartier à Hamdallaye : riz, huile, lait, boissons. Ouvert tous les jours de 7 h à 22 h, livraison dans Bamako.";
const SUGU_SLUG = "superette-le-bon-prix";
const VITRINE = "https://lasscientifique.github.io/gestimarket/";
const SUPABASE = "https://wpuchfnyuyujdflbmqpn.supabase.co";

// État « Sugu Eden » simulé pour le navigateur filmé : le poste de tournage n'est relié à aucun compte (il ne publierait
// rien). Le nombre de produits choisis, lui, vient du vrai serveur (cases cochées dans la liste des produits).
const sugu = { enabled: false, accepted_at: null, whatsapp: "", description: "", stock_mode: "available", stock_margin: 1,
  online: 0, envoi_fin: 0, last_ok_at: null };
async function suguStatus(token) {
  const vrai = await rpc("sugu_status", {}, token);
  if (sugu.envoi_fin && Date.now() >= sugu.envoi_fin) {
    sugu.online = vrai.chosen;
    sugu.last_ok_at = new Date(sugu.envoi_fin).toISOString();
    sugu.envoi_fin = 0;
  }
  const online = sugu.enabled ? sugu.online : 0;
  return { ...vrai, allowed: true, linked: true, here: true, enabled: sugu.enabled, accepted_at: sugu.accepted_at,
    whatsapp: sugu.whatsapp, description: sugu.description, stock_mode: sugu.stock_mode, stock_margin: sugu.stock_margin,
    online, pending: sugu.enabled ? Math.max(0, vrai.chosen - online) : 0, shop_url: sugu.enabled ? `${VITRINE}#/b/${SUGU_SLUG}` : null,
    busy: sugu.envoi_fin > 0, last_ok_at: sugu.last_ok_at, last_error: null };
}
const SUGU_SIMULE = {
  sugu_status: (_, token) => suguStatus(token),
  sugu_settings: (a, token) => {
    for (const k of ["whatsapp", "description", "stock_mode", "stock_margin"]) if (a[k] !== undefined) sugu[k] = a[k];
    if (a.enabled === true) {
      if (!sugu.whatsapp) throw new Error("Indiquez le numéro WhatsApp qui reçoit les commandes.");
      sugu.enabled = true;
      sugu.accepted_at ??= new Date().toISOString();
    }
    if (a.enabled === false) sugu.enabled = false;
    return suguStatus(token);
  },
  sugu_sync_now: () => {
    sugu.envoi_fin = Date.now() + 3000;
    return null;
  },
};
// Appels seuls (/rpc/sugu_*) et groupés (/rpc-batch) : les commandes Sugu Eden sont simulées, les autres vont au serveur.
async function routeSugu(route) {
  const req = route.request();
  const auth = req.headers()["authorization"] ?? "";
  const token = auth.replace(/^Bearer /, "") || null;
  const corps = JSON.parse(req.postData() || "{}");
  const appel = async (cmd, args = {}) => {
    if (SUGU_SIMULE[cmd]) {
      try {
        return { ok: await SUGU_SIMULE[cmd](args, token) };
      } catch (e) {
        return { error: e.message };
      }
    }
    const r = await fetch(`${SRV}/rpc/${cmd}`, { method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify(args) });
    return r.json();
  };
  const chemin = new URL(req.url()).pathname;
  if (chemin === "/rpc-batch") {
    if (!(corps.calls ?? []).some((c) => SUGU_SIMULE[c.cmd])) return route.continue();
    const results = [];
    for (const c of corps.calls) results.push(await appel(c.cmd, c.args));
    return route.fulfill({ json: { results } });
  }
  const cmd = chemin.slice("/rpc/".length);
  if (!SUGU_SIMULE[cmd]) return route.continue();
  return route.fulfill({ json: await appel(cmd, corps) });
}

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
// Le numéro d'exemple des cases « téléphone » n'est pas montré.
await ctx.addInitScript({ content: `addEventListener("DOMContentLoaded", () => {
  const s = document.createElement("style");
  s.textContent = ".phone-input input::placeholder { color: transparent; }";
  document.head.appendChild(s);
});` });
await ctx.route((u) => u.href.startsWith(`${SRV}/rpc/sugu_`) || u.href === `${SRV}/rpc-batch`, routeSugu);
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

  // Sugu Eden : la boutique se publie (Paramètres → Sugu Eden), choisit ses produits, puis les envoie.
  await sequence("sugu-reglages", async () => {
    await allerA("#/settings?tab=sugu", 3000);
    await aller(700, 260, 30);
    await sleep(1800);
    const carte = page.locator(".card").filter({ hasText: "Votre boutique sur Sugu Eden" });
    await enHaut(carte);
    await sleep(1200);
    repere("sugu-whatsapp");
    await taper(carte.locator(".phone-input input"), SUGU_WHATSAPP, 120);
    await sleep(600);
    repere("sugu-presentation");
    await taper(carte.locator("textarea"), SUGU_PRESENTATION, 26);
    await sleep(700);
    repere("sugu-accord");
    await cliquer(carte.locator(".sugu-accept input"));
    await sleep(1000);
    repere("sugu-publier");
    await cliquer(carte.getByRole("button", { name: "Publier ma boutique sur Sugu Eden" }));
    await sleep(1600);
    await enHaut(page.locator(".sugu-card"));
    await sleep(1500);
    await aller(560, 300, 30);
    await sleep(2000);
  });

  await sequence("sugu-produits", async () => {
    await cliquer(page.getByRole("link", { name: "Choisir les produits" }));
    await page.waitForURL(/#\/products/, { timeout: 10_000 }).catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    await sleep(2500);
    repere("sugu-cocher");
    for (const [nom] of SUGU_PRODUITS) {
      await cliquer(page.locator("tbody tr").filter({ hasText: nom }).locator('input[type="checkbox"]'), 120);
      await sleep(380);
    }
    await sleep(900);
    repere("sugu-publier-produits");
    await cliquer(page.locator(".selection-bar button").filter({ hasText: "Publier sur Sugu Eden" }));
    await sleep(2800);
    await cliquer(page.locator(".selection-bar button").filter({ hasText: "Désélectionner" }));
    await sleep(1200);
    // les produits publiés portent le petit sac de Sugu Eden
    await enHaut(page.locator("tbody tr").filter({ hasText: SUGU_PRODUITS[0][0] }));
    await sleep(1000);
    await aller(560, 420, 30);
    await sleep(2200);
  });

  await sequence("sugu-envoi", async () => {
    await allerA("#/settings?tab=sugu", 2800);
    await enHaut(page.locator(".sugu-card"));
    await sleep(1500);
    repere("sugu-envoyer");
    await cliquer(page.locator(".sugu-card button").filter({ hasText: "Envoyer maintenant" }));
    // l'état se met à jour tout seul pendant l'envoi (toutes les 5 s)
    await page.locator(".sugu-card").filter({ hasText: /6 en ligne/ }).waitFor({ timeout: 15_000 }).catch(() => {});
    repere("sugu-en-ligne");
    await sleep(1200);
    const voir = page.locator(".sugu-card button").filter({ hasText: "Voir ma boutique sur Sugu Eden" });
    if (await voir.count()) {
      const b = await voir.first().boundingBox();
      if (b) await aller(b.x + b.width / 2, b.y + b.height / 2, 30);
    }
    await sleep(2800);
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

// ───────────── 6. La vitrine Sugu Eden sur un téléphone (vidéo) ─────────────
// La vraie vitrine (npm run sugu:build → dist-sugu), servie sous son adresse publique mais depuis les fichiers
// fabriqués ; ses données sont les produits publiés de la boutique d'exemple, simulés ici : aucune requête ne sort.
const DIST = path.resolve("dist-sugu");
async function vitrine() {
  if (!fs.existsSync(path.join(DIST, "index.html"))) {
    console.log("vitrine : dist-sugu absent (npm run sugu:build), pas de film du téléphone");
    return;
  }
  // Produits publiés, avec les vrais prix de la boutique.
  const items = [];
  for (const [nom, code, rayon] of SUGU_PRODUITS) {
    const id = shop.ids[nom];
    const p = await rpc("get_product", { id }, shop.admin);
    const photo = photos[code] ? `demo/${photos[code].fichier}` : null;
    items.push({
      id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`, name: p.name, price: p.sale_price, unit: p.unit, brand: p.brand ?? "",
      category: rayon, code: null, condition: "new", audience: null, photos: photo ? [photo] : [], colors: [], variants_count: 0,
      in_stock: true, stock: null, photo, currency: "XOF", decimals: 0, description: p.description ?? "",
      shop: { slug: SUGU_SLUG, name: "Supérette Le Bon Prix", city: "Bamako", country: "ML" },
    });
  }
  const boutique = { slug: SUGU_SLUG, name: "Supérette Le Bon Prix", city: "Bamako", country: "ML", found: true, address: "Hamdallaye ACI 2000",
    whatsapp: "+223" + SUGU_WHATSAPP.replace(/\D/g, ""), phone: "", description: SUGU_PRESENTATION, logo: null, shop_type: "superette",
    products: items.length, since: new Date().toISOString() };
  const plier = (t) => (t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const rayons = [...new Set(items.map((i) => i.category))].map((category) => ({ category, products: items.filter((i) => i.category === category).length }));
  const donnees = {
    sugu_home: () => ({ countries: [{ code: "ML", shops: 1 }], cities: [{ city: "Bamako", shops: 1 }], categories: rayons,
      shops: [{ slug: SUGU_SLUG, name: boutique.name, city: "Bamako", country: "ML", logo: null, products: items.length, shop_type: "superette" }] }),
    sugu_search: (a) => {
      const r = items.filter((i) => (!a.p_q || plier(i.name).includes(plier(a.p_q))) && (!a.p_category || i.category === a.p_category)
        && (!a.p_city || a.p_city === "Bamako") && (!a.p_country || a.p_country === "ML"));
      return { total: r.length, items: r.slice(a.p_offset ?? 0, (a.p_offset ?? 0) + (a.p_limit ?? 24)), colors: [] };
    },
    sugu_product: (a) => {
      const p = items.find((i) => i.id === a.p_id);
      return p ? { found: true, product: { ...p, variants: [], videos: [], axis: null }, shop: boutique, more: items.filter((i) => i !== p) } : { found: false };
    },
    sugu_shop: (a) => (a.p_slug === SUGU_SLUG ? boutique : { found: false }),
    sugu_counts: () => ({}),
    sugu_taxonomy: () => ({ items: [] }),
  };

  const nav = await chromium.launch({
    headless: false,
    env: { ...process.env, DISPLAY: DISPLAY_PHONE },
    args: ["--window-position=0,0", "--window-size=390,844", "--force-device-scale-factor=2", "--hide-scrollbars",
      "--disable-infobars", "--no-first-run", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
  const ctx = await nav.newContext({ viewport: null, locale: "fr-FR", userAgent: ANDROID, colorScheme: "light" });
  await ctx.route("**/*", (r) => r.abort());                       // rien ne sort…
  await ctx.route((u) => u.href.startsWith(VITRINE), async (r) => {                   // …la vitrine vient de dist-sugu…
    const rel = decodeURIComponent(new URL(r.request().url()).pathname.replace(/^\/gestimarket\/?/, "")) || "index.html";
    const f = path.resolve(DIST, rel);
    if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return r.fulfill({ status: 404, body: "" });
    return r.fulfill({ path: f });
  });
  await ctx.route((u) => u.href.startsWith(`${SUPABASE}/`), async (r) => {                // …et ses données de la boutique d'exemple
    const u = new URL(r.request().url());
    const rpcNom = u.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1];
    if (rpcNom && donnees[rpcNom]) return r.fulfill({ json: donnees[rpcNom](JSON.parse(r.request().postData() || "{}")) });
    const photo = u.pathname.match(/^\/storage\/v1\/object\/public\/sugu\/demo\/([\w.-]+)$/)?.[1];
    if (photo && fs.existsSync(path.join(PHOTOS, photo))) return r.fulfill({ path: path.join(PHOTOS, photo) });
    return r.fulfill({ status: 404, body: "" });
  });
  // Le doigt : un rond qui suit les gestes, et une onde quand il touche l'écran.
  await ctx.addInitScript({ content: `addEventListener("DOMContentLoaded", () => {
    const d = document.createElement("div");
    Object.assign(d.style, { position: "fixed", left: "0", top: "0", width: "38px", height: "38px", borderRadius: "50%", zIndex: 2147483647,
      pointerEvents: "none", background: "rgba(15,23,42,.28)", border: "2px solid rgba(255,255,255,.85)", boxShadow: "0 2px 8px rgba(0,0,0,.3)",
      transform: "translate(-200px,-200px)", transition: "width .12s, height .12s, margin .12s" });
    document.body.appendChild(d);
    addEventListener("mousemove", (e) => { d.style.transform = "translate(" + (e.clientX - 19) + "px," + (e.clientY - 19) + "px)"; }, true);
    addEventListener("mousedown", (e) => {
      d.style.width = d.style.height = "30px"; d.style.margin = "4px";
      const o = document.createElement("div");
      Object.assign(o.style, { position: "fixed", left: e.clientX - 22 + "px", top: e.clientY - 22 + "px", width: "44px", height: "44px",
        borderRadius: "50%", border: "3px solid rgba(217,72,15,.9)", zIndex: 2147483646, pointerEvents: "none",
        transition: "transform .45s ease-out, opacity .45s ease-out" });
      document.body.appendChild(o);
      requestAnimationFrame(() => { o.style.transform = "scale(1.9)"; o.style.opacity = "0"; });
      setTimeout(() => o.remove(), 500);
    }, true);
    addEventListener("mouseup", () => { d.style.width = d.style.height = "38px"; d.style.margin = "0"; }, true);
    // « Commander sur WhatsApp » : le message préparé est gardé, WhatsApp ne s'ouvre pas pendant le tournage.
    addEventListener("click", (e) => {
      const a = e.target.closest && e.target.closest("a.wa");
      if (a) { e.preventDefault(); window.__pubWhatsApp = a.href; }
    }, true);
  });` });
  const tel = await ctx.newPage();
  tel.on("pageerror", (e) => console.log("erreur vitrine :", e.message));
  await pleinEcran(ctx, tel);
  await tel.goto(`${VITRINE}#/`);
  await tel.locator(".grid .card").first().waitFor({ timeout: 30_000 });
  await sleep(2000);

  const glisser = async (x, y, etapes = 12) => tel.mouse.move(x, y, { steps: etapes });
  const toucher = async (loc, pause = 300) => {
    const l = loc.first();
    await l.waitFor({ state: "visible", timeout: 15_000 });
    await l.scrollIntoViewIfNeeded().catch(() => {});
    const b = await l.boundingBox();
    await glisser(b.x + b.width / 2, b.y + b.height / 2);
    await sleep(pause);
    await tel.mouse.down();
    await sleep(90);
    await tel.mouse.up();
  };
  const defiler = async (dy, n = 6) => {
    for (let k = 0; k < n; k++) {
      await tel.mouse.wheel(0, dy / n);
      await sleep(70);
    }
  };

  const film = filmer(DISPLAY_PHONE, "vitrine.mp4", "780x1688");
  const marques = [];
  liste = marques;
  t0 = Date.now();
  await sleep(600);
  try {
    await glisser(300, 620, 1);
    repere("accueil");
    await sleep(2200);
    await glisser(250, 560, 20);
    await defiler(420, 10);
    await sleep(1600);
    await tel.screenshot({ path: `${OUT}/vitrine-accueil.png` });
    await defiler(380, 8);
    await sleep(1800);
    await defiler(-800, 10);
    await sleep(900);
    repere("recherche");
    await toucher(tel.locator("form.search input"));
    await tel.keyboard.type("riz", { delay: 230 });
    await sleep(500);
    await toucher(tel.locator("form.search button"));
    await tel.locator(".grid .card").first().waitFor({ timeout: 10_000 });
    repere("resultats");
    await sleep(2200);
    repere("fiche");
    await toucher(tel.locator(".grid .card").filter({ hasText: "Riz" }));
    await tel.locator(".product-info").waitFor({ timeout: 10_000 });
    await sleep(2600);
    await tel.screenshot({ path: `${OUT}/vitrine-fiche.png` });
    await glisser(250, 640, 20);
    await defiler(330, 8);
    await sleep(1800);
    repere("commander");
    await toucher(tel.locator("a.wa"), 500);
    await sleep(1500);
    const lien = await tel.evaluate(() => window.__pubWhatsApp ?? null);
    if (lien) fs.writeFileSync(`${OUT}/vitrine-message.txt`, new URL(lien).searchParams.get("text") ?? "");
    repere("boutique");
    await toucher(tel.locator("a.shop-line"));
    await tel.locator(".shop-head").waitFor({ timeout: 10_000 }).catch(() => {});
    await sleep(2500);
    await tel.screenshot({ path: `${OUT}/vitrine-boutique.png` });
    repere("fin");
  } catch (e) {
    console.log("vitrine :", e.message);
  }
  await sleep(500);
  film.stdin.write("q");
  await new Promise((r) => film.on("close", r));
  fs.writeFileSync(`${OUT}/vitrine-reperes.json`, JSON.stringify(marques, null, 2));
  liste = reperes;
  await nav.close();
}
await vitrine().catch((e) => console.log("vitrine :", e.message));

// ───────────── 7. Téléphone et tablette (captures nettes) ─────────────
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

// ───────────── 8. Commentaire provisoire (voix de synthèse Piper SIWIS, CC BY 4.0) ─────────────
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
  "Le serveur de la boutique peut être un ordinateur, une tablette ou un téléphone.",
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
