// Vidéos d'aide de GestiMarket, filmées sur GitHub (workflow « aide-videos ») avec le vrai logiciel.
//
// Prérequis : GestiMarket en mode serveur sur :7878 (base vide), écran virtuel Xvfb 1280x720 sur
// $VIDEO_DISPLAY, ffmpeg, Piper (voix de synthèse) et ses voix dans $PIPER_VOICES :
//   fr_FR-siwis-medium.onnx (SIWIS, CC BY 4.0) et en_US-libritts_r-medium.onnx (LibriTTS-R, CC BY 4.0).
//
// Pour chaque vidéo et chaque langue (fr, en) : le navigateur est filmé (ffmpeg x11grab), une phrase de
// commentaire s'affiche en bas de l'écran (sous-titre incrusté) pendant que la voix la lit et que la souris
// montre l'action. Le son est posé ensuite au bon moment. Sorties : aide/out/<id>-<langue>.mp4.
//   - « ecran-<clé> » : présentation de chaque écran, commentée avec le texte de son bouton « Aide ».
//   - vidéos d'action : une tâche pas à pas (vente, Orange Money, compte client, caisse, produit, visite).
//     Leurs phrases sont aussi enregistrées par Tony (e2e/voix-aide) : sous-titre = phrase écrite (F9, Ctrl + K),
//     la voix dit la même chose à voix haute (« F neuf », « Contrôle K »). Garder le même ordre et le même nombre.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { seedShop } from "./boutique-exemple.mjs";

const SRV = "http://127.0.0.1:7878";
const OUT = "aide/out";
const WORK = "aide/work";
const DISPLAY = process.env.VIDEO_DISPLAY ?? ":100";
const VOICES = process.env.PIPER_VOICES ?? "voices";
const ONLY = (process.env.VIDEOS_ONLY ?? "").split(",").filter(Boolean);
const LANGS = (process.env.VIDEO_LANGS ?? "fr,en").split(",");
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(WORK, { recursive: true });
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

// ───────────── Traductions (sélecteurs des boutons en anglais) ─────────────
const EN = {};
for (const line of fs.readFileSync("src/i18n/en.ts", "utf8").split("\n")) {
  const m = /^\s*("(?:[^"\\]|\\.)*")\s*:\s*("(?:[^"\\]|\\.)*"),?\s*$/.exec(line);
  if (m) EN[JSON.parse(m[1])] = JSON.parse(m[2]);
}
let LANG = "fr";
const T = (fr) => (LANG === "en" ? EN[fr] ?? fr : fr);

// ───────────── Voix de synthèse (Piper) ─────────────
const VOICE = {
  fr: { model: path.join(VOICES, "fr_FR-siwis-medium.onnx"), args: [] },
  en: { model: path.join(VOICES, "en_US-libritts_r-medium.onnx"), args: ["--speaker", "14"] },
};
let tts = 0;
/** Lit une phrase : fichier WAV et durée (secondes). */
function speak(text, lang) {
  const file = path.join(WORK, `voix-${++tts}.wav`);
  const v = VOICE[lang];
  const r = spawnSync("piper", ["--model", v.model, ...v.args, "--output_file", file], { input: text, encoding: "utf8" });
  if (r.status !== 0 || !fs.existsSync(file)) throw new Error(`piper : ${r.stderr?.slice(0, 300)}`);
  const wav = fs.readFileSync(file);
  const byteRate = wav.readUInt32LE(28);
  const data = wav.indexOf(Buffer.from("data"));
  const size = data > 0 ? wav.readUInt32LE(data + 4) : wav.length - 44;
  return { file, seconds: size / byteRate };
}

// ───────────── Voix de Tony (ElevenLabs), enregistrée par Eden Dev ─────────────
// e2e/voix-aide/<langue>/<id>-NN.mp3 (une phrase par étape, dans l'ordre) et fin.mp3 (phrase de fin commune).
// Une vidéo n'utilise la voix de Tony que si toutes ses phrases existent ; sinon toute la vidéo garde Piper.
const TONY = "e2e/voix-aide";
const tonyFile = (id, lang, n) => path.join(TONY, lang, `${id}-${String(n).padStart(2, "0")}.mp3`);

