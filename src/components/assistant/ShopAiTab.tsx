import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Coins, CreditCard, Landmark, MessageCircleQuestion, ShieldCheck, Smartphone, Ticket } from "lucide-react";
import QRCode from "qrcode";
import { api } from "../../api";
import { errorMessage, useApp } from "../../context/AppContext";
import { Badge, Loading, Modal } from "../ui";
import { formatVoucher, METHOD_LABELS } from "../SubscriptionPay";
import { assistantHidden, hideAssistant, openSlot, type AiKind, type AiPack, type AiStatus } from "../../lib/assistant";
import { ROLE_LABELS } from "../../lib/format";
import { fcfa, isoDateTime } from "../../lib/license";
import { isPispiAlias, pispiPayload, pispiReference } from "../../lib/pispi";
import { tl, tm } from "../../lib/i18n";

const COSTS: { key: AiKind; label: string }[] = [
  { key: "question", label: tl("Question, panier, produits décrits par écrit") },
  { key: "photo", label: tl("Produits reconnus en photo") },
  { key: "invoice", label: tl("Facture d'un fournisseur en photo") },
  { key: "plan", label: tl("Plan de la boutique, décrit ou en croquis") },
];
const day = (s: string | null) => (s ? isoDateTime(s).split(" ")[0].replace(/,$/, "") : "");

