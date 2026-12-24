import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { MessageCircle } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { dateOnly, isoDate, money } from "../lib/format";
import { creditNoteText, dayText, debtText, returnText, ticketText, urlLength, zText } from "../lib/messages";
import { dialFor, showPhone, toE164, validPhone } from "../lib/phone";
import { isMobileApp, isTauri } from "../lib/transport";
import { tl } from "../lib/i18n";
import type { CreditNote, Customer, DaySummary, Sale, SaleReturn, StatementLine, ZData } from "../types";
import { Field, Loading, Modal } from "./ui";

/** Adresse la plus longue ouverte entière : Windows refuse au-delà de 2 083 caractères ; un navigateur ou un
 *  téléphone accepte bien plus. */
export const whatsappBudget = () => (isTauri && !isMobileApp ? 1900 : 6000);

/** Message prêt à envoyer par le WhatsApp de la boutique : on vérifie le numéro et le texte, WhatsApp s'ouvre et
 *  la personne appuie elle-même sur Envoyer. GestiMarket ne sait jamais si le message est parti. */
export function WhatsAppSendModal({
  title,
  text,
  phone,
  phoneLabel,
  editable,
  walkIn,
  children,
  onOpened,
  onClose,
}: {
  title: string;
  text: string;
  phone?: string | null;
  phoneLabel?: string;
  /** Le texte peut être retouché avant l'envoi. */
  editable?: boolean;
  /** Client de passage : son numéro n'est pas gardé, sa fiche peut être créée. */
  walkIn?: boolean;
  children?: ReactNode;
  /** WhatsApp a été ouvert, avec ce numéro (vide : contact choisi dans WhatsApp). */
  onOpened?: (phone: string) => void;
  onClose: () => void;
}) {
  const { toast, settings } = useApp();
  const dial = dialFor(settings.country);
  const [number, setNumber] = useState(phone ? showPhone(toE164(phone, dial)) : "");
  const [draft, setDraft] = useState(text);
  const [create, setCreate] = useState(false);
  const [name, setName] = useState("");
  const message = (editable ? draft : text).trim();
  const full = number.trim() ? toE164(number, dial) : "";
  const ok = !full || validPhone(full);
  const tooLong = urlLength(message) > whatsappBudget();
  const ready = ok && !tooLong && message !== "" && !(create && (!full || !name.trim()));
  const digits = full.replace(/\D/g, "");

  const open = async (e: MouseEvent) => {
    if (!ready) {
      e.preventDefault();
      return;
    }
    if (isTauri) {
      e.preventDefault();
      try {
        await invoke("open_contact", digits ? { kind: "whatsapp_to", number: `${digits}|${message}` } : { kind: "whatsapp_share", number: message });
      } catch (err) {
        toast.error(err);
        return;
      }
    }
    toast.info(tl("WhatsApp est ouvert : vérifiez, puis appuyez sur Envoyer."));
    if (create) {
      try {
        await api.saveCustomer(null, { name: name.trim(), phone: full });
        toast.success(tl("Fiche client créée."));
      } catch (err) {
        toast.error(err);
      }
    }
    onOpened?.(full);
    onClose();
  };

  return (
    <Modal
      title={<><MessageCircle size={18} />  {title}</>}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <a
            className={`btn btn-primary ${ready ? "" : "disabled"}`}
            aria-disabled={!ready}
            href={ready ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : undefined}
            target="_blank"
            rel="noreferrer"
            onClick={open}
          >
            <MessageCircle size={16} />  {tl("Ouvrir WhatsApp")}</a>
        </>
      }
    >
      <div className="wa-form">
      <Field
        label={phoneLabel ?? tl("Numéro WhatsApp du client")}
        hint={!ok ? tl("Numéro incomplet.") : full ? tl("Message pour le {0}", [showPhone(full)]) : tl("Vide : vous choisirez le contact dans WhatsApp.")}
      >
        <input type="tel" inputMode="tel" value={number} onChange={(e) => setNumber(e.target.value)} placeholder={tl("Ex. 70 00 00 00")} autoFocus={!phone} />
      </Field>
      {walkIn && (
        <div className="wa-walkin">
          <label className="check">
            <input type="checkbox" checked={create} onChange={(e) => setCreate(e.target.checked)} />  {tl("Créer sa fiche client avec ce numéro")}
          </label>
          {create ? (
            <Field label={tl("Nom complet *")}><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          ) : (
            <p className="muted small">{tl("Sinon, ce numéro n'est pas gardé.")}</p>
          )}
        </div>
      )}
      {children}
      {editable ? (
        <Field label={tl("Message")}><textarea rows={7} value={draft} onChange={(e) => setDraft(e.target.value)} /></Field>
      ) : (
        <div className="wa-preview" aria-label={tl("Message")}>{text.replace(/\*/g, "")}</div>
      )}
      {tooLong && <div className="alert alert-warning">{tl("Message trop long pour WhatsApp : raccourcissez-le.")}</div>}
      </div>
    </Modal>
  );
}

/** Bouton « Envoyer par WhatsApp » : l'icône seule dans un tableau. */
export function WhatsAppButton({ onClick, icon }: { onClick: () => void; icon?: boolean }) {
  return icon ? (
    <button className="icon-btn" title={tl("Envoyer par WhatsApp")} onClick={onClick}><MessageCircle size={16} /></button>
  ) : (
    <button className="btn" onClick={onClick}><MessageCircle size={16} />  {tl("Envoyer par WhatsApp")}</button>
  );
}

