// Tests des messages WhatsApp automatiques (supabase/gestimarket_whatsapp_modeles.sql) et du questionnaire d'essai envoyé
// par la Console (supabase/gestimarket_questionnaire_console.sql) dans une vraie base PostgreSQL
// locale et vide (PGlite), sans rien envoyer et sans toucher à la base en ligne.
//   npm i --no-save @electric-sql/pglite        (ou PGLITE=<dossier du paquet @electric-sql/pglite>)
//   node scripts/test-wa-modeles.mjs
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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
  whatsapp_sugu_eden console_eden_dev_1_4 gestimarket_demandes_essai gestimarket_essai_whatsapp gestimarket_whatsapp_modeles gestimarket_whatsapp_modeles
  gestimarket_questionnaire_console gestimarket_questionnaire_console`.split(/\s+/);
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
const reset = () => db.exec(`delete from public.gm_wa_notices; delete from public.gm_card_sales; delete from public.gm_demandes_essai;
  delete from public.gm_whatsapp_contacts; delete from public.gm_essai_wa; delete from public.gm_essai_refus; delete from public.gm_alertes; delete from net.calls;
  update public.gm_wa_modeles set active = true, active_since = now() - interval '1 hour', category = case kind when 'questionnaire' then 'marketing' else 'utility' end, stop_reason = '';
  update public.gm_config set value = '5' where key = 'wa_auto_budget_usd';`);
let n = 0;
const essai = (o = {}) => one(`insert into public.gm_demandes_essai (numero, langue, nom, whatsapp, boutique, pays, ville, accords, source, created_at)
  values ($1, $2, 'Awa', $3, 'Gagnez http://mal.example', $4, 'Bamako', '{}', $5, now() - $6::interval) returning id`,
  [`ESS-2026-${String(++n).padStart(4, "0")}`, o.lang ?? "fr", o.phone ?? "70000001", o.pays ?? "Mali", o.source ?? "site", o.age ?? "0 min"]);
const vente = (o = {}) => one(`insert into public.gm_card_sales (phone, client_name, plan_code, months, method, status) values ($1, 'Moussa', 'pro', $2, 'especes', $3) returning id`,
  [o.phone ?? "22370000002", o.months ?? 3, o.status ?? "waiting"]);
let ok = 0;
async function test(name, f) {
  await reset();
  try {
    await f();
    ok++;
  } catch (e) {
    console.error(`ÉCHEC : ${name}\n  ${[e.message, e.where, ...(e.stack ?? "").split("\n").filter((l) => l.includes("test-wa-modeles"))].filter(Boolean).join("\n  ")}`);
    process.exitCode = 1;
  }
}

// ── Textes des modèles : exactement ceux que Meta a approuvés le 2026-12-25 (un seul mot changé : les envois sont refusés) ──
const MODELES = await q("select * from public.gm_wa_modeles order by sort");
const META = {
  gm_demande_essai_recue: ["Bonjour, votre demande d'essai de GestiMarket est bien enregistrée sous le numéro {{1}}. Eden Dev vous contacte pour préparer l'installation avec vous. Une question ? Répondez à ce message. Si cette demande ne vient pas de vous, ne tenez pas compte de ce message.", ""],
  gm_carte_prete: ["Bonjour, votre commande du {{1}} est prête : carte GestiMarket {{2}}. Pour la recevoir ici, touchez le bouton ci-dessous ou répondez OK à ce message. Eden Dev ne vous demandera jamais le code de votre carte.", "Recevoir ma commande"],
  // Pas encore chez Meta (2026-12-27) : texte à garder tel quel une fois approuvé.
  gm_questionnaire_essai: ["Bonjour, ici Eden Dev. Vous avez accepté de recevoir le questionnaire d'essai de GestiMarket, le logiciel de caisse et de stock. Touchez « Commencer » pour répondre ici, une question à la fois.", "Commencer · Non merci"],
};
await test("textes des modèles", async () => {
  assert.deepEqual(Object.fromEntries(MODELES.map((m) => [m.name, [m.body_fr, m.button_fr]])), META);
  assert.deepEqual(MODELES.map((m) => m.body_en), ["", "", ""], "aucun texte anglais approuvé");
  for (const m of MODELES) {
    assert.match(m.name, /^[a-z0-9_]{1,60}$/);
    for (const b of m.button_fr.split(" · ")) assert.ok(b.length <= 20, "bouton : 20 caractères au plus");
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
  assert.equal(e.lang, "fr", "demande faite en anglais : modèle français, le seul approuvé");
  assert.match((await notice(e.id)).body, /^Bonjour/);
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
  const jour = new Date().toISOString().slice(0, 10).split("-").reverse().join("/");
  assert.deepEqual(m.params, [jour, "PRO 3 mois"]);
  assert.deepEqual(templateMessage(m).template.components[0].parameters.map((x) => x.text), [jour, "PRO 3 mois"]);
  assert.match((await notice(m.id)).body, new RegExp(`^Bonjour, votre commande du ${jour} est prête : carte GestiMarket PRO 3 mois\\. Pour`));
  assert.doesNotMatch(JSON.stringify(m), /GM-?[A-Z0-9]{4}-/, "jamais le code de la carte");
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
  assert.deepEqual(await claim(), [{ id, kind: "annulation", phone: "22370000031", body: "Carte annulée", template: "" }]);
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

// ── Questionnaire d'essai envoyé depuis la Console ──
let uid = 0;
const admin = async (role = "assistance") => {
  const mail = `${role}${++uid}@example.test`, token = "e".repeat(40) + uid;
  const id = await one("insert into auth.users (email) values ($1) returning id", [mail]);
  await q("insert into public.gm_admins (user_id, email, role) values ($1, $2, $3)", [id, mail, role]);
  await q("insert into public.gm_admin_devices (user_id, token_hash, status) values ($1, public.gm_admin_token_hash($2), 'approved')", [id, token]);
  await q("select set_config('test.uid', $1, false), set_config('test.jwt', $2, false)", [id, JSON.stringify({ aal: "aal2", email: mail })]);
  return token;
};
const inviter = (d, phone, accord = true, nom = "Awa") => one("select public.gm_console_essai_inviter($1, $2, $3, $4)", [d, phone, nom, accord]);
const envois = async (d) => one("select public.gm_console_essai_invitations($1)", [d]);
const P = "22370000009";

await test("questionnaire : refus clairs avant tout envoi", async () => {
  const d = await admin();
  await assert.rejects(inviter(d, "70 00 00 09", false), /accepté/);
  await assert.rejects(inviter(d, "70 00 00 09", null), /accepté/);
  for (const bad of ["", "7000", "0700000009", "abc"]) await assert.rejects(inviter(d, bad), /incomplet/, bad);
  await q("insert into public.gm_config (key, value) values ('whatsapp_number', '+22397126202') on conflict (key) do update set value = excluded.value");
  await assert.rejects(inviter(d, "97 12 62 02"), /numéro d'Eden Dev/);
  await assert.rejects(inviter(d, "+33 6 12 34 56 78"), /pays/);
  await db.exec("update public.gm_wa_modeles set active = false where kind = 'questionnaire'");
  await assert.rejects(inviter(d, P), /éteint/);
  await db.exec("update public.gm_wa_modeles set active = true where kind = 'questionnaire'; update public.gm_config set value = '0.02' where key = 'wa_auto_budget_usd'");
  await assert.rejects(inviter(d, P), /plafond/i);
  assert.equal(Number(await one("select count(*) from public.gm_wa_notices")), 0);
  const v = await admin("ventes").catch(() => null);
  if (v) await assert.rejects(inviter(v, P), /rôle/);
});

await test("questionnaire : modèle payant, une fois par semaine", async () => {
  const d = await admin();
  assert.deepEqual({ ...(await inviter(d, "70 00 00 09")), id: 0 }, { id: 0, phone: P, mode: "modele" });
  await assert.rejects(inviter(d, P), /en cours d'envoi/);
  const [m, ...rest] = await claim(P);
  assert.equal(rest.length, 0);
  assert.deepEqual({ ...m, id: 0 }, { id: 0, kind: "questionnaire", phone: P, body: "", template: "gm_questionnaire_essai", lang: "fr", params: [], buttons: ["essai:go", "essai:non"] });
  assert.deepEqual(templateMessage(m).template, { name: "gm_questionnaire_essai", language: { code: "fr" }, components: [
    { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "essai:go" }] },
    { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "essai:non" }] }] });
  assert.equal(await spent(), 0.0225, "compté au prix le plus cher");
  await sent(m.id, "w-q1");
  await assert.rejects(inviter(d, P), /attendez 7 jours/);
  // Meta le facture finalement en « utility » : prix corrigé, le message reste allumé.
  await status("w-q1", "delivered");
  await q("select public.gm_wa_notice_price('w-q1', 'utility', 'regular')");
  assert.equal(await spent(), 0.004);
  assert.deepEqual((await q("select active, category from public.gm_wa_modeles where kind = 'questionnaire'"))[0], { active: true, category: "utility" });
  await q("update public.gm_wa_notices set created_at = now() - interval '8 days', sending_at = now() - interval '8 days'");
  await inviter(d, P);
  assert.equal((await claim(P)).length, 1);
  const j = await q("select action, target, detail from public.gm_admin_journal where action like 'Questionnaire%'");
  assert.equal(j.length, 2);
  assert.equal(j[0].target, "+22370…09");
  assert.equal(j[0].detail.accord, true);
});

await test("questionnaire : non remis, la raison garde le code de Meta", async () => {
  const d = await admin();
  await inviter(d, P);
  const [m] = await claim(P);
  await sent(m.id, "w-q2");
  await status("w-q2", "failed", 131026);
  const v = await envois(d);
  assert.deepEqual([v.rows[0].status, v.rows[0].erreur, v.rows[0].nom, Number(v.prix), v.actif], ["failed", "refus de Meta (131026)", "Awa", 0.0225, true]);
  assert.equal(await spent(), 0);
  await inviter(d, P); // un envoi raté ne bloque pas le suivant
});

await test("questionnaire : 30 modèles par jour", async () => {
  const d = await admin();
  await db.exec(`insert into public.gm_wa_notices (kind, phone, body, template, via, status, sending_at, cost_usd)
    select 'questionnaire', '2236' || lpad(i::text, 7, '0'), 'x', 'gm_questionnaire_essai', 'modele', 'sent', now(), 0 from generate_series(1, 29) i`);
  await inviter(d, P);
  await inviter(d, "22370000010"); // préparé en même temps : la base n'en laisse partir que 30
  assert.equal((await claim()).length, 1);
  await assert.rejects(inviter(d, "22370000011"), /Limite du jour/);
});

await test("questionnaire : conversation en cours respectée", async () => {
  const d = await admin();
  const conv = (state) => q("insert into public.gm_essai_wa (phone, state, v) values ($1, $2, 3) on conflict (phone) do update set state = excluded.state", [P, state]);
  await conv({ lang: "fr", step: "boutique", pos: 2, total: 16, answers: { nom: "Awa" } });
  await assert.rejects(inviter(d, P), /déjà commencé le questionnaire \(question 2 sur 16\)/);
  await conv({ lang: "fr", step: "nom", pos: 1, total: 16, answers: {} });
  await inviter(d, P);
  assert.equal(Number(await one("select count(*) from public.gm_essai_wa")), 0);
  await conv({ lang: "fr", step: "nom", pos: 1, total: 16, answers: {} }); // il écrit ESSAI avant l'envoi
  assert.deepEqual(await claim(P), []);
  assert.equal(await one("select status from public.gm_wa_notices"), "cancelled");
});

await test("questionnaire : parcours complet avec les vraies fonctions et un faux Meta", async () => {
  const ENV = { SUPABASE_URL: "http://base.test", SUPABASE_SERVICE_ROLE_KEY: "service", WHATSAPP_TOKEN: "jeton", WHATSAPP_PHONE_ID: "111", WHATSAPP_APP_SECRET: "secret" };
  const fns = {}, meta = [], errors = [];
  let wamid = 0, refuse = null, last;
  globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { last = h; } };
  const realFetch = globalThis.fetch, realError = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {};
    if (url.startsWith("https://graph.facebook.com/")) {
      const err = refuse?.(body);
      if (err) return Response.json({ error: { code: err, message: "refus" } }, { status: 400 });
      meta.push(body);
      return Response.json({ messages: [{ id: `wamid.${++wamid}` }] });
    }
    const f = /\/functions\/v1\/([\w-]+)/.exec(url)?.[1];
    if (f) return fns[f](new Request(url, init));
    const name = /\/rpc\/(\w+)$/.exec(url)[1];
    if (name === "sugu_worker_kick") return Response.json(null);
    const keys = Object.keys(body);
    try {
      return Response.json(await one(`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`, keys.map((k) => body[k])) ?? null);
    } catch (e) {
      return new Response(`${name} : ${e.message}`, { status: 400 });
    }
  };
  try {
    await import("../supabase/functions/gm-cartes/index.ts");
    fns["gm-cartes"] = last;
    await import("../supabase/functions/gm-whatsapp-webhook/index.ts");
    fns["gm-whatsapp-webhook"] = last;
    const flush = async () => (await fns["gm-cartes"](new Request("http://f.test", { method: "POST", body: JSON.stringify({ action: "flush", phone: P }) }))).json();
    const notify = async (value) => {
      const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "111" }, ...value } }] }] });
      const sig = `sha256=${createHmac("sha256", "secret").update(raw).digest("hex")}`;
      assert.equal((await fns["gm-whatsapp-webhook"](new Request("http://f.test", { method: "POST", body: raw, headers: { "x-hub-signature-256": sig } }))).status, 200);
    };
    let k = 0;
    const says = (m, id = `in.${++k}`) => notify({ messages: [{ id, from: P, timestamp: String(Math.floor(Date.now() / 1000)), ...m }] });
    const tap = (payload, text, id) => says({ type: "button", button: { payload, text } }, id);
    const write = (body) => says({ type: "text", text: { body } });
    const texts = () => meta.splice(0).map((m) => m.text?.body ?? m.interactive?.body.text ?? m.template.name);
    const d = await admin();

    // 1. Il n'a pas écrit : modèle, puis « Commencer » lance la question 1 (une seule fois, même si Meta répète la notification).
    assert.equal((await inviter(d, P)).mode, "modele");
    assert.equal((await flush()).templates, 1);
    assert.deepEqual(texts(), ["gm_questionnaire_essai"]);
    await tap("essai:go", "Commencer", "in.go");
    await tap("essai:go", "Commencer", "in.go");
    let t = texts();
    assert.equal(t.length, 2);
    assert.match(t[0], /^Bonjour 👋/);
    assert.match(t[1], /^\(1\/16\)/);
    let v = (await envois(d)).rows[0];
    assert.deepEqual([v.reponse, v.pos, v.total, v.demande], ["commence", 1, 16, null]);
    await write("Awa Traoré");
    assert.match(texts()[0], /^\(2\/16\)/);
    assert.equal((await envois(d)).rows[0].pos, 2);
    await assert.rejects(inviter(d, P), /question 2 sur 16/);

    // 2. Jusqu'à « J'accepte » : la demande est liée au questionnaire envoyé.
    for (const x of ["Chez Awa", "Bamako, Badalabougou"]) await write(x);
    for (let i = 0; i < 20; i++) {
      const m = meta.at(-1);
      const id = m.interactive?.action.buttons?.[0].reply.id ?? m.interactive?.action.sections?.[0].rows[0].id;
      await (id ? says({ type: "interactive", interactive: { type: "button_reply", button_reply: { id, title: "x" } } }) : write("non"));
      if (id === "recap:ok") break;
    }
    assert.match(texts().at(-1), /✅ Demande \*ESS-\d{4}-\d+\* reçue/);
    v = (await envois(d)).rows[0];
    assert.match(v.demande, /^ESS-/);
    assert.equal(v.pos, null);

    // 3. Il a écrit dans les 24 heures : question 1 tout de suite, gratuite, sans passer par Meta « modèle ».
    const avant = await spent();
    assert.equal((await inviter(d, P)).mode, "direct");
    assert.equal((await flush()).templates, 0);
    t = texts();
    assert.equal(t.length, 2);
    assert.match(t[1], /^\(1\/16\)/);
    assert.equal(await spent(), avant);
    v = (await envois(d)).rows[0];
    assert.deepEqual([v.status, v.via, v.pos], ["sent", "texte", 1]);

    // 4. Meta refuse la question 1 : aucune conversation fantôme, l'envoi est marqué raté.
    await db.exec("delete from public.gm_essai_wa; delete from public.gm_wa_notices");
    await inviter(d, P);
    refuse = () => 131026;
    await flush();
    refuse = null;
    assert.equal(Number(await one("select count(*) from public.gm_essai_wa")), 0);
    v = (await envois(d)).rows[0];
    assert.deepEqual([v.status, v.erreur], ["failed", "refus (131026)"]);

    // 5. « Non merci » : une réponse, et plus jamais d'envoi à ce numéro.
    const invite = async () => {
      await db.exec("delete from public.gm_essai_wa; delete from public.gm_essai_refus; delete from public.gm_wa_notices; delete from public.gm_whatsapp_contacts");
      await inviter(d, P);
      await flush();
      texts();
    };
    await invite();
    await tap("essai:non", "Non merci", "in.no");
    await tap("essai:non", "Non merci", "in.no");
    assert.deepEqual(texts(), ["D'accord, merci de votre réponse. Nous ne vous enverrons plus ce questionnaire. Si vous changez d'avis, écrivez ESSAI."]);
    await assert.rejects(inviter(d, P), /Non merci/);
    await db.exec("delete from public.gm_wa_notices"); // messages effacés après 90 jours : le refus reste
    await assert.rejects(inviter(d, P), /Non merci/);
    await write("ESSAI"); // il change d'avis lui-même
    assert.match(texts().at(-1), /^\(1\/16\)/);

    // 6. Mots tapés au lieu des boutons ; sans invitation, ils ne font rien.
    await invite();
    await write("Stop");
    assert.match(texts()[0], /ne vous enverrons plus/);
    await invite();
    await write("commencer");
    assert.match(texts().at(-1), /^\(1\/16\)/);
    await db.exec("delete from public.gm_essai_wa; delete from public.gm_wa_notices");
    for (const x of ["Stop", "commencer", "non merci", "Bonjour"]) await write(x);
    assert.deepEqual(texts(), []);

    // 7. Lancer le robot est réservé aux fonctions d'Eden Dev.
    for (const auth of [undefined, "Bearer autre", "Bearer "]) {
      const r = await fns["gm-whatsapp-webhook"](new Request("http://f.test?gm=essai", { method: "POST", body: JSON.stringify({ phone: P }), headers: auth ? { Authorization: auth } : {} }));
      assert.equal(r.status, 403);
    }
    assert.deepEqual(texts(), []);
    assert.deepEqual(errors.filter((e) => !/131026/.test(e)), []);
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
  }
});

await test("droits : rien d'ouvert au public", async () => {
  for (const role of ["anon", "authenticated"]) {
    const open = await q(`select p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public'
      and (p.proname like 'gm_wa_%' or p.proname in ('gm_card_sale_wa_status', 'gm_essai_wa_reponse')) and has_function_privilege($1, p.oid, 'execute')`, [role]);
    assert.deepEqual(open, [], role);
    for (const t of ["gm_wa_modeles", "gm_wa_notices", "gm_essai_refus"]) assert.equal(await one("select has_table_privilege($1, $2, 'select')", [role, `public.${t}`]), false, t);
  }
  assert.equal(await one("select has_function_privilege('anon', 'public.gm_console_wa_auto(text)', 'execute')"), false);
  assert.equal(await one("select has_function_privilege('service_role', 'public.gm_wa_notices_claim(text)', 'execute')"), true);
});

if (!process.exitCode) console.log(`${ok} essais réussis (${FILES.length} fichiers SQL appliqués dans une base vide)`);
await db.close();
