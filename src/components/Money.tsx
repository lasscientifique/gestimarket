// Éléments communs des écrans d'argent (0.48) : choix du mois, du moyen de paiement, annulation avec motif.
import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { tl } from "../lib/i18n";
import { monthLabel, shiftMonth, SOURCES, thisMonth } from "../lib/expenses";
import { currencySymbol, isoDate, money, toMinor } from "../lib/format";
import type { MoneySource, Supplier } from "../types";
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

// ───────────── Réception : payée en entier, en partie ou plus tard ─────────────

export interface PurchasePay {
  mode: "all" | "part" | "none";
  amount: string;
  source: MoneySource;
  invoice: string;
  due: string;
}

export const NEW_PAY: PurchasePay = { mode: "all", amount: "", source: "safe", invoice: "", due: "" };

/** Ce qui est envoyé avec la réception ; `null` si le montant payé dépasse le total. */
export function payInput(p: PurchasePay, total: number, hasSupplier: boolean) {
  const paid = !hasSupplier || p.mode === "all" ? total : p.mode === "none" ? 0 : toMinor(p.amount || "0");
  if (paid > total) return null;
  return {
    payment: { amount: paid, source: paid > 0 ? p.source : null },
    invoice_number: p.invoice.trim() || null,
    due_on: paid < total && p.due ? p.due : null,
  };
}

export function PurchasePayFields({ value, onChange, total, hasSupplier, supplier }: { value: PurchasePay; onChange: (p: PurchasePay) => void; total: number; hasSupplier: boolean; supplier?: Supplier }) {
  const set = (patch: Partial<PurchasePay>) => onChange({ ...value, ...patch });
  const mode = hasSupplier ? value.mode : "all";
  const left = mode === "all" ? 0 : total - (mode === "part" ? toMinor(value.amount || "0") : 0);
  return (
    <div className="pay-box">
      <div className="field">
        <span className="field-label">{tl("La marchandise est-elle payée ?")}</span>
        <div className="segmented">
          <button type="button" className={mode === "all" ? "active" : ""} onClick={() => set({ mode: "all" })}>{tl("Oui, en entier")}</button>
          <button type="button" className={mode === "part" ? "active" : ""} disabled={!hasSupplier} onClick={() => set({ mode: "part" })}>{tl("En partie")}</button>
          <button type="button" className={mode === "none" ? "active" : ""} disabled={!hasSupplier} onClick={() => set({ mode: "none" })}>{tl("Pas encore")}</button>
        </div>
        {!hasSupplier && <span className="field-hint">{tl("Pour payer plus tard, choisissez d'abord le fournisseur.")}</span>}
        {hasSupplier && !!supplier?.advance && <span className="field-hint">{tl("Vous avez déjà une avance de {0} chez ce fournisseur : elle paie d'abord ce qui reste.", [money(supplier.advance)])}</span>}
      </div>
      <div className="form-grid">
        {mode === "part" && (
          <Field label={tl("Montant payé ({0})", [currencySymbol()])} hint={left < 0 ? tl("C'est plus que le total de la réception.") : tl("Reste à payer : {0}", [money(left)])}>
            <input inputMode="decimal" value={value.amount} onChange={(e) => set({ amount: e.target.value })} />
          </Field>
        )}
        {mode !== "none" && <SourceField value={value.source} onChange={(source) => set({ source })} />}
        {mode !== "all" && (
          <Field label={tl("À payer avant le (facultatif)")} hint={tl("GestiMarket vous le rappelle sur le tableau de bord.")}>
            <input type="date" value={value.due} min={isoDate()} onChange={(e) => set({ due: e.target.value })} />
          </Field>
        )}
        <Field label={tl("N° de facture du fournisseur (facultatif)")}>
          <input value={value.invoice} onChange={(e) => set({ invoice: e.target.value })} />
        </Field>
      </div>
    </div>
  );
}