function audioSeconds(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" });
  const s = parseFloat(r.stdout);
  if (!(s > 0)) throw new Error(`durée illisible : ${file}`);
  return s;
}

function tonyVoices(id, lang, count) {
  const files = Array.from({ length: count }, (_, i) => tonyFile(id, lang, i + 1));
  const end = path.join(TONY, lang, "fin.mp3");
  if (!files.every((f) => fs.existsSync(f)) || !fs.existsSync(end)) return null;
  return { steps: files.map((file) => ({ file, seconds: audioSeconds(file), keep: true })), end: { file: end, seconds: audioSeconds(end), keep: true } };
}

// ───────────── Page filmée : curseur visible, sous-titre ─────────────
const overlay = `
  addEventListener("DOMContentLoaded", () => {
    const c = document.createElement("div");
    c.id = "gm-curseur";
    c.innerHTML = '<svg width="30" height="30" viewBox="0 0 24 24"><path d="M4 2l15 11.5-6.6 1.2 3.9 6.9-2.9 1.6-3.9-7L4 20z" fill="#0f172a" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(c.style, { position: "fixed", left: "0", top: "0", zIndex: 2147483647, pointerEvents: "none", transform: "translate(-200px,-200px)", filter: "drop-shadow(0 2px 3px rgba(0,0,0,.35))" });
    document.body.appendChild(c);
    addEventListener("mousemove", (e) => { c.style.transform = "translate(" + (e.clientX - 5) + "px," + (e.clientY - 3) + "px)"; }, true);
    addEventListener("mousedown", (e) => {
      const o = document.createElement("div");
      Object.assign(o.style, { position: "fixed", left: e.clientX - 22 + "px", top: e.clientY - 22 + "px", width: "44px", height: "44px", borderRadius: "50%",
        border: "4px solid rgba(20,184,166,.9)", zIndex: 2147483646, pointerEvents: "none", transition: "transform .45s ease-out, opacity .45s ease-out" });
      document.body.appendChild(o);
      requestAnimationFrame(() => { o.style.transform = "scale(1.8)"; o.style.opacity = "0"; });
      setTimeout(() => o.remove(), 500);
    }, true);
    const s = document.createElement("div");
    s.id = "gm-soustitre";
    Object.assign(s.style, { position: "fixed", left: "50%", bottom: "26px", transform: "translateX(-50%)", maxWidth: "1080px", zIndex: 2147483645,
      pointerEvents: "none", background: "rgba(11,26,36,.86)", color: "#fff", font: "600 23px/1.35 Inter, system-ui, sans-serif",
      padding: "12px 22px", borderRadius: "14px", textAlign: "center", boxShadow: "0 6px 22px rgba(0,0,0,.35)", display: "none" });
    document.body.appendChild(s);
  });`;

async function caption(page, text) {
  await page.evaluate((t) => {
    const s = document.getElementById("gm-soustitre");
    if (!s) return;
    s.textContent = t;
    s.style.display = t ? "block" : "none";
    // Fenêtre ouverte (paiement, fiche…) : sous-titre en haut, pour ne pas cacher ses boutons.
    const modal = !!document.querySelector(".modal-backdrop");
    s.style.top = modal ? "14px" : "auto";
    s.style.bottom = modal ? "auto" : "26px";
  }, text).catch(() => {});
}

