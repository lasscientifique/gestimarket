import { useEffect, useState } from "react";
import { Ban, Copy, Link2, Mail, MessageCircle, Monitor, Plus, RefreshCw, Search, Smartphone, TriangleAlert } from "lucide-react";
import type { Me, Nav } from "../App";
import { EDEN_WHATSAPP, emailLink, errText, flushCards, openUrl, rpc, waLink } from "../lib/sb";
import { ago, dateOnly, dateTime, NOTICE_STATUS, type Tone } from "../lib/fmt";
import { ActionModal, Badge, Empty, ErrorBox, Field, Modal, Spinner, useLoad, useToast } from "../ui";

/** Lien de téléchargement personnel (gm_link_json). */
export type DownloadLink = {
  id: string; code: string; url: string; name: string; store_id: string | null; store_code: string | null; phone: string; email: string;
  kinds: ("windows" | "android")[]; created_at: string; created_by_email: string; expires_at: string; revoked_at: string | null; revoke_reason: string | null;
  status: "active" | "expired" | "revoked"; opened_count: number; first_opened_at: string | null; last_opened_at: string | null;
  windows_count: number; android_count: number; last_download_at: string | null;
  email_status: "" | "sent" | "failed"; email_sent_at: string | null; email_error: string;
  whatsapp: { status: string; sent_at: string | null; error: string; created_at: string } | null;
  message: string;
  window_open?: boolean;
};

/** Boutique choisie depuis sa fiche (« Envoyer un lien de téléchargement »). */
export type LinkStore = { id: string; code: string; name: string; phone: string; email: string };

const STATUS: Record<DownloadLink["status"], [string, Tone]> = {
  active: ["actif", "success"],
  expired: ["expiré", "default"],
  revoked: ["annulé", "danger"],
};

const KIND_LABEL = { windows: "Windows", android: "Android" } as const;
const ASK = `Bonjour, c'est Eden Dev (GestiMarket). Pour recevoir votre lien d'installation sur WhatsApp, touchez ce lien et envoyez le message : https://wa.me/${EDEN_WHATSAPP}?text=LIEN`;

/**
 * Console 1.4 : liens personnels pour installer GestiMarket (Windows, Android), envoyés aux boutiques par WhatsApp
 * (numéro officiel d'Eden Dev) ou par e-mail (no-reply@gestimarket.shop). 30 jours par défaut, annulables, suivis :
 * ouvertures et téléchargements. Les fichiers restent ceux de la dernière version publiée sur GitHub.
 */
