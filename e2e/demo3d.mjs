// Tournage de la démo 3D (décembre 2026) : 60 à 90 s sur le plan de la boutique, vrai logiciel, boutique d'exemple.
// Découpage : la boutique en 3D → dessinée par l'assistant → le plan de la boutique (PDF d'exemple) importé, recalé par
// une mesure, des meubles posés dessus → un meuble posé puis déplacé → un produit rangé dans sa case → recherche du
// produit (3D, chemin, visite) → vente à la caisse → stock qui baisse → le téléphone du gérant voit la vente par le Wi-Fi
// de la boutique.
//
// Prérequis (voir .github/workflows/demo-3d.yml) : GestiMarket en mode serveur sur :7878 (base vide), écran virtuel Xvfb
// 1920x1080 ($PUB_DISPLAY), ffmpeg ; Piper (facultatif) pour la voix provisoire.
//
// Sorties dans pub/out :
//   - demo3d.mp4 : le film de l'écran (1920x1080, 30 i/s) ;
//   - reperes.json : début de chaque séquence (secondes depuis le départ du film) ;
//   - telephone-avant.png, telephone-apres.png : le tableau de bord du téléphone du gérant avant et après la vente ;
//   - commentaire.json et voix-NN.wav : le commentaire (voix de synthèse provisoire).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { seedShop } from "./boutique-exemple.mjs";

const SRV = "http://127.0.0.1:7878";
const OUT = "pub/out";
const DISPLAY = process.env.PUB_DISPLAY ?? ":100";
const PRODUIT = "Sucre en poudre 1 kg";
// Plan d'exemple (e2e/plan-exemple.py) : page de 14 x 10 m à l'échelle 1/50, mur du haut de 12 m à 1 m des bords.
const PLAN_PDF = fileURLToPath(new URL("./plan-exemple.pdf", import.meta.url));
const EXT = { largeur: 14, profondeur: 10 };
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

function filmer(display, fichier) {
  return spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-video_size", "1920x1080", "-framerate", "30", "-draw_mouse", "0",
    "-i", `${display}.0`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", `${OUT}/${fichier}`],
  { stdio: ["pipe", "inherit", "inherit"] });
}

// ───────────── 1. Boutique d'exemple (plan « Magasin » garni, « Rez-de-chaussée » vide) ─────────────
const shop = await seedShop((cmd, args, token) => rpc(cmd, args, token));
// Niveau « Extension », vide, de la taille de la page du plan d'exemple : on y importe le dessin pendant le tournage.
await rpc("plan_save_floor", { id: null, input: { name: "Extension", width: EXT.largeur, depth: EXT.profondeur, wall_height: 3.2 } }, shop.admin)
  .catch((e) => console.log("niveau Extension :", e.message));
// La vente est faite par la caissière (seuls les comptes caissier encaissent) : sa session de caisse est ouverte par seedShop.
console.log("boutique d'exemple prête");

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const GPU = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];

// ───────────── 2. Téléphone du gérant (sur le Wi-Fi de la boutique) : captures nettes avant / après la vente ─────────────
const navTel = await chromium.launch({ args: GPU });
const ctxTel = await navTel.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: ANDROID, locale: "fr-FR" });
await ctxTel.addInitScript((t) => {
  sessionStorage.setItem("gm-token", t);
  localStorage.setItem("gm-lang", "fr");
  localStorage.setItem("gm-poste-name", "Téléphone d'Awa");
  localStorage.setItem("gm-update-dismissed", "99.0.0");
}, shop.admin);
const tel = await ctxTel.newPage();
async function capturerTelephone(fichier) {
  try {
    await tel.goto(`${SRV}/#/dashboard`);
    await tel.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    // Le tableau de bord ne se recharge pas seul : le gérant touche « Actualiser » (sinon la capture « après » garde les chiffres d'avant).
    const actualiser = tel.getByRole("button", { name: "Actualiser" });
    await actualiser.first().waitFor({ timeout: 30_000 });
    await actualiser.first().click();
    await tel.waitForTimeout(3500);
    await tel.screenshot({ path: `${OUT}/${fichier}` });
    console.log("capture", fichier);
  } catch (e) {
    console.log(`capture ${fichier} :`, e.message);
  }
}
await capturerTelephone("telephone-avant.png");

