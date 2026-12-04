// GestiMarket — liens de téléchargement envoyés par e-mail (Console Eden Dev 1.4).
//
// POST { "action": "email", "id": "<lien>", "device": "<jeton de l'appareil>" }
//   avec la session de l'administrateur (Authorization: Bearer <jwt>). La base vérifie tout
//   (gm_console_link_email : compte administrateur, vérification à 2 étapes, appareil autorisé, rôle) et
//   donne le message ; il part de no-reply@gestimarket.shop par Resend, les réponses vont à Eden Dev.
// POST { "action": "status" } : l'envoi d'e-mails est-il réglé ? (jamais la valeur de la clé)
//
// Secret : RESEND_API_KEY (clé « Envoi console » de Resend, envoi seulement, domaine gestimarket.shop),
// mis par Eden Dev dans Supabase → Edge Functions → Secrets. Sans lui : { error: "NO_EMAIL_KEY" } et la
// console ouvre la messagerie de l'appareil avec le message prêt.
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const env = (k: string) => (Deno.env.get(k) ?? "").trim();
const FROM = "Eden Dev · GestiMarket <no-reply@gestimarket.shop>";
const REPLY_TO = "edendev.gestimarket@gmail.com";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

class Refused extends Error {}

/** Fonction de la base : au nom de l'administrateur connecté, ou avec la clé de service (résultat de l'envoi). */
async function rpc<T>(name: string, args: Record<string, unknown>, jwt?: string): Promise<T> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: jwt ? ANON_KEY : SERVICE_KEY, Authorization: `Bearer ${jwt ?? SERVICE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    if (data?.message && r.status < 500) throw new Refused(String(data.message));
    throw new Error(`${name} ${r.status} ${JSON.stringify(data).slice(0, 200)}`);
  }
  return data as T;
}

type Link = { id: string; email: string; name: string; url: string; kinds: string[]; expires_at: string; message: string; store_code: string | null };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const day = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });

function html(l: Link) {
  const items = [
    l.kinds.includes("windows") ? "<li><strong>Windows</strong> : le logiciel pour le PC de la boutique.</li>" : "",
    l.kinds.includes("android") ? "<li><strong>Android</strong> : l'application pour les téléphones et tablettes.</li>" : "",
  ].join("");
  return `<!DOCTYPE html><html lang="fr"><body style="margin:0;background:#f4f6f8;font-family:Segoe UI,Arial,sans-serif;color:#1d2a33">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:14px;overflow:hidden">
<tr><td style="background:#0b1a24;padding:18px 24px;color:#fff;font-size:20px;font-weight:700">GestiMarket <span style="font-weight:400;opacity:.8;font-size:14px">· Eden Dev</span></td></tr>
<tr><td style="padding:24px">
<p style="margin:0 0 12px">Bonjour ${esc(l.name)},</p>
<p style="margin:0 0 12px">Voici votre lien pour installer GestiMarket, préparé par Eden Dev${l.store_code ? ` pour la boutique <strong>${esc(l.store_code)}</strong>` : ""} :</p>
<ul style="margin:0 0 18px;padding-left:20px;line-height:1.6">${items}</ul>
<p style="margin:0 0 18px;text-align:center"><a href="${esc(l.url)}" style="display:inline-block;background:#0f9d76;color:#fff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:10px">Télécharger GestiMarket</a></p>
<p style="margin:0 0 6px;font-size:13px;color:#5b6b75">Lien valable jusqu'au ${day(l.expires_at)} : <a href="${esc(l.url)}" style="color:#0f9d76">${esc(l.url)}</a></p>
<p style="margin:12px 0 0;font-size:13px;color:#5b6b75">Une question ? Répondez simplement à cet e-mail, ou écrivez-nous sur WhatsApp au +223 97 12 62 02.</p>
</td></tr></table></td></tr></table></body></html>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "Méthode POST attendue." }, 405);
  let body: { action?: unknown; id?: unknown; device?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "Requête illisible." }, 400);
  }
  const key = env("RESEND_API_KEY");
  if (body.action === "status") return json({ ok: true, configured: !!key });
  if (body.action !== "email") return json({ ok: false, error: "Action inconnue." }, 400);
  if (!key) return json({ ok: false, error: "NO_EMAIL_KEY" }, 503);
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return json({ ok: false, error: "Connectez-vous à la console." }, 401);

  let link: Link;
  try {
    link = await rpc<Link>("gm_console_link_email", { p_device: String(body.device ?? ""), p_id: String(body.id ?? "") }, jwt);
  } catch (e) {
    if (e instanceof Refused) return json({ ok: false, error: e.message }, 403);
    console.error(e);
    return json({ ok: false, error: "Envoi momentanément indisponible." }, 500);
  }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: FROM,
      to: [link.email],
      reply_to: REPLY_TO,
      subject: "Votre lien pour installer GestiMarket",
      html: html(link),
      text: link.message,
    }),
  }).catch(() => null);
  const data = r ? await r.json().catch(() => ({})) : {};
  const ok = !!r?.ok && !!data?.id;
  const error = ok ? "" : String(data?.message ?? (r ? `Resend ${r.status}` : "Resend injoignable")).slice(0, 250);
  await rpc("gm_link_email_result", { p_id: link.id, p_ok: ok, p_error: error }).catch((e) => console.error(e));
  if (!ok) console.error("E-mail non envoyé", r?.status, error);
  return ok ? json({ ok: true, id: data.id }) : json({ ok: false, error: `E-mail refusé : ${error}` }, 502);
});
