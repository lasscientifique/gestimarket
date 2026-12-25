import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2, Eye, Truck, Undo2 } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { HelpTip } from "../components/Help";
import { NEW_PAY, payInput, PurchasePayFields } from "../components/Money";
import { Badge, Empty, Field, Modal, PageHeader } from "../components/ui";
import { ProductPicker } from "../components/ProductPicker";
import { addDays, currencySymbol, dateOnly, dateTime, isoDate, minorToInput, money, parseNumber, qty, toMinor } from "../lib/format";
import type { Product, Purchase, Supplier, Variant } from "../types";
import { getLang, tl } from "../lib/i18n";
import { sellable } from "../components/Variants";
import { swatchStyle, variantLabel } from "../lib/variants";

export default function PurchasesPage() {
  const { toast } = useApp();
  const [list, setList] = useState<Purchase[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [from, setFrom] = useState(isoDate(addDays(new Date(), -90)));
  const [to, setTo] = useState(isoDate());
  const [supplierId, setSupplierId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [viewing, setViewing] = useState<Purchase | null>(null);
  const [returning, setReturning] = useState(false);

  const load = useCallback(() => {
    api.listPurchases({ from, to, supplier_id: supplierId ?? undefined }).then(setList).catch(toast.error);
  }, [from, to, supplierId, toast]);
  useEffect(load, [load]);
  // Avec la liste : une réception ou un paiement change ce que la boutique doit.
  useEffect(() => {
    api.listSuppliers().then(setSuppliers).catch(toast.error);
  }, [toast, list]);

  const total = list.reduce((s, p) => s + p.total - (p.returned_total ?? 0), 0);
  const left = list.reduce((s, p) => s + (p.left ?? 0), 0);

  return (
    <div className="page">
      <PageHeader
        help="purchases"
        title={tl("Achats / réceptions")}
        subtitle={tl("Enregistrez les livraisons fournisseurs : le stock et les coûts d'achat sont mis à jour automatiquement.")}
        actions={<button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} />  {tl("Nouvelle réception")}</button>}
      />
      <div className="toolbar">
        <label className="inline">{tl("Du")} <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="inline">{tl("au")} <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <select value={supplierId ?? ""} onChange={(e) => setSupplierId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">{tl("Tous les fournisseurs")}</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <div className="spacer" />
        <span className="muted">{tl("Total de la période :")} <strong>{money(total)}</strong>{left > 0 && <> · {tl("reste à payer :")} <strong>{money(left)}</strong></>}</span>
      </div>
      <div className="card no-pad">
        {list.length === 0 ? (
          <Empty title={tl("Aucune réception sur la période")} />
        ) : (
          <table className="table">
            <thead><tr><th>{tl("N°")}</th><th>{tl("Date")}</th><th>{tl("Fournisseur")}</th><th className="num">{tl("Montant")}</th><th className="num">{tl("Reste à payer")}</th><th className="num">{tl("Lignes")}</th><th>{tl("Saisi par")}</th><th></th></tr></thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id} onDoubleClick={() => api.getPurchase(p.id).then(setViewing)}>
                  <td><strong className="nowrap">{p.number}</strong>{p.invoice_number && <div className="muted small">{tl("Facture {0}", [p.invoice_number])}</div>}</td>
                  <td>{dateTime(p.created_at)}</td>
                  <td>{p.supplier_name ?? <span className="muted">—</span>}</td>
                  <td className="num"><strong>{money(p.total)}</strong>{!!p.returned_total && <div className="muted small">{tl("rendu : {0}", [money(p.returned_total)])}</div>}</td>
                  <td className="num"><LeftBadge p={p} /></td>
                  <td className="num">{p.items_count}</td>
                  <td>{p.user_name}</td>
                  <td className="actions"><button className="icon-btn" onClick={() => api.getPurchase(p.id).then(setViewing).catch(toast.error)}><Eye size={16} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {creating && <PurchaseForm suppliers={suppliers} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); load(); }} />}
      {viewing && (
        <Modal
          title={tl("Réception {0}", [viewing.number])}
          onClose={() => setViewing(null)}
          width={700}
          footer={
            viewing.items.some((i) => i.quantity > (i.returned_quantity ?? i.quantity)) && (
              <button className="btn" onClick={() => setReturning(true)}><Undo2 size={16} />  {tl("Rendre au fournisseur")}</button>
            )
          }
        >
          <div className="kv"><span>{tl("Date")}</span><span>{dateTime(viewing.created_at)}</span></div>
          <div className="kv"><span>{tl("Fournisseur")}</span><span>{viewing.supplier_name ?? "—"}</span></div>
          <div className="kv"><span>{tl("Saisi par")}</span><span>{viewing.user_name}</span></div>
          {viewing.invoice_number && <div className="kv"><span>{tl("Facture du fournisseur")}</span><span>{viewing.invoice_number}</span></div>}
          {viewing.note && <div className="kv"><span>{tl("Note")}</span><span>{viewing.note}</span></div>}
          {viewing.on_account && <div className="kv"><span>{tl("Reste à payer")}</span><span><LeftBadge p={viewing} /></span></div>}
          <table className="table compact" style={{ marginTop: 12 }}>
            <thead><tr><th>{tl("Produit")}</th><th className="num">{tl("Quantité")}</th><th className="num">{tl("Coût unitaire")}</th><th>{tl("Péremption")}</th><th className="num">{tl("Total")}</th></tr></thead>
            <tbody>
              {viewing.items.map((i) => (
                <tr key={i.id}><td>{i.product_name}</td><td className="num">{qty(i.quantity)}{!!i.returned_quantity && <div className="muted small">{tl("rendu : {0}", [qty(i.returned_quantity)])}</div>}</td><td className="num">{money(i.unit_cost)}</td><td>{i.expiry_date ? i.expiry_date.split("-").reverse().join("/") : "—"}</td><td className="num">{money(i.total)}</td></tr>
              ))}
            </tbody>
            <tfoot>
              <tr><td colSpan={4}>{tl("Total")}</td><td className="num"><strong>{money(viewing.total)}</strong></td></tr>
              {!!viewing.returned_total && <tr><td colSpan={4}>{tl("Rendu au fournisseur")}</td><td className="num">-{money(viewing.returned_total)}</td></tr>}
            </tfoot>
          </table>
        </Modal>
      )}
      {returning && viewing && <ReturnGoodsModal purchase={viewing} onClose={() => setReturning(false)} onSaved={(p) => { setReturning(false); setViewing(p); load(); }} />}
    </div>
  );
}