let browser;
async function launch() {
  browser = await chromium.launch({
    headless: false,
    env: { ...process.env, DISPLAY },
    args: ["--window-position=0,0", "--window-size=1280,720", "--hide-scrollbars", "--disable-infobars", "--no-first-run",
      "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
}

/** Nouvelle page dans la langue voulue, connectée, en plein écran. */
async function openPage(token, hash) {
  const ctx = await browser.newContext({ viewport: null, locale: LANG === "fr" ? "fr-FR" : "en-GB" });
  await ctx.addInitScript(([t, l]) => {
    sessionStorage.setItem("gm-token", t);
    localStorage.setItem("gm-lang", l);
    localStorage.setItem("gm-update-dismissed", "99.0.0");
    // 3D en « Simple » dès le départ : l'écran virtuel est lent, la 3D y passerait toute seule pendant la visite
    // (avec un message à l'écran).
    localStorage.setItem("gm-plan3d", JSON.stringify({ quality: "simple" }));
  }, [token, LANG]);
  await ctx.addInitScript({ content: overlay });
  const page = await ctx.newPage();
  try {
    const cdp = await ctx.newCDPSession(page);
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "fullscreen" } });
  } catch (e) {
    console.log("plein écran :", e.message);
  }
  await page.goto(`${SRV}/${hash}`, { waitUntil: "load" });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await sleep(1500);
  await page.mouse.move(640, 360);
  return { ctx, page };
}

async function moveTo(page, locator, click = false) {
  const l = locator.first();
  await l.waitFor({ state: "visible", timeout: 10_000 });
  await l.scrollIntoViewIfNeeded().catch(() => {});
  const b = await l.boundingBox();
  if (!b) return;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 22 });
  if (click) {
    await sleep(250);
    await page.mouse.down();
    await sleep(70);
    await page.mouse.up();
  }
}

async function typeSlowly(page, locator, text) {
  await moveTo(page, locator, true);
  await locator.first().fill("");
  await page.keyboard.type(text, { delay: 110 });
}

// ───────────── Tournage d'une vidéo ─────────────
/**
 * steps : [{ say: { fr, en }, do?: async (page) => void }] ; la phrase s'affiche et se lit pendant l'action.
 */