// ───────────── 3. PC de la boutique, filmé ─────────────
const nav = await chromium.launch({
  headless: false,
  env: { ...process.env, DISPLAY },
  // Zoom 150 % : l'interface (1280 x 720 en pixels CSS) reste lisible dans une vidéo 1920 x 1080.
  args: ["--window-position=0,0", "--window-size=1920,1080", "--force-device-scale-factor=1.5", "--hide-scrollbars",
    "--disable-infobars", "--no-first-run", ...GPU],
});
const ctx = await nav.newContext({ viewport: null, locale: "fr-FR", userAgent: WINDOWS });
await ctx.addInitScript((t) => {
  // Le compte peut changer pendant le tournage (la caissière pour la vente) : on ne remet pas celui de l'administratrice.
  if (!sessionStorage.getItem("gm-token")) sessionStorage.setItem("gm-token", t);
  localStorage.setItem("gm-lang", "fr");
  localStorage.setItem("gm-update-dismissed", "99.0.0");
  // La 3D reste en « Réaliste » pendant le tournage (le rendu logiciel de Xvfb est lent).
  localStorage.setItem("gm-plan3d", JSON.stringify({ quality: "realistic", products: true, photos: false, highWalls: false }));
  localStorage.setItem("gm-plan3d-auto-simple", "1");
}, shop.admin);
await ctx.addInitScript({ content: curseur });
const page = await ctx.newPage();
// La 3D « Réaliste » est rendue sans carte graphique (SwiftShader) : environ 2 images/s, la page répond lentement.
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
async function cliquer(loc, pause = 250) {
  const l = loc.first();
  await l.waitFor({ state: "visible", timeout: 60_000 });
  await l.scrollIntoViewIfNeeded().catch(() => {});
  const b = await l.boundingBox();
  await aller(b.x + b.width / 2, b.y + b.height / 2);
  await sleep(pause);
  await page.mouse.down();
  await sleep(70);
  await page.mouse.up();
}
async function taper(loc, texte, delai = 110) {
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
const enHaut = (loc) => loc.first().evaluate((e) => e.scrollIntoView({ block: "start", behavior: "smooth" })).catch(() => {});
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
// Prend un meuble dans la palette (posé au centre de la vue), puis le glisse au point (x, y) du niveau, en mètres.
async function poserEtGlisser(palette, x, y, dims) {
  const codes = () => page.locator(".map-fixture").evaluateAll((els) => els.map((e) => e.getAttribute("data-code")));
  const avant = new Set(await codes());
  await cliquer(page.locator(".palette-item").filter(palette));
  await sleep(2200);
  const code = (await codes()).find((c) => c && !avant.has(c));
  if (!code) throw new Error("meuble posé introuvable");
  // Le plan entier à l'écran (sinon le bas du niveau est sous le bord de la fenêtre).
  await page.locator(".map-floor").first().evaluate((e) => e.ownerSVGElement?.scrollIntoView({ block: "center", behavior: "smooth" })).catch(() => {});
  await sleep(1000);
  const g = await page.locator(`.map-fixture[data-code="${code}"] rect`).first().boundingBox();
  const sol = await page.locator(".map-floor").first().boundingBox();
  if (!g || !sol) return code;
  await aller(g.x + g.width / 2, g.y + g.height / 2);
  await sleep(300);
  await page.mouse.down();
  await aller(sol.x + (x / dims.largeur) * sol.width, sol.y + (y / dims.profondeur) * sol.height, 40);
  await page.mouse.up();
  await sleep(1600);
  return code;
}
const niveau = (nom) => page.locator(".plan-floors button.chip").filter({ hasText: new RegExp(`^\\s*${nom}\\s*$`) });
const vues = page.locator(".plan-views button");

await page.goto(`${SRV}/#/locations`);
await page.getByRole("button", { name: "Modifier le plan" }).waitFor({ timeout: 60_000 });
if (await niveau("Magasin").count()) await niveau("Magasin").first().click();
await vues.nth(1).click().catch(() => {});
await sleep(5000);

const film = filmer(DISPLAY, "demo3d.mp4");
t0 = Date.now();
await sleep(500);

try {
  // 1. La boutique en 3D.
  await sequence("ouverture-3d", async () => {
    await sleep(1500);
    await tourner3d(1, 30);
    await sleep(1500);
  });

  // 2. Dessiner : l'assistant dessine le niveau vide à partir de ses dimensions.
  await sequence("assistant", async () => {
    await cliquer(niveau("Rez-de-chaussée"));
    await sleep(900);
    await cliquer(page.getByRole("button", { name: "Modifier le plan" }));
    await sleep(900);
    await cliquer(page.getByRole("button", { name: "Créer ma boutique" }));
    const modal = page.locator(".modal").filter({ hasText: "Créer ma boutique" });
    // Champs du formulaire : Niveau, Longueur, Largeur, Hauteur (dans cet ordre).
    const champs = modal.locator(".proposal-form input");
    await champs.nth(1).waitFor({ timeout: 60_000 });
    await modal.getByText("Chargement de la 3D").waitFor({ state: "detached", timeout: 60_000 }).catch(() => {});
    await sleep(1200);
    await taper(champs.nth(1), "12");
    await sleep(400);
    await taper(champs.nth(2), "9");
    await sleep(3500);
    repere("assistant-garder");
    await cliquer(modal.getByRole("button", { name: "Garder ce plan" }));
    await page.locator(".modal").filter({ hasText: "Créer ma boutique" }).waitFor({ state: "detached", timeout: 90_000 });
    await sleep(3500);
    await tourner3d(-1, 25);
    await sleep(1200);
  });

  // 3. Le plan de la boutique : le PDF d'exemple importé en fond du niveau « Extension », recalé par une mesure (le mur
  //    du haut, 12 m), enregistré ; puis une gondole et une caisse posées et glissées sur le dessin.
  await sequence("plan-importe", async () => {
    await cliquer(niveau("Extension"));
    await sleep(900);
    await cliquer(vues.first());
    await sleep(1600);
    await cliquer(page.getByRole("button", { name: "Dessin du bâtiment" }));
    const modal = page.locator(".modal").filter({ hasText: "Dessin du bâtiment" });
    const importer = modal.getByRole("button", { name: "Importer une photo ou un PDF" });
    await importer.waitFor({ timeout: 60_000 });
    await sleep(1500);
    const choix = page.waitForEvent("filechooser", { timeout: 60_000 });
    await cliquer(importer);
    await (await choix).setFiles(PLAN_PDF);
    // Le PDF est lu par pdf.js (première page en image), envoyé, puis posé à la taille du niveau.
    const mesure = modal.getByRole("button", { name: "Recaler par une mesure" });
    await mesure.waitFor({ timeout: 120_000 });
    await sleep(3000);
    repere("plan-importe-mesure");
    await cliquer(mesure);
    const img = modal.locator(".backdrop-measure-img img");
    await img.waitFor({ timeout: 30_000 });
    await img.scrollIntoViewIfNeeded().catch(() => {});
    await sleep(1200);
    const b = await img.boundingBox();
    // Les deux coins du mur du haut (cote « 12,00 ») : à 1 m des bords d'une page de 14 m, à 1 m du haut sur 10 m.
    for (const fx of [1 / EXT.largeur, 1 - 1 / EXT.largeur]) {
      await aller(b.x + b.width * fx, b.y + b.height * (1 / EXT.profondeur), 18);
      await sleep(400);
      await page.mouse.down();
      await sleep(70);
      await page.mouse.up();
      await sleep(800);
    }
    await taper(modal.getByPlaceholder("Longueur réelle (m)"), "12", 160);
    await sleep(600);
    await cliquer(modal.getByRole("button", { name: "Recaler", exact: true }));
    await sleep(2800);
    repere("plan-importe-enregistrer");
    await cliquer(modal.getByRole("button", { name: "Enregistrer", exact: true }));
    await modal.waitFor({ state: "detached", timeout: 60_000 });
    await sleep(2800);
    repere("plan-importe-meubles");
    await poserEtGlisser({ hasText: /^\s*Gondole/ }, 4.2, 6.3, EXT);
    // Nom du meuble suivi de ses dimensions (« Caisse1,2 m × 0,7 m ») dans la palette.
    await poserEtGlisser({ hasText: /^\s*Caisse\s*\d/ }, 9.9, 7.4, EXT);
    await sleep(1500);
  });

  // 4. Placer : un meuble posé d'un clic (vue de dessus), puis glissé à sa place.
  let gondole = null;
  await sequence("placer", async () => {
    await cliquer(niveau("Rez-de-chaussée"));
    await sleep(1200);
    await cliquer(vues.first());
    await sleep(1800);
    const avant = new Set(await page.locator(".map-fixture").evaluateAll((els) => els.map((e) => e.getAttribute("data-code"))));
    await cliquer(page.locator(".palette-item").filter({ hasText: /^\s*Gondole/ }));
    await sleep(2200);
    const apres = await page.locator(".map-fixture").evaluateAll((els) => els.map((e) => e.getAttribute("data-code")));
    gondole = apres.find((c) => c && !avant.has(c)) ?? null;
    if (!gondole) throw new Error("gondole posée introuvable");
    repere("placer-glisser");
    const g = await page.locator(`.map-fixture[data-code="${gondole}"] rect`).first().boundingBox();
    const sol = await page.locator(".map-floor").first().boundingBox();
    if (g && sol) {
      // Vers un coin libre du niveau, à mi-chemin (le déplacement est refusé s'il chevauche un meuble).
      await aller(g.x + g.width / 2, g.y + g.height / 2);
      await page.mouse.down();
      await aller(g.x + g.width / 2 + (sol.x + sol.width * 0.5 - g.x) * 0.25, g.y + g.height / 2 - 12, 40);
      await page.mouse.up();
    }
    await sleep(1800);
  });

  // 5. Relier un produit : le sucre rangé dans une case de la nouvelle gondole.
  await sequence("ranger", async () => {
    if (gondole) await cliquer(page.locator(`.map-fixture[data-code="${gondole}"] rect`));
    await sleep(900);
    await cliquer(page.getByRole("button", { name: "Vue de face et rangement" }));
    const front = page.locator(".modal").filter({ hasText: "Vue de face et rangement" });
    await front.locator(".front-cell").first().waitFor({ timeout: 60_000 });
    await sleep(1500);
    const puce = front.locator(".front-unplaced .slot-chip").filter({ hasText: PRODUIT });
    if (await puce.count()) await cliquer(puce);
    else {
      await taper(front.getByPlaceholder("Rechercher ou scanner…"), "Sucre");
      await sleep(900);
      await page.keyboard.press("Enter");
    }
    await sleep(900);
    await cliquer(front.locator(".front-cell").nth(1));
    await sleep(2600);
    await page.keyboard.press("Escape");
    await sleep(500);
    await cliquer(page.getByRole("button", { name: "Terminer la modification" }));
    await sleep(800);
  });

  // 6. Rechercher : le produit sur le plan, en 3D, avec le chemin, puis la visite.
  async function chercher(repereStock) {
    await allerA("#/finder", 2000);
    await taper(page.locator(".finder-search input"), "Sucre", 130);
    await sleep(1800);
    if (repereStock) repere(repereStock);
  }
  await sequence("rechercher", async () => {
    await chercher("rechercher-stock-avant");
    const v = page.locator(".finder-views button");
    if (await v.count()) {
      await enHaut(v);
      await sleep(900);
      repere("rechercher-3d");
      await cliquer(v.nth(1));
      await sleep(4500);
      await tourner3d(1, 25);
      await sleep(1200);
      repere("rechercher-visite");
      await cliquer(v.nth(2));
      await sleep(10_000);
    }
  });

  // 7. Vendre : la caissière encaisse deux paquets de sucre, payés en espèces (la caisse est réservée aux comptes caissier).
  await sequence("vendre", async () => {
    await page.evaluate((t) => sessionStorage.setItem("gm-token", t), shop.caissiere);
    await page.goto(`${SRV}/#/pos`);
    await page.reload();
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    await sleep(2500);
    const recherche = page.locator(".pos-search input");
    await taper(recherche, "Sucre", 120);
    await sleep(900);
    const tuile = page.locator(".product-tile").filter({ hasText: PRODUIT });
    await cliquer(tuile);
    await sleep(600);
    await cliquer(tuile);
    await sleep(1200);
    await page.keyboard.press("F9");
    await page.locator(".method-grid .method").first().waitFor({ timeout: 30_000 });
    await sleep(900);
    await cliquer(page.locator(".method-grid .method").first());
    await sleep(800);
    const montants = page.locator(".quick-amounts button");
    if (await montants.count()) await cliquer(montants.first());
    await sleep(1200);
    await cliquer(page.getByRole("button", { name: "Valider la vente (Entrée)" }));
    await page.locator(".sale-done").waitFor({ timeout: 60_000 });
    await sleep(2200);
  });

  // 8. Le stock a baissé tout de suite.
  await sequence("stock", async () => {
    await chercher("stock-apres");
    await sleep(2500);
  });

  // 9. Le téléphone du gérant (capture prise maintenant ; posée au montage).
  await sequence("telephone", async () => {
    await capturerTelephone("telephone-apres.png");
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
  "Voici votre boutique, en trois D, avec ses rayons et ses produits.",
  "Pour la dessiner, donnez simplement ses dimensions : GestiMarket propose un plan complet.",
  "Vous avez déjà un plan de la boutique ? Importez sa photo ou son PDF.",
  "Recalez-le avec une mesure connue : il se met à la bonne échelle.",
  "Ajoutez un meuble d'un clic, puis glissez-le à sa place.",
  "Rangez chaque produit dans sa case : il est relié au plan.",
  "Un client cherche du sucre ? Tapez son nom : GestiMarket montre le rayon, l'étage et la case, en trois D.",
  "Et même le chemin, depuis l'entrée.",
  "À la caisse, la vente est enregistrée,",
  "et le stock baisse tout de suite.",
  "Le gérant actualise son téléphone : la vente est déjà là. Tout passe par le Wi-Fi de la boutique, même sans Internet.",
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
