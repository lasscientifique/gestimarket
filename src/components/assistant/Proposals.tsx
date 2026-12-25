import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Box, Check, CircleAlert, ListChecks, ShoppingCart, Trash2, Truck } from "lucide-react";
import { api } from "../../api";
import { errorMessage, useApp } from "../../context/AppContext";
import { Field, Modal } from "../ui";
import { NEW_PAY, payInput, PurchasePayFields } from "../Money";
import { sellable } from "../Variants";
import { activitiesOf } from "../BusinessType";
import type { ProposalValue } from "../plan/PlanProposal";
import { currencySymbol, isoDate, minorToInput, money, parseNumber, qty, toMinor, UNITS } from "../../lib/format";
import { variantLabel } from "../../lib/variants";
import {
  num, photoForProduct, planSlot, saleSlot,
  type AiPhoto, type AiProposal, type CartInput, type PlanInput, type ProductsInput, type PurchaseInput, type ShapesInput,
} from "../../lib/assistant";
import { ShelfCard } from "./Shelf";
import type { Category, Product, Shape3d, Supplier } from "../../types";
import { getLang, tl } from "../../lib/i18n";

// Propositions de l'assistant : rien n'est enregistré sans le bouton de la personne. Les lignes douteuses sont en orange.

interface Props<T> {
  input: T;
  photos: AiPhoto[];
  /** La personne a validé `count` lignes. */
  onDone: (count: number) => void;
}

/** Montant venu de l'IA (dans la monnaie de la boutique), écrit comme dans un champ de prix. */
const amount = (n: number) => (n > 0 ? minorToInput(toMinor(String(n))) : "");
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function ProposalCard({ proposal, photos, done, onDone, onPlan }: { proposal: AiProposal; photos: AiPhoto[]; done: boolean; onDone: (count: number) => void; /** Le plan de la boutique s'ouvre. */ onPlan: () => void }) {
  if (done) return <div className="ai-done"><Check size={16} /> {tl("Validé par vous.")}</div>;
  switch (proposal.name) {
    case "propose_cart":
      return <CartCard input={proposal.input} photos={photos} onDone={onDone} />;
    case "propose_products":
      return <ProductsCard input={proposal.input} photos={photos} onDone={onDone} />;
    case "propose_purchase":
      return <PurchaseCard input={proposal.input} photos={photos} onDone={onDone} />;
    case "propose_plan":
      return <PlanCard input={proposal.input} photos={photos} onDone={onDone} onPlan={onPlan} />;
    case "propose_shapes":
      return <ShapesCard input={proposal.input} photos={photos} onDone={onDone} />;
    case "propose_shelf":
      return <ShelfCard input={proposal.input} photos={photos} onDone={onDone} onPlan={onPlan} />;
  }
}

// ───────────── Panier (caissière) ─────────────

interface CartRow {
  product: Product;
  packaging_id: number;
  variant_id: number;
  quantity: string;
  doubt: string;
}