async function film({ id, token, hash, steps }) {
  const name = `${id}-${LANG}`;
  const raw = path.join(WORK, `${name}-brut.mp4`);
  const { ctx, page } = await openPage(token, hash);
  const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-video_size", "1280x720", "-framerate", "25", "-draw_mouse", "0",
    "-i", `${DISPLAY}.0`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", raw], { stdio: ["pipe", "inherit", "inherit"] });
  const t0 = Date.now();
  await sleep(700);
  const tony = tonyVoices(id, LANG, steps.length);
  if (tony) console.log(`  [${name}] voix de Tony`);
  const voices = [];
  for (const [i, step] of steps.entries()) {
    const text = typeof step.say === "string" ? step.say : step.say[LANG] ?? step.say.fr;
    if (!text) continue;
    const v = tony ? tony.steps[i] : speak(text, LANG);
    const at = Date.now() - t0;
    await caption(page, text);
    voices.push({ file: v.file, at, keep: v.keep });
    const action = (async () => {
      try {
        await step.do?.(page);
      } catch (e) {
        console.log(`  [${name}] action : ${e.message.split("\n")[0]}`);
      }
      // Une fenêtre a pu s'ouvrir pendant l'action : le sous-titre se replace au-dessus.
      await caption(page, text);
    })();
    await Promise.all([action, sleep(v.seconds * 1000 + (tony ? 550 : 450))]);
  }
  if (tony) {
    // Fin : la phrase de Tony qui cite le site.
    await caption(page, LANG === "fr" ? "GestiMarket, par Eden Dev — toutes les vidéos d'aide sur gestimarket.shop" : "GestiMarket, by Eden Dev — all the help videos on gestimarket.shop");
    voices.push({ file: tony.end.file, at: Date.now() - t0, keep: true });
    await sleep(tony.end.seconds * 1000 + 1200);
  } else {
    // Fin : nom du logiciel et crédit des voix (licence CC BY 4.0).
    await caption(page, LANG === "fr" ? "GestiMarket · Eden Dev — voix de synthèse Piper (SIWIS, LibriTTS-R, CC BY 4.0)" : "GestiMarket · Eden Dev — Piper synthetic voice (SIWIS, LibriTTS-R, CC BY 4.0)");
    await sleep(2600);
  }
  ff.stdin.write("q");
  await new Promise((r) => ff.on("close", r));
  await ctx.close();

  // Son : chaque phrase posée à son moment (adelay), additionnées sans le réglage automatique d'amix
  // (il rendait chaque phrase plus forte que la précédente, jusqu'à saturer), puis vidéo finale (H.264 + AAC).
  const out = path.join(OUT, `${name}.mp4`);
  const inputs = voices.flatMap((v) => ["-i", v.file]);
  const filters = voices.map((v, i) => `[${i + 1}:a]adelay=${v.at}|${v.at}[a${i}]`).join(";");
  const mix = `${voices.map((_, i) => `[a${i}]`).join("")}amix=inputs=${voices.length}:dropout_transition=0:normalize=0,alimiter=limit=0.95[a]`;
  const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", raw, ...inputs, "-filter_complex", `${filters};${mix}`, "-map", "0:v", "-map", "[a]",
    "-c:v", "libx264", "-preset", "medium", "-crf", "26", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffmpeg : ${r.stderr?.slice(0, 400)}`);
  fs.rmSync(raw, { force: true });
  for (const v of voices) if (!v.keep) fs.rmSync(v.file, { force: true });
  const seconds = (Date.now() - t0) / 1000;
  console.log(`vidéo ${name} : ${seconds.toFixed(0)} s, ${Math.round(fs.statSync(out).size / 1024)} Ko`);
  return { name, seconds };
}

// ───────────── Vidéos d'écran : commentées avec le texte de l'aide ─────────────
const SCREENS = [
  ["pos", "pos", "cashier"], ["my_dashboard", "my-dashboard", "cashier"], ["dashboard", "dashboard", "admin"], ["sales", "sales", "admin"],
  ["cash", "cash", "admin"], ["returns", "returns", "admin"], ["customers", "customers", "admin"], ["promotions", "promotions", "admin"],
  ["products", "products", "admin"], ["categories", "categories", "admin"], ["stock", "stock", "admin"], ["purchases", "purchases", "admin"],
  ["suppliers", "suppliers", "admin"], ["locations", "locations", "admin"], ["finder", "finder", "admin"], ["reports", "reports", "admin"],
  ["payments", "payments", "admin"], ["users", "users", "admin"], ["audit", "audit", "admin"], ["poste", "poste", "admin"], ["settings", "settings", "admin"],
];

/** Texte du bouton « Aide » de l'écran (dans la langue de la page). */
async function helpText(token, route) {
  const { ctx, page } = await openPage(token, `#/${route}`);
  let help = null;
  try {
    await page.locator(".btn-help").first().click({ timeout: 8000 });
    await page.waitForSelector(".help-panel", { timeout: 5000 });
    help = await page.evaluate(() => {
      const panel = document.querySelector(".help-panel");
      const sec = [...panel.querySelectorAll("section")].filter((s) => !s.querySelector(".help-videos"));
      return {
        title: panel.querySelector("h2")?.textContent?.trim() ?? "",
        purpose: sec[0]?.querySelector("p")?.textContent?.trim() ?? "",
        steps: [...(sec[1]?.querySelectorAll("li") ?? [])].map((li) => li.textContent.trim()),
        tips: [...(sec[2]?.querySelectorAll("li") ?? [])].map((li) => li.textContent.trim()),
      };
    });
  } catch (e) {
    console.log(`aide de ${route} : ${e.message.split("\n")[0]}`);
  }
  await ctx.close();
  return help;
}

/** La souris parcourt les éléments de l'écran (boutons, onglets, lignes) pendant le commentaire. */
function explore(i) {
  return async (page) => {
    const targets = page.locator(".page-header .btn, .tabbar .tab-item, .card .btn, .stat-card, table tbody tr, .product-tile, .mode-card, .card-title");
    const n = await targets.count();
    if (!n) return;
    await moveTo(page, targets.nth(Math.min(n - 1, i * 3)));
  };
}

function screenVideo(key, route, token) {
  return async () => {
    const h = await helpText(token, route);
    if (!h) throw new Error("aide introuvable");
    const steps = [{ say: `${h.title}. ${h.purpose}`, do: explore(0) }];
    h.steps.slice(0, 6).forEach((s, i) => steps.push({ say: s, do: explore(i + 1) }));
    h.tips.slice(0, 2).forEach((s, i) => steps.push({ say: s, do: explore(i + 7) }));
    return film({ id: `ecran-${key}`, token, hash: `#/${route}`, steps });
  };
}

