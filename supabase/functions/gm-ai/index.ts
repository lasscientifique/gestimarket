// GestiMarket — « Assistant boutique » (0.44) : le seul endroit où l'IA (Claude, d'Anthropic) est appelée.
//
// Appelée par l'appareil serveur de la boutique avec son jeton d'appareil (0.27) :
//   POST JSON { pc_id, device_token, action, … }
//   - "status" : état, solde, tarif, recharges et moyens de paiement.
//   - "ask"    : { kind, role, conversation, images, request?, messages: [{ role, raw }] } — un appel à l'IA. « raw » est
//                le contenu du message en JSON, renvoyé tel que reçu (l'historique ne doit jamais changer).
//                « can » : ce que la boutique sait montrer en plus (["shelf"] : étagère en photo, 0.45 ; "parts" : dessinée pièce par pièce, 0.47).
//                Sans « request » : nouvelle demande, débitée avant l'appel et rendue si elle rate.
//                Réponse : state "tools" (la boutique exécute calls et rappelle avec request), "done" (réponse et
//                proposition), "free" (sans crédit ; mode : autre mode à proposer) ou "refused" (code, message).
//   - "redeem" : { code } — carte de recharge.
//   - "topup"  : { price, method, reference, payer_phone } — recharge payée, à valider par Eden Dev.
// Réponse : toujours HTTP 200, { status: "ok", … } ou { status: "error", message } (message en français).
//
// Secrets : ANTHROPIC_API_KEY (posée par Eden Dev dans Supabase, jamais dans le code ni dans l'application).
// Rien n'est gardé ici : ni question, ni photo, ni réponse. Le journal de la fonction ne contient que des codes d'erreur.
import Anthropic from "npm:@anthropic-ai/sdk@1.25.0";
import { createClient } from "npm:@supabase/supabase-js@2";
import { type Block, costMicro, modelFor, type Kind, KINDS, read, request, type Role } from "./assistant.ts";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const claude = new Anthropic({ apiKey: KEY, maxRetries: 1 });
/** Une fonction Supabase vit 150 secondes : l'appel est coupé avant, et les crédits rendus. */
const MAX_CALL_MS = 130_000;

const MAX_BODY = 9 * 1024 * 1024;
const MAX_MESSAGES = 60;
const MAX_IMAGES = 6;
const MAX_TEXT = 90_000;
const BLOCKS = {
  user: ["text", "image", "tool_result"],
  assistant: ["text", "tool_use", "thinking", "redacted_thinking", "fallback"],
};

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const fail = (message: string) => json({ status: "error", message });
class UserError extends Error {}

const BUSY = "L'assistant est très demandé en ce moment : réessayez dans une minute. Aucun crédit n'est compté.";
const PAUSED = "L'assistant est en pause chez Eden Dev : réessayez plus tard. Aucun crédit n'est compté.";
const FAILED = "L'assistant n'a pas pu répondre. Aucun crédit n'est compté : réessayez, avec une demande plus courte ou une photo plus nette.";

/** Fonction de la base ; ses refus (raise exception) sont des messages pour la boutique. */
async function db<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb.rpc(name, args);
  if (error) {
    if (error.code === "P0001") throw new UserError(error.message);
    console.error("base", name, error.code);
    throw new UserError("Eden Dev est momentanément indisponible : réessayez plus tard.");
  }
  return data as T;
}

/** Panne que seul Eden Dev peut réparer : clé refusée, modèle inconnu, solde ou plafond de dépense atteint. */
const ours = (e: unknown, status = 0) =>
  e instanceof Anthropic.EnforcedSpendLimitReachedError || [401, 402, 403, 404].includes(status) || (status === 400 && /usage limits|credit balance/i.test((e as Error).message));