/** Reste à payer d'une réception, en rouge si la date prévue est passée. */
function LeftBadge({ p }: { p: Purchase }) {
  if (!p.on_account) return <span className="muted">—</span>;
  if (!p.left) return <Badge tone="success">{tl("Payée")}</Badge>;
  return (
    <>
      <Badge tone={p.due_on && p.due_on < isoDate() ? "danger" : "warning"}>{money(p.left)}</Badge>
      {p.due_on && <div className="muted small">{tl("avant le {0}", [dateOnly(p.due_on)])}</div>}
    </>
  );
}

/** Marchandise rendue au fournisseur, ou réception mal saisie : le stock et la dette diminuent. */
function ReturnGoodsModal({ purchase, onClose, onSaved }: { purchase: Purchase; onClose: () => void; onSaved: (p: Purchase) => void }) {
  const { toast, askPin } = useApp();
  const [qties, setQties] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const lines = purchase.items.map((i) => ({ item: i, max: i.quantity - (i.returned_quantity ?? 0), n: parseNumber(qties[i.id] ?? "") || 0 })).filter((l) => l.max > 0);
  const chosen = lines.filter((l) => l.n > 0);
  const over = chosen.some((l) => l.n > l.max);
  const total = chosen.reduce((s, l) => s + Math.round(l.n * l.item.unit_cost), 0);
  const submit = async () => {
    setBusy(true);
    try {
      const pin = await askPin({ title: tl("Rendre au fournisseur"), level: "manager", message: <>{tl("{0} produit(s) sortent du stock.", [chosen.length])} <strong>{money(total)}</strong></> });
      if (!pin) return;
      const p = await api.returnPurchase({ purchase_id: purchase.id, items: chosen.map((l) => ({ purchase_item_id: l.item.id, quantity: l.n })), reason: reason.trim() }, pin);
      toast.success(tl("Retour enregistré : le stock est corrigé."));
      onSaved(p);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={tl("Rendre au fournisseur : {0}", [purchase.number])}
      onClose={onClose}
      width={600}
      footer={
        <>
          <span className="muted" style={{ marginRight: "auto" }}>{tl("Total :")} <strong>{money(total)}</strong></span>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || !chosen.length || over || !reason.trim()} onClick={submit}>{tl("Rendre")}</button>
        </>
      }
    >
      <p className="muted small">
        {purchase.on_account
          ? tl("Ce que vous devez à ce fournisseur diminue. Si tout était déjà payé, cela devient une avance chez lui.")
          : purchase.supplier_id
            ? tl("Cette réception était déjà payée : la valeur rendue devient une avance chez ce fournisseur.")
            : tl("Seul le stock change : cette réception n'a pas de fournisseur.")}
      </p>
      <table className="table compact">
        <thead><tr><th>{tl("Produit")}</th><th className="num">{tl("Reçu")}</th><th style={{ width: 130 }}>{tl("Quantité rendue")}</th></tr></thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.item.id}>
              <td>{l.item.product_name}</td>
              <td className="num">{qty(l.max)}</td>
              <td><input inputMode="decimal" placeholder="0" value={qties[l.item.id] ?? ""} aria-label={tl("Quantité rendue")} onChange={(e) => setQties({ ...qties, [l.item.id]: e.target.value })} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      {over && <div className="alert alert-danger">{tl("Une quantité dépasse ce qui a été reçu.")}</div>}
      <Field label={tl("Motif (obligatoire)")}><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tl("Ex. produits abîmés à la livraison, erreur de saisie…")} /></Field>
    </Modal>
  );
}

