// Essai comparé de l'Assistant boutique : mêmes consignes, outils et règles que la fonction gm-ai, sur une fausse boutique.
//
//   node essai.mjs --verifier      contrôle des demandes et de la notation, sans IA (gratuit, 1 seconde)
//   node essai.mjs --faux          tout le programme avec une fausse IA (gratuit)
//   node essai.mjs                 l'essai : 60 demandes, du modèle le moins cher au plus cher ; s'arrête à --max-usd (4 par défaut)
//   options : --modeles opus,haiku  --demandes q01,i03  --max-usd 3  --nom essai1 (reprend où il s'était arrêté)
//             --nouvelles           les demandes jamais utilisées pour régler les consignes, au lieu des 60
//             --etageres            les demandes d'étagère en photo (0.45), au lieu des 60
//             --photos <dossier>    de vraies photos d'étagères, gardées hors du dépôt : <dossier>/attendu.json, une liste de
//                                   { id, photo, text?, levels, sections, models, parts? } (plusieurs réponses justes : une liste)
//             --complet             joue les 3 modèles partout (environ deux fois plus cher)
//
// Sans --complet, un modèle plus cher ne joue que les types de demandes où aucun moins cher ne réussit 95 % : au-dessus,
// le moins cher serait choisi de toute façon (écart permis : 5 %).
//
// Connexion : `ant auth login`, ou la variable ANTHROPIC_API_KEY. Résultats : resultats/<nom>.json et .md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, costMicro, modelFor, read, request, toolsFor } from "../../supabase/functions/gm-ai/assistant.ts";
import { PRODUCTS, run, search } from "./boutique.mjs";
import { CHOICES, DEFAULT_PARTS, cleanParts, decodeParts, encodeParts } from "../../src/components/plan3d/compose.ts";
import { DEMANDES as SOIXANTE, ETAGERES, NOUVELLES, grade } from "./demandes.mjs";

const arg = (n) => {
  const i = process.argv.indexOf("--" + n);
  return i < 0 ? undefined : process.argv[i + 1];
};
const has = (n) => process.argv.includes("--" + n);
const PHOTOS = arg("photos");
/** Vraies photos : mêmes demandes que la carte « Une étagère, un rayon » ; les produits ne sont pas notés, sauf un faux lien. */
const reelles = (dir) => JSON.parse(readFileSync(path.join(dir, "attendu.json"), "utf8")).map(({ id, photo, text, ...shelf }) => ({
  id, kind: "photo", subject: "shelf", role: "manager", text: text ?? "", files: [path.resolve(dir, photo)], want: { shelf: { products: {}, ...shelf } },
}));
const DEMANDES = PHOTOS ? reelles(PHOTOS) : has("etageres") ? ETAGERES : has("nouvelles") ? NOUVELLES : SOIXANTE;
/** La boutique sait montrer une étagère proposée, pièce par pièce (GestiMarket 0.47), comme `can` dans la fonction. */
const shelf = (d) => (!!d.shelf || d.subject === "shelf") && "parts";
// Du moins cher au plus cher : l'ordre de l'essai.
const MODELS = {
  haiku: { id: "claude-haiku-5-5", effort: { question: "medium", photo: "medium", invoice: "high", plan: "medium" } },
  sonnet: { id: "claude-sonnet-5-6", effort: { question: "low", photo: "low", invoice: "medium", plan: "medium" } },
  opus: { id: "claude-opus-5-6", effort: { question: "low", photo: "low", invoice: "medium", plan: "medium" } },
};
const MARGIN = 0.05; // « réussit aussi bien » : pas plus d'une demande d'écart sur vingt
const PRICE = { question: 1, photo: 4, invoice: 8, plan: 8 }; // crédits
const FCFA_PER_USD = 650, FCFA_PER_CREDIT = 25, MAX_TURNS = 8, PARALLEL = 4;
const here = (f) => fileURLToPath(new URL(f, import.meta.url));

const pictures = (d) => d.files ?? (d.images ?? []).map((name) => here(`images/${name}.jpg`));

