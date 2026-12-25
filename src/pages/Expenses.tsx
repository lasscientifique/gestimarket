import { useCallback, useEffect, useState } from "react";
import { Ban, BellRing, Camera, Lock, Pencil, Plus, Tags, Wallet, CalendarRange } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { PeriodPicker, ReasonModal, SourceField } from "../components/Money";
import { Badge, Empty, Field, Loading, Modal, PageHeader, StatCard } from "../components/ui";
import { lastDay, monthLabel, PURPOSES, shiftMonth, sourceLabel, thisMonth, typeName } from "../lib/expenses";
import { currencySymbol, dateOnly, dateTime, isoDate, minorToInput, money, parseNumber, toMinor } from "../lib/format";
import { compressImage, pickImageFile } from "../lib/media";
import type { CashPurpose, Expense, ExpenseMonth, ExpenseReminder, ExpenseType, MoneySource, UnclassifiedOut } from "../types";
import { tl } from "../lib/i18n";

export default function ExpensesPage() {
  const { toast, user, askPin } = useApp();
  const isAdmin = user?.role === "admin";
  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState<ExpenseMonth | null>(null);
  const [types, setTypes] = useState<ExpenseType[]>([]);
  const [outs, setOuts] = useState<UnclassifiedOut[]>([]);
  const [filter, setFilter] = useState<number | null>(null);
  const [form, setForm] = useState<{ expense?: Expense; reminder?: ExpenseReminder } | null>(null);
  const [cancelling, setCancelling] = useState<Expense | null>(null);
  const [photo, setPhoto] = useState<{ title: string; src: string } | null>(null);
  const [modal, setModal] = useState<null | "types" | "classify">(null);

  const load = useCallback(() => {
    api.expensesMonth(month).then(setData).catch(toast.error);
    api.listExpenseTypes().then(setTypes).catch(toast.error);
    if (isAdmin) api.listUnclassifiedOuts(`${month}-01`, lastDay(month)).then(setOuts).catch(() => setOuts([]));
  }, [month, isAdmin, toast]);
  useEffect(load, [load]);

  const cancel = async (e: Expense, reason: string) => {
    try {
      const pin = await askPin({ title: tl("Annuler la dépense {0}", [e.number]), level: "manager", message: <>{typeName(e.type_name, e.type_code)} — <strong>{money(e.amount)}</strong></> });
      if (!pin) return;
      await api.cancelExpense(e.id, reason, pin);
      toast.success(tl("Dépense annulée."));
      setCancelling(null);
      load();
    } catch (err) {
      toast.error(err);
    }
  };
  const showPhoto = async (e: Expense) => {
    try {
      const src = await api.expensePhoto(e.id);
      if (src) setPhoto({ title: `${e.number} — ${typeName(e.type_name, e.type_code)}`, src });
    } catch (err) {
      toast.error(err);
    }
  };
  const stop = async (r: ExpenseReminder) => {
    try {
      await api.stopExpenseReminder(r.model_id);
      load();
    } catch (err) {
      toast.error(err);
    }
  };

  if (!data) return <Loading />;
  const items = data.items.filter((e) => filter === null || e.type_id === filter);
  const paid = data.by_type.filter((t) => t.in_profit);
  const max = Math.max(1, ...data.by_type.map((t) => t.amount));

  return (
    <div className="page">
      <PageHeader
        help="expenses"
        title={tl("Dépenses")}
        subtitle={tl("Loyer, salaires, électricité, transport… : tout ce que coûte la boutique, en dehors des marchandises.")}
        actions={
          <>
            {isAdmin && <button className="btn" onClick={() => setModal("types")}><Tags size={16} />  {tl("Types")}</button>}
            <button className="btn btn-primary" onClick={() => setForm({})}><Plus size={16} />  {tl("Nouvelle dépense")}</button>
          </>
        }
      />
      <div className="toolbar">
        <PeriodPicker value={month} onChange={(m) => { setMonth(m); setFilter(null); }} />
        <select value={filter ?? ""} onChange={(e) => setFilter(e.target.value ? Number(e.target.value) : null)} aria-label={tl("Type de dépense")}>
          <option value="">{tl("Tous les types")}</option>
          {[...new Map(data.items.map((e) => [e.type_id, e])).values()].map((e) => <option key={e.type_id} value={e.type_id}>{typeName(e.type_name, e.type_code)}</option>)}
        </select>
      </div>

      {data.reminders.length > 0 && (
        <div className="card reminder-card">
          <div className="card-header"><h3><BellRing size={16} /> {tl("À enregistrer pour {0}", [monthLabel(month)])}</h3></div>
          {data.reminders.map((r) => (
            <div key={r.model_id} className="reminder-row">
              <span><strong>{typeName(r.type_name, r.type_code)}</strong>{r.label && <span className="muted"> · {r.label}</span>}<br /><span className="muted small">{tl("la dernière fois : {0}", [money(r.amount)])}</span></span>
              <span className="row-end">
                <button className="btn btn-sm" onClick={() => stop(r)}>{tl("Ne plus rappeler")}</button>
                <button className="btn btn-sm btn-primary" onClick={() => setForm({ reminder: r })}>{tl("Enregistrer")}</button>
              </span>
            </div>
          ))}
        </div>
      )}
      {outs.length > 0 && (
        <div className="alert alert-warning">
          {tl("{0} sortie(s) de caisse sans usage connu ce mois-ci ({1}) : elles ne sont pas comptées dans le bénéfice.", [outs.length, money(outs.reduce((s, o) => s + o.amount, 0))])}{" "}
          <button className="link-btn" onClick={() => setModal("classify")}>{tl("Classer")}</button>
        </div>
      )}

      <div className="stats">
        <StatCard label={tl("Payé ce mois-là")} value={money(data.paid_total)} icon={<Wallet size={18} />} tone="accent" hint={tl("Argent sorti en {0}", [monthLabel(month)])} />
        <StatCard label={tl("Compte dans le bénéfice du mois")} value={money(data.counted_total)} icon={<CalendarRange size={18} />} hint={tl("Une dépense répartie ne compte que pour sa part.")} />
      </div>
      {data.private_hidden && <p className="muted small"><Lock size={12} /> {tl("Les dépenses privées (salaires) ne sont montrées qu'à l'administrateur : elles manquent dans ces totaux.")}</p>}

      {data.by_type.length > 0 && (
        <div className="card">
          <div className="card-header"><h3>{tl("Par type")}</h3></div>
          <div className="bars">
            {data.by_type.map((t) => (
              <div key={t.type_id} className="hbar">
                <div className="hbar-top">
                  <span className="type-share">{typeName(t.name, t.code)}{!t.in_profit && <span className="muted small">{tl("(hors bénéfice)")}</span>}</span>
                  <strong>{money(t.amount)}</strong>
                </div>
                <div className="hbar-track"><div className="hbar-fill" style={{ width: `${(t.amount / max) * 100}%`, opacity: t.in_profit ? 1 : 0.4 }} /></div>
              </div>
            ))}
          </div>
          {paid.length < data.by_type.length && <p className="muted small">{tl("La TVA reversée à l'État ne diminue pas le bénéfice : elle est déjà retirée des ventes.")}</p>}
        </div>
      )}

      <div className="card no-pad">
        {items.length === 0 ? (
          <Empty title={tl("Aucune dépense ce mois-là")}>{tl("Ajoutez le loyer, l'électricité, les salaires… pour connaître votre vrai bénéfice.")}</Empty>
        ) : (
          <table className="table">
            <thead><tr><th>{tl("Date")}</th><th>{tl("Dépense")}</th><th>{tl("Payé avec")}</th><th className="num">{tl("Montant")}</th><th className="num">{tl("Compte ce mois-là")}</th><th>{tl("Saisi par")}</th><th></th></tr></thead>
            <tbody>
              {items.map((e) => (
                <tr key={e.id} className={e.cancelled_at ? "row-cancelled" : ""}>
                  <td className="nowrap">{dateOnly(e.spent_on)}<div className="muted small mono">{e.number}</div></td>
                  <td>
                    <strong>{typeName(e.type_name, e.type_code)}</strong> {e.private && <Badge><Lock size={11} /> {tl("Privé")}</Badge>}
                    {e.note && <div className="muted small">{e.note}</div>}
                    {e.months > 1 && <div className="muted small">{tl("{0} mois : {1} à {2}", [e.months, monthLabel(e.first_month, true), monthLabel(shiftMonth(e.first_month, e.months - 1), true)])}</div>}
                    {e.cancelled_at && <div className="text-danger small">{tl("Annulée : {0}", [e.cancel_reason ?? ""])}</div>}
                  </td>
                  <td>{sourceLabel(e.source)}</td>
                  <td className="num"><strong>{money(e.amount)}</strong></td>
                  <td className="num">{e.cancelled_at ? "—" : money(e.counted)}</td>
                  <td>{e.user_name}</td>
                  <td className="actions">
                    {e.has_photo && <button className="icon-btn" title={tl("Voir le reçu")} onClick={() => showPhoto(e)}><Camera size={16} /></button>}
                    {!e.cancelled_at && <button className="icon-btn" title={tl("Modifier")} onClick={() => setForm({ expense: e })}><Pencil size={16} /></button>}
                    {e.can_cancel && <button className="icon-btn danger" title={tl("Annuler")} onClick={() => setCancelling(e)}><Ban size={16} /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {form && <ExpenseForm types={types} {...form} onClose={() => setForm(null)} onSaved={() => { setForm(null); load(); }} />}
      {cancelling && (
        <ReasonModal title={tl("Annuler la dépense {0}", [cancelling.number])} confirmLabel={tl("Annuler la dépense")} onClose={() => setCancelling(null)} onConfirm={(r) => cancel(cancelling, r)}>
          <p>
            {typeName(cancelling.type_name, cancelling.type_code)} — <strong>{money(cancelling.amount)}</strong>.{" "}
            {cancelling.source === "till" ? tl("L'argent est remis dans la caisse ouverte.") : tl("Elle reste visible dans la liste, barrée.")}
          </p>
        </ReasonModal>
      )}
      {photo && <Modal title={photo.title} onClose={() => setPhoto(null)} width={560}><img className="receipt-photo" src={photo.src} alt={tl("Reçu")} /></Modal>}
      {modal === "types" && <TypesModal onClose={() => { setModal(null); load(); }} />}
      {modal === "classify" && <ClassifyModal outs={outs} types={types} onClose={() => { setModal(null); load(); }} />}
    </div>
  );
}

/** Choix du type ; les types que la boutique n'utilise plus restent montrés sur leurs anciennes dépenses. */
function TypeSelect({ types, value, onChange, keep }: { types: ExpenseType[]; value: number | null; onChange: (id: number | null) => void; keep?: { id: number; label: string } }) {
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">{tl("— Choisir —")}</option>
      {keep && !types.some((t) => t.id === keep.id) && <option value={keep.id}>{keep.label}</option>}
      {types.map((t) => <option key={t.id} value={t.id}>{typeName(t.name, t.code)}</option>)}
    </select>
  );
}

function ExpenseForm({ types, expense, reminder, onClose, onSaved }: { types: ExpenseType[]; expense?: Expense; reminder?: ExpenseReminder; onClose: () => void; onSaved: () => void }) {
  const { toast } = useApp();
  const [typeId, setTypeId] = useState<number | null>(expense?.type_id ?? reminder?.type_id ?? null);
  const [amount, setAmount] = useState(expense ? minorToInput(expense.amount) : reminder ? minorToInput(reminder.amount) : "");
  const [date, setDate] = useState(expense?.spent_on ?? isoDate());
  const [source, setSource] = useState<MoneySource>(reminder && reminder.source !== "till" ? reminder.source : "safe");
  const [note, setNote] = useState(expense?.note ?? reminder?.label ?? "");
  const [months, setMonths] = useState(String(expense?.months ?? reminder?.months ?? 1));
  const [first, setFirst] = useState(expense?.first_month ?? reminder?.month ?? thisMonth());
  const [remind, setRemind] = useState(false);
  const [photo, setPhoto] = useState<{ mime: string; data: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const count = Math.max(1, Math.round(parseNumber(months) || 1));
  const minor = expense ? expense.amount : toMinor(amount || "0");
  const type = types.find((t) => t.id === typeId);
  const start = date.slice(0, 7) || thisMonth();
  const choices = Array.from({ length: 25 }, (_, i) => shiftMonth(start, i - 12));
  if (!choices.includes(first)) choices.push(first);

  const addPhoto = async () => {
    try {
      const file = await pickImageFile();
      // Assez grande pour relire un reçu, assez légère pour la sauvegarde.
      if (file) setPhoto(await compressImage(file, 1100));
    } catch (e) {
      toast.error(e);
    }
  };
  const submit = async () => {
    if (!typeId) return toast.error(tl("Choisissez un type de dépense."));
    setBusy(true);
    try {
      const common = { type_id: typeId, first_month: first, months: count, note: note.trim() || null };
      if (expense) await api.updateExpense(expense.id, common);
      else await api.createExpense({ ...common, amount: minor, spent_on: date, source, photo, model_id: reminder?.model_id ?? null, remind });
      toast.success(tl("Dépense enregistrée."));
      onSaved();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={expense ? tl("Modifier la dépense {0}", [expense.number]) : tl("Nouvelle dépense")}
      onClose={onClose}
      width={600}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || !typeId || minor <= 0} onClick={submit}>{tl("Enregistrer")}</button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={tl("Type de dépense")} hint={type && !type.in_profit ? tl("La TVA reversée à l'État ne diminue pas le bénéfice : elle est déjà retirée des ventes.") : undefined}>
          <TypeSelect types={types} value={typeId} onChange={setTypeId} keep={expense && { id: expense.type_id, label: typeName(expense.type_name, expense.type_code) }} />
        </Field>
        {expense ? (
          <Field label={tl("Montant")} hint={tl("Pour changer le montant, annulez la dépense et refaites-la.")}><input value={money(expense.amount)} disabled /></Field>
        ) : (
          <Field label={tl("Montant payé ({0})", [currencySymbol()])}><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        )}
        {!expense && (
          <>
            <Field label={tl("Date du paiement")}>
              <input type="date" value={date} max={isoDate()} onChange={(e) => { setDate(e.target.value); if (!reminder && e.target.value) setFirst(e.target.value.slice(0, 7)); }} />
            </Field>
            <SourceField value={source} onChange={setSource} />
          </>
        )}
        <Field label={tl("Pour combien de mois ?")} hint={tl("Ex. 3 pour un loyer payé d'avance, 24 pour un frigo.")}>
          <input inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value)} />
        </Field>
        <Field label={count > 1 ? tl("À partir de") : tl("Compte pour le mois de")}>
          <select value={first} onChange={(e) => setFirst(e.target.value)}>
            {choices.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select>
        </Field>
        {count > 1 && minor > 0 && (
          <p className="muted small span-2">{tl("Environ {0} par mois, de {1} à {2}.", [money(Math.round(minor / count)), monthLabel(first), monthLabel(shiftMonth(first, count - 1))])}</p>
        )}
        <Field label={tl("Note (facultatif)")} span={2}><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={tl("Ex. boutique du marché, facture de novembre…")} /></Field>
      </div>
      {!expense && (
        <div className="expense-extra">
          <button type="button" className="btn btn-sm" onClick={addPhoto}><Camera size={14} />  {photo ? tl("Changer la photo") : tl("Photo du reçu (facultatif)")}</button>
          {photo && <img src={`data:${photo.mime};base64,${photo.data}`} alt={tl("Reçu")} />}
          {!reminder && (
            <label className="check">
              <input type="checkbox" checked={remind} onChange={(e) => setRemind(e.target.checked)} />
              {count > 1 ? tl("Me le rappeler quand ces mois seront passés") : tl("Me le rappeler chaque mois")}
            </label>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Types de dépenses de la boutique (administrateur) : renommer, rendre privé, ne plus proposer. */
function TypesModal({ onClose }: { onClose: () => void }) {
  const { toast } = useApp();
  const [list, setList] = useState<ExpenseType[]>([]);
  const [name, setName] = useState("");
  const load = useCallback(() => api.listExpenseTypes(true).then(setList).catch(toast.error), [toast]);
  useEffect(() => { load(); }, [load]);
  const save = async (t: ExpenseType | null, patch: Partial<ExpenseType>) => {
    try {
      const next = { name: "", private: false, active: true, ...t, ...patch };
      await api.saveExpenseType(t?.id ?? null, { name: next.name, private: next.private, active: next.active });
      setName("");
    } catch (e) {
      toast.error(e);
    }
    load();
  };
  return (
    <Modal title={tl("Types de dépenses")} onClose={onClose} width={620} footer={<button className="btn btn-primary" onClick={onClose}>{tl("Terminé")}</button>}>
      <p className="muted small">{tl("« Privé » : seul l'administrateur voit ces dépenses (salaires). « Proposé » : le type apparaît dans les listes.")}</p>
      <div className="type-rows">
        {list.map((t) => (
          <div key={`${t.id}-${t.name}`} className="type-row">
            <input
              defaultValue={typeName(t.name, t.code)}
              aria-label={tl("Nom du type")}
              onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== typeName(t.name, t.code) && save(t, { name: e.target.value.trim() })}
            />
            <label className="check"><input type="checkbox" checked={t.private} onChange={(e) => save(t, { private: e.target.checked })} />{tl("Privé")}</label>
            <label className="check"><input type="checkbox" checked={t.active} onChange={(e) => save(t, { active: e.target.checked })} />{tl("Proposé")}</label>
          </div>
        ))}
      </div>
      <div className="type-row type-new">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={tl("Nouveau type, ex. Gardien")} onKeyDown={(e) => e.key === "Enter" && name.trim() && save(null, { name })} />
        <button className="btn" disabled={!name.trim()} onClick={() => save(null, { name })}><Plus size={15} />  {tl("Ajouter")}</button>
      </div>
    </Modal>
  );
}

/** Anciennes sorties de caisse : dire à quoi elles ont servi (administrateur). */
function ClassifyModal({ outs, types, onClose }: { outs: UnclassifiedOut[]; types: ExpenseType[]; onClose: () => void }) {
  const [done, setDone] = useState<number[]>([]);
  const left = outs.filter((o) => !done.includes(o.id));
  return (
    <Modal title={tl("Sorties de caisse à classer")} onClose={onClose} width={820} footer={<button className="btn btn-primary" onClick={onClose}>{tl("Terminé")}</button>}>
      <p className="muted small">{tl("Seules les dépenses diminuent le bénéfice. Un paiement de fournisseur classé ici ne change pas ce que vous lui devez.")}</p>
      {left.length === 0 ? <Empty title={tl("Tout est classé")} /> : left.map((o) => <ClassifyRow key={o.id} out={o} types={types} onDone={() => setDone((d) => [...d, o.id])} />)}
    </Modal>
  );
}

function ClassifyRow({ out, types, onDone }: { out: UnclassifiedOut; types: ExpenseType[]; onDone: () => void }) {
  const { toast } = useApp();
  const [purpose, setPurpose] = useState<CashPurpose>("expense");
  const [typeId, setTypeId] = useState<number | null>(null);
  const save = async () => {
    try {
      await api.classifyCashOut({ movement_id: out.id, purpose, type_id: purpose === "expense" ? typeId : null, months: null });
      onDone();
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <div className="classify-row">
      <div><strong>{money(out.amount)}</strong> — {out.reason}<div className="muted small">{dateTime(out.created_at)} · {out.user_name ?? "—"}</div></div>
      <div className="classify-choice">
        <select value={purpose} onChange={(e) => setPurpose(e.target.value as CashPurpose)} aria-label={tl("À quoi sert cette sortie ?")}>
          {PURPOSES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        {purpose === "expense" && <TypeSelect types={types} value={typeId} onChange={setTypeId} />}
        <button className="btn btn-sm btn-primary" disabled={purpose === "expense" && !typeId} onClick={save}>{tl("Classer")}</button>
      </div>
    </div>
  );
}