interface Line {
  product: Product;
  /** Couleur ou taille reçue. */
  variant: Variant | null;
  quantity: string;
  cost: string;
  price: string;
  expiry: string;
}

function PurchaseForm({ suppliers, onClose, onSaved }: { suppliers: Supplier[]; onClose: () => void; onSaved: () => void }) {
  const { toast, confirm, settings } = useApp();
  const [supplierId, setSupplierId] = useState<number | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [note, setNote] = useState("");
  const [updateCosts, setUpdateCosts] = useState(true);
  const [pay, setPay] = useState(NEW_PAY);
  const [busy, setBusy] = useState(false);

  const add = (p: Product) => {
    if (lines.some((l) => l.product.id === p.id)) return toast.info(tl("Ce produit est déjà dans la liste."));
    const base = { product: p, cost: minorToInput(p.purchase_price), price: minorToInput(p.sale_price), expiry: "" };
    // Couleurs et tailles : une ligne pour chacune, quantité à taper (les lignes à 0 sont ignorées).
    const variants = sellable(p);
    setLines((ls) => [...ls, ...(variants.length ? variants.map((v) => ({ ...base, variant: v, quantity: "" })) : [{ ...base, variant: null, quantity: "1" }])]);
  };
  /** Le prix de vente est celui du produit : une seule saisie (première ligne du produit). */
  const firstOf = (i: number) => lines.findIndex((l) => l.product.id === lines[i].product.id) === i;
  const update = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const lineTotal = (l: Line) => Math.round((parseNumber(l.quantity) || 0) * toMinor(l.cost || "0"));
  const total = lines.reduce((s, l) => s + lineTotal(l), 0);
  const received = lines.filter((l) => (parseNumber(l.quantity) || 0) > 0);

  const submit = async () => {
    if (!received.length) return toast.error(tl("Tapez la quantité reçue d'au moins un produit."));
    const paid = payInput(pay, total, supplierId !== null);
    if (!paid) return toast.error(tl("Le montant payé dépasse le total de la réception."));
    if (!(await confirm({ title: tl("Valider la réception"), message: tl("Le stock de {0} produit(s) sera augmenté. Montant : {1}.", [received.length, money(total)]), confirmLabel: tl("Valider") }))) return;
    setBusy(true);
    try {
      await api.createPurchase({
        supplier_id: supplierId,
        items: received.map((l) => ({
          product_id: l.product.id,
          quantity: parseNumber(l.quantity),
          unit_cost: toMinor(l.cost || "0"),
          expiry_date: l.expiry || null,
          variant_id: l.variant?.id ?? null,
        })),
        note: note.trim() || null,
        update_costs: updateCosts,
        ...paid,
        new_sale_prices: lines
          .filter((l, i) => firstOf(i) && toMinor(l.price || "0") !== l.product.sale_price)
          .map((l) => [l.product.id, toMinor(l.price || "0")] as [number, number]),
      });
      toast.success(tl("Réception enregistrée, stock mis à jour."));
      onSaved();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={<><Truck size={18} />  {tl("Nouvelle réception de marchandises")}</>}
      onClose={onClose}
      width={940}
      footer={
        <>
          <span className="muted" style={{ marginRight: "auto" }}>{tl("Total :")} <strong>{money(total)}</strong></span>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || lines.length === 0} onClick={submit}>{tl("Valider la réception")}</button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={tl("Fournisseur")}>
          <select value={supplierId ?? ""} onChange={(e) => setSupplierId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{tl("— Non précisé —")}</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label={tl("Note (n° de bon de livraison…)")}>
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div style={{ margin: "14px 0" }}>
        <ProductPicker onPick={add} placeholder={tl("Ajouter un produit (recherche ou douchette)…")} autoFocus />
      </div>
      {lines.length === 0 ? (
        <Empty title={tl("Aucun produit")}>{tl("Recherchez ou scannez les produits reçus.")}</Empty>
      ) : (
        <table className="table compact">
          <thead>
            <tr><th>{tl("Produit")}</th><th className="num">{tl("Stock actuel")}</th><th style={{ width: 110 }}>{tl("Quantité reçue")}</th><th style={{ width: 130 }}>{tl("Coût unitaire (")}{currencySymbol()})</th><th style={{ width: 130 }}>{tl("Prix de vente (")}{currencySymbol()})</th><th style={{ width: 140 }}>{tl("Péremption")}</th><th className="num">{tl("Total")}</th><th></th></tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={`${l.product.id}-${l.variant?.id ?? 0}`}>
                <td>
                  <strong>{l.product.name}</strong>
                  {l.variant && (
                    <div className="small">
                      {l.variant.color && <span className="swatch" style={swatchStyle(l.variant.color)} />} {variantLabel(l.variant, getLang())}
                    </div>
                  )}
                </td>
                <td className="num">{qty(l.variant ? l.variant.stock : l.product.stock)} {l.product.unit}</td>
                <td><input inputMode="decimal" value={l.quantity} placeholder="0" onChange={(e) => update(i, { quantity: e.target.value })} /></td>
                <td><input inputMode="decimal" value={l.cost} onChange={(e) => update(i, { cost: e.target.value })} /></td>
                <td>{firstOf(i) ? <input inputMode="decimal" value={l.price} onChange={(e) => update(i, { price: e.target.value })} /> : <span className="muted">—</span>}</td>
                <td><input type="date" value={l.expiry} onChange={(e) => update(i, { expiry: e.target.value })} /></td>
                <td className="num">{money(lineTotal(l))}</td>
                <td><button className="icon-btn danger" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}><Trash2 size={15} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {parseNumber(settings.default_tax_rate) > 0 && lines.length > 0 && (
        <p className="muted small">{tl("Votre boutique facture la TVA : tapez le coût hors TVA si vous la récupérez, sinon le prix payé.")}</p>
      )}
      {lines.length > 0 && <PurchasePayFields value={pay} onChange={setPay} total={total} hasSupplier={supplierId !== null} supplier={suppliers.find((s) => s.id === supplierId)} />}
      <label className="check" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={updateCosts} onChange={(e) => setUpdateCosts(e.target.checked)} />
        {tl("Mettre à jour le prix d'achat des produits (coût moyen unitaire pondéré — CMUP)")} <HelpTip k="cmup" />
      </label>
    </Modal>
  );
}
