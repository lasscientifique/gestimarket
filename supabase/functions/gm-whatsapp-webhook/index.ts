// GestiMarket — notifications WhatsApp de Meta (webhook de l'app Meta « GestiMarket »).
//
// Sans entreprise vérifiée, le code part en message simple, permis seulement si la personne a écrit au numéro
// de GestiMarket dans les 24 heures. Meta accepte pourtant l'envoi hors de cette fenêtre, puis abandonne le
// message (erreur 131047 reçue ici, plus tard). Cette fonction :
//   - note l'heure du dernier message reçu de chaque numéro (gm_whatsapp_inbound) : gm-whatsapp n'envoie un
//     code que dans la fenêtre, sinon GestiMarket demande tout de suite d'écrire d'abord ;
//   - note les messages non remis et leur code d'erreur (gm_whatsapp_failed, et journal de la fonction) ;
//   - cartes de bon vendues par WhatsApp (Console Eden Dev) : accusés « remis », « lu », « non remis »
//     (gm_card_sale_wa_status), et envoi des cartes en attente dès que le client écrit (fonction gm-cartes) ;
//   - demande d'essai gratuit par WhatsApp : le mot ESSAI (ou TRIAL) lance le robot de questions (essai_bot.ts) ;
//     la conversation en cours est gardée dans gm_essai_wa (gm_essai_wa_begin / gm_essai_wa_save), la demande finie
//     va dans gm_demandes_essai. Quand Eden Dev répond depuis l'application WhatsApp Business (champ
//     « smb_message_echoes », à abonner dans l'app Meta), le robot se tait 24 heures pour ce numéro.
//   - messages automatiques d'Eden Dev (gestimarket_whatsapp_modeles.sql) : catégorie facturée par Meta
//     (gm_wa_notice_price) ; le bouton « Recevoir ma commande » fait partir la carte (fonction gm-cartes).
// Aucun texte de message n'est gardé : seulement le numéro, l'heure et, si le message le dit, l'application d'où
// vient la personne (« Sugu Eden » ou « GestiMarket ») pour que gm-whatsapp écrive le code au nom de la bonne application.
// Seule exception : les réponses au robot de demande d'essai, pendant la conversation que le client a lui-même lancée
// (mot ESSAI, ou bouton « Commencer » du questionnaire envoyé par Eden Dev) ou qu'Eden Dev lance pour lui depuis la
// Console (POST ?gm=essai, réservé à gm-cartes : clé service_role).
//
// Réglages :
//   - App Meta → WhatsApp → Configuration → Webhook : URL de rappel …/functions/v1/gm-whatsapp-webhook,
//     jeton de vérification = secret WHATSAPP_VERIFY_TOKEN ; puis abonner les champs « messages » et
//     « smb_message_echoes ».
//   - Secrets de la fonction (Edge Functions → Secrets), jamais dans le code ni dans une conversation :
//       WHATSAPP_VERIFY_TOKEN  texte choisi par Eden Dev, tapé aussi chez Meta (vérification de l'adresse)
//       WHATSAPP_APP_SECRET    clé secrète de l'app Meta (Paramètres de l'app → Général) : signature des envois
//       WHATSAPP_PHONE_ID      (déjà là pour gm-whatsapp) : seules les notifications de ce numéro comptent
//       WHATSAPP_TOKEN         (déjà là pour gm-whatsapp) : envoi des questions du robot de demande d'essai
// Secrets lus à chaque appel : un secret ajouté ou changé compte tout de suite.
import { finished, handle, type Incoming, inviteAnswer, type Out, refused, type Session, startMessage, trigger } from "./essai_bot.ts";

const env = (k: string) => (Deno.env.get(k) ?? "").trim();
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const enc = new TextEncoder();