/** Messages reçus : rôles, types de blocs, images et longueur contrôlés ; le contenu n'est jamais modifié. */
function messagesOf(v: unknown): Anthropic.Beta.BetaMessageParam[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_MESSAGES) throw new UserError("Conversation trop longue : commencez-en une nouvelle.");
  let images = 0;
  let chars = 0;
  const out = v.map((m) => {
    const role = (m as { role?: unknown })?.role;
    if (role !== "user" && role !== "assistant") throw new UserError("Demande illisible.");
    let content: Block[];
    try {
      content = JSON.parse(String((m as { raw?: unknown }).raw ?? ""));
    } catch {
      throw new UserError("Demande illisible.");
    }
    if (!Array.isArray(content) || content.length === 0) throw new UserError("Demande illisible.");
    for (const b of content) {
      if (!BLOCKS[role].includes(b?.type)) throw new UserError("Demande illisible.");
      if (b.type === "image") {
        images++;
        const s = b.source as { type?: string; media_type?: string; data?: string } | undefined;
        if (s?.type !== "base64" || !["image/jpeg", "image/png", "image/webp"].includes(s.media_type ?? "")) throw new UserError("Photo illisible : JPEG, PNG ou WebP.");
      } else chars += JSON.stringify(b).length;
    }
    return { role, content } as Anthropic.Beta.BetaMessageParam;
  });
  if (images > MAX_IMAGES) throw new UserError("Six photos au plus par conversation : commencez-en une nouvelle.");
  if (chars > MAX_TEXT) throw new UserError("Conversation trop longue : commencez-en une nouvelle.");
  if (out[0].role !== "user" || out[out.length - 1].role !== "user") throw new UserError("Demande illisible.");
  return out;
}

type Begin = { ok: boolean; code?: string; message?: string; request?: string; price?: number; left?: number };
type Turn = { ok: boolean; code?: string; message?: string; kind: Kind; price: number; model: string; effort: string };