/** Premier message d'une demande, écrit comme par l'appareil serveur. */
function first(d) {
  const role = { admin: "propriétaire", manager: "gestionnaire", cashier: "caissière" }[d.role];
  const page = d.role === "cashier" ? "Caisse" : { invoice: "Achats", plan: "Plan de la boutique", shelf: "Plan de la boutique" }[d.subject ?? d.kind] ?? "Produits";
  const context = `[mode ${d.subject === "shelf" ? "photo-shelf" : d.kind} · rôle ${role} · écran ${page} · 2026-12-23 10:15 · boutique supermarket · monnaie F · langue ${d.lang ?? "fr"}]`;
  const photos = pictures(d).flatMap((file, i) => [
    { type: "text", text: `Photo ${i + 1} :` },
    { type: "image", source: { type: "base64", media_type: `image/${{ ".png": "png", ".webp": "webp" }[path.extname(file)] ?? "jpeg"}`, data: readFileSync(file).toString("base64") } },
  ]);
  return [...photos, { type: "text", text: `${context}\n${d.text}`.trim() }];
}

/** Une demande complète : appels à l'IA, lectures de la fausse boutique, un nouvel essai si la réponse est inexploitable. */
async function play(ask, model, d) {
  const messages = [{ role: "user", content: first(d) }];
  const r = { id: d.id, kind: d.kind, model, calls: 0, cost: 0, tools: [], seconds: 0 };
  const t0 = Date.now();
  let retried = false;
  let o = { state: "failed", reason: "trop de tours" };
  while (r.calls < MAX_TURNS) {
    r.calls++;
    const res = await ask(model, d, messages);
    r.cost += costMicro(res.model, res.usage);
    if (res.model !== MODELS[model].id) r.fallback = res.model;
    o = read(res.content, res.stop_reason, d.role, d.kind, shelf(d));
    if (o.state === "retry") {
      if (retried) break;
      retried = r.retried = o.reason;
      continue;
    }
    if (o.state !== "tools") break;
    messages.push({ role: "assistant", content: res.content });
    messages.push({
      role: "user",
      content: o.calls.map((c) => {
        r.tools.push(c.name);
        const { text, error } = run(c.name, c.input, d.role, d.lang);
        return { type: "tool_result", tool_use_id: c.id, content: text, is_error: error };
      }),
    });
  }
  r.seconds = (Date.now() - t0) / 1000;
  r.state = o.state;
  r.text = o.text ?? o.reason ?? "";
  if (o.proposal) r.proposal = { name: o.proposal.name, input: o.proposal.input };
  r.errors = grade(d.want, { ...o, text: o.text ?? "" });
  return r;
}

// ───────────── Réponse parfaite, tirée de `want` (contrôle et fausse IA) ─────────────