export function TicketWhatsApp({ sale, onClose }: { sale: Sale; onClose: () => void }) {
  const { settings } = useApp();
  return (
    <WhatsAppSendModal
      title={tl("Ticket par WhatsApp")}
      text={ticketText(sale, settings, whatsappBudget())}
      phone={sale.customer_phone}
      walkIn={!sale.customer_id}
      onClose={onClose}
    />
  );
}

export function ReturnWhatsApp({ ret, onClose }: { ret: SaleReturn; onClose: () => void }) {
  const { settings } = useApp();
  return <WhatsAppSendModal title={tl("Retour par WhatsApp")} text={returnText(ret, settings, whatsappBudget())} phone={ret.customer_phone} onClose={onClose} />;
}

export function CreditNoteWhatsApp({ note, onClose }: { note: CreditNote; onClose: () => void }) {
  const { settings } = useApp();
  return <WhatsAppSendModal title={tl("Avoir par WhatsApp")} text={creditNoteText(note, settings)} phone={note.customer_phone} onClose={onClose} />;
}

/** Bilan d'une caisse clôturée, sans la marge. */
export function ZWhatsApp({ data, onClose }: { data: ZData; onClose: () => void }) {
  const { settings } = useApp();
  return (
    <WhatsAppSendModal title={tl("Envoyer le bilan")} text={zText(data, settings)} phone={settings.summary_phone} phoneLabel={tl("Numéro WhatsApp qui reçoit le bilan")} onClose={onClose}>
      {!settings.summary_phone && <p className="muted small">{tl("Pour ne plus le taper : Paramètres → Ventes → Messages WhatsApp.")}</p>}
    </WhatsAppSendModal>
  );
}

/** Bilan de la journée, avec la marge (administrateur). */
export function DaySummaryModal({ onClose }: { onClose: () => void }) {
  const { settings, toast } = useApp();
  const today = isoDate();
  // Après minuit, on envoie encore le bilan de la veille.
  const [date, setDate] = useState(() => (new Date().getHours() < 5 ? isoDate(new Date(Date.now() - 86_400_000)) : today));
  const [data, setData] = useState<DaySummary | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    api.daySummary(date).then((d) => live && setData(d)).catch((e) => { toast.error(e); if (live) onClose(); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);
  if (!data) return <Modal title={tl("Envoyer le bilan")} onClose={onClose} width={520}><Loading /></Modal>;
  return (
    <WhatsAppSendModal
      key={date}
      title={tl("Envoyer le bilan")}
      text={dayText(data, settings, date === today)}
      phone={settings.summary_phone}
      phoneLabel={tl("Numéro WhatsApp qui reçoit le bilan")}
      onClose={onClose}
    >
      <Field label={tl("Journée")}><input type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
      {!settings.summary_phone && <p className="muted small">{tl("Pour ne plus le taper : Paramètres → Ventes → Messages WhatsApp.")}</p>}
    </WhatsAppSendModal>
  );
}

/** Rappel de dette : dernières opérations sous les yeux, texte modifiable, avertissement si le rappel est récent. */
export function DebtReminderModal({ customer, onClose, onDone }: { customer: Customer; onClose: () => void; onDone: () => void }) {
  const { settings, toast } = useApp();
  const [lines, setLines] = useState<StatementLine[] | null>(null);
  const [keep, setKeep] = useState(true);
  useEffect(() => {
    api.customerStatement(customer.id).then(setLines).catch(() => setLines([]));
  }, [customer.id]);
  const { lastCredit, lastPayment } = useMemo(
    () => ({ lastCredit: lines?.find((l) => l.kind === "sale" && l.debt_change > 0), lastPayment: lines?.find((l) => l.kind === "payment") }),
    [lines],
  );
  const days = customer.reminded_at ? Math.floor((Date.now() - new Date(customer.reminded_at.replace(" ", "T")).getTime()) / 86_400_000) : null;

  const opened = async (phone: string) => {
    try {
      if (!customer.phone && phone && keep) {
        const { name, email, address, notes, credit_limit, wholesale } = customer;
        await api.saveCustomer(customer.id, { name, phone, email, address, notes, credit_limit, wholesale });
      }
      await api.customerReminded(customer.id);
    } catch (e) {
      toast.error(e);
    }
    onDone();
  };

  return (
    <WhatsAppSendModal title={tl("Rappeler une dette")} text={debtText(customer, settings)} phone={customer.phone} editable onOpened={opened} onClose={onClose}>
      {!customer.phone && (
        <label className="check">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />  {tl("Enregistrer ce numéro dans la fiche du client")}
        </label>
      )}
      {days !== null && days < 7 && (
        <div className="alert alert-warning">
          {days <= 0 ? tl("Ce client a déjà été rappelé aujourd'hui.") : tl("Ce client a déjà été rappelé il y a {0} jour(s) : mieux vaut attendre une semaine.", [days])}
        </div>
      )}
      <div className="wa-facts">
        <div className="kv kv-strong"><span>{customer.name}</span><span className="text-danger">{money(customer.balance)}</span></div>
        <div className="kv"><span>{tl("Dernier achat à crédit")}</span><span>{lastCredit ? `${dateOnly(lastCredit.date)} · ${money(lastCredit.debt_change)}` : "—"}</span></div>
        <div className="kv"><span>{tl("Dernier versement")}</span><span>{lastPayment ? `${dateOnly(lastPayment.date)} · ${money(lastPayment.total)}` : "—"}</span></div>
        <div className="kv"><span>{tl("Dernier rappel")}</span><span>{customer.reminded_at ? dateOnly(customer.reminded_at) : tl("aucun")}</span></div>
      </div>
    </WhatsAppSendModal>
  );
}
