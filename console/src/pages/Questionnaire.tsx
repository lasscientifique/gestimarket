// Demandes d'essai → « Envoyer le questionnaire » (Console 1.11) : le robot WhatsApp interroge un commerçant qui l'a accepté,
// sans qu'il ait à écrire ESSAI. Il a écrit dans les 24 heures : question 1 tout de suite, gratuit. Sinon : message payant
// approuvé par Meta, avec « Commencer » et « Non merci ». Sans envoi possible : lien gratuit ouvert dans son propre WhatsApp.
// Base : supabase/gestimarket_questionnaire_console.sql (gm_console_essai_inviter, gm_console_essai_invitations).
import { useState } from "react";
import { ClipboardCheck, ExternalLink, RefreshCw, Send } from "lucide-react";
import type { Nav } from "../App";
import { EDEN_WHATSAPP, errText, flushCards, openUrl, rpc, waLink } from "../lib/sb";
import { ago, type Tone } from "../lib/fmt";
import { Badge, ErrorBox, Field, Modal, useLoad, useToast } from "../ui";

type Envoi = {
  id: string; phone: string; nom: string; created_at: string; par: string; via: "" | "texte" | "modele"; erreur: string;
  status: "waiting" | "sending" | "sent" | "delivered" | "read" | "failed" | "expired" | "cancelled";
  reponse: "" | "commence" | "refus"; repondu_at: string | null; pos: number | null; total: number | null;
  demande_id: string | null; demande: string | null;
};
type Data = { actif: boolean; prix: number; rows: Envoi[] };

const LIEN = `Bonjour, c'est Eden Dev (GestiMarket). Pour votre essai gratuit, touchez ce lien puis Envoyer : https://wa.me/${EDEN_WHATSAPP}?text=ESSAI`;

/** Raisons de Meta les plus courantes, en clair ; sinon le texte de Meta. */
const RAISONS: Record<string, string> = {
  131026: "ce numéro n'a pas WhatsApp, ou ne peut pas recevoir ce message",
  131042: "Meta refuse le paiement : vérifiez le moyen de paiement d'Eden Dev chez Meta",
  131047: "le commerçant n'a pas écrit depuis 24 heures",
  131049: "Meta limite les messages reçus par cette personne : réessayez dans quelques jours",
  131050: "cette personne a bloqué les messages publicitaires d'Eden Dev",
  132001: "Meta n'a pas encore approuvé le message",
};
function raison(e: string): string {
  const code = /\((\d{4,6})\)\s*$/.exec(e)?.[1];
  return (code && RAISONS[code]) || e;
}

function etat(x: Envoi): [string, Tone] {
  if (x.demande) return [`Terminé : ${x.demande}`, "success"];
  if (x.reponse === "refus") return ["Non merci", "default"];
  if (x.pos) return [`Question ${x.pos} sur ${x.total}`, "info"];
  if (x.reponse === "commence") return ["Commencé, puis arrêté", "default"];
  switch (x.status) {
    case "failed": return ["Non remis", "danger"];
    case "expired": return ["Pas parti", "danger"];
    case "cancelled": return ["Annulé", "default"];
    case "waiting": case "sending": return ["En attente", "warning"];
    default: return x.via === "texte" ? ["Arrêté", "default"] : x.status === "read" ? ["Lu, pas de réponse", "warning"] : x.status === "delivered" ? ["Remis", "info"] : ["Envoyé", "info"];
  }
}

const COURT = 3; // envois montrés d'abord
const prix = (n: number) => `${Number(n).toLocaleString("fr-FR", { maximumFractionDigits: 4 })} $`;