// ───────────── Vidéos d'action ─────────────
function actionVideos(tok) {
  const byText = (page, sel, fr) => page.locator(sel).filter({ hasText: T(fr) });
  return {
    vente: () =>
      film({
        id: "vente", token: tok.cashier, hash: "#/pos",
        steps: [
          { say: { fr: "Pour vendre, scannez l'article avec la douchette ou la caméra du téléphone, ou tapez son nom.", en: "To sell, scan the item with the barcode scanner or the phone's camera, or type its name." },
            do: async (p) => { await typeSlowly(p, p.locator(".pos-search input"), "Riz"); await sleep(900); await moveTo(p, p.locator(".product-tile"), true); } },
          { say: { fr: "Pour plusieurs articles identiques, tapez 6*, puis le code-barres : six articles d'un coup.", en: "For several identical items, type 6*, then the barcode: six items at once." },
            do: async (p) => { await typeSlowly(p, p.locator(".pos-search input"), "6*5449000000996"); await p.keyboard.press("Enter"); } },
          { say: { fr: "Le ticket montre les articles, le prix de gros à partir de 24, et les promotions.", en: "The ticket shows the items, the wholesale price from 24, and the promotions." },
            do: async (p) => p.mouse.move(1080, 300, { steps: 25 }) },
          { say: { fr: "Appuyez sur F9 pour encaisser, puis choisissez Espèces : le montant reçu et la monnaie à rendre s'affichent.", en: "Press F9 to charge, then choose Cash: the amount received and the change are shown." },
            do: async (p) => { await p.keyboard.press("F9"); await sleep(800); await moveTo(p, p.locator(".method-grid .method"), true); } },
          { say: { fr: "Validez la vente. Le ticket peut s'imprimer, et vous passez au client suivant.", en: "Confirm the sale. The receipt can be printed, and you move on to the next customer." },
            do: async (p) => { await moveTo(p, byText(p, ".modal-footer .btn-primary", "Valider la vente (Entrée)"), true); await sleep(1800); await moveTo(p, byText(p, ".modal-footer .btn", "Nouvelle vente"), true); } },
        ],
      }),
    "paiement-mobile": () =>
      film({
        id: "paiement-mobile", token: tok.cashier, hash: "#/pos",
        steps: [
          { say: { fr: "Le client veut payer par Orange Money ? Ajoutez les articles comme d'habitude.", en: "The customer wants to pay with Orange Money? Add the items as usual." },
            do: async (p) => { await typeSlowly(p, p.locator(".pos-search input"), "Huile"); await sleep(900); await moveTo(p, p.locator(".product-tile"), true); } },
          { say: { fr: "Appuyez sur F9, puis choisissez Orange Money.", en: "Press F9, then choose Orange Money." },
            do: async (p) => { await p.keyboard.press("F9"); await sleep(800); await moveTo(p, p.locator(".method-grid .method").filter({ hasText: "Orange" }), true); } },
          { say: { fr: "Le QR code de la boutique s'affiche ici et sur l'écran client. Le client le scanne et paie avec son téléphone.", en: "The shop's QR code is shown here and on the customer display. The customer scans it and pays with their phone." },
            do: async (p) => p.mouse.move(820, 380, { steps: 25 }) },
          { say: { fr: "Vérifiez que l'argent est bien arrivé, saisissez l'ID de transaction reçu par SMS, puis validez : le paiement est noté dans Paiements mobiles.", en: "Check that the money has arrived, enter the transaction ID received by SMS, then confirm: the payment is recorded in Mobile payments." },
            do: async (p) => { const ref = p.locator(".modal input").last(); await typeSlowly(p, ref, "MP251110.1520.C88812"); } },
          { say: { fr: "Paiement partiel : le client peut payer une partie en espèces, et le reste par Orange Money.", en: "Partial payment: the customer can pay part in cash, and the rest with Orange Money." },
            do: async (p) => { await moveTo(p, byText(p, ".modal-footer .btn", "Paiement partiel")); await sleep(1500); await p.keyboard.press("Escape"); } },
        ],
      }),
    "compte-client": () =>
      film({
        id: "compte-client", token: tok.admin, hash: "#/customers",
        steps: [
          { say: { fr: "Chaque client a un compte. En rouge, il doit de l'argent à la boutique. En vert, il a déposé des fonds.", en: "Each customer has an account. In red, they owe the shop money. In green, they have deposited funds." },
            do: async (p) => moveTo(p, p.locator("table tbody tr")) },
          { say: { fr: "Versement : l'argent reçu rembourse d'abord la dette, et le reste devient des fonds.", en: "Deposit: the money received first repays the debt, and the rest becomes funds." },
            do: async (p) => { await moveTo(p, p.locator("table tbody tr .icon-btn").first(), true); await sleep(900); } },
          { say: { fr: "Tapez le montant, choisissez le mode de paiement, puis Encaisser le versement.", en: "Type the amount, choose the payment method, then Take the deposit." },
            do: async (p) => { const amount = p.locator(".modal input").first(); await typeSlowly(p, amount, "10000"); await sleep(600); await moveTo(p, byText(p, ".modal-footer .btn-primary", "Encaisser le versement")); await sleep(900); await p.keyboard.press("Escape"); } },
          { say: { fr: "En caisse, Compte client paie d'abord avec les fonds, puis en dette, jusqu'au plafond de crédit du client.", en: "At the till, Customer account pays with the funds first, then as a debt, up to the customer's credit limit." } },
          { say: { fr: "Le relevé de compte montre tous les achats, versements et retours du client.", en: "The account statement shows all the customer's purchases, deposits and returns." },
            do: async (p) => moveTo(p, p.locator(`table tbody tr .icon-btn[title="${T("Relevé de compte")}"]`)) },
        ],
      }),
    caisse: () =>
      film({
        id: "caisse", token: tok.cashier, hash: "#/cash",
        steps: [
          { say: { fr: "Le matin, ouvrez votre caisse en déclarant le fond de caisse : les espèces déjà dans le tiroir.", en: "In the morning, open your till by declaring the opening float: the cash already in the drawer." },
            do: async (p) => moveTo(p, p.locator(".page-header .btn").first()) },
          { say: { fr: "Pendant la journée, chaque entrée et sortie d'espèces est notée : les dépenses, les versements des clients.", en: "During the day, every cash movement in and out is recorded: expenses, customer deposits." },
            do: async (p) => moveTo(p, p.locator(".card").first()) },
          { say: { fr: "Le soir, clôturez la caisse : comptez les espèces, et GestiMarket calcule l'écart.", en: "In the evening, close the till: count the cash, and GestiMarket works out the difference." },
            do: async (p) => { await moveTo(p, byText(p, ".btn", "Clôturer ma caisse"), true); await sleep(1500); } },
          { say: { fr: "Le rapport Z de la journée est numéroté, et il ne peut plus être modifié.", en: "The day's Z report is numbered, and it can no longer be changed." },
            do: async (p) => { await sleep(1200); await p.keyboard.press("Escape"); } },
        ],
      }),
    produit: () =>
      film({
        id: "produit", token: tok.admin, hash: "#/products",
        steps: [
          { say: { fr: "Ouvrez Produits, puis Nouveau produit.", en: "Open Products, then New product." },
            do: async (p) => { await moveTo(p, byText(p, ".page-header .btn", "Nouveau produit"), true); await sleep(900); } },
          { say: { fr: "Tapez le nom, choisissez la catégorie, puis le prix d'achat et le prix de vente.", en: "Type the name, choose the category, then the purchase price and the sale price." },
            do: async (p) => { await typeSlowly(p, p.locator(".modal input").first(), "Savon de Marseille 300 g"); } },
          { say: { fr: "Pas de code-barres ? GestiMarket en crée un tout seul. Ajoutez une photo et le stock de départ.", en: "No barcode? GestiMarket creates one by itself. Add a photo and the starting stock." },
            do: async (p) => p.mouse.move(700, 420, { steps: 25 }) },
          { say: { fr: "Enregistrez. Pour tout un catalogue, utilisez Importer, avec un fichier Excel.", en: "Save. For a whole catalogue, use Import, with an Excel file." },
            do: async (p) => { await p.keyboard.press("Escape"); await sleep(600); await moveTo(p, byText(p, ".page-header .btn", "Importer")); } },
        ],
      }),
    localiser: () =>
      film({
        id: "localiser", token: tok.admin, hash: "#/finder",
        steps: [
          { say: { fr: "Où est ce produit ? Tapez son nom ou scannez son code-barres. Depuis n'importe quel écran : Ctrl + K.", en: "Where is this product? Type its name or scan its barcode. From any screen: Ctrl + K." },
            do: async (p) => { await typeSlowly(p, p.locator(".finder-search input"), "Riz"); await sleep(1200); } },
          { say: { fr: "Le meuble, l'étage et la case s'affichent, et le meuble clignote sur le plan.", en: "The fixture, the shelf and the slot are shown, and the fixture blinks on the plan." },
            do: async (p) => { await moveTo(p, p.locator(".finder-views button").first(), true); await sleep(1500); } },
          { say: { fr: "En 3D, le chemin vert part de l'entrée de la boutique.", en: "In 3D, the green path starts at the shop's entrance." },
            do: async (p) => { await moveTo(p, p.locator(".finder-views button").nth(1), true); await sleep(3000); } },
          { say: { fr: "Visite : la caméra marche toute seule jusqu'au produit, à hauteur des yeux.", en: "Walk: the camera walks by itself to the product, at eye level." },
            do: async (p) => { await moveTo(p, p.locator(".finder-views button").nth(2), true); await sleep(1200); await moveTo(p, p.locator(".finder-tour .icon-btn").last(), true);
              // Jusqu'à l'arrivée devant le meuble (« Vous y êtes »), au plus 30 s.
              await p.locator(".finder-tour-text").filter({ hasText: T("Vous y êtes :") }).waitFor({ timeout: 30_000 }).catch(() => console.log("  [localiser] visite non terminée"));
              await sleep(1200); } },
          { say: { fr: "Devant le meuble, la case du produit clignote. Avec Regarder autour, vous marchez librement.", en: "In front of the fixture, the product's slot blinks. With Look around, you can walk freely." },
            do: async (p) => moveTo(p, p.locator(".finder-tour .btn").last()) },
        ],
      }),
  };
}

