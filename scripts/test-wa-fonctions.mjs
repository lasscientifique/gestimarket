// Tests des Edge Functions « gm-cartes » et « gm-whatsapp-webhook » avec un faux Meta et une fausse base : rien n'est envoyé.
// node scripts/test-wa-fonctions.mjs   (Node 23.6 ou plus)
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const ENV = { SUPABASE_URL: "http://base.test", SUPABASE_SERVICE_ROLE_KEY: "service", WHATSAPP_TOKEN: "jeton", WHATSAPP_PHONE_ID: "111",
  WHATSAPP_APP_SECRET: "secret", WHATSAPP_VERIFY_TOKEN: "verif" };
let handler;
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { handler = h; } };

let rpcs = [], meta = [], others = [], answers = {}, metaReply = () => ({ status: 200, body: { messages: [{ id: "wamid.1" }] } });
globalThis.fetch = async (url, init = {}) => {
  const body = init.body ? JSON.parse(init.body) : null;
  if (url.startsWith("https://graph.facebook.com/")) {
    meta.push(body);
    const r = metaReply(body);
    return new Response(JSON.stringify(r.body), { status: r.status });
  }
  const m = /\/rest\/v1\/rpc\/(\w+)$/.exec(url);
  if (!m) return others.push([url, body]), new Response("{}");
  rpcs.push([m[1], body]);
  return new Response(JSON.stringify(answers[m[1]] ?? null), { status: 200 });
};
console.error = () => undefined;
const clear = () => { rpcs = []; meta = []; others = []; answers = {}; metaReply = () => ({ status: 200, body: { messages: [{ id: "wamid.1" }] } }); };
const called = (n) => rpcs.filter(([x]) => x === n).map(([, a]) => a);

// ── gm-cartes ──
await import("../supabase/functions/gm-cartes/index.ts");
const cartes = handler;
const flush = async (phone) => (await cartes(new Request("http://f.test", { method: "POST", body: JSON.stringify({ action: "flush", phone }) }))).json();

clear();
answers = { gm_card_sales_claim: [], gm_card_confirm_claim: [], gm_wa_notices_claim: [
  { id: "a", phone: "22370000001", body: "Carte annulée", template: "" },
  { id: "b", phone: "22370000002", body: "", template: "gm_carte_prete", lang: "fr", params: ["25/12/2026", "PRO 3 mois"] }] };
assert.deepEqual(await flush("+223 70 00 00 02"), { ok: true, sent: [], notices: 2, templates: 1, confirmed: 0 });
assert.deepEqual(meta, [
  { messaging_product: "whatsapp", recipient_type: "individual", to: "22370000001", type: "text", text: { preview_url: false, body: "Carte annulée" } },
  { messaging_product: "whatsapp", recipient_type: "individual", to: "22370000002", type: "template", template: { name: "gm_carte_prete", language: { code: "fr" },
    components: [{ type: "body", parameters: [{ type: "text", text: "25/12/2026" }, { type: "text", text: "PRO 3 mois" }] }] } }]);
assert.deepEqual(called("gm_wa_notice_sent").map((x) => x.p_id), ["a", "b"]);
assert.equal(called("gm_wa_notices_claim")[0].p_phone, "22370000002");

// Modèle inconnu de Meta : refus définitif, avec son code (la base éteint le message).
clear();
answers = { gm_wa_notices_claim: [{ id: "b", phone: "22370000002", body: "", template: "gm_carte_prete", lang: "fr", params: ["25/12/2026", "PRO 3 mois"] }] };
metaReply = () => ({ status: 404, body: { error: { code: 132001, message: "Template name does not exist" } } });
assert.equal((await flush()).templates, 0);
assert.deepEqual(called("gm_wa_notice_failed"), [{ p_id: "b", p_code: 132001, p_error: "Template name does not exist", p_retry: false }]);

// Ancienne base (sans modèles) : les messages simples partent comme avant.
clear();
answers = { gm_wa_notices_claim: [{ id: "a", phone: "22370000001", body: "Bonjour" }] };
await flush();
assert.equal(meta[0].type, "text");

// Carte utilisée : confirmation au client (« appareil serveur » : ce n'est pas toujours un PC).
clear();
answers = { gm_card_confirm_claim: [{ phone: "22370000003", store_code: "GM-1", store_name: "Essai", plan_label: "PRO", ends_at: "2027-01-31T00:00:00Z" }] };
assert.equal((await flush()).confirmed, 1);
assert.match(meta[0].text.body, /PRO est actif jusqu'au 31\/01\/2027 \(boutique GM-1\)\.\nL'appareil serveur de la boutique reçoit sa licence/);

