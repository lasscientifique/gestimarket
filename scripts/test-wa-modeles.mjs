// Tests des messages WhatsApp automatiques (supabase/gestimarket_whatsapp_modeles.sql) dans une vraie base PostgreSQL
// locale et vide (PGlite), sans rien envoyer et sans toucher à la base en ligne.
//   npm i --no-save @electric-sql/pglite        (ou PGLITE=<dossier du paquet @electric-sql/pglite>)
//   node scripts/test-wa-modeles.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { templateMessage } from "../supabase/functions/gm-cartes/message.ts";

const base = process.env.PGLITE ? pathToFileURL(`${process.env.PGLITE}/`).href : null;
const { PGlite } = await import(base ? `${base}dist/index.js` : "@electric-sql/pglite");
const { pgcrypto } = await import(base ? `${base}dist/contrib/pgcrypto.js` : "@electric-sql/pglite/contrib/pgcrypto");

const db = new PGlite({ extensions: { pgcrypto } });
// Ce que Supabase apporte, en version factice : comptes, tâches programmées (cron), appels HTTP (net), fichiers.
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth; create schema extensions; create schema cron; create schema net; create schema storage;
  create extension pgcrypto schema extensions;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, phone text, raw_user_meta_data jsonb,
    raw_app_meta_data jsonb, created_at timestamptz default now(), last_sign_in_at timestamptz, email_confirmed_at timestamptz,
    phone_confirmed_at timestamptz, encrypted_password text, banned_until timestamptz, updated_at timestamptz, confirmed_at timestamptz);
  create table auth.sessions (id uuid primary key, user_id uuid, created_at timestamptz, updated_at timestamptz, ip inet, user_agent text, aal text);
  create table auth.mfa_factors (id uuid primary key, user_id uuid, status text, factor_type text, friendly_name text, created_at timestamptz, updated_at timestamptz);
  create table auth.mfa_amr_claims (id uuid primary key default gen_random_uuid(), session_id uuid, authentication_method text, created_at timestamptz, updated_at timestamptz);
  create table auth.identities (id uuid primary key, user_id uuid, provider text, identity_data jsonb);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('test.jwt', true), ''), '{}')::jsonb $$;
  create function auth.role() returns text language sql stable as $$ select 'authenticated' $$;
  create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$
    insert into cron.job (jobname, schedule, command) values (n, s, c) on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid $$;
  create function cron.unschedule(i bigint) returns boolean language sql as $$ delete from cron.job where jobid = i; select true $$;
  create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname = n; select true $$;
  create table net.calls (id bigserial, url text, body jsonb);
  create function net.http_post(url text, body jsonb default null, params jsonb default null, headers jsonb default null, timeout_milliseconds int default 0)
    returns bigint language sql as $$ insert into net.calls (url, body) values (url, body) returning id $$;
  create schema vault;
  create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, secret text, description text);
  create view vault.decrypted_secrets as select id, name, secret as decrypted_secret, description from vault.secrets;
  create function vault.create_secret(s text, n text, d text default '') returns uuid language sql as $$ insert into vault.secrets (secret, name, description) values (s, n, d) returning id $$;
  create publication supabase_realtime;
  create function public.rls_auto_enable() returns event_trigger language plpgsql as $$ begin end $$;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb, created_at timestamptz default now());