function CartCard({ input, onDone }: Props<CartInput>) {
  const { toast, settings } = useApp();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [rows, setRows] = useState<CartRow[] | null>(null);
  const [missing, setMissing] = useState<string[]>(input.missing);

  // Prix, stock et formats relus dans la boutique : ceux de l'IA ne servent jamais à vendre.
  useEffect(() => {
    let live = true;
    Promise.all(input.lines.map((l) => api.getProduct(l.product_id).catch(() => null))).then((found) => {
      if (!live) return;
      const list: CartRow[] = [];
      const lost: string[] = [];
      found.forEach((p, i) => {
        const l = input.lines[i];
        if (!p || !p.active) return void lost.push(l.name);
        const pack = p.packagings.find((k) => k.id === l.packaging_id);
        list.push({ product: p, packaging_id: pack?.id ?? 0, variant_id: 0, quantity: num(l.quantity) || "1", doubt: l.doubt });
      });
      setRows(list);
      if (lost.length) setMissing((m) => [...m, ...lost]);
    });
    return () => {
      live = false;
    };
  }, [input]);

  if (!rows) return <p className="muted small">{tl("Chargement…")}</p>;
  const update = (i: number, patch: Partial<CartRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const priceOf = (r: CartRow) => {
    const pack = r.product.packagings.find((k) => k.id === r.packaging_id);
    return pack ? pack.sale_price : (sellable(r.product).find((v) => v.id === r.variant_id)?.price ?? r.product.sale_price);
  };
  const total = rows.reduce((s, r) => s + Math.round((parseNumber(r.quantity) || 0) * priceOf(r)), 0);

  const add = () => {
    const unready = rows.find((r) => sellable(r.product).length > 0 && !r.variant_id);
    if (unready) return toast.error(tl("Choisissez la couleur ou la taille de « {0} ».", [unready.product.name]));
    const lines = rows
      .map((r) => ({
        product: r.product,
        packaging: r.product.packagings.find((k) => k.id === r.packaging_id) ?? null,
        variant: r.product.variants.find((v) => v.id === r.variant_id) ?? null,
        quantity: parseNumber(r.quantity) || 0,
      }))
      .filter((l) => l.quantity > 0);
    if (!lines.length) return;
    saleSlot.send(lines);
    if (pathname !== "/pos") navigate("/pos");
    onDone(lines.length);
  };

  return (
    <div className="ai-proposal">
      {rows.map((r, i) => {
        const variants = sellable(r.product);
        const short = r.product.track_stock && settings.allow_negative_stock !== "1" && (parseNumber(r.quantity) || 0) > r.product.stock;
        return (
          <div key={i} className={`ai-line${r.doubt || short ? " doubt" : ""}`}>
            <input className="ai-qty" inputMode="decimal" aria-label={tl("Quantité")} value={r.quantity} onChange={(e) => update(i, { quantity: e.target.value })} />
            <div className="ai-line-main">
              <strong>{r.product.name}</strong>
              <span className="small muted">{money(priceOf(r))}{r.product.track_stock ? ` · ${tl("stock {0}", [qty(r.product.stock)])}` : ""}</span>
              {r.product.packagings.length > 0 && (
                <select aria-label={tl("Format")} value={r.packaging_id} onChange={(e) => update(i, { packaging_id: Number(e.target.value) })}>
                  <option value={0}>{r.product.unit}</option>
                  {r.product.packagings.map((k) => <option key={k.id} value={k.id ?? 0}>{k.name}</option>)}
                </select>
              )}
              {variants.length > 0 && (
                <select aria-label={tl("Couleur ou taille")} value={r.variant_id} onChange={(e) => update(i, { variant_id: Number(e.target.value) })}>
                  <option value={0}>{tl("Couleur ou taille…")}</option>
                  {variants.map((v) => <option key={v.id} value={v.id}>{variantLabel(v, getLang())}</option>)}
                </select>
              )}
              {(r.doubt || short) && <span className="small ai-doubt">{r.doubt || tl("Stock insuffisant.")}</span>}
            </div>
            <button className="icon-btn" aria-label={tl("Retirer")} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
          </div>
        );
      })}
      {missing.length > 0 && <p className="small ai-doubt"><CircleAlert size={14} /> {tl("Introuvable dans la boutique :")} {missing.join(", ")}</p>}
      {rows.length > 0 && (
        <button className="btn btn-primary" onClick={add}><ShoppingCart size={16} /> {tl("Ajouter à la vente")} · {money(total)}</button>
      )}
    </div>
  );
}

// ───────────── Nouveaux produits ─────────────

interface ProductRow {
  on: boolean;
  name: string;
  category: string;
  brand: string;
  unit: string;
  sale: string;
  cost: string;
  quantity: string;
  barcode: string;
  description: string;
  photo: number;
  shape: string;
  height: number;
  doubts: string[];
  /** Fiche déjà créée (nouvel essai après une erreur : pas de doublon). */
  saved: number | null;
  error: string;
}

const CATEGORY_COLOR = "#64748b";

/** Catégorie par son nom ou son chemin ; créée si elle n'existe pas. */
async function categoryId(name: string, known: Category[]): Promise<number | null> {
  const wanted = name.trim();
  if (!wanted) return null;
  const last = wanted.split(/[›>]/).pop()!.trim();
  const found = known.find((c) => same(c.path, wanted)) ?? known.find((c) => same(c.name, last));
  if (found) return found.id;
  const id = await api.saveCategory(null, { name: last, color: CATEGORY_COLOR, image_id: null, parent_id: null });
  known.push({ ...(known[0] ?? ({} as Category)), id, name: last, path: last, parent_id: null });
  return id;
}

function productInput(r: ProductRow, category_id: number | null, image_id: number | null, tax: string | undefined, stock: number) {
  return {
    barcode: r.barcode.trim() || null, name: r.name.trim(), description: r.description.trim() || null, category_id, supplier_id: null,
    unit: r.unit.trim() || "pce", purchase_price: toMinor(r.cost || "0"), sale_price: toMinor(r.sale || "0"), tax_rate: parseNumber(tax ?? "0") || 0,
    min_stock: 0, track_stock: true, active: true, image_id, location_id: null, expiry_date: null, brand: r.brand.trim() || null, sku: null,
    initial_stock: stock,
  };
}

function ProductsCard({ input, photos, onDone }: Props<ProductsInput>) {
  const [open, setOpen] = useState(false);
  const n = input.products.length;
  return (
    <div className="ai-proposal">
      <ul className="ai-summary">
        {input.products.slice(0, 6).map((p, i) => <li key={i} className={p.doubts.length || !p.sale_price ? "doubt" : ""}>{p.name}{p.sale_price ? ` · ${money(toMinor(String(p.sale_price)))}` : ` · ${tl("prix à taper")}`}</li>)}
        {n > 6 && <li>{tl("et {0} autre(s)", [n - 6])}</li>}
      </ul>
      {input.existing.length > 0 && <p className="small muted">{tl("Déjà dans la boutique :")} {input.existing.join(", ")}</p>}
      {n > 0 && <button className="btn btn-primary" onClick={() => setOpen(true)}><ListChecks size={16} /> {tl("Vérifier et enregistrer ({0})", [n])}</button>}
      {open && <ProductsModal input={input} photos={photos} onClose={() => setOpen(false)} onDone={onDone} />}
    </div>
  );
}

function ProductsModal({ input, photos, onClose, onDone }: Props<ProductsInput> & { onClose: () => void }) {
  const { toast, settings } = useApp();
  const [categories, setCategories] = useState<Category[]>([]);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<ProductRow[]>(() =>
    input.products.map((p) => ({
      on: true, name: p.name, category: p.category, brand: p.brand, unit: p.unit || "pce", sale: amount(p.sale_price), cost: amount(p.purchase_price),
      quantity: num(p.quantity), barcode: p.barcode.replace(/\s/g, ""), description: p.description, photo: photos[p.photo - 1] ? p.photo : 0,
      shape: p.shape, height: p.height_cm, doubts: p.doubts, saved: null, error: "",
    })),
  );
  useEffect(() => {
    api.listCategories().then(setCategories).catch(() => undefined);
  }, []);
  const update = (i: number, patch: Partial<ProductRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch, error: "" } : r)));
  const chosen = rows.filter((r) => r.on && !r.saved);

  const submit = async () => {
    const bad = chosen.find((r) => !r.name.trim() || !(toMinor(r.sale || "0") > 0));
    if (bad) return toast.error(bad.name.trim() ? tl("Tapez le prix de vente de « {0} ».", [bad.name]) : tl("Tapez le nom de chaque produit."));
    setBusy(true);
    const known = [...categories];
    let ok = rows.filter((r) => r.saved).length;
    let failed = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.on || r.saved) continue;
      try {
        const category = await categoryId(r.category, known);
        const photo = r.photo ? await photoForProduct(photos[r.photo - 1]) : null;
        const image = photo ? await api.uploadImage(photo.mime, photo.data) : null;
        const p = await api.saveProduct(null, productInput(r, category, image, settings.default_tax_rate, parseNumber(r.quantity) || 0));
        // La forme 3D est un plus : son refus n'empêche pas la fiche.
        if (r.shape) await api.productShapeSet(p.id, { shape: r.shape as Shape3d, height_cm: r.height >= 1 && r.height <= 300 ? r.height : null }).catch(() => undefined);
        update(i, { saved: p.id });
        ok++;
      } catch (e) {
        failed++;
        update(i, {});
        setRows((rs) => rs.map((x, j) => (j === i ? { ...x, error: errorMessage(e) } : x)));
      }
    }
    setBusy(false);
    if (failed) return toast.error(tl("{0} produit(s) enregistré(s), {1} à corriger.", [ok, failed]));
    toast.success(tl("{0} produit(s) enregistré(s).", [ok]));
    onClose();
    onDone(ok);
  };

  return (
    <Modal
      title={tl("Produits proposés par l'assistant")}
      onClose={onClose}
      width={980}
      footer={
        <>
          <span className="muted small spacer">{tl("Vérifiez chaque prix : les champs en orange sont à confirmer.")}</span>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || !chosen.length} onClick={submit}><Check size={16} /> {busy ? tl("Enregistrement…") : tl("Enregistrer {0} produit(s)", [chosen.length])}</button>
        </>
      }
    >
      <datalist id="ai-categories">{categories.map((c) => <option key={c.id} value={c.path} />)}</datalist>
      <datalist id="ai-units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
      {rows.map((r, i) => {
        const cls = (...keys: string[]) => (keys.some((k) => r.doubts.includes(k)) ? "ai-orange" : "");
        const off = !r.on || !!r.saved;
        return (
          <div key={i} className={`ai-row${off ? " off" : ""}`}>
            <div className="ai-row-head">
              <label className="check"><input type="checkbox" checked={r.on} disabled={!!r.saved} onChange={(e) => update(i, { on: e.target.checked })} /> {tl("Produit {0}", [i + 1])}</label>
              {r.photo > 0 && <img src={`data:${photos[r.photo - 1].mime};base64,${photos[r.photo - 1].data}`} alt="" />}
              {r.saved && <span className="ai-done"><Check size={14} /> {tl("Enregistré")}</span>}
              {r.error && <span className="ai-error">{r.error}</span>}
            </div>
            <fieldset disabled={off || busy} className="ai-fields">
              <label className="wide">{tl("Nom")}<input className={cls("name", "brand")} value={r.name} onChange={(e) => update(i, { name: e.target.value })} /></label>
              <label>{tl("Prix de vente")} ({currencySymbol()})<input inputMode="decimal" className={!r.sale || cls("sale_price") ? "ai-orange" : ""} value={r.sale} onChange={(e) => update(i, { sale: e.target.value })} /></label>
              <label>{tl("Prix d'achat")}<input inputMode="decimal" className={cls("purchase_price")} value={r.cost} onChange={(e) => update(i, { cost: e.target.value })} /></label>
              <label>{tl("Stock")}<input inputMode="decimal" className={cls("quantity")} value={r.quantity} onChange={(e) => update(i, { quantity: e.target.value })} /></label>
              <label>{tl("Unité")}<input list="ai-units" className={cls("unit")} value={r.unit} onChange={(e) => update(i, { unit: e.target.value })} /></label>
              <label className="wide">{tl("Catégorie")}<input list="ai-categories" className={cls("category")} value={r.category} onChange={(e) => update(i, { category: e.target.value })} /></label>
              <label className="wide">{tl("Code-barres")}<input className={cls("barcode")} placeholder={tl("Vide : code créé")} value={r.barcode} onChange={(e) => update(i, { barcode: e.target.value })} /></label>
            </fieldset>
          </div>
        );
      })}
    </Modal>
  );
}