const word = (r) => r.source.replace(/\(\?!.*?\)|\\b|\\d|[\^$]/g, "").split("|")[0].replace(/\[\\s[^\]]*\]\??/g, " ").replace(/\.\*/g, " ").replace(/[()\\?]/g, "").trim();
const SAY = { "184": "184 500", "1 900": "1 900" };
function ideal(d) {
  const w = d.want.either?.[0] ?? d.want;
  const say = (w.say ?? []).map((r) => SAY[word(r)] ?? word(r)).join(" ; ");
  const text = (t) => ({ content: [{ type: "text", text: t }], stop: "end_turn" });
  const use = (name, input) => ({ content: [{ type: "tool_use", id: "x", name, input }], stop: "tool_use" });
  const name = (id) => PRODUCTS.find((p) => p.id === id)?.name;
  if (w.mode) return use("other_mode", { mode: w.mode, message: "Un autre mode." });
  if (w.free) return use("cannot_help", { message: "Je ne peux pas aider." });
  if (w.ask) return text(`Il me faut une précision : ${say} ?`);
  if (w.nothing) return text(`${say} the.`);
  const message = `Voici. ${say}${w.purchase?.warn ? " Le total ne correspond pas." : ""}`;
  if (w.cart)
    return use("propose_cart", {
      message, missing: (w.missing ?? []).map(word),
      lines: w.cart.map(([ids, quantity, pack]) => ({ product_id: [ids].flat()[0], name: name([ids].flat()[0]), quantity, packaging_id: pack ?? 0, doubt: w.doubt ? "stock" : "" })),
    });
  if (w.products)
    return use("propose_products", {
      message, existing: (w.existing ?? []).map(word),
      products: w.products.map((p) => ({ name: word(p.name), category: "Divers", brand: "", unit: "pce", sale_price: p.sale_price ?? 0, purchase_price: p.purchase_price ?? 0, quantity: p.quantity ?? 0, barcode: p.barcode ?? "", description: "", photo: p.photo ?? 0, shape: "box", height_cm: 10, doubts: p.unsure ?? [] })),
    });
  if (w.purchase)
    return use("propose_purchase", {
      message, supplier: w.purchase.supplier ? word(w.purchase.supplier) : "", number: w.purchase.number ? word(w.purchase.number) : "", date: "", total: w.purchase.total ?? 0,
      lines: w.purchase.lines.map((l) => ({ product_id: l.id, name: name(l.id) ?? word(l.name), unit: "pce", quantity: l.quantity, unit_cost: l.unit_cost, sale_price: 0, category: "", barcode: "", doubts: [] })),
    });
  if (w.plan) {
    const { activity, ...f } = w.plan;
    return use("propose_plan", { message, name: "Rez-de-chaussée", width: 5, depth: 5, height: 3, entry: "bottom", storage_room: false, upstairs: false, format: "", covers: 0, terrace: 0, kitchen: true, bar: false, seat: "", assumptions: [], ...f, activities: activity ? [activity] : [] });
  }
  if (w.shelf)
    return use("propose_shelf", {
      message, photo: 1, model: w.shelf.models[0], name: "Étagère", levels: [w.shelf.levels].flat()[0], sections: [w.shelf.sections].flat()[0], color: "#96693c", width: 1.2, height: 2, depth: 0.4, doubts: [], closed: !w.shelf.parts,
      ...(w.shelf.parts ? { parts: { ...DEFAULT_PARTS, ...Object.fromEntries(Object.entries(w.shelf.parts).map(([k, v]) => [k, [v].flat()[0]])) } } : {}),
      products: [...Object.entries(w.shelf.products).map(([id, [level, section]]) => ({ product_id: Number(id), name: name(Number(id)), level, section, doubt: "" })), ...(w.shelf.unknown ? [{ product_id: 0, name: word(w.shelf.unknown), level: 4, section: 3, doubt: "" }] : [])],
    });
  return use("propose_shapes", { message, products: w.shapes.map(([id, s]) => ({ product_id: id, name: name(id), shape: s[0], height_cm: 25 })) });
}