export function Questionnaire({ nav, onSent }: { nav: Nav; onSent: () => void }) {
  const { data, error, busy, reload } = useLoad(() => rpc<Data>("gm_console_essai_invitations"), []);
  const [open, setOpen] = useState(false);
  const [tout, setTout] = useState(false);
  return (
    <section className="card">
      <div className="card-head">
        <h3 className="card-title"><Send size={17} /> Questionnaire par WhatsApp</h3>
        <div className="row-end">
          {!!data?.rows.length && (
            <button className="btn btn-sm" onClick={reload} disabled={busy} aria-label="Actualiser"><RefreshCw size={15} /></button>
          )}
          <button className="btn btn-primary" onClick={() => setOpen(true)} disabled={!data}><Send size={15} /> Envoyer le questionnaire</button>
        </div>
      </div>
      <p className="muted small">Le commerçant n'a rien à écrire : le robot lui pose les questions, et sa demande arrive dans la liste ci-dessous.</p>
      {error && <ErrorBox error={error} retry={reload} />}
      {!!data?.rows.length && (
        <div className="pay-list">
          {data.rows.slice(0, tout ? undefined : COURT).map((x) => {
            const [label, tone] = etat(x);
            return (
              <article key={x.id} className="pay-card">
                <div className="pay-main">
                  <div><strong>{x.nom || `+${x.phone}`}</strong> <Badge tone={tone}>{label}</Badge></div>
                  <div className="muted small">
                    {x.nom && `+${x.phone} · `}envoyé {ago(x.created_at)}{x.par && ` par ${x.par}`}
                  </div>
                  {(x.status === "failed" || x.status === "expired") && x.erreur && <div className="small danger-text">Raison : {raison(x.erreur)}</div>}
                </div>
                {x.demande_id && (
                  <div className="pay-actions">
                    <button className="btn btn-sm" onClick={() => nav("trials", x.demande_id!)}><ClipboardCheck size={14} /> Ouvrir</button>
                  </div>
                )}
              </article>
            );
          })}
          {data.rows.length > COURT && (
            <button className="btn btn-sm" onClick={() => setTout(!tout)}>{tout ? "Voir moins" : `Voir les ${data.rows.length} envois (30 jours)`}</button>
          )}
        </div>
      )}
      {open && data && <Envoyer data={data} onClose={() => setOpen(false)} onSent={() => (reload(), onSent())} />}
    </section>
  );
}

function Envoyer({ data, onClose, onSent }: { data: Data; onClose: () => void; onSent: () => void }) {
  const toast = useToast();
  const [numero, setNumero] = useState("");
  const [nom, setNom] = useState("");
  const [accord, setAccord] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pret = numero.replace(/\D/g, "").length >= 8;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await rpc<{ id: string; phone: string; mode: "direct" | "modele" }>("gm_console_essai_inviter", { p_phone: numero, p_nom: nom, p_accord: accord });
      // L'envoi part maintenant ; sans Internet ici, la base le reprend toute seule.
      await flushCards(r.phone).catch(() => undefined);
      const x = await rpc<Data>("gm_console_essai_invitations").then((d) => d.rows.find((v) => v.id === r.id)).catch(() => undefined);
      onSent();
      if (x?.status === "failed") {
        setError(`Pas envoyé : ${raison(x.erreur)}.`);
        return;
      }
      if (!x || x.status === "waiting" || x.status === "sending") toast.info("Questionnaire enregistré : il part dans quelques minutes.");
      else toast.ok(r.mode === "direct" ? "Question 1 envoyée." : "Message envoyé : le questionnaire commence quand il touche « Commencer ».");
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Envoyer le questionnaire" onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <Field label="Numéro WhatsApp du commerçant *" hint="Mali : 8 chiffres. Autre pays : avec l'indicatif (+225…).">
          <input type="tel" inputMode="tel" value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="70 00 00 00" autoFocus />
        </Field>
        <Field label="Son nom (facultatif)">
          <input value={nom} onChange={(e) => setNom(e.target.value)} maxLength={80} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={accord} onChange={(e) => setAccord(e.target.checked)} />
          <span>Il a accepté qu'Eden Dev lui écrive sur WhatsApp *</span>
        </label>
        {data.actif ? (
          <div className="muted small">
            S'il a écrit à Eden Dev depuis moins de 24 heures, le robot pose la question 1 tout de suite, gratuitement. Sinon, il reçoit un message
            avec un bouton « Commencer » ({prix(data.prix)}, compté dans le plafond du mois).
          </div>
        ) : (
          <div className="alert alert-info">
            <span>
              Le message payant est éteint (Réglages → Messages WhatsApp automatiques). « Envoyer » marche seulement si le commerçant a écrit à
              Eden Dev depuis moins de 24 heures. Sinon, utilisez le lien gratuit.
            </span>
          </div>
        )}
        {error && <ErrorBox error={error} />}
        <div className="row-end">
          <button type="button" className="btn" disabled={!pret || !accord} title="Ouvre votre WhatsApp avec un message prêt : le commerçant touche le lien, puis Envoyer"
            onClick={() => void openUrl(waLink(numero, LIEN))}>
            <ExternalLink size={15} /> Lien gratuit
          </button>
          <button className="btn btn-primary" disabled={busy || !pret || !accord}>{busy ? "Un instant…" : "Envoyer"}</button>
        </div>
      </form>
    </Modal>
  );
}