// ───────────── Réception de marchandises (facture) ─────────────

interface PurchaseRow {
  on: boolean;
  /** Fiche existante ; null : nouveau produit, créé à la validation. */
  product: Product | null;
  /** Couleurs et tailles : à saisir dans Achats / réceptions. */
  blocked: boolean;
  name: string;
  unit: string;
  quantity: string;
  cost: string;
  sale: string;
  category: string;
  barcode: string;
  doubts: string[];
}

function PurchaseCard({ input, photos, onDone }: Props<PurchaseInput>) {
  const [open, setOpen] = useState(false);
  const fresh = input.lines.filter((l) => !l.product_id).length;
  return (
    <div className="ai-proposal">
      <p className="small">
        {input.supplier ? <strong>{input.supplier}</strong> : tl("Fournisseur non lu")}
        {input.number ? ` · ${tl("facture {0}", [input.number])}` : ""}{input.total ? ` · ${money(toMinor(String(input.total)))}` : ""}
      </p>
      <p className="small muted">{tl("{0} ligne(s), dont {1} nouveau(x) produit(s).", [input.lines.length, fresh])}</p>
      {input.lines.length > 0 && <button className="btn btn-primary" onClick={() => setOpen(true)}><Truck size={16} /> {tl("Vérifier la réception")}</button>}
      {open && <PurchaseModal input={input} photos={photos} onClose={() => setOpen(false)} onDone={onDone} />}
    </div>
  );
}

