import { useCallback, useEffect, useState } from "react";
import { Ban, HandCoins, Undo2, Wallet } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { sourceLabel } from "../lib/expenses";
import { currencySymbol, dateOnly, dateTime, isoDate, minorToInput, money, toMinor } from "../lib/format";
import type { MoneySource, SupplierEntry, SupplierStatement } from "../types";
import { tl } from "../lib/i18n";
import { ReasonModal, SourceField } from "./Money";
import { Badge, Empty, Field, Loading, Modal, StatCard } from "./ui";

const KINDS: Record<SupplierEntry["kind"], { label: string; tone: "warning" | "success" | "info" | "default" }> = {
  opening: { label: tl("Dette de départ"), tone: "warning" },
  purchase: { label: tl("Réception"), tone: "warning" },
  payment: { label: tl("Paiement"), tone: "success" },
  return: { label: tl("Marchandise rendue"), tone: "info" },
  refund: { label: tl("Argent rendu par le fournisseur"), tone: "default" },
};

/** Compte d'un fournisseur : ce que la boutique doit, l'historique, payer. */
export function SupplierSheet({ id, name, onClose }: { id: number; name: string; onClose: () => void }) {
  const { toast, askPin } = useApp();
  const [s, setS] = useState<SupplierStatement | null>(null);
  const [form, setForm] = useState<null | "payment" | "opening" | "refund">(null);
  const [cancelling, setCancelling] = useState<SupplierEntry | null>(null);
  const load = useCallback(() => api.supplierStatement(id).then(setS).catch((e) => { toast.error(e); onClose(); }), [id, toast, onClose]);
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const cancel = async (e: SupplierEntry, reason: string) => {
    try {
      const pin = await askPin({ title: tl("Annuler {0}", [e.number]), level: "manager", message: <>{KINDS[e.kind].label} — <strong>{money(e.amount)}</strong></> });
      if (!pin) return;
      setS(await api.cancelSupplierEntry(e.id, reason, pin));
      toast.success(tl("Ligne annulée."));
      setCancelling(null);
    } catch (err) {
      toast.error(err);
    }
  };

  return (
    <Modal
      title={name}
      onClose={onClose}
      width={820}
      footer={
        s && (
          <>
            {!s.has_opening && <button className="btn" onClick={() => setForm("opening")}>{tl("Dette de départ")}</button>}
            {s.advance > 0 && <button className="btn" onClick={() => setForm("refund")}><Undo2 size={16} />  {tl("Il m'a rendu de l'argent")}</button>}
            <button className="btn btn-primary" onClick={() => setForm("payment")}><HandCoins size={16} />  {tl("Payer")}</button>
          </>
        )
      }
    >
      {!s ? (
        <Loading />
      ) : (
        <>
          <div className="stats">
            <StatCard label={tl("Vous lui devez")} value={money(s.owed)} tone={s.owed ? "warning" : "default"} icon={<HandCoins size={18} />} />
            {s.advance > 0 && <StatCard label={tl("Avance déjà payée")} value={money(s.advance)} icon={<Wallet size={18} />} hint={tl("Utilisée à la prochaine réception.")} />}
          </div>
          {s.entries.length === 0 ? (
            <Empty title={tl("Aucun mouvement")}>{tl("Les réceptions et les paiements de ce fournisseur apparaîtront ici. Vous lui deviez déjà de l'argent ? Touchez « Dette de départ ».")}</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table compact ledger">
                <thead><tr><th>{tl("Date")}</th><th>{tl("Opération")}</th><th className="num">{tl("Montant")}</th><th className="num">{tl("Vous devez")}</th><th></th></tr></thead>
                <tbody>
                  {s.entries.map((e) => (
                    <tr key={`${e.kind}-${e.id}`} className={e.cancelled_at ? "row-cancelled" : ""}>
                      <td className="nowrap l-date">{dateTime(e.date)}<div className="muted small mono">{e.number}</div></td>
                      <td className="l-op">
                        <Badge tone={KINDS[e.kind].tone}>{KINDS[e.kind].label}</Badge>
                        {e.source && <span className="muted small"> {sourceLabel(e.source)}</span>}
                        {e.note && <div className="muted small">{e.note}</div>}
                        {e.left > 0 && (
                          <div className={`small ${e.due_on && e.due_on < isoDate() ? "text-danger" : "muted"}`}>
                            {e.due_on ? tl("Reste {0}, à payer avant le {1}", [money(e.left), dateOnly(e.due_on)]) : tl("Reste {0}", [money(e.left)])}
                          </div>
                        )}
                        {e.cancelled_at && <div className="text-danger small">{tl("Annulée : {0}", [e.cancel_reason ?? ""])}</div>}
                      </td>
                      <td className="num l-amount">{e.kind === "payment" || e.kind === "return" ? "-" : ""}{money(e.amount)}</td>
                      <td className="num l-owed" data-label={tl("Vous devez")}>{e.cancelled_at ? "—" : e.balance < 0 ? <span className="muted">{tl("avance {0}", [money(-e.balance)])}</span> : <strong>{money(e.balance)}</strong>}</td>
                      <td className="actions">{e.can_cancel && <button className="icon-btn danger" title={tl("Annuler")} onClick={() => setCancelling(e)}><Ban size={16} /></button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted small">{tl("Chaque paiement règle d'abord la dette la plus ancienne. Payer un fournisseur ne change pas le bénéfice : c'est la vente qui le fait.")}</p>
        </>
      )}
      {form && s && <EntryForm kind={form} statement={s} onClose={() => setForm(null)} onSaved={(x) => { setForm(null); setS(x); }} />}
      {cancelling && (
        <ReasonModal title={tl("Annuler {0}", [cancelling.number])} confirmLabel={tl("Annuler cette ligne")} onClose={() => setCancelling(null)} onConfirm={(r) => cancel(cancelling, r)}>
          <p>
            {KINDS[cancelling.kind].label} — <strong>{money(cancelling.amount)}</strong>.{" "}
            {cancelling.source === "till" ? tl("L'argent est remis dans la caisse ouverte.") : tl("Elle reste visible dans la liste, barrée.")}
          </p>
        </ReasonModal>
      )}
    </Modal>
  );
}

function EntryForm({ kind, statement, onClose, onSaved }: { kind: "payment" | "opening" | "refund"; statement: SupplierStatement; onClose: () => void; onSaved: (s: SupplierStatement) => void }) {
  const { toast, askPin } = useApp();
  const [amount, setAmount] = useState(kind === "payment" && statement.owed ? minorToInput(statement.owed) : kind === "refund" ? minorToInput(statement.advance) : "");
  const [source, setSource] = useState<MoneySource>("safe");
  const [due, setDue] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const minor = toMinor(amount || "0");
  const title = kind === "payment" ? tl("Payer {0}", [statement.supplier_name]) : kind === "opening" ? tl("Dette de départ") : tl("Argent rendu par le fournisseur");
  const submit = async () => {
    setBusy(true);
    try {
      const pin = await askPin({ title, level: "manager", message: <>{statement.supplier_name} — <strong>{money(minor)}</strong></> });
      if (!pin) return;
      const s = await api.addSupplierEntry(
        { supplier_id: statement.supplier_id, kind, amount: minor, source: kind === "opening" ? null : source, due_on: kind === "opening" && due ? due : null, note: note.trim() || null },
        pin,
      );
      toast.success(kind === "payment" ? tl("Paiement enregistré.") : tl("Enregistré."));
      onSaved(s);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || minor <= 0} onClick={submit}>{tl("Enregistrer")}</button>
        </>
      }
    >
      <div className="form-grid one">
        {kind === "opening" && <p className="muted small">{tl("Ce que vous deviez déjà à ce fournisseur avant d'utiliser cette page. Les anciennes réceptions sont comptées comme payées.")}</p>}
        <Field
          label={tl("Montant ({0})", [currencySymbol()])}
          hint={kind === "payment" ? (minor > statement.owed ? tl("Vous lui devez {0} : le reste devient une avance.", [money(statement.owed)]) : tl("Il restera {0} à payer.", [money(statement.owed - minor)])) : undefined}
        >
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
        </Field>
        {kind !== "opening" && <SourceField value={source} onChange={setSource} label={kind === "refund" ? tl("Reçu dans") : undefined} />}
        {kind === "opening" && <Field label={tl("À payer avant le (facultatif)")}><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>}
        <Field label={tl("Note (facultatif)")}><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