// ───────────── Programme ─────────────
const results = [];
try {
  const shop = await seedShop((cmd, args, token) => rpc(cmd, args, token));
  const tok = { admin: shop.admin, cashier: shop.caissiere };
  console.log("boutique d'exemple prête");
  await launch();
  const jobs = [
    ...SCREENS.map(([key, route, who]) => [`ecran-${key}`, screenVideo(key, route, who === "cashier" ? tok.cashier : tok.admin)]),
    ...Object.entries(actionVideos(tok)),
  ].filter(([id]) => !ONLY.length || ONLY.includes(id));
  for (const lang of LANGS) {
    LANG = lang;
    for (const [id, run] of jobs) {
      try {
        const r = await run();
        results.push({ id, lang, ok: true, seconds: r.seconds });
      } catch (e) {
        console.log(`::warning title=Vidéo ${id}-${lang}::${e.message.split("\n")[0]}`);
        results.push({ id, lang, ok: false, error: e.message.slice(0, 300) });
      }
    }
  }
} catch (e) {
  console.log(`::error title=Vidéos d'aide::${e.stack ?? e.message}`);
  results.push({ id: "programme", ok: false, error: String(e) });
} finally {
  await browser?.close();
  fs.writeFileSync(path.join(OUT, "videos.json"), JSON.stringify(results, null, 2));
  const ok = results.filter((r) => r.ok).length;
  console.log(`${ok}/${results.length} vidéos filmées`);
  process.exit(ok > 0 ? 0 : 1);
}