`);

// Fichiers de la base, dans l'ordre où ils ont été appliqués (sans Sugu Eden, qui n'est pas concerné).
const FILES = `gestimarket_mobile gestimarket_licences gestimarket_paiements gestimarket_types_commerce gestimarket_international
  gestimarket_abonnement_mobile gestimarket_statut_serveur gestimarket_durcissement_016 gestimarket_erreurs gestimarket_compte
  gestimarket_whatsapp gestimarket_internet_auto gestimarket_pays_0_29 gestimarket_0_33 console_eden_dev_1_0 gestimarket_0_34 console_eden_dev_1_1
  gestimarket_0_34_1 console_eden_dev_1_1_1 gestimarket_0_34_2 console_eden_dev_1_1_2 gestimarket_0_35 console_eden_dev_1_2
  whatsapp_sugu_eden console_eden_dev_1_4 gestimarket_demandes_essai gestimarket_essai_whatsapp gestimarket_whatsapp_modeles gestimarket_whatsapp_modeles`.split(/\s+/);
for (const f of FILES) {
  const sql = readFileSync(new URL(`../supabase/${f}.sql`, import.meta.url), "utf8")
    .replace(/create extension if not exists (pg_net|pg_cron|"?pgcrypto"?)[^;]*;/gi, "");
  await db.exec(sql).catch((e) => {
    console.error(`${f}.sql : ${e.message}${e.where ? `\n${e.where}` : ""}`);
    process.exit(1);
  });
}

// ── Outils ──
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const one = async (sql, p = []) => Object.values((await q(sql, p))[0] ?? {})[0];
const claim = async (phone = null) => one("select public.gm_wa_notices_claim($1)", [phone]);
const sent = (id, wamid) => q("select public.gm_wa_notice_sent($1, $2)", [id, wamid]);
const failed = (id, code, retry, error = "erreur") => q("select public.gm_wa_notice_failed($1, $2, $3, $4)", [id, code, error, retry]);
const status = (wamid, s, code = null) => q("select public.gm_card_sale_wa_status($1, $2, $3, 'refus de Meta')", [wamid, s, code]);
const inbound = (phone) => q("select public.gm_whatsapp_inbound($1, now(), '')", [phone]);
const notice = async (id) => (await q("select * from public.gm_wa_notices where id = $1", [id]))[0];
const spent = async () => Number(await one("select public.gm_wa_auto_spent()"));
const calls = async () => Number(await one("select count(*) from net.calls"));
const reset = () => db.exec(`delete from public.gm_wa_notices; delete from public.gm_card_sales; delete from public.gm_demandes_essai; delete from public.gm_stores;
  delete from public.gm_whatsapp_contacts; delete from public.gm_wa_stop; delete from public.gm_alertes; delete from net.calls;
  update public.gm_wa_modeles set active = true, active_since = now() - interval '1 hour', category = 'utility', stop_reason = '';
  update public.gm_config set value = '5' where key = 'wa_auto_budget_usd';`);
let n = 0;
const essai = (o = {}) => one(`insert into public.gm_demandes_essai (numero, langue, nom, whatsapp, boutique, pays, ville, accords, source, created_at)
  values ($1, $2, 'Awa', $3, 'Gagnez http://mal.example', $4, 'Bamako', '{}', $5, now() - $6::interval) returning id`,
  [`ESS-2026-${String(++n).padStart(4, "0")}`, o.lang ?? "fr", o.phone ?? "70000001", o.pays ?? "Mali", o.source ?? "site", o.age ?? "0 min"]);
const vente = (o = {}) => one(`insert into public.gm_card_sales (phone, client_name, plan_code, months, method, status) values ($1, 'Moussa', 'pro', $2, 'especes', $3) returning id`,
  [o.phone ?? "22370000002", o.months ?? 3, o.status ?? "waiting"]);
const owner = await one("insert into auth.users (email) values ('patron@example.test') returning id");
async function boutique(o = {}) {
  const id = await one(`insert into public.gm_stores (code, owner_id, name, owner_name, email, city, address, shop_type, phone, country, status) values ($1, $2, $3, 'Awa', 'patron@example.test', 'Bamako', '', (select code from public.gm_shop_types limit 1), $4, $5, 'active') returning id`,
    [`GM-9${String(++n).padStart(5, "0")}`, owner, o.name ?? "Alimentation Sotuba", o.phone ?? "+223 70 00 00 03", o.country ?? "ML"]);
  await abonne(id, o.source ?? "trial", o.plan ?? "pro", "-10 days", o.fin ?? "2 days", o.cree ?? "10 days");
  return id;
}
const abonne = (id, source, plan, debut, fin, cree = "2 days") => q(`insert into public.gm_subscriptions (store_id, plan_code, status, source, starts_at, ends_at, created_at)
  values ($1, $2, 'active', $3, date_trunc('minute', now()) + $4::interval, date_trunc('minute', now()) + $5::interval, now() - $6::interval)`, [id, plan, source, debut, fin, cree]);
const jour = (v) => db.exec(`create or replace function public.gm_wa_auto_day() returns boolean language sql stable as $$ select ${v} $$`);
let ok = 0;
async function test(name, f) {
  await reset();
  await jour(true);
  try {
    await f();
    ok++;
  } catch (e) {
    console.error(`ÉCHEC : ${name}\n  ${[e.message, e.where, ...(e.stack ?? "").split("\n").filter((l) => l.includes("test-wa-modeles"))].filter(Boolean).join("\n  ")}`);
    process.exitCode = 1;
  }
}

// ── Textes des modèles (règles de Meta) ──
const MODELES = await q("select * from public.gm_wa_modeles order by sort");
await test("textes des modèles", async () => {
  assert.equal(MODELES.length, 3);
  for (const m of MODELES) {
    assert.match(m.name, /^[a-z0-9_]{1,60}$/);
    assert.ok(m.button_fr.length <= 20, "bouton : 20 caractères au plus");
    for (const b of [m.body_fr, m.body_en].filter(Boolean)) {
      assert.ok(b.length <= 700, `${m.name} trop long`);
      assert.ok(!/^\s*\{\{|\}\}\W*$/.test(b), `${m.name} : une valeur au début ou à la fin est refusée`);
      const vars = [...b.matchAll(/\{\{(\d+)\}\}/g)].map((x) => Number(x[1]));
      assert.deepEqual(vars, vars.map((_, i) => i + 1), `${m.name} : valeurs dans l'ordre`);
      assert.ok(b.split(/\s+/).length >= vars.length * 6, `${m.name} : trop de valeurs pour ce texte`);
      assert.doesNotMatch(b, /renouvel|promo|offre|réduction|gratuit|achet|profitez|renew|upgrade|free|discount|buy/i, `${m.name} : mot de publicité`);
    }
  }
});