function PurchaseModal({ input, onClose, onDone }: Props<PurchaseInput> & { onClose: () => void }) {
  const { toast, settings } = useApp();
  const [rows, setRows] = useState<PurchaseRow[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplier, setSupplier] = useState(input.supplier);
  const [note, setNote] = useState(input.date ?? "");
  const [pay, setPay] = useState({ ...NEW_PAY, invoice: input.number ?? "" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.listCategories().then((c) => live && setCategories(c)).catch(() => undefined);
    api.listSuppliers().then((s) => live && setSuppliers(s)).catch(() => undefined);
    Promise.all(input.lines.map((l) => (l.product_id ? api.getProduct(l.product_id).catch(() => null) : Promise.resolve(null)))).then((found) => {
      if (!live) return;
      setRows(
        input.lines.map((l, i) => {
          const p = found[i];
          const blocked = !!p && sellable(p).length > 0;
          return {
            on: !blocked, product: p, blocked, name: p?.name ?? l.name, unit: p?.unit ?? (l.unit || "pce"), quantity: num(l.quantity), cost: amount(l.unit_cost),
            sale: p ? minorToInput(p.sale_price) : amount(l.sale_price), category: l.category, barcode: l.barcode.replace(/\s/g, ""), doubts: l.doubts,
          };
        }),
      );
    });
    return () => {
      live = false;
    };
  }, [input]);

  if (!rows) return null;
  const update = (i: number, patch: Partial<PurchaseRow>) => setRows((rs) => (rs ?? []).map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const chosen = rows.filter((r) => r.on);
  const lineTotal = (r: PurchaseRow) => Math.round((parseNumber(r.quantity) || 0) * toMinor(r.cost || "0"));
  const total = chosen.reduce((s, r) => s + lineTotal(r), 0);
  const invoice = input.total ? toMinor(String(input.total)) : 0;
  const gap = invoice > 0 && Math.abs(invoice - total) > invoice * 0.005;

  const submit = async () => {
    const bad = chosen.find((r) => !((parseNumber(r.quantity) || 0) > 0) || (!r.product && (!r.name.trim() || !(toMinor(r.sale || "0") > 0))));
    if (bad) {
      return toast.error((parseNumber(bad.quantity) || 0) > 0 ? tl("Tapez le prix de vente de « {0} ».", [bad.name]) : tl("Tapez la quantité de « {0} ».", [bad.name]));
    }
    const paid = payInput(pay, total, !!supplier.trim());
    if (!paid) return toast.error(tl("Le montant payé dépasse le total de la réception."));
    setBusy(true);
    try {
      const known = [...categories];
      let supplierId = suppliers.find((s) => same(s.name, supplier))?.id ?? null;
      if (!supplierId && supplier.trim()) {
        supplierId = await api.saveSupplier(null, { name: supplier.trim() });
        setSuppliers(await api.listSuppliers());
      }
      const items: Parameters<typeof api.createPurchase>[0]["items"] = [];
      const prices: [number, number][] = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (!r.on) continue;
        let p = r.product;
        if (!p) {
          const row = { ...r, brand: "", description: "" } as unknown as ProductRow;
          p = await api.saveProduct(null, productInput(row, await categoryId(r.category, known), null, settings.default_tax_rate, 0));
          // Nouvel essai après une erreur : cette fiche ne sera pas créée deux fois.
          update(i, { product: p });
        } else if (toMinor(r.sale || "0") > 0 && toMinor(r.sale) !== p.sale_price) prices.push([p.id, toMinor(r.sale)]);
        items.push({ product_id: p.id, quantity: parseNumber(r.quantity), unit_cost: toMinor(r.cost || "0"), expiry_date: null, variant_id: null });
      }
      await api.createPurchase({ supplier_id: supplierId, items, note: note.trim() || null, update_costs: true, new_sale_prices: prices, ...paid });
      toast.success(tl("Réception enregistrée, stock mis à jour."));
      onClose();
      onDone(items.length);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={tl("Réception proposée par l'assistant")}
      onClose={onClose}
      width={980}
      footer={
        <>
          <span className={`small spacer ${gap ? "ai-doubt" : "muted"}`}>
            {tl("Total :")} <strong>{money(total)}</strong>{invoice > 0 ? ` · ${tl("facture : {0}", [money(invoice)])}` : ""}{gap ? ` · ${tl("les totaux diffèrent, vérifiez les lignes")}` : ""}
          </span>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || !chosen.length} onClick={submit}><Check size={16} /> {busy ? tl("Enregistrement…") : tl("Valider la réception")}</button>
        </>
      }
    >
      <datalist id="ai-suppliers">{suppliers.map((s) => <option key={s.id} value={s.name} />)}</datalist>
      <datalist id="ai-categories">{categories.map((c) => <option key={c.id} value={c.path} />)}</datalist>
      <datalist id="ai-units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
      <div className="form-grid">
        <Field label={tl("Fournisseur")}><input list="ai-suppliers" value={supplier} onChange={(e) => setSupplier(e.target.value)} /></Field>
        <Field label={tl("Note")}><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={isoDate()} /></Field>
      </div>
      {rows.map((r, i) => {
        const cls = (...keys: string[]) => (keys.some((k) => r.doubts.includes(k)) ? "ai-orange" : "");
        return (
          <div key={i} className={`ai-row${r.on ? "" : " off"}`}>
            <div className="ai-row-head">
              <label className="check"><input type="checkbox" checked={r.on} disabled={r.blocked} onChange={(e) => update(i, { on: e.target.checked })} /> <strong>{r.product ? r.name : tl("Nouveau produit")}</strong></label>
              {r.product && <span className="small muted">{tl("stock {0}", [qty(r.product.stock)])} {r.unit}</span>}
              {r.blocked && <span className="small ai-doubt">{tl("Couleurs ou tailles : à saisir dans Achats / réceptions.")}</span>}
              <span className="spacer" />
              <strong>{money(lineTotal(r))}</strong>
            </div>
            <fieldset disabled={!r.on || busy} className="ai-fields">
              {!r.product && <label className="wide">{tl("Nom")}<input className={cls("name")} value={r.name} onChange={(e) => update(i, { name: e.target.value })} /></label>}
              <label>{tl("Quantité")} ({r.unit})<input inputMode="decimal" className={!r.quantity || cls("quantity") ? "ai-orange" : ""} value={r.quantity} onChange={(e) => update(i, { quantity: e.target.value })} /></label>
              <label>{tl("Prix d'achat")}<input inputMode="decimal" className={!r.cost || cls("unit_cost") ? "ai-orange" : ""} value={r.cost} onChange={(e) => update(i, { cost: e.target.value })} /></label>
              <label>{tl("Prix de vente")}<input inputMode="decimal" className={!r.sale || cls("sale_price") ? "ai-orange" : ""} value={r.sale} onChange={(e) => update(i, { sale: e.target.value })} /></label>
              {!r.product && (
                <>
                  <label>{tl("Unité")}<input list="ai-units" className={cls("unit")} value={r.unit} onChange={(e) => update(i, { unit: e.target.value })} /></label>
                  <label className="wide">{tl("Catégorie")}<input list="ai-categories" className={cls("category")} value={r.category} onChange={(e) => update(i, { category: e.target.value })} /></label>
                  <label className="wide">{tl("Code-barres")}<input className={cls("barcode")} placeholder={tl("Vide : code créé")} value={r.barcode} onChange={(e) => update(i, { barcode: e.target.value })} /></label>
                </>
              )}
            </fieldset>
          </div>
        );
      })}
      <PurchasePayFields value={pay} onChange={setPay} total={total} hasSupplier={!!supplier.trim()} supplier={suppliers.find((x) => same(x.name, supplier))} />
    </Modal>
  );
}

