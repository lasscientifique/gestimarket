// Éléments communs des écrans d'argent (0.47) : choix du mois, du moyen de paiement, annulation avec motif.
import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { tl } from "../lib/i18n";
import { monthLabel, shiftMonth, SOURCES, thisMonth } from "../lib/expenses";
import type { MoneySource } from "../types";
import { Field, Modal } from "./ui";

/** Mois ou année affichés, avec les flèches ; jamais au-delà du présent. */
export function PeriodPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const year = value.length === 4;
  const move = (n: number) => onChange(year ? String(Number(value) + n) : shiftMonth(value, n));
  const last = value >= (year ? thisMonth().slice(0, 4) : thisMonth());
  return (
    <div className="period-picker">
      <button className="icon-btn" onClick={() => move(-1)} aria-label={year ? tl("Année précédente") : tl("Mois précédent")}><ChevronLeft size={18} /></button>
      <strong>{year ? value : monthLabel(value)}</strong>
      <button className="icon-btn" disabled={last} onClick={() => move(1)} aria-label={year ? tl("Année suivante") : tl("Mois suivant")}><ChevronRight size={18} /></button>
    </div>
  );
}

/** Avec quel argent c'est payé, hors du tiroir-caisse (enregistré par la personne qui tient la caisse). */
export function SourceField({ value, onChange, label = tl("Payé avec"), span }: { value: MoneySource; onChange: (s: MoneySource) => void; label?: string; span?: 2 }) {
  return (
    <Field label={label} span={span} hint={tl("Argent du tiroir : c'est la personne en caisse qui l'enregistre, avec « Entrée / sortie ».")}>
      <select value={value} onChange={(e) => onChange(e.target.value as MoneySource)}>
        {SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>
    </Field>
  );
}

/** Motif obligatoire avant une annulation ; le code PIN est demandé ensuite. */
export function ReasonModal({ title, children, confirmLabel, onClose, onConfirm }: { title: string; children: ReactNode; confirmLabel: string; onClose: () => void; onConfirm: (reason: string) => void | Promise<void> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    await onConfirm(reason.trim());
    setBusy(false);
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Retour")}</button>
          <button className="btn btn-danger" disabled={busy || !reason.trim()} onClick={submit}>{confirmLabel}</button>
        </>
      }
    >
      {children}
      <Field label={tl("Motif (obligatoire)")}>
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tl("Ex. erreur de saisie")} autoFocus />
      </Field>
    </Modal>
  );
}