await test("éteint au départ : rien ne change", async () => {
  await db.exec("update public.gm_wa_modeles set active = false, active_since = null");
  await essai();
  await vente();
  await boutique();
  assert.deepEqual(await claim(), []);
  await q("select public.gm_wa_auto_tick()");
  assert.equal(await calls(), 0);
  assert.equal(Number(await one("select count(*) from public.gm_wa_notices")), 0);
});
assert.equal(MODELES.filter((m) => m.active).length, 0, "le fichier SQL n'allume rien");

await test("numéros", async () => {
  for (const [p, c, want] of [["70 00 00 01", "ML", "22370000001"], ["70000001", "Mali", "22370000001"], ["+223 70000001", "", "22370000001"],
    ["0022370000001", "Mali", "22370000001"], ["0700000001", "Côte d'Ivoire", "2250700000001"], ["0700000001", "CI", "2250700000001"], ["770000001", "Sénégal", "221770000001"],
    ["70000001", "Guinée", null], ["70000001", "", null], ["0700000001", "France", null], ["33612345678", "France", "33612345678"], ["", "ML", null], [null, null, null]]) {
    assert.equal(await one("select public.gm_wa_auto_phone($1, $2)", [p, c]), want, `${p} (${c})`);
  }
  for (const [p, want] of [["22370000001", true], ["2250700000001", true], ["221770000001", true], ["2290197000001", true], ["224620000001", false],
    ["33612345678", false], ["2237000000", false], ["243810000001", false], [null, false]]) assert.equal(await one("select public.gm_wa_auto_zone($1)", [p]), want, String(p));
});