// Santé du compte chez Meta (moyen de paiement) : lue sans rien envoyer ; le résultat va au journal, jamais dans la réponse.
{
  const logs = [], log = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  const ask = (compte) => cartes(new Request("http://f.test", { method: "POST", body: JSON.stringify({ action: "sante", compte }) }));
  const cases = [
    [200, { id: "25822", health_status: { can_send_message: "BLOCKED", entities: [
      { entity_type: "WABA", id: "25822", can_send_message: "BLOCKED", errors: [{ error_code: 141006, error_description: "Payment error" }] },
      { entity_type: "BUSINESS", id: "7", can_send_message: "LIMITED", additional_info: ["Not verified"] },
      { entity_type: "APP", id: "8", can_send_message: "AVAILABLE" }] } },
      "WABA BLOCKED [141006 Payment error], BUSINESS LIMITED [Not verified], APP AVAILABLE"],
    [200, { id: "25822" }, "inconnu (0 HTTP 200)"],
    [400, { error: { code: 100, message: "Missing permissions" } }, "inconnu (100 Missing permissions)"],
  ];
  for (const [status, body, expected] of cases) {
    clear();
    metaReply = () => ({ status, body });
    const r = await ask("25822");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true });
    assert.equal(logs.pop(), `Santé du compte WhatsApp chez Meta : ${expected}`);
    assert.deepEqual([rpcs, others, meta], [[], [], [null]]);
  }
  clear();
  assert.equal((await ask("")).status, 400);
  assert.equal(meta.length, 0);
  console.log = log;
}

// ── gm-whatsapp-webhook ──
await import("../supabase/functions/gm-whatsapp-webhook/index.ts");
const webhook = handler;
async function notify(value, field = "messages") {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field, value: { metadata: { phone_number_id: "111" }, ...value } }] }] });
  const sig = "sha256=" + createHmac("sha256", "secret").update(body).digest("hex");
  const r = await webhook(new Request("http://f.test", { method: "POST", body, headers: { "x-hub-signature-256": sig } }));
  assert.equal(r.status, 200);
}
const from = "22370000002", ts = String(Math.floor(Date.now() / 1000));

// Bouton « Recevoir ma commande » : fenêtre ouverte, carte envoyée, le robot se tait même au milieu d'un questionnaire.
clear();
answers = { gm_essai_wa_begin: { state: { lang: "fr", step: "nom", answers: {}, history: [] }, v: 1 } };
await notify({ messages: [{ id: "m1", from, timestamp: ts, type: "button", button: { payload: "Recevoir ma commande", text: "Recevoir ma commande" } }] });
assert.equal(called("gm_whatsapp_inbound")[0].p_phone, from);
assert.deepEqual(others.map(([u, b]) => [u.split("/").pop(), b]), [["gm-cartes", { action: "flush", phone: from }]]);
assert.equal(called("gm_essai_wa_begin").length, 0);
assert.equal(meta.length, 0);

// « OK » tapé au lieu du bouton : la carte part aussi. STOP ou un autre mot, hors du robot : aucune réponse automatique.
for (const text of ["OK", "STOP"]) {
  clear();
  answers = { gm_essai_wa_begin: { state: null, v: 0 } };
  await notify({ messages: [{ id: "m2", from, timestamp: ts, type: "text", text: { body: text } }] });
  assert.deepEqual(others.map(([u, b]) => [u.split("/").pop(), b]), [["gm-cartes", { action: "flush", phone: from }]], text);
  assert.equal(meta.length, 0, text);
}

// Prix : seulement pour les modèles.
clear();
await notify({ statuses: [
  { id: "w1", status: "delivered", recipient_id: from, pricing: { category: "marketing", type: "regular" } },
  { id: "w2", status: "delivered", recipient_id: from, pricing: { category: "service", type: "free_customer_service" } },
  { id: "w3", status: "sent", recipient_id: from }] });
assert.deepEqual(called("gm_wa_notice_price"), [{ p_message_id: "w1", p_category: "marketing", p_type: "regular" }]);
assert.equal(called("gm_card_sale_wa_status").length, 2);

console.log("gm-cartes et gm-whatsapp-webhook : tous les tests passent");