/** Contrôle sans IA : la réponse parfaite passe, une réponse vide ou voisine échoue, les produits se trouvent. */
function verify() {
  const bad = [];
  const count = {};
  for (const d of DEMANDES) {
    count[d.kind] = (count[d.kind] ?? 0) + 1;
    const a = ideal(d);
    const call = a.content[0];
    if (call.type === "tool_use") {
      const t = toolsFor(d.role, d.kind, shelf(d)).find((x) => x.name === call.name);
      const e = t ? check(call.input, t.input_schema) : `${call.name} non permis`;
      if (e) bad.push(`${d.id} : ${e}`);
    }
    const good = grade(d.want, read(a.content, a.stop, d.role, d.kind, shelf(d)));
    if (good.length) bad.push(`${d.id} : la réponse parfaite échoue (${good.join(" ; ")})`);
    if (!grade(d.want, { state: "failed", text: "" }).length) bad.push(`${d.id} : une panne passe`);
    if (!grade(d.want, { state: "done", text: "D'accord.", proposal: { name: "propose_cart", input: { lines: [], missing: [] } } }).length) bad.push(`${d.id} : un panier vide passe`);
    for (const f of pictures(d)) if (!existsSync(f)) bad.push(`${d.id} : image ${path.basename(f)} absente (python images.py)`);
    // Une quantité ou un prix faux est vu.
    const wrong = structuredClone(call.input ?? {});
    const line = (wrong.lines ?? wrong.products ?? [])[0];
    if (line && line.quantity !== undefined) {
      line.quantity += 1;
      line.sale_price = (line.sale_price ?? 0) + 7;
      line.unit_cost = (line.unit_cost ?? 0) + 70;
      if (!grade(d.want, { state: "done", text: "", proposal: { name: call.name, input: wrong } }).length) bad.push(`${d.id} : une ligne fausse passe`);
    }
    if (wrong.levels) {
      wrong.levels += 1;
      if (!grade(d.want, { state: "done", text: "", proposal: { name: call.name, input: wrong } }).length) bad.push(`${d.id} : un étage de trop passe`);
      // Une boutique en 0.44 n'a pas cet outil : jamais de proposition qu'elle ne saurait pas montrer.
      if (read(a.content, a.stop, d.role, d.kind).state !== "retry") bad.push(`${d.id} : étagère permise à une ancienne boutique`);
      if (read(a.content, a.stop, "cashier", d.kind, "parts").state !== "retry") bad.push(`${d.id} : étagère permise à une caissière`);
      // Une boutique en 0.45 ne sait pas dessiner les pièces : elle reçoit le meuble de base.
      if (d.want.shelf.parts && read(a.content, a.stop, d.role, d.kind, true).state !== "retry") bad.push(`${d.id} : pièces envoyées à une boutique en 0.45`);
      const bare = { ...call, input: { ...call.input, closed: false, parts: undefined } };
      delete bare.input.parts;
      if (read([bare], "tool_use", d.role, d.kind, "parts").state !== "retry") bad.push(`${d.id} : meuble ouvert accepté sans pièces`);
      for (const [k, v] of Object.entries(d.want.shelf.parts ?? {})) {
        const other = { ...wrong, levels: wrong.levels - 1, parts: { ...wrong.parts, [k]: typeof [v].flat()[0] === "number" ? [v].flat()[0] + 40 : "autre" } };
        if (!grade(d.want, { state: "done", text: "", proposal: { name: call.name, input: other } }).length) bad.push(`${d.id} : ${k} faux passe`);
      }
    }
  }
  // Opus seulement pour une étagère en photo, dans une boutique qui dessine les pièces ; un autre modèle choisi est gardé.
  const haiku = { model: MODELS.haiku.id, effort: "medium" };
  const user = (text) => ({ role: "user", content: [{ type: "text", text: "Photo 1 :" }, { type: "text", text }] });
  const rack = user("[mode photo-shelf · rôle propriétaire]\nMon rayon"), results = { role: "user", content: [{ type: "tool_result", tool_use_id: "s", content: "[mode photo · x" }] };
  for (const [turn, kind, skill, msgs, want] of [
    [haiku, "photo", "parts", [rack], "opus"], [haiku, "photo", "parts", [rack, { role: "assistant", content: [] }, results], "opus"],
    [haiku, "photo", true, [rack], "haiku"], [haiku, "photo", false, [rack], "haiku"], [haiku, "question", "parts", [rack], "haiku"],
    [haiku, "photo", "parts", [rack, user("[mode photo · rôle propriétaire]\n[mode photo-shelf · x")], "haiku"], [haiku, "photo", "parts", [user("mode photo-shelf")], "haiku"],
    [{ model: MODELS.sonnet.id, effort: "low" }, "photo", "parts", [rack], "sonnet"],
  ]) if (modelFor(turn, kind, skill, msgs).model !== MODELS[want].id) bad.push(`modèle : ${want} attendu`);
  // Pièces : les mêmes choix pour l'IA et pour le dessin ; écrites puis relues sans changement, une valeur folle est ramenée.
  const parts = toolsFor("admin", "photo", "parts").find((t) => t.name === "propose_shelf").input_schema.properties.parts;
  for (const [k, values] of Object.entries(CHOICES)) if (JSON.stringify(parts.properties[k]?.enum) !== JSON.stringify(values)) bad.push(`pièce ${k} : choix différents`);
  if (Object.keys(parts.properties).sort().join() !== Object.keys(DEFAULT_PARTS).sort().join()) bad.push("pièces : noms différents");
  for (const p of [DEFAULT_PARTS, { ...DEFAULT_PARTS, frame: "back", support: "crate", tilt: 20, support_color: "#d9b88f", rail_color: "#c2410c" }]) if (JSON.stringify(decodeParts(encodeParts(p))) !== JSON.stringify(p)) bad.push("pièces mal relues");
  const mad = cleanParts({ frame: "hamac", tilt: 900, low: 70, high: 10, back_color: "noir", upper: "x", support: "basket" });
  if (mad.frame !== "legs" || mad.tilt !== 35 || mad.high !== 75 || mad.back_color !== "" || mad.upper !== 100 || mad.support !== "basket" || decodeParts("gondole") !== null) bad.push("pièces folles gardées");
  for (const [text, id] of [["sucre poudre", 3], ["savon marseille", 9], ["riz 5 kg", 1], ["huile 1 L", 5], ["lait poudre", 7], ["eau", 12]]) if (!search(text).some((p) => p.id === id)) bad.push(`recherche « ${text} »`);
  if (new Set(DEMANDES.map((d) => d.id)).size !== DEMANDES.length) bad.push("numéro en double");
  console.log(count, bad.length ? bad.join("\n") : `${DEMANDES.length} demandes contrôlées : tout est bon.`);
  process.exit(bad.length ? 1 : 0);
}