await test("demande d'essai du site", async () => {
  await essai({ age: "2 hours" });                                   // avant l'allumage du message
  await essai({ phone: "70000011", source: "whatsapp" });            // le robot a déjà répondu
  assert.deepEqual(await claim(), []);
  await essai();
  const [m, ...rest] = await claim();
  assert.equal(rest.length, 0);
  assert.equal(m.phone, "22370000001");
  assert.equal(m.template, "gm_demande_essai_recue");
  assert.equal(m.params.length, 1);
  assert.match(m.params[0], /^ESS-2026-\d+$/);
  assert.deepEqual(templateMessage(m), { type: "template", template: { name: "gm_demande_essai_recue", language: { code: "fr" },
    components: [{ type: "body", parameters: [{ type: "text", text: m.params[0] }] }] } });
  assert.doesNotMatch((await notice(m.id)).body, /http|\{\{/, "aucun texte tapé par l'inconnu");
  await sent(m.id, "w1");
  await essai();
  assert.deepEqual(await claim(), [], "une réponse par numéro et par semaine");
  await essai({ phone: "70000012", lang: "en" });
  const [e] = await claim();
  assert.equal(e.lang, "en");
  assert.match((await notice(e.id)).body, /^Hello/);
});

await test("demande d'essai : le client a déjà écrit, ou vit ailleurs", async () => {
  await inbound("22370000001");
  await essai();
  const [m] = await claim();
  assert.equal(m.template, "");
  assert.match(m.body, /ESS-2026-/);
  assert.equal(await spent(), 0);
  await essai({ phone: "224620000001", pays: "Guinée" });
  assert.deepEqual(await claim(), [], "prix inconnu : pas de modèle");
  await inbound("224620000001");
  assert.equal((await claim())[0].template, "", "il écrit : réponse simple");
});

await test("carte de bon prête", async () => {
  const id = await vente();
  const [m, ...rest] = await claim("22370000002");
  assert.equal(rest.length, 0);
  assert.equal(m.template, "gm_carte_prete");
  assert.deepEqual(m.params, ["PRO 3 mois"]);
  await sent(m.id, "w2");
  assert.deepEqual(await claim(), [], "une seule invitation par vente");
  assert.deepEqual(await one("select public.gm_card_sales_claim(null)"), [], "la carte attend la réponse du client");
  await inbound("22370000002");
  assert.deepEqual(await one("select public.gm_card_sales_claim('22370000002')"), [id], "il répond : la carte part");
});

await test("carte prête : inutile si le client écrit avant l'invitation", async () => {
  await q("update public.gm_config set value = '0' where key = 'wa_auto_budget_usd'");
  await vente();
  assert.deepEqual(await claim(), []);
  await inbound("22370000002");
  assert.deepEqual(await claim(), [], "jamais en texte simple");
  await q("update public.gm_card_sales set status = 'sent'");
  await claim();
  assert.equal(await one("select status from public.gm_wa_notices"), "cancelled");
});

await test("fin de l'essai ou de l'abonnement", async () => {
  await boutique({ name: "Boutique *A* http://mal.example/{{4}}\n\nCliquez" });
  await boutique({ phone: "70000004", source: "payment", plan: "starter" });
  await boutique({ phone: "70000005", fin: "5 days" });               // trop tôt
  await boutique({ phone: "70000006", cree: "1 hour" });              // jours offerts aujourd'hui
  const paye = await boutique({ phone: "70000007" });                 // a déclaré un paiement
  const sub = await one("insert into public.gm_subscriptions (store_id, plan_code, months, status) values ($1, 'pro', 1, 'pending') returning id", [paye]);
  await q("insert into public.gm_payments (store_id, subscription_id, amount, method, status) values ($1, $2, 1, 'orange_money', 'declared')", [paye, sub]);
  const suite = await boutique({ phone: "70000008" });                // autre formule à la suite
  await abonne(suite, "voucher", "business", "2 days", "32 days");
  const r = await claim();
  assert.deepEqual(r.map((x) => x.phone).sort(), ["22370000003", "22370000004"]);
  const [a, b] = ["22370000003", "22370000004"].map((p) => r.find((x) => x.phone === p));
  assert.equal(a.params[0], "l'essai PRO");
  assert.equal(b.params[0], "l'abonnement STARTER");
  assert.doesNotMatch(a.params[1], /[/:*{}\n]|\.\w/);
  assert.match(a.params[2], /^GM-9/);
  assert.match(a.params[3], /^\d\d\/\d\d\/20\d\d$/);
  for (const m of r) await sent(m.id, `f${m.phone}`);
  assert.deepEqual(await claim(), [], "un rappel par date de fin");
});

await test("fin d'abonnement : prolongé avant l'envoi, STOP, nuit", async () => {
  await q("update public.gm_config set value = '0' where key = 'wa_auto_budget_usd'");
  const id = await boutique();
  await claim();
  assert.equal(await one("select status from public.gm_wa_notices"), "waiting");
  await abonne(id, "payment", "pro", "2 days", "32 days");
  await q("update public.gm_config set value = '5' where key = 'wa_auto_budget_usd'");
  assert.deepEqual(await claim(), []);
  assert.equal(await one("select status from public.gm_wa_notices"), "cancelled");
  await q("select public.gm_wa_auto_stop('22370000009', true)");
  await boutique({ phone: "70000009" });
  assert.deepEqual(await claim(), [], "STOP");
  await jour(false);
  await q("select public.gm_wa_auto_stop('22370000009', false)");
  assert.deepEqual(await claim(), [], "pas la nuit");
  await jour(true);
  assert.equal((await claim()).length, 1, "RAPPELS");
});

await test("plafond du mois", async () => {
  await q("update public.gm_config set value = '0.01' where key = 'wa_auto_budget_usd'");
  for (let i = 1; i <= 4; i++) await essai({ phone: `7000010${i}` });
  const r = await claim();
  assert.equal(r.length, 2, "2 × 0,004 $ ; le troisième dépasserait 0,01 $");
  assert.equal(await spent(), 0.008);
  await claim();
  assert.equal(Number(await one("select count(*) from public.gm_alertes where rule = 'whatsapp_plafond'")), 1, "une seule alerte");
  await q("select public.gm_wa_auto_tick()");
  assert.equal(await calls(), 0, "plafond atteint : la fonction n'est pas réveillée");
  await sent(r[0].id, "p1");
  await status("p1", "failed", 131026);
  assert.equal((await notice(r[0].id)).status, "failed");
  assert.equal(await spent(), 0.004, "non remis : non facturé");
  assert.equal((await claim()).length, 1);
  await q("update public.gm_config set value = '5' where key = 'wa_auto_budget_usd'");
  await q("select public.gm_wa_auto_tick()");
  assert.equal(await calls(), 1);
  assert.equal((await claim()).length, 1, "plafond relevé : le dernier part");
  await q("update public.gm_wa_notices set sending_at = sending_at - interval '40 days'");
  assert.equal(await spent(), 0, "le compte repart à zéro chaque mois");
});

await test("limites par jour", async () => {
  for (let i = 0; i < 35; i++) await essai({ phone: `702${String(i).padStart(5, "0")}` });
  assert.equal((await claim()).length + (await claim()).length + (await claim()).length, 30, "30 demandes d'essai par jour");
  await db.exec("insert into public.gm_card_sales (phone, plan_code, months, method) select '2237' || lpad(i::text, 7, '0'), 'pro', 1, 'especes' from generate_series(1, 90) i");
  let k = 0;
  for (let i = 0; i < 7; i++) k += (await claim()).length;
  assert.equal(k, 70, "100 modèles par jour en tout");
});

await test("modèle pas encore approuvé, ou paiement refusé par Meta", async () => {
  await essai();
  await vente();
  const r = await claim();
  const e = r.find((x) => x.template === "gm_demande_essai_recue"), c = r.find((x) => x.template === "gm_carte_prete");
  await failed(e.id, 132001, false);
  assert.deepEqual((await q("select active, stop_reason <> '' as why from public.gm_wa_modeles where kind = 'essai_recu'"))[0], { active: false, why: true });
  assert.equal((await notice(e.id)).status, "waiting");
  assert.equal(Number((await notice(e.id)).cost_usd), 0);
  assert.equal(Number(await one("select count(*) from public.gm_wa_modeles where active")), 2, "les autres continuent");
  assert.deepEqual(await claim(), []);
  await failed(c.id, 131042, false);
  assert.equal(Number(await one("select count(*) from public.gm_wa_modeles where active")), 0, "paiement refusé : tout s'arrête");
  assert.equal(Number(await one("select count(*) from public.gm_alertes where rule = 'whatsapp_modele'")), 3);
});

await test("Meta ne répond pas : 3 essais, tous comptés", async () => {
  await essai();
  for (let i = 1; i <= 3; i++) {
    const [m] = await claim();
    await failed(m.id, 0, true);
    assert.equal(await spent(), 0.004 * i);
  }
  assert.deepEqual(await claim(), []);
  assert.equal(await one("select status from public.gm_wa_notices"), "failed");
});

await test("compté en « marketing » par Meta", async () => {
  await essai();
  await essai({ phone: "70000021" });
  const r = await claim();
  await sent(r[0].id, "k1");
  await sent(r[1].id, "k2");
  await status("k1", "delivered");
  await q("select public.gm_wa_notice_price('k1', 'utility', 'regular')");
  assert.equal(await one("select active from public.gm_wa_modeles where kind = 'essai_recu'"), true);
  await q("select public.gm_wa_notice_price('k2', 'marketing', 'regular')");
  await q("select public.gm_wa_notice_price('k2', 'marketing', 'regular')");
  assert.equal(await spent(), 0.0265);
  const m = (await q("select active, category, stop_reason from public.gm_wa_modeles where kind = 'essai_recu'"))[0];
  assert.deepEqual([m.active, m.category], [false, "marketing"]);
  assert.match(m.stop_reason, /0,0225/);
  assert.equal(Number(await one("select count(*) from public.gm_alertes where rule = 'whatsapp_modele'")), 1);
  await q("select public.gm_wa_notice_price('inconnu', 'marketing', 'regular')");
  await q("select public.gm_wa_notice_price('k1', 'service', 'regular')");
});

await test("anciens messages : comme avant", async () => {
  const add = () => one("insert into public.gm_wa_notices (kind, phone, body) values ('annulation', '22370000031', 'Carte annulée') returning id");
  const id = await add();
  assert.deepEqual(await claim(), []);
  await inbound("22370000031");
  assert.deepEqual(await claim(), [{ id, phone: "22370000031", body: "Carte annulée", template: "" }]);
  await sent(id, "a1");
  await status("a1", "failed", 131047);
  assert.equal((await notice(id)).status, "waiting");
  assert.equal((await claim()).length, 1);
  await sent(id, "a2");
  await status("a2", "delivered");
  await status("a2", "read");
  assert.equal((await notice(id)).status, "read");
  // Un défaut des messages automatiques ne bloque pas les autres.
  const def = await one("select pg_get_functiondef('public.gm_wa_auto_prepare(text)'::regprocedure)");
  await db.exec("create or replace function public.gm_wa_auto_prepare(p_phone text default null) returns void language plpgsql as $$ begin raise exception 'panne'; end $$");
  await add();
  assert.equal((await claim()).length, 1);
  await db.exec(def);
});

await test("Console : rôles, plafond, journal", async () => {
  const jwt = { aal: "aal2", email: "direction@example.test" }, dev = "d".repeat(40);
  const as = async (role) => {
    const uid = await one("insert into auth.users (email) values ($1) returning id", [`${role}@example.test`]);
    await q("insert into public.gm_admins (user_id, email, role) values ($1, $2, $3)", [uid, `${role}@example.test`, role]);
    await q("insert into public.gm_admin_devices (user_id, token_hash, status) values ($1, public.gm_admin_token_hash($2), 'approved')", [uid, dev + role]);
    await q("select set_config('test.uid', $1, false), set_config('test.jwt', $2, false)", [uid, JSON.stringify(jwt)]);
    return dev + role;
  };
  const set = (d, what, v) => q("select public.gm_console_wa_auto_set($1, $2, $3, 'essai du réglage')", [d, what, v]);
  await db.exec("update public.gm_wa_modeles set active = false, active_since = null");
  let d = await as("assistance");
  await assert.rejects(set(d, "budget", "10"), /rôle/);
  assert.equal((await one("select public.gm_console_wa_auto($1)", [d])).models.length, 3);
  d = await as("direction");
  for (const bad of ["51", "-1", "abc", ""]) await assert.rejects(set(d, "budget", bad), /Plafond/);
  await set(d, "budget", "7,5");
  await set(d, "gm_carte_prete", "true");
  await assert.rejects(set(d, "inconnu", "true"), /inconnu/);
  await vente();
  assert.equal((await claim()).length, 1);
  await essai();
  assert.deepEqual(await claim(), [], "seul le message allumé part");
  const v = await one("select public.gm_console_wa_auto($1)", [d]);
  assert.equal(Number(v.budget), 7.5);
  assert.equal(Number(v.spent), 0.004);
  assert.deepEqual(v.models.map((m) => m.active), [false, true, false]);
  assert.equal(Number(await one("select count(*) from public.gm_admin_journal where action = 'Réglage modifié'")), 2);
});

await test("droits : rien d'ouvert au public", async () => {
  for (const role of ["anon", "authenticated"]) {
    const open = await q(`select p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public'
      and (p.proname like 'gm_wa_%' or p.proname = 'gm_card_sale_wa_status') and has_function_privilege($1, p.oid, 'execute')`, [role]);
    assert.deepEqual(open, [], role);
    for (const t of ["gm_wa_modeles", "gm_wa_stop", "gm_wa_notices"]) assert.equal(await one("select has_table_privilege($1, $2, 'select')", [role, `public.${t}`]), false, t);
  }
  assert.equal(await one("select has_function_privilege('anon', 'public.gm_console_wa_auto(text)', 'execute')"), false);
  assert.equal(await one("select has_function_privilege('service_role', 'public.gm_wa_notices_claim(text)', 'execute')"), true);
});

if (!process.exitCode) console.log(`${ok} essais réussis (${FILES.length} fichiers SQL appliqués dans une base vide)`);
await db.close();