// ───────────── Plan de la boutique ─────────────

function PlanCard({ input, onDone, onPlan }: Props<PlanInput> & { onPlan: () => void }) {
  const { settings } = useApp();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const show = () => {
    const value: ProposalValue = {
      name: input.name || tl("Rez-de-chaussée"), width: num(input.width), depth: num(input.depth), height: num(input.height) || "3", entry: input.entry,
      storage: input.storage_room, upstairs: input.upstairs, activities: input.activities.length ? input.activities.slice(0, 3) : activitiesOf(settings),
      format: input.format, covers: num(input.covers), terrace: num(input.terrace) || "0", kitchen: input.kitchen, bar: input.bar, seat: input.seat,
    };
    planSlot.send({ value, kept: () => onDone(1) });
    if (pathname !== "/locations") navigate("/locations");
    onPlan();
  };
  return (
    <div className="ai-proposal">
      <p><strong>{tl("{0} m de large sur {1} m de profondeur", [num(input.width), num(input.depth)])}</strong></p>
      {input.assumptions.length > 0 && <ul className="ai-summary">{input.assumptions.map((a, i) => <li key={i} className="doubt">{a}</li>)}</ul>}
      <button className="btn btn-primary" onClick={show}><Box size={16} /> {tl("Voir le plan et le garder")}</button>
    </div>
  );
}