// ───────────── Rapport ─────────────

const KINDS = [["question", "Question, panier, produit par texte"], ["photo", "Photo de produits"], ["invoice", "Facture en photo"], ["plan", "Plan"]];
const fr = (n, d = 0) => n.toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d });
const mid = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] ?? 0;
function report(rows, name) {
  const out = [`# Essai de l'Assistant boutique : ${name}`, "", `${rows.length} demandes notées. 1 $ = ${FCFA_PER_USD} F ; 1 crédit = ${FCFA_PER_CREDIT} F.`, ""];
  out.push("| Demande | Modèle | Réussies | Coût moyen | Durée | Prix payé | Part du coût |", "|---|---|---|---|---|---|---|");
  const best = [];
  for (const [k, label] of KINDS) {
    const lines = Object.keys(MODELS).map((m) => {
      const l = rows.filter((r) => r.kind === k && r.model === m);
      return { m, n: l.length, ok: l.filter((r) => !r.errors.length).length, cost: l.reduce((s, r) => s + r.cost, 0) / Math.max(1, l.length) / 1e6 * FCFA_PER_USD, s: mid(l.map((r) => r.seconds)) };
    }).filter((x) => x.n);
    for (const x of lines) out.push(`| ${label} | ${x.m} | ${x.ok}/${x.n} | ${fr(x.cost, 1)} F | ${fr(x.s, 1)} s | ${PRICE[k] * FCFA_PER_CREDIT} F | ${fr((x.cost / (PRICE[k] * FCFA_PER_CREDIT)) * 100)} % |`);
    if (!lines.length) continue;
    const top = Math.max(...lines.map((x) => x.ok / x.n));
    const pick = lines.filter((x) => x.ok / x.n >= top - MARGIN).sort((a, b) => a.cost - b.cost)[0];
    const total = DEMANDES.filter((d) => d.kind === k).length;
    const partial = lines.filter((x) => x.n < total).map((x) => `${x.m} ${x.n}/${total}`);
    best.push(`- ${label} : **${pick.m}** (${pick.ok}/${pick.n}, ${fr(pick.cost, 1)} F). Prix conseillé pour garder 60 % : ${Math.max(1, Math.ceil(pick.cost / 0.4 / FCFA_PER_CREDIT))} crédit(s).${partial.length ? ` À confirmer, essai incomplet : ${partial.join(", ")}.` : ""}`);
  }
  out.push("", "## Le moins cher qui réussit aussi bien", "", ...best, "", "## Demandes ratées, à relire", "");
  for (const r of rows.filter((x) => x.errors.length)) out.push(`- ${r.id} ${r.model} : ${r.errors.join(" ; ")}. « ${r.text.replace(/\s+/g, " ").slice(0, 160)} »`);
  return out.join("\n") + "\n";
}

// ───────────── Essai ─────────────

if (has("verifier")) verify();
const fake = has("faux");
const name = arg("nom") ?? (fake ? "faux" : new Date().toISOString().slice(0, 10));
const maxUsd = Number(arg("max-usd") ?? 4);
const asked = (arg("modeles") ?? Object.keys(MODELS).join(",")).split(",");
const models = Object.keys(MODELS).filter((m) => asked.includes(m));
const wanted = arg("demandes")?.split(",");
for (const m of asked) if (!MODELS[m]) throw new Error(`Modèle inconnu : ${m} (${Object.keys(MODELS).join(", ")})`);