function text(body: string, status = 200) {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

/** Comparaison en temps constant (signature, jeton). */
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** En-tête X-Hub-Signature-256 = « sha256= » + HMAC-SHA256 du corps brut avec la clé secrète de l'app. */
async function signed(body: string, header: string | null, secret: string) {
  if (!header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return same(hex, header.slice(7).toLowerCase());
}

async function rpc<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${name} ${r.status} ${t.slice(0, 200)}`);
  return (t ? JSON.parse(t) : null) as T;
}

const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const when = (v: unknown) => {
  const s = Number(v);
  return new Date(Number.isFinite(s) && s > 0 ? s * 1000 : Date.now()).toISOString();
};

type Status = { id?: string; status?: string; pricing?: { category?: string; type?: string }; recipient_id?: string; errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] };
type Message = {
  id?: string;
  from?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  button?: { payload?: string; text?: string };
  interactive?: { type?: string; button_reply?: { id?: string; title?: string }; list_reply?: { id?: string; title?: string } };
};
type Value = {
  metadata?: { phone_number_id?: string };
  messages?: Message[];
  statuses?: Status[];
  message_echoes?: { to?: string }[];
};
type MetaEvent = { object?: string; entry?: { changes?: { field?: string; value?: Value }[] }[] };

/** Application nommée dans le message (texte prérempli des boutons « Écrire à … sur WhatsApp ») ; le texte lui-même
 *  n'est jamais gardé. */
function appOf(body: string | undefined): string {
  const t = (body ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/sugu\s*eden/.test(t)) return "sugu";
  if (/gesti\s*market/.test(t)) return "gestimarket";
  return "";
}

// ───────────────────────────── Robot de demande d'essai ─────────────────────────────

class MetaError extends Error {
  code: number;
  detail: string;
  retry: boolean;
  constructor(code: number, detail: string, retry: boolean) {
    super(`Meta ${code} ${detail}`);
    this.code = code;
    this.detail = detail;
    this.retry = retry;
  }
}

/** Un message du robot (texte, boutons ou liste) au client. Rend l'identifiant du message. */
async function sendOut(to: string, o: Out): Promise<string> {
  const message = o.kind === "text"
    ? { type: "text", text: { preview_url: false, body: o.body } }
    : o.kind === "buttons"
    ? { type: "interactive", interactive: { type: "button", body: { text: o.body },
        action: { buttons: o.buttons.map((b) => ({ type: "reply", reply: b })) } } }
    : { type: "interactive", interactive: { type: "list", body: { text: o.body },
        action: { button: o.button, sections: [{ title: o.button, rows: o.rows }] } } };
  const r = await fetch(`https://graph.facebook.com/v21.0/${env("WHATSAPP_PHONE_ID")}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env("WHATSAPP_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, ...message }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = data?.error ?? {};
    throw new MetaError(Number(e.code ?? 0), String(e.error_data?.details ?? e.message ?? `HTTP ${r.status}`).slice(0, 250), r.status === 429 || r.status >= 500);
  }
  return String(data?.messages?.[0]?.id ?? "");
}

/** L'un après l'autre : l'ordre des messages compte. Rend l'identifiant du dernier (la question posée). */
async function sendAll(to: string, outs: Out[]): Promise<string> {
  let id = "";
  for (const o of outs) id = await sendOut(to, o);
  return id;
}

type Begin = { state?: Session | null; v?: number; paused?: boolean; skip?: string };

/**
 * Questionnaire envoyé depuis la Console à un commerçant qui a écrit dans les 24 heures : question 1 tout de suite.
 * Conversation déjà commencée : rien n'est envoyé ni perdu. Meta refuse : la conversation créée est retirée.
 */
async function startFor(phone: string): Promise<{ ok: true; id: string } | { ok: false; code: number; error: string; retry: boolean }> {
  const res = handle(null, startMessage(""), phone);
  const saved = await rpc<{ stale?: boolean }>("gm_essai_wa_save", { p_phone: phone, p_v: 0, p_state: res.session, p_msg_id: null });
  if (saved.stale) return { ok: false, code: 0, error: "Le commerçant a déjà commencé le questionnaire.", retry: false };
  try {
    return { ok: true, id: await sendAll(phone, res.send) };
  } catch (e) {
    await rpc("gm_essai_wa_save", { p_phone: phone, p_v: 1, p_state: null, p_msg_id: null }).catch(() => undefined);
    return e instanceof MetaError
      ? { ok: false, code: e.code, error: e.detail, retry: e.retry }
      : { ok: false, code: 0, error: "Meta injoignable", retry: true };
  }
}