async function ask(pc: string, token: string, b: Record<string, unknown>): Promise<Response> {
  const stop = AbortSignal.timeout(MAX_CALL_MS);
  const role = (["cashier", "manager", "admin"].includes(String(b.role)) ? b.role : "cashier") as Role;
  const messages = messagesOf(b.messages);
  const shelf = Array.isArray(b.can) && b.can.includes("shelf") && (b.can.includes("parts") ? "parts" : true);
  if (!KEY) return json({ status: "ok", state: "refused", code: "off", message: "L'assistant n'est pas encore ouvert. L'aide gratuite reste disponible." });

  let id = typeof b.request === "string" ? b.request : "";
  let left: number | undefined;
  if (!id) {
    const kind = KINDS.includes(b.kind as Kind) ? (b.kind as Kind) : "question";
    if (role === "cashier" && kind !== "question") throw new UserError("Demande réservée au gestionnaire ou au propriétaire.");
    const images = Math.max(0, Math.min(MAX_IMAGES, Number(b.images) || 0));
    if (kind === "question" && images > 0) throw new UserError("Choisissez le mode de la photo : produits, facture ou plan.");
    const r = await db<Begin>("gm_ai_begin", { p_pc_id: pc, p_token: token, p_kind: kind, p_conversation: String(b.conversation ?? ""), p_images: images });
    if (!r.ok) return json({ status: "ok", state: "refused", ...r });
    id = r.request!;
    left = r.left;
  } else if (!/^[0-9a-f-]{36}$/.test(id)) throw new UserError("Demande illisible.");

  // Un seul nouvel essai si la réponse n'est pas exploitable ; chaque appel compte dans les 8 tours de la demande.
  for (let attempt = 0; ; attempt++) {
    const turn = await db<Turn>("gm_ai_turn", { p_pc_id: pc, p_token: token, p_request: id });
    if (!turn.ok) {
      await db("gm_ai_end", { p_request: id, p_status: "failed" });
      return json({ status: "ok", state: "refused", ...turn });
    }
    const use = modelFor(turn, turn.kind, shelf, messages);
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await claude.beta.messages.stream({ ...request(use.model, use.effort, role, turn.kind, shelf), messages }, { signal: stop }).finalMessage();
    } catch (e) {
      // Panne ou clé refusée : crédits rendus. Seul le code d'erreur est écrit, jamais la demande.
      const status = e instanceof Anthropic.APIError ? e.status : undefined;
      console.error("ia", status ?? (e instanceof Error ? e.name : "inconnue"), use.model);
      if (e instanceof Anthropic.APIUserAbortError || stop.aborted) {
        await db("gm_ai_end", { p_request: id, p_status: "failed" });
        return fail("Demande trop longue : envoyez moins de photos ou de lignes à la fois. Aucun crédit n'est compté.");
      }
      const bad = !(e instanceof Anthropic.APIError); // réponse coupée ou JSON illisible
      if (bad && attempt === 0) continue;
      await db("gm_ai_end", { p_request: id, p_status: "failed" });
      if (ours(e, status)) {
        await db("gm_ai_down", { p_status: status });
        return fail(PAUSED);
      }
      return fail(bad || status === 400 || status === 413 ? FAILED : BUSY);
    }
    const u = res.usage;
    const usage = {
      model: res.model, in: u.input_tokens, out: u.output_tokens, cache_read: u.cache_read_input_tokens ?? 0,
      cache_write: u.cache_creation_input_tokens ?? 0, cost_micro: costMicro(res.model, u),
    };
    const o = read(res.content as unknown as Block[], res.stop_reason, role, turn.kind, shelf);
    if (o.state === "retry" && attempt === 0) {
      console.error("reponse", o.reason.slice(0, 80), use.model);
      await db("gm_ai_end", { p_request: id, p_status: null, p_usage: usage });
      continue;
    }
    const status = o.state === "tools" ? null : o.state === "done" ? "done" : o.state === "free" ? "free" : "failed";
    const end = await db<{ left: number; charged: number }>("gm_ai_end", { p_request: id, p_status: status, p_usage: usage });
    if (o.state === "failed" || o.state === "retry") return fail(FAILED);
    const { state, ...rest } = o;
    return json({ status: "ok", state, ...rest, request: id, raw: res.stop_reason === "refusal" ? "[]" : JSON.stringify(res.content), charged: end.charged, left: end.left ?? left });
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return fail("Méthode non prise en charge.");
  try {
    const body = await req.text();
    if (body.length > MAX_BODY) return fail("Photos trop lourdes : envoyez-en moins à la fois.");
    let b: Record<string, unknown>;
    try {
      b = JSON.parse(body);
    } catch {
      return fail("Demande illisible.");
    }
    const pc = String(b.pc_id ?? "");
    const token = String(b.device_token ?? "");
    const who = { p_pc_id: pc, p_token: token };
    switch (b.action) {
      case "status":
        return json({ status: "ok", ...(await db<Record<string, unknown>>("gm_ai_status", who)), ...(KEY ? {} : { open: false }) });
      case "ask":
        return await ask(pc, token, b);
      case "redeem": {
        const r = await db<{ ok: boolean; message?: string }>("gm_ai_redeem", { ...who, p_code: String(b.code ?? "") });
        return r.ok ? json({ status: "ok", ...r }) : fail(r.message ?? "Carte refusée.");
      }
      case "topup":
        return json({
          status: "ok",
          ...(await db<Record<string, unknown>>("gm_ai_topup", {
            ...who, p_price: Math.trunc(Number(b.price) || 0), p_method: String(b.method ?? ""), p_reference: String(b.reference ?? ""), p_payer_phone: String(b.payer_phone ?? ""),
          })),
        });
      default:
        return fail("Action inconnue.");
    }
  } catch (e) {
    if (e instanceof UserError) return fail(e.message);
    console.error("erreur", e instanceof Error ? e.name : "inconnue");
    return fail("L'assistant est momentanément indisponible : réessayez plus tard.");
  }
});