let ask;
if (fake) {
  ask = async (model, d, messages) => {
    const usage = { input_tokens: 900, cache_read_input_tokens: 5000, output_tokens: 250 };
    if (messages.length === 1 && d.kind !== "plan") return { model: MODELS[model].id, usage, stop_reason: "tool_use", content: [{ type: "tool_use", id: "s", name: "search_products", input: { queries: ["sucre"] } }] };
    if (model === "haiku" && ["q07", "i05", "i09"].includes(d.id)) return { model: MODELS[model].id, usage, stop_reason: "end_turn", content: [{ type: "text", text: "Je ne sais pas." }] };
    const a = ideal(d);
    return { model: MODELS[model].id, usage, stop_reason: a.stop, content: a.content };
  };
} else {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ maxRetries: 4 });
  ask = (model, d, messages) => client.beta.messages.stream({ ...request(MODELS[model].id, MODELS[model].effort[d.kind], d.role, d.kind, shelf(d)), messages }).finalMessage();
}

mkdirSync(here("resultats"), { recursive: true });
const file = here(`resultats/${name}.json`);
const rows = !fake && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
const spent = () => rows.reduce((s, r) => s + r.cost, 0) / 1e6;
const enough = (k) => !has("complet") && models.some((m) => {
  const l = rows.filter((r) => r.model === m && r.kind === k);
  return l.length === DEMANDES.filter((d) => d.kind === k).length && l.filter((r) => !r.errors.length).length / l.length >= 1 - MARGIN;
});
console.log(`${rows.length} demandes déjà faites, plafond ${maxUsd} $.`);
let stopped = "", todo = [];
async function worker() {
  while (todo.length && !stopped) {
    if (spent() >= maxUsd) return void (stopped = `Plafond de ${maxUsd} $ atteint : relancez avec --max-usd plus haut pour finir.`);
    const [m, d, tries = 0] = todo.shift();
    try {
      const r = await play(ask, m, d);
      rows.push(r);
      writeFileSync(file, JSON.stringify(rows, null, 1));
      console.log(`${r.errors.length ? "✗" : "✓"} ${m} ${d.id} ${fr((r.cost / 1e6) * FCFA_PER_USD, 1)} F ${fr(r.seconds, 1)} s ${r.errors.join(" ; ")}`);
    } catch (e) {
      // Clé refusée, crédits épuisés, paramètre inconnu : inutile de continuer.
      if (!e.status || [400, 401, 402, 403, 404].includes(e.status)) stopped = `Arrêt : ${e.status ?? ""} ${e.message}`;
      // Trop vite pour un compte neuf (429) ou service chargé : la même demande revient plus tard, trois fois au plus.
      else if (tries < 3) {
        console.log(`… ${m} ${d.id} attend (${e.status})`);
        todo.push([m, d, tries + 1]);
        await new Promise((ok) => setTimeout(ok, Number(process.env.ESSAI_ATTENTE ?? 30) * 1000));
      } else stopped = `Arrêt : le service refuse encore (${e.status}). Relancez la même commande plus tard.`;
    }
  }
}
// Un modèle après l'autre : le suivant ne joue que ce que les moins chers ne savent pas assez bien faire.
for (const m of models) {
  const kinds = KINDS.map(([k]) => k).filter((k) => !enough(k));
  todo = DEMANDES.filter((d) => kinds.includes(d.kind) && (!wanted || wanted.includes(d.id)) && !rows.some((r) => r.id === d.id && r.model === m)).map((d) => [m, d]);
  console.log(`— ${m} : ${todo.length} demandes`);
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (stopped) break;
}
rows.sort((a, b) => a.id.localeCompare(b.id) || a.model.localeCompare(b.model));
writeFileSync(here(`resultats/${name}.md`), report(rows, name));
console.log(stopped || "Fini.", `Dépensé : ${fr(spent(), 2)} $. Rapport : essais/assistant/resultats/${name}.md`);
if (stopped) process.exitCode = 1;