// ───────────── Formes pour la 3D des rayons ─────────────

const SHAPES: { key: Shape3d; label: string }[] = [
  { key: "box", label: tl("Boîte, carton") },
  { key: "round", label: tl("Bouteille, conserve") },
  { key: "soft", label: tl("Sachet, sac, vêtement") },
];

function ShapesCard({ input, onDone }: Props<ShapesInput>) {
  const { toast } = useApp();
  const [rows, setRows] = useState(() => input.products.map((p) => ({ id: p.product_id, name: p.name, shape: p.shape as Shape3d, height: num(p.height_cm) })));
  const [busy, setBusy] = useState(false);
  const update = (i: number, patch: Partial<(typeof rows)[number]>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async () => {
    setBusy(true);
    let ok = 0;
    try {
      for (const r of rows) {
        const h = parseNumber(r.height) || 0;
        await api.productShapeSet(r.id, { shape: r.shape, height_cm: h >= 1 && h <= 300 ? h : null });
        ok++;
      }
      toast.success(tl("Formes enregistrées : ouvrez le plan en 3D pour les voir dans les rayons."));
      onDone(ok);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ai-proposal">
      {rows.map((r, i) => (
        <div key={r.id} className="ai-line">
          <div className="ai-line-main">
            <strong>{r.name}</strong>
            <select aria-label={tl("Forme")} value={r.shape} onChange={(e) => update(i, { shape: e.target.value as Shape3d })}>
              {SHAPES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </div>
          <label className="small ai-cm"><input className="ai-qty" inputMode="decimal" aria-label={tl("Hauteur (cm)")} value={r.height} onChange={(e) => update(i, { height: e.target.value })} /> cm</label>
          <button className="icon-btn" aria-label={tl("Retirer")} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
        </div>
      ))}
      {rows.length > 0 && <button className="btn btn-primary" disabled={busy} onClick={save}><Check size={16} /> {busy ? tl("Enregistrement…") : tl("Enregistrer les formes")}</button>}
    </div>
  );
}