export function Liens({ me, nav, arg }: { me: Me; nav: Nav; arg?: string }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState<LinkStore | null | false>(false);
  const [revoke, setRevoke] = useState<DownloadLink | null>(null);
  const [busy, setBusy] = useState("");
  const { data, error, busy: loading, reload, setData } = useLoad(() => rpc<DownloadLink[]>("gm_console_links", { p_search: search }), [search]);
  const allowed = me.role === "direction" || me.role === "assistance";

  // Depuis la fiche d'une boutique : création préremplie.
  useEffect(() => {
    if (!arg?.startsWith("new:")) return;
    try {
      setCreating(JSON.parse(arg.slice(4)) as LinkStore);
    } catch {
      setCreating(null);
    }
  }, [arg]);

  if (!allowed) return <div className="alert alert-info">Les liens de téléchargement sont réservés aux rôles Direction et Assistance.</div>;

  const replace = (l: DownloadLink) => setData((list) => (list ? list.map((x) => (x.id === l.id ? { ...x, ...l } : x)) : list));

  const sendWhatsApp = async (l: DownloadLink) => {
    setBusy(`wa:${l.id}`);
    try {
      const r = await rpc<DownloadLink>("gm_console_link_whatsapp", { p_id: l.id });
      replace(r);
      if (r.window_open) {
        const f = await flushCards(r.phone).catch((e) => ({ ok: false, error: errText(e) }) as const);
        toast[f.ok ? "ok" : "fail"](f.ok ? `Lien envoyé sur le WhatsApp de +${r.phone}.` : `WhatsApp : ${f.error ?? "envoi impossible"}`);
      } else {
        toast.info(`+${r.phone} n'a pas écrit à Eden Dev depuis 24 heures : le lien partira dès qu'il écrira.`);
      }
      reload();
    } catch (e) {
      toast.fail(e);
    } finally {
      setBusy("");
    }
  };

  const sendEmail = async (l: DownloadLink) => {
    setBusy(`mail:${l.id}`);
    try {
      const r = await emailLink(l.id);
      if (r.ok) {
        toast.ok(`E-mail envoyé à ${l.email}.`);
        reload();
      } else if (r.error === "NO_EMAIL_KEY") {
        // Envoi automatique pas encore réglé (clé Resend) : la messagerie de l'appareil, message prêt.
        await openUrl(`mailto:${encodeURIComponent(l.email)}?subject=${encodeURIComponent("Votre lien pour installer GestiMarket")}&body=${encodeURIComponent(l.message)}`);
        toast.info("Envoi automatique pas encore réglé : votre messagerie s'ouvre avec le message prêt.");
      } else {
        toast.fail(r.error ?? "E-mail non envoyé.");
        reload();
      }
    } catch (e) {
      toast.fail(e);
    } finally {
      setBusy("");
    }
  };

  const copy = (text: string, what: string) =>
    navigator.clipboard?.writeText(text).then(
      () => toast.ok(`${what} copié.`),
      () => toast.fail("Copie impossible."),
    );

  return (
    <div className="stack-lg">
      <div className="alert alert-info small">
        <Link2 size={16} />
        <span>
          Un lien personnel par boutique, valable 30 jours : il mène à la page d'Eden Dev (gestimarket.shop) qui donne la dernière version
          publiée, signée par Eden Dev. Vous voyez quand il est ouvert et ce qui est téléchargé. Annulez-le à tout moment.
        </span>
      </div>
      <form className="toolbar wrap" onSubmit={(e) => (e.preventDefault(), setSearch(q))}>
        <div className="search grow">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nom, code GM-…, téléphone, e-mail, code du lien" />
        </div>
        <button className="btn">Chercher</button>
        <button type="button" className="btn" onClick={reload} disabled={loading} aria-label="Actualiser">
          <RefreshCw size={15} />
        </button>
        <button type="button" className="btn btn-primary" onClick={() => setCreating(null)}>
          <Plus size={16} /> Nouveau lien
        </button>
      </form>

      {error && <ErrorBox error={error} retry={reload} />}
      {!data ? (
        <Spinner />
      ) : !data.length ? (
        <Empty>Aucun lien de téléchargement{search ? " pour cette recherche" : ""}.</Empty>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Destinataire</th>
                <th>Lien</th>
                <th>Envoi</th>
                <th>Suivi</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.map((l) => {
                const live = l.status === "active";
                const wa = l.whatsapp;
                return (
                  <tr key={l.id} className={live ? undefined : "muted"}>
                    <td>
                      <strong>{l.name}</strong>
                      {l.store_code && (
                        <button className="link-btn small" style={{ marginLeft: 6 }} onClick={() => l.store_id && nav("stores", l.store_id)}>
                          {l.store_code}
                        </button>
                      )}
                      <div className="muted small">{[l.phone && `+${l.phone}`, l.email].filter(Boolean).join(" · ") || "ni WhatsApp ni e-mail"}</div>
                    </td>
                    <td>
                      <div className="row">
                        <Badge tone={STATUS[l.status][1]}>{STATUS[l.status][0]}</Badge>
                        <span className="mono small">{l.code}</span>
                      </div>
                      <div className="muted small">
                        {l.kinds.map((k) => KIND_LABEL[k]).join(" + ")} · {live ? `jusqu'au ${dateOnly(l.expires_at)}` : l.status === "revoked" ? `annulé ${ago(l.revoked_at)}` : `expiré le ${dateOnly(l.expires_at)}`}
                      </div>
                      {l.revoke_reason && <div className="muted small">Motif : {l.revoke_reason}</div>}
                      <div className="muted small">Créé {ago(l.created_at)} par {l.created_by_email}</div>
                    </td>
                    <td>
                      {wa ? (
                        <div className="small">
                          WhatsApp : <Badge tone={NOTICE_STATUS[wa.status]?.[1]}>{NOTICE_STATUS[wa.status]?.[0] ?? wa.status}</Badge>
                          {wa.error && wa.status !== "sent" && wa.status !== "delivered" && wa.status !== "read" && <div className="muted">{wa.error}</div>}
                        </div>
                      ) : (
                        l.phone && <div className="muted small">WhatsApp : pas envoyé</div>
                      )}
                      {l.email &&
                        (l.email_status === "sent" ? (
                          <div className="small">
                            E-mail : <Badge tone="success">envoyé</Badge> <span className="muted">{ago(l.email_sent_at)}</span>
                          </div>
                        ) : l.email_status === "failed" ? (
                          <div className="small">
                            E-mail : <Badge tone="danger">refusé</Badge> <div className="muted">{l.email_error}</div>
                          </div>
                        ) : (
                          <div className="muted small">E-mail : pas envoyé</div>
                        ))}
                    </td>
                    <td className="small">
                      {l.opened_count ? (
                        <>
                          <div>
                            Ouvert {l.opened_count} fois, dernière fois {ago(l.last_opened_at)}
                          </div>
                          <div className="muted" title={l.last_download_at ? `Dernier téléchargement : ${dateTime(l.last_download_at)}` : undefined}>
                            <Monitor size={13} className="inline" /> {l.windows_count} · <Smartphone size={13} className="inline" /> {l.android_count} téléchargement(s)
                          </div>
                        </>
                      ) : (
                        <span className="muted">Pas encore ouvert</span>
                      )}
                    </td>
                    <td>
                      <div className="actions">
                        {live && l.phone && (
                          <button className="btn btn-sm" onClick={() => sendWhatsApp(l)} disabled={!!busy}>
                            <MessageCircle size={14} /> {busy === `wa:${l.id}` ? "Envoi…" : wa ? "Renvoyer" : "WhatsApp"}
                          </button>
                        )}
                        {live && l.phone && wa?.status === "waiting" && (
                          <button className="btn btn-sm" onClick={() => openUrl(waLink(l.phone, ASK))} title="Ouvre WhatsApp avec un message prêt">
                            Lui demander d'écrire
                          </button>
                        )}
                        {live && l.email && (
                          <button className="btn btn-sm" onClick={() => sendEmail(l)} disabled={!!busy}>
                            <Mail size={14} /> {busy === `mail:${l.id}` ? "Envoi…" : l.email_status === "sent" ? "Renvoyer" : "E-mail"}
                          </button>
                        )}
                        {live && (
                          <button className="btn btn-sm" onClick={() => copy(l.message, "Message")} title="Pour l'envoyer vous-même (SMS, autre WhatsApp)">
                            <Copy size={14} /> Message
                          </button>
                        )}
                        {live && (
                          <button className="btn btn-sm btn-danger-outline" onClick={() => setRevoke(l)}>
                            <Ban size={14} /> Annuler
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {creating !== false && (
        <CreateLink
          store={creating}
          onClose={() => {
            setCreating(false);
            if (arg) nav("links");
          }}
          onCreated={(l) => {
            setData((list) => [l, ...(list ?? []).filter((x) => x.id !== l.id)]);
            reload();
          }}
          sendEmail={sendEmail}
        />
      )}
      {revoke && (
        <ActionModal
          title={`Annuler le lien ${revoke.code}`}
          intro={`${revoke.name} ne pourra plus télécharger GestiMarket avec ce lien. Un message WhatsApp pas encore parti est retiré.`}
          confirm="Annuler le lien"
          danger
          onClose={() => setRevoke(null)}
          onSubmit={async (_, reason) => {
            replace(await rpc<DownloadLink>("gm_console_link_revoke", { p_id: revoke.id, p_reason: reason }));
            toast.ok("Lien annulé.");
          }}
        />
      )}
    </div>
  );
}

/** Nouveau lien : boutique (code GM-…) ou simple client, Windows et/ou Android, envoi tout de suite. */
function CreateLink({
  store,
  onClose,
  onCreated,
  sendEmail,
}: {
  store: LinkStore | null;
  onClose: () => void;
  onCreated: (l: DownloadLink) => void;
  sendEmail: (l: DownloadLink) => Promise<void>;
}) {
  const toast = useToast();
  const [f, setF] = useState({
    code: store?.code ?? "",
    name: store?.name ?? "",
    phone: store?.phone ?? "",
    email: store?.email ?? "",
    windows: true,
    android: true,
    days: "30",
    whatsapp: !!store?.phone,
    mail: !!store?.email,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<DownloadLink | null>(null);

  /** Code GM-… tapé : la boutique correspondante (recherche exacte). */
  const resolveStore = async (): Promise<string | null> => {
    if (store && f.code.trim().toUpperCase() === store.code.toUpperCase()) return store.id;
    const code = f.code.trim().toUpperCase();
    if (!code) return null;
    const rows = await rpc<{ id: string; code: string }[]>("gm_console_stores", { p_search: code, p_filter: "" });
    const hit = rows.find((r) => r.code.toUpperCase() === code);
    if (!hit) throw new Error(`Boutique ${code} introuvable. Laissez le code vide pour un client sans boutique.`);
    return hit.id;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const storeId = await resolveStore();
      const l = await rpc<DownloadLink>("gm_console_link_create", {
        p_store_id: storeId,
        p_name: f.name.trim(),
        p_phone: f.phone.trim(),
        p_email: f.email.trim(),
        p_kinds: [...(f.windows ? ["windows"] : []), ...(f.android ? ["android"] : [])],
        p_days: Number(f.days),
        p_whatsapp: f.whatsapp,
      });
      onCreated(l);
      if (f.whatsapp && l.window_open) {
        const r = await flushCards(l.phone).catch((x) => ({ ok: false, error: errText(x) }) as const);
        if (!r.ok) toast.fail(`WhatsApp : ${r.error ?? "envoi impossible"}`);
      }
      if (f.mail && l.email) await sendEmail(l);
      setDone(l);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Modal title="Lien de téléchargement créé" onClose={onClose}>
        <div className="stack">
          <p>
            <strong>{done.name}</strong> · {done.kinds.map((k) => KIND_LABEL[k]).join(" + ")} · valable jusqu'au {dateOnly(done.expires_at)}
          </p>
          <div className="row">
            <span className="mono small" style={{ wordBreak: "break-all" }}>{done.url}</span>
          </div>
          {f.whatsapp &&
            (done.window_open ? (
              <div className="alert alert-success small">Le lien part sur le WhatsApp de +{done.phone} (numéro officiel d'Eden Dev).</div>
            ) : (
              <div className="alert alert-warning small">
                <TriangleAlert size={16} />
                <span>
                  +{done.phone} n'a pas écrit à Eden Dev depuis 24 heures : WhatsApp ne permet pas de lui écrire avant. Le lien partira tout seul dès
                  qu'il écrira (7 jours au plus).
                </span>
              </div>
            ))}
          <div className="row-end">
            {f.whatsapp && !done.window_open && (
              <button className="btn" onClick={() => openUrl(waLink(done.phone, ASK))}>
                <MessageCircle size={16} /> Lui demander d'écrire
              </button>
            )}
            <button
              className="btn"
              onClick={() =>
                navigator.clipboard?.writeText(done.message).then(
                  () => toast.ok("Message copié."),
                  () => toast.fail("Copie impossible."),
                )
              }
            >
              <Copy size={16} /> Copier le message
            </button>
            <button className="btn btn-primary" onClick={onClose}>
              Terminé
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Nouveau lien de téléchargement" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="form-grid">
          <Field label="Boutique (code GM-…)" hint="Facultatif : nom, WhatsApp et e-mail repris de la boutique s'ils sont vides.">
            <input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="GM-…" disabled={!!store} />
          </Field>
          <Field label={f.code.trim() ? "Nom" : "Nom du client ou de la boutique *"}>
            <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field label="WhatsApp" hint="Avec l'indicatif. 8 chiffres : Mali (+223).">
            <input inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value, whatsapp: f.whatsapp || (!f.phone && !!e.target.value) })} placeholder="+223 70 00 00 00" />
          </Field>
          <Field label="E-mail">
            <input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value, mail: f.mail || (!f.email && !!e.target.value) })} />
          </Field>
          <Field label="Validité">
            <select value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })}>
              <option value="7">7 jours</option>
              <option value="30">30 jours</option>
              <option value="90">90 jours</option>
            </select>
          </Field>
        </div>
        <div className="stack" style={{ gap: 6 }}>
          <span className="field-label">À installer *</span>
          <label className="check">
            <input type="checkbox" checked={f.windows} onChange={(e) => setF({ ...f, windows: e.target.checked })} />
            <Monitor size={16} /> Windows : le logiciel pour le PC de la boutique
          </label>
          <label className="check">
            <input type="checkbox" checked={f.android} onChange={(e) => setF({ ...f, android: e.target.checked })} />
            <Smartphone size={16} /> Android : l'application pour téléphones et tablettes
          </label>
        </div>
        <div className="stack" style={{ gap: 6 }}>
          <span className="field-label">Envoyer tout de suite</span>
          <label className="check">
            <input type="checkbox" checked={f.whatsapp} onChange={(e) => setF({ ...f, whatsapp: e.target.checked })} disabled={!f.phone.trim() && !f.code.trim()} />
            <MessageCircle size={16} /> Par WhatsApp (numéro officiel d'Eden Dev)
          </label>
          <label className="check">
            <input type="checkbox" checked={f.mail} onChange={(e) => setF({ ...f, mail: e.target.checked })} disabled={!f.email.trim() && !f.code.trim()} />
            <Mail size={16} /> Par e-mail (no-reply@gestimarket.shop, réponses vers Eden Dev)
          </label>
        </div>
        {error && <ErrorBox error={error} />}
        <div className="row-end">
          <button type="button" className="btn" onClick={onClose}>
            Annuler
          </button>
          <button className="btn btn-primary" disabled={busy || (!f.windows && !f.android) || (!f.code.trim() && f.name.trim().length < 2)}>
            {busy ? "Un instant…" : "Créer le lien"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
