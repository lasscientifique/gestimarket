// Manuels d'utilisation (PDF, français et anglais) rangés dans l'application : public/manuel/, copiés tels
// quels dans l'interface fabriquée. Ils s'ouvrent ainsi dans GestiMarket dès le premier jour, sans Internet.
//
// Source : la dernière édition publiée (pré-release « aide »), refaite par le test d'interface à chaque envoi
// sur main. Lancé par GitHub Actions avant chaque fabrication (installateurs, APK, test d'interface).
// Sans Internet ou sans manuel publié : avertissement, et le lecteur du manuel propose la version en ligne.
//
// Fabrication d'une version (étiquette vX.Y.Z) : le manuel rangé doit être celui de cette version, pas celui
// d'un envoi précédent (la 0.40.0 a ainsi gardé le manuel de la 0.38.0, avec son ancienne page de garde). Le test
// d'interface du même commit sur main le refait et le publie environ 40 minutes après l'envoi : on attend qu'un
// manuel plus récent que le commit soit publié, une heure au plus, puis on prend la dernière édition.
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const BASE = "https://github.com/lasscientifique/gestimarket/releases/download/aide";
const DIR = path.join("public", "manuel");
const LANGS = ["fr", "en"];
fs.mkdirSync(DIR, { recursive: true });

/** Date de publication du manuel en ligne (en-tête Last-Modified), 0 si inconnue. */
async function published(lang) {
  try {
    const r = await fetch(`${BASE}/GestiMarket_manuel_${lang}.pdf`, { method: "HEAD" });
    return r.ok ? Date.parse(r.headers.get("last-modified") ?? "") || 0 : 0;
  } catch {
    return 0;
  }
}

if (process.env.GITHUB_REF?.startsWith("refs/tags/v")) {
  const since = Number(execSync("git log -1 --format=%ct").toString().trim()) * 1000;
  const deadline = Date.now() + 60 * 60_000;
  for (;;) {
    const dates = await Promise.all(LANGS.map(published));
    if (dates.every((d) => d >= since)) {
      console.log(`Manuels de cette version publiés (${dates.map((d) => new Date(d).toISOString()).join(", ")}).`);
      break;
    }
    if (Date.now() > deadline) {
      console.log("::warning title=Manuel d'un envoi précédent::Le manuel de ce commit n'est pas publié après une heure (test d'interface en échec ?) : la dernière édition est rangée.");
      break;
    }
    console.log(`En attente du manuel de ce commit (${new Date(since).toISOString()}), refait par le test d'interface sur main…`);
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

let ok = 0;
for (const lang of LANGS) {
  const file = `GestiMarket_manuel_${lang}.pdf`;
  try {
    const r = await fetch(`${BASE}/${file}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.subarray(0, 5).toString() !== "%PDF-" || buf.length < 200_000) throw new Error(`fichier inattendu (${buf.length} octets)`);
    fs.writeFileSync(path.join(DIR, file), buf);
    const edition = /\/CreationDate\s*\(D:(\d{14})/.exec(buf.subarray(0, 4096).toString("latin1"))?.[1] ?? "inconnue";
    console.log(`${file} : ${Math.round(buf.length / 1024)} Ko, édition ${edition}`);
    ok++;
  } catch (e) {
    console.log(`::warning title=Manuel non rangé dans l'application::${file} : ${e.message}`);
  }
}
console.log(`${ok} manuel(s) rangé(s) dans ${DIR}`);