/** Paramètres → Assistant boutique (0.44) : activation et conditions, personnes, crédits et recharges. */
export function ShopAiTab() {
  const { toast } = useApp();
  const [st, setSt] = useState<AiStatus | null>(null);
  const [failed, setFailed] = useState("");
  const [terms, setTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(assistantHidden);

  const load = useCallback(() => api.aiStatus(true).then(setSt).catch((e) => setFailed(errorMessage(e))), []);
  useEffect(() => {
    void load();
  }, [load]);

  const configure = async (input: Parameters<typeof api.aiConfigure>[0], done: string) => {
    setBusy(true);
    try {
      await api.aiConfigure(input);
      await load();
      window.dispatchEvent(new Event("gm-assistant"));
      toast.success(done);
      setTerms(false);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  if (failed) return <div className="card"><div className="alert alert-warning">{failed}</div></div>;
  if (!st) return <Loading />;
  const r = st.remote;
  const setRole = (role: string, on: boolean) => configure({ roles: on ? [...st.roles, role] : st.roles.filter((x) => x !== role) }, tl("Réglage enregistré."));

  return (
    <>
      <div className="card">
        <h3 className="card-title"><MessageCircleQuestion size={18} />  {tl("Assistant boutique")} {st.enabled ? <Badge tone="success">{tl("Activé")}</Badge> : <Badge>{tl("Désactivé")}</Badge>}</h3>
        <p className="muted">{tl("Dites ce que vous voulez faire : l'assistant prépare un panier, des fiches produits, une réception d'après une facture ou le plan de la boutique, et répond à vos questions. Vous vérifiez et validez : il n'enregistre rien, n'encaisse rien et n'efface rien tout seul.")}</p>
        {!st.linked && <div className="alert alert-warning small">{tl("Cet appareil n'est relié à aucun compte GestiMarket : reliez-le dans « Abonnement & licence ».")}</div>}
        {st.linked && st.error && <div className="alert alert-warning small">{tm(st.error)}</div>}
        {r && !r.open && <div className="alert alert-info small">{tl("L'assistant est en pause chez Eden Dev. L'aide gratuite reste disponible.")}</div>}
        {r && r.open && !r.active && <div className="alert alert-info small">{tl("L'abonnement de la boutique n'est pas en cours : renouvelez-le pour utiliser l'assistant.")}</div>}

        <div className="row-end" style={{ justifyContent: "flex-start", margin: "10px 0 14px" }}>
          {st.enabled ? (
            <>
              <button className="btn btn-primary" onClick={() => { hideAssistant(false); setHidden(false); openSlot.send(""); }}>{tl("Ouvrir l'assistant")}</button>
              <button className="btn" disabled={busy} onClick={() => configure({ enabled: false }, tl("Assistant boutique coupé."))}>{tl("Couper l'assistant")}</button>
            </>
          ) : (
            <button className="btn btn-primary" disabled={busy || !st.linked} onClick={() => setTerms(true)}>{tl("Activer l'assistant…")}</button>
          )}
        </div>
        {st.enabled && st.accepted_at && <p className="muted small">{tl("Conditions acceptées par {0} le {1}.", [st.accepted_by, isoDateTime(st.accepted_at)])}</p>}

        <p className="small" style={{ margin: "0 0 6px" }}><strong>{tl("Qui peut s'en servir, en plus de l'administrateur :")}</strong></p>
        {(["manager", "cashier"] as const).map((role) => (
          <label key={role} className="check">
            <input type="checkbox" checked={st.roles.includes(role)} disabled={busy} onChange={(e) => setRole(role, e.target.checked)} />
            <span>{ROLE_LABELS[role]} <span className="muted small">— {role === "manager" ? tl("tout, sauf les chiffres de vente") : tl("trouver un produit, préparer un panier, aide à la caisse ; jamais les prix d'achat ni les marges")}</span></span>
          </label>
        ))}
        <label className="check" style={{ marginTop: 10 }}>
          <input
            type="checkbox"
            checked={!hidden}
            onChange={(e) => {
              hideAssistant(!e.target.checked);
              setHidden(!e.target.checked);
            }}
          />
          {tl("Afficher le bouton de l'assistant sur cet appareil")}
        </label>
      </div>

      {r && (
        <div className="card">
          <h3 className="card-title"><Coins size={18} />  {tl("Crédits")}</h3>
          <div className="ai-balance">
            <strong>{r.left}</strong>
            <span>{tl("crédit(s) disponible(s)")}</span>
          </div>
          <div className="kv">
            {r.included > 0 && <><span>{tl("Inclus dans la formule ce mois")}</span><span>{tl("{0} sur {1}, remis à neuf le {2}", [r.included_left, r.included, day(r.renews_at)])}</span></>}
            <span>{tl("Achetés ou offerts")}</span>
            <span>{r.bought_left}{r.bought_until ? ` · ${tl("les premiers finissent le {0}", [day(r.bought_until)])}` : ""}</span>
          </div>
          <table className="table ai-costs">
            <thead><tr><th>{tl("Demande")}</th><th className="right">{tl("Crédits")}</th></tr></thead>
            <tbody>{COSTS.map((c) => <tr key={c.key}><td>{c.label}</td><td className="right">{r.costs[c.key]}</td></tr>)}</tbody>
          </table>
          <p className="muted small">{tl("Une demande qui échoue, ou à laquelle l'assistant ne sait pas répondre, ne coûte rien. L'aide gratuite, sans Internet, ne coûte jamais rien. Sans crédit, la caisse continue normalement.")}</p>
        </div>
      )}
      {r?.packs && <Recharge status={st} packs={r.packs} onChange={load} />}
      {terms && <AiTerms busy={busy} onClose={() => setTerms(false)} onAccept={() => configure({ enabled: true, accept: true }, tl("Assistant boutique activé."))} />}
    </>
  );
}

/** Ce que le propriétaire accepte avant la première demande (mêmes règles que les conditions, « Données personnelles »). */
function AiTerms({ busy, onClose, onAccept }: { busy: boolean; onClose: () => void; onAccept: () => void }) {
  const [ok, setOk] = useState(false);
  return (
    <Modal
      title={<><ShieldCheck size={18} /> {tl("Avant d'activer l'assistant")}</>}
      onClose={onClose}
      width={620}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={!ok || busy} onClick={onAccept}>{tl("Activer l'assistant")}</button>
        </>
      }
    >
      <ul className="ai-terms">
        <li>{tl("L'assistant est une intelligence artificielle (Claude, de la société américaine Anthropic). Elle peut se tromper : vérifiez chaque prix et chaque quantité avant de valider.")}</li>
        <li>{tl("Ce qui part par Internet, à chaque demande : votre texte, vos photos, et seulement les fiches produits ou les totaux utiles à la réponse. Cela passe par Eden Dev, puis chez Anthropic.")}</li>
        <li>{tl("Ce qui ne part jamais : les codes PIN, les noms et téléphones de vos clients, la base de données de la boutique.")}</li>
        <li>{tl("Eden Dev garde le nombre de crédits utilisés, pas vos conversations. Anthropic peut garder une demande jusqu'à 30 jours pour la sécurité, et ne s'en sert pas pour entraîner ses modèles.")}</li>
        <li>{tl("Ne photographiez ni personnes, ni pièces d'identité, ni cartes bancaires.")}</li>
        <li>{tl("Chaque proposition est notée dans le journal d'activité avec le nom de la personne. Vous pouvez couper l'assistant à tout moment.")}</li>
      </ul>
      <label className="check"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> {tl("J'ai lu et j'accepte ces conditions pour la boutique.")}</label>
    </Modal>
  );
}

const STATES: Record<string, { tone: "warning" | "success" | "danger"; label: string }> = {
  declared: { tone: "warning", label: tl("Chez Eden Dev") },
  validated: { tone: "success", label: tl("Validée") },
  refused: { tone: "danger", label: tl("Refusée") },
};

function Recharge({ status, packs, onChange }: { status: AiStatus; packs: AiPack[]; onChange: () => Promise<void> }) {
  const { toast, settings } = useApp();
  const pay = status.remote?.payment;
  // Assistant en pause chez Eden Dev : on ne fait pas payer des crédits inutilisables. Une carte déjà achetée reste acceptée.
  const selling = !!status.remote?.open;
  const methods = [
    { key: "carte", label: tl("Carte de recharge"), icon: <Ticket size={18} />, on: true },
    { key: "orange_money", label: METHOD_LABELS.orange_money, icon: <Smartphone size={18} />, on: selling && !!pay?.om_merchant_code?.trim() },
    { key: "pispi", label: tl("PI-SPI (BCEAO)"), icon: <Landmark size={18} />, on: selling && isPispiAlias(pay?.pispi_alias) },
    { key: "wave", label: METHOD_LABELS.wave, icon: <Smartphone size={18} />, on: selling && !!pay?.wave_merchant_number?.trim() },
    { key: "moov_money", label: METHOD_LABELS.moov_money, icon: <Smartphone size={18} />, on: selling && !!pay?.moov_merchant_number?.trim() },
  ].filter((m) => m.on);
  const [picked, setMethod] = useState("carte");
  const method = methods.some((m) => m.key === picked) ? picked : "carte";
  const [pack, setPack] = useState(0);
  const [code, setCode] = useState("");
  const [phone, setPhone] = useState(settings.shop_phone ?? "");
  const [reference, setReference] = useState(() => pispiReference());
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const chosen = packs[pack] ?? packs[0];

  // QR : code marchand fixe d'Orange Money, ou PI-SPI avec le montant exact.
  const alias = pay?.pispi_alias?.trim() ?? "";
  const om = pay?.om_qr_payload?.trim() ?? "";
  const price = chosen?.price ?? 0;
  useEffect(() => {
    const text = method === "orange_money" ? om : method === "pispi" && isPispiAlias(alias) && price > 0 ? pispiPayload({ alias, amount: price, reference, country: "ML" }) : "";
    if (!text) return setQr(null);
    let live = true;
    QRCode.toDataURL(text, { margin: 1, width: 320, errorCorrectionLevel: "M" }).then((d) => live && setQr(d)).catch(() => live && setQr(null));
    return () => {
      live = false;
    };
  }, [method, om, alias, price, reference]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (method === "carte") {
        const r = await api.aiRedeem(code);
        toast.success(tl("Carte acceptée : {0} crédits ajoutés.", [r.credits]));
        setCode("");
      } else {
        const r = await api.aiTopup({ price: chosen.price, method, reference: method === "pispi" ? reference : "", payer_phone: phone });
        toast.success(tl("Paiement envoyé à Eden Dev : {0} crédits dès sa validation.", [r.credits]));
        setReference(pispiReference());
      }
      await onChange();
      window.dispatchEvent(new Event("gm-assistant"));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const number = method === "orange_money" ? pay?.om_merchant_code : method === "wave" ? pay?.wave_merchant_number : method === "moov_money" ? pay?.moov_merchant_number : pay?.pispi_phone;
  const holder = method === "orange_money" ? pay?.om_merchant_name : method === "wave" ? pay?.wave_merchant_name : method === "moov_money" ? pay?.moov_merchant_name : pay?.pispi_name;
  const topups = status.remote?.topups ?? [];

  return (
    <div className="card">
      <h3 className="card-title"><CreditCard size={18} />  {tl("Recharger")}</h3>
      <div className="chips" role="radiogroup" aria-label={tl("Moyen de paiement")}>
        {methods.map((m) => (
          <button key={m.key} type="button" role="radio" aria-checked={method === m.key} className={`chip${method === m.key ? " active" : ""}`} onClick={() => { setMethod(m.key); setError(""); }}>{m.icon} &nbsp;{m.label}</button>
        ))}
      </div>
      {!selling && <p className="muted small">{tl("Pendant la pause de l'assistant, seules les cartes déjà achetées sont acceptées. N'achetez pas de recharge maintenant.")}</p>}
      <form className="pay-step" onSubmit={submit}>
        {method === "carte" ? (
          <>
            <p className="muted">{tl("Tapez les 16 caractères de la carte de recharge de l'assistant, achetée chez Eden Dev ou un revendeur. Les crédits arrivent tout de suite et restent valables 12 mois.")}</p>
            <label className="field">
              <span className="field-label">{tl("Code de la carte *")}</span>
              <input className="voucher-input mono" value={code} onChange={(e) => setCode(formatVoucher(e.target.value))} placeholder={tl("XXXX-XXXX-XXXX-XXXX")} autoComplete="off" spellCheck={false} />
            </label>
          </>
        ) : (
          <>
            <div className="plan-choices">
              {packs.map((p, i) => (
                <button type="button" key={p.price} className={`plan-choice${pack === i ? " active" : ""}`} onClick={() => setPack(i)}>
                  <strong>{tl("{0} crédits", [p.credits])}</strong>
                  <span>{fcfa(p.price)}</span>
                </button>
              ))}
            </div>
            <div className="om-pay">
              <ol className="om-pay-steps">
                <li>
                  {tl("Payez exactement {0}", [fcfa(price)])}{number ? <> {tl("au numéro ou code marchand")} <strong className="mono">{number}</strong></> : null}{holder ? ` (${holder})` : ""}{qr ? tl(", ou scannez le QR code") : ""}.
                </li>
                <li>{tl("Tapez le numéro qui a payé, puis appuyez sur « J'ai payé ».")}</li>
                <li>{tl("Eden Dev vérifie le paiement : les crédits arrivent dès sa validation et restent valables 12 mois.")}</li>
              </ol>
              {qr && <img className="om-pay-qr" src={qr} alt={tl("QR code du paiement")} />}
            </div>
            <label className="field">
              <span className="field-label">{tl("Numéro qui a payé *")}</span>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" />
            </label>
          </>
        )}
        {error && <div className="alert alert-danger">{error}</div>}
        <div className="row-end">
          <button className="btn btn-primary" disabled={busy || (method === "carte" ? code.replace(/-/g, "").length !== 16 : phone.replace(/\D/g, "").length < 8)}>
            {busy ? tl("Envoi…") : method === "carte" ? tl("Utiliser la carte") : tl("J'ai payé")}
          </button>
        </div>
      </form>
      {topups.length > 0 && (
        <table className="table">
          <thead><tr><th>{tl("Recharge")}</th><th>{tl("Moyen")}</th><th>{tl("État")}</th></tr></thead>
          <tbody>
            {topups.map((t) => (
              <tr key={t.created_at}>
                <td>{isoDateTime(t.created_at)}<div className="small muted">{tl("{0} crédits", [t.credits])} · {fcfa(t.price)}</div></td>
                <td>{METHOD_LABELS[t.method] ?? t.method}</td>
                <td><Badge tone={STATES[t.status]?.tone}>{STATES[t.status]?.label ?? t.status}</Badge>{t.note && <div className="small muted">{t.note}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