/** Le robot répond à un message du client (s'il a une conversation en cours, ou si le message est ESSAI/TRIAL). */
async function essai(phone: string, m: Message) {
  if (!m.id) return;
  // Bouton d'un modèle : « Commencer » ou « Non merci » (questionnaire). « Recevoir ma commande » : la carte part plus
  // bas, le robot se tait.
  const answer = m.type === "button" ? inviteAnswer(m.button ?? {}) : null;
  if (m.type === "button" && !answer) return;
  if (answer?.answer === "refus") {
    if (await rpc<boolean>("gm_essai_wa_reponse", { p_phone: phone, p_reponse: "refus" })) await sendOut(phone, refused());
    return;
  }
  if (answer) {
    // Le suivi de la Console ne doit jamais empêcher le questionnaire de commencer.
    await rpc("gm_essai_wa_reponse", { p_phone: phone, p_reponse: "commence" }).catch((e) => console.error("Robot essai : suivi", String(e).slice(0, 200)));
  }
  let msg: Incoming = answer ? startMessage(m.id) : {
    id: m.id,
    type: m.type ?? "",
    text: m.text?.body,
    replyId: m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id,
    replyTitle: m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title,
  };
  let start = msg.type === "text" ? trigger(msg.text) : null;
  // Demande de code de connexion (« … GestiMarket », « … Sugu Eden ») : c'est gm-whatsapp qui répond, pas le robot.
  if (!start && appOf(msg.text)) return;
  const b = await rpc<Begin>("gm_essai_wa_begin", { p_phone: phone, p_msg_id: m.id });
  if (b.skip) return;
  if (!b.state && !start) {
    // « Commencer », « Non merci » ou « Stop » tapé au lieu du bouton : seulement si une invitation attend une réponse.
    const typed = msg.type === "text" ? inviteAnswer(undefined, msg.text) : null;
    if (!typed || !(await rpc<boolean>("gm_essai_wa_reponse", { p_phone: phone, p_reponse: typed.answer }))) return; // conversation ordinaire
    if (typed.answer === "refus") {
      await sendOut(phone, refused());
      return;
    }
    msg = startMessage(m.id);
    start = "fr";
  }
  if (b.paused && !start) return; // Eden Dev a repris la main
  const res = handle(b.state ?? null, msg, phone);
  if (!b.state && !res.session) return;
  const lang = res.session?.lang ?? b.state?.lang ?? "fr";
  if (res.finish) {
    let r: { numero?: string; error?: string; stale?: boolean };
    try {
      r = await rpc("gm_essai_wa_save", { p_phone: phone, p_v: b.v ?? 0, p_state: res.session, p_msg_id: m.id, p_demande: res.finish });
    } catch (e) {
      console.error("Robot essai : demande non enregistrée", String(e).slice(0, 300));
      r = { error: "panne" }; // la conversation reste au résumé : « J'accepte » peut être touché de nouveau
    }
    if (r.stale) return;
    await sendAll(phone, finished(lang, r));
    return;
  }
  const r = await rpc<{ stale?: boolean }>("gm_essai_wa_save", { p_phone: phone, p_v: b.v ?? 0, p_state: res.session, p_msg_id: m.id });
  if (r.stale) return;
  await sendAll(phone, res.send);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const VERIFY_TOKEN = env("WHATSAPP_VERIFY_TOKEN");
  const APP_SECRET = env("WHATSAPP_APP_SECRET");
  const PHONE_ID = env("WHATSAPP_PHONE_ID");

  // Administration (Eden Dev) : l'app reçoit les notifications d'un compte WhatsApp seulement si elle y est
  // abonnée (« subscribed_apps », faisable seulement par l'API). ?gm=apps&waba=<id du compte>&key=<jeton de
  // vérification> montre les apps abonnées ; &do=subscribe abonne l'app du jeton WHATSAPP_TOKEN. Le jeton
  // reste chez Supabase ; la réponse de Meta ne contient que des noms et identifiants d'apps.
  if (req.method === "GET" && url.searchParams.get("gm") === "apps") {
    const waba = digits(url.searchParams.get("waba"));
    if (!VERIFY_TOKEN || !same(url.searchParams.get("key") ?? "", VERIFY_TOKEN) || waba.length < 5) return text("Refusé.", 403);
    const subscribe = url.searchParams.get("do") === "subscribe";
    const r = await fetch(`https://graph.facebook.com/v21.0/${waba}/subscribed_apps`, {
      method: subscribe ? "POST" : "GET",
      headers: { Authorization: `Bearer ${env("WHATSAPP_TOKEN")}` },
    }).catch(() => null);
    if (!r) return text("Meta injoignable.", 502);
    return new Response(await r.text(), { status: r.status, headers: { "Content-Type": "application/json" } });
  }

  // Vérification de l'adresse par Meta (« Vérifier et enregistrer »).
  if (req.method === "GET") {
    const ok = VERIFY_TOKEN && url.searchParams.get("hub.mode") === "subscribe" &&
      same(url.searchParams.get("hub.verify_token") ?? "", VERIFY_TOKEN);
    return ok ? text(url.searchParams.get("hub.challenge") ?? "") : text("Jeton de vérification refusé.", 403);
  }
  if (req.method !== "POST") return text("Méthode non permise.", 405);

  // Lancer le questionnaire (gm-cartes, pour la Console) : seulement avec la clé service_role du projet, d'une fonction à l'autre.
  if (url.searchParams.get("gm") === "essai") {
    if (!SERVICE_KEY || !same(req.headers.get("authorization") ?? "", `Bearer ${SERVICE_KEY}`)) return text("Refusé.", 403);
    const phone = digits(((await req.json().catch(() => null)) as { phone?: unknown } | null)?.phone);
    if (phone.length < 8 || phone.length > 15) return text("Numéro attendu.", 400);
    return Response.json(await startFor(phone));
  }

  const body = await req.text();
  if (!APP_SECRET) {
    console.error("WHATSAPP_APP_SECRET manquant : notification ignorée");
    return text("Pas prêt.", 503);
  }
  if (!(await signed(body, req.headers.get("x-hub-signature-256"), APP_SECRET))) return text("Signature invalide.", 401);

  let event: MetaEvent;
  try {
    event = JSON.parse(body);
  } catch {
    return text("JSON invalide.", 400);
  }
  if (event.object !== "whatsapp_business_account") return text("ok");

  const tasks: Promise<unknown>[] = [];
  const writers = new Set<string>();
  const robot: [string, Message][] = []; // messages pour le robot de demande d'essai, dans l'ordre
  for (const entry of event.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if ((change.field !== "messages" && change.field !== "smb_message_echoes") || !change.value) continue;
      const v = change.value;
      // Autres numéros du compte (numéro de test de Meta…) : ignorés.
      if (PHONE_ID && v.metadata?.phone_number_id && v.metadata.phone_number_id !== PHONE_ID) continue;
      // Eden Dev a écrit depuis l'application WhatsApp Business : le robot se tait 24 heures pour ce client.
      for (const e of v.message_echoes ?? []) {
        const phone = digits(e.to);
        if (phone.length >= 8 && phone.length <= 15) {
          tasks.push(rpc("gm_essai_wa_echo", { p_phone: phone }).catch((e) => console.error("Robot essai : pause", String(e).slice(0, 200))));
        }
      }
      for (const m of v.messages ?? []) {
        const phone = digits(m.from);
        if (phone.length >= 8 && phone.length <= 15) {
          tasks.push(rpc("gm_whatsapp_inbound", { p_phone: phone, p_at: when(m.timestamp), p_app: appOf(m.text?.body) }));
          writers.add(phone);
          robot.push([phone, m]);
        }
      }
      for (const s of v.statuses ?? []) {
        const e: NonNullable<Status["errors"]>[number] = s.errors?.[0] ?? {};
        const why = String(e.error_data?.details ?? e.message ?? e.title ?? "").slice(0, 300);
        // Carte de bon envoyée par la console : remise, lue, ou non remise (sans effet pour les autres messages).
        if (s.id && (s.status === "delivered" || s.status === "read" || s.status === "failed")) {
          tasks.push(rpc("gm_card_sale_wa_status", { p_message_id: s.id, p_status: s.status, p_code: Number(e.code ?? 0) || null, p_error: why }));
        }
        // Catégorie facturée par Meta : seulement les modèles (les réponses simples sont « service »).
        const category = s.pricing?.category;
        if (s.id && (category === "utility" || category === "marketing")) {
          tasks.push(rpc("gm_wa_notice_price", { p_message_id: s.id, p_category: category, p_type: s.pricing?.type ?? "" }));
        }
        if (s.status !== "failed") continue;
        const phone = digits(s.recipient_id);
        // Journal de la fonction (Supabase → Edge Functions → gm-whatsapp-webhook → Logs), sans le texte envoyé.
        console.error("WhatsApp non remis", `${phone.slice(0, 3)}…${phone.slice(-2)}`, e.code ?? 0, why);
        if (phone.length >= 8 && phone.length <= 15) tasks.push(rpc("gm_whatsapp_failed", { p_phone: phone, p_code: Number(e.code ?? 0), p_error: why }));
      }
    }
  }
  const failed = (await Promise.allSettled(tasks)).filter((t) => t.status === "rejected");
  if (failed.length) {
    console.error("Notification WhatsApp non enregistrée", String((failed[0] as PromiseRejectedResult).reason).slice(0, 300));
    return text("Erreur d'enregistrement.", 500); // Meta renvoie la notification plus tard.
  }
  // Robot de demande d'essai : une erreur est notée mais ne fait pas renvoyer la notification (le client recevrait
  // deux fois les mêmes questions) ; le client peut réécrire, le robot reprend où il en était.
  for (const [phone, m] of robot) {
    await essai(phone, m).catch((e) => console.error("Robot essai", `${phone.slice(0, 3)}…${phone.slice(-2)}`, String(e).slice(0, 300)));
  }
  // Le client vient d'écrire : ses cartes en attente partent maintenant (fenêtre de 24 heures ouverte).
  // Sugu Eden : les avis de commande en attente aussi (sugu_worker_kick réveille sugu-worker par pg_net s'il y a
  // quelque chose à envoyer, sinon ne fait rien ; sa tâche de chaque minute prend le relais en cas d'échec).
  await Promise.allSettled([
    ...[...writers].map((phone) =>
      fetch(`${SUPABASE_URL}/functions/v1/gm-cartes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "flush", phone }),
        signal: AbortSignal.timeout(8000),
      }).then((r) => r.body?.cancel())
    ),
    ...(writers.size ? [rpc("sugu_worker_kick", {})] : []),
  ]);
  return text("ok");
});
