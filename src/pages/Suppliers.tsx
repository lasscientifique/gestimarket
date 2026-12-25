import { useCallback, useEffect, useState } from "react";
import { Plus, Search, Pencil, Archive, HandCoins, Phone, Mail } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { SupplierSheet } from "../components/SupplierSheet";
import { Badge, Empty, Field, Modal, PageHeader } from "../components/ui";
import { dateOnly, isoDate, money } from "../lib/format";
import type { Supplier } from "../types";
import { tl } from "../lib/i18n";

export default function SuppliersPage() {
  const { toast, confirm, askPin } = useApp();
  const [list, setList] = useState<Supplier[]>([]);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Supplier | "new" | null>(null);
  const [sheet, setSheet] = useState<Supplier | null>(null);
  const owed = list.reduce((s, x) => s + (x.owed ?? 0), 0);

  const load = useCallback(() => api.listSuppliers(search).then(setList).catch(toast.error), [search, toast]);
  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [load]);

  const archive = async (s: Supplier) => {
    if (!(await confirm({ title: tl("Archiver le fournisseur"), message: tl("Archiver « {0} » ?", [s.name]), danger: true, confirmLabel: tl("Archiver") }))) return;
    try {
      const pin = await askPin({ title: tl("Archiver le fournisseur"), level: "manager" });
      if (!pin) return;
      await api.archiveSupplier(s.id, pin);
      load();
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="page">
      <PageHeader
        help="suppliers" title={tl("Fournisseurs")} subtitle={tl("{0} fournisseur(s)", [list.length])} actions={<button className="btn btn-primary" onClick={() => setEditing("new")}><Plus size={16} />  {tl("Nouveau fournisseur")}</button>} />
      <div className="toolbar">
        <div className="search-box"><Search size={16} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tl("Nom, contact ou téléphone…")} /></div>
        <div className="spacer" />
        {owed > 0 && <span className="muted">{tl("Vous devez en tout :")} <strong>{money(owed)}</strong></span>}
      </div>
      <div className="card no-pad">
        {list.length === 0 ? (
          <Empty title={tl("Aucun fournisseur")} />
        ) : (
          <table className="table">
            <thead><tr><th>{tl("Fournisseur")}</th><th>{tl("Contact")}</th><th>{tl("Coordonnées")}</th><th className="num">{tl("Produits")}</th><th className="num">{tl("Total des achats")}</th><th className="num">{tl("Vous lui devez")}</th><th></th></tr></thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id} onDoubleClick={() => setSheet(s)}>
                  <td><button className="link-btn" onClick={() => setSheet(s)}>{s.name}</button>{s.address && <div className="muted small">{s.address}</div>}</td>
                  <td>{s.contact ?? <span className="muted">—</span>}</td>
                  <td className="small">
                    {s.phone && <div><Phone size={12} /> {s.phone}</div>}
                    {s.email && <div><Mail size={12} /> {s.email}</div>}
                  </td>
                  <td className="num">{s.product_count}</td>
                  <td className="num">{money(s.purchases_total)}</td>
                  <td className="num">
                    {s.owed ? <Badge tone={s.next_due && s.next_due < isoDate() ? "danger" : "warning"}>{money(s.owed)}</Badge> : s.advance ? <span className="muted">{tl("avance {0}", [money(s.advance)])}</span> : <span className="muted">—</span>}
                    {!!s.owed && s.next_due && <div className="muted small">{tl("avant le {0}", [dateOnly(s.next_due)])}</div>}
                  </td>
                  <td className="actions">
                    <button className="icon-btn" title={tl("Compte du fournisseur")} onClick={() => setSheet(s)}><HandCoins size={16} /></button>
                    <button className="icon-btn" title={tl("Modifier")} onClick={() => setEditing(s)}><Pencil size={16} /></button>
                    <button className="icon-btn danger" onClick={() => archive(s)}><Archive size={16} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {sheet && <SupplierSheet id={sheet.id} name={sheet.name} onClose={() => { setSheet(null); load(); }} />}
      {editing && <SupplierForm supplier={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

function SupplierForm({ supplier, onClose, onSaved }: { supplier: Supplier | null; onClose: () => void; onSaved: () => void }) {
  const { toast } = useApp();
  const [f, setF] = useState({
    name: supplier?.name ?? "",
    contact: supplier?.contact ?? "",
    phone: supplier?.phone ?? "",
    email: supplier?.email ?? "",
    address: supplier?.address ?? "",
    notes: supplier?.notes ?? "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async () => {
    try {
      await api.saveSupplier(supplier?.id ?? null, f);
      toast.success(tl("Fournisseur enregistré."));
      onSaved();
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <Modal
      title={supplier ? tl("Modifier le fournisseur") : tl("Nouveau fournisseur")}
      onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{tl("Annuler")}</button><button className="btn btn-primary" disabled={!f.name.trim()} onClick={submit}>{tl("Enregistrer")}</button></>}
    >
      <div className="form-grid">
        <Field label={tl("Raison sociale *")} span={2}><input value={f.name} onChange={set("name")} autoFocus /></Field>
        <Field label={tl("Personne à contacter")}><input value={f.contact} onChange={set("contact")} /></Field>
        <Field label={tl("Téléphone")}><input value={f.phone} onChange={set("phone")} /></Field>
        <Field label={tl("E-mail")}><input value={f.email} onChange={set("email")} /></Field>
        <Field label={tl("Adresse")}><input value={f.address} onChange={set("address")} /></Field>
        <Field label={tl("Notes")} span={2}><textarea rows={2} value={f.notes} onChange={set("notes")} /></Field>
      </div>
    </Modal>
  );
}
