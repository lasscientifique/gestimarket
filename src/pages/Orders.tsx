/**
 * Commandes à l'avance (0.40) : gâteaux, traiteur, plats réservés pour une date et une heure.
 *
 * - L'acompte est un versement relié à la commande : il entre dans la caisse et le Z comme un versement,
 *   sans changer le compte du client (il reste réservé à la commande, il ne rembourse aucune dette).
 * - Le retrait est une vente (caissier) aux prix figés à la commande, payée d'abord par l'acompte.
 * - Annuler une commande payée en partie : l'acompte reste en fonds sur le compte, est rendu ou est gardé
 *   (ces deux derniers cas avec le PIN d'un gestionnaire).
 */
import { useCallback, useEffect, useMemo, useState, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { CalendarClock, Check, MessageCircle, Pencil, Plus, Printer, Search, ShoppingBag, Trash2, Undo2, UserPlus, Wallet, X } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { Badge, Empty, Field, ImageField, Modal, PageHeader, Thumb } from "../components/ui";
import { ProductPicker } from "../components/ProductPicker";
import { MethodSelect } from "../components/CustomerAccount";
import { currencySymbol, dateOnly, dateTime, isoDate, minorToInput, money, operatorMethods, paymentLabel, qty, toMinor } from "../lib/format";
import { printOrder, printProductionList, printReceipt } from "../lib/receipt";
import { dialFor, toE164 } from "../lib/phone";
import { isTauri } from "../lib/transport";
import { tl, ts } from "../lib/i18n";
import type { Customer, Order, OrderCancelInput, OrderItemInput, OrderSummary, OrderView, Sale } from "../types";

// ───────────── Outils ─────────────

const LEVEL: Record<string, number> = { cashier: 1, manager: 2, admin: 3 };

/** Numéro unique d'une opération (même commande ou retrait renvoyés après une coupure : une seule fois). */
const newRef = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** « Aujourd'hui 16:30 », « Demain 09:00 », « 24/12/2026 16:30 ». */
export function dueText(due: string | null): string {
  if (!due) return "—";
  const [day, time = ""] = due.split(" ");
  const today = isoDate();
  const tomorrow = isoDate(new Date(Date.now() + 86_400_000));
  if (day === today) return tl("Aujourd'hui {0}", [time]);
  if (day === tomorrow) return tl("Demain {0}", [time]);
  return `${dateOnly(day)} ${time}`;
}

/** Commande en cours dont l'heure de retrait est passée. */
export function isLate(o: Order): boolean {
  if (!o.due_at || (o.status !== "todo" && o.status !== "ready")) return false;
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${isoDate(now)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  return o.due_at < stamp;
}

export function StatusBadge({ o }: { o: Order }) {
  if (o.status === "collected") return <Badge tone="success">{tl("Retirée")}</Badge>;
  if (o.status === "cancelled") return <Badge tone="danger">{tl("Annulée")}</Badge>;
  if (isLate(o)) return <Badge tone="danger">{tl("En retard")}</Badge>;
  if (o.status === "ready") return <Badge tone="info">{tl("Prête")}</Badge>;
  return <Badge tone="warning">{tl("À faire")}</Badge>;
}

/** Message WhatsApp prérempli au client (la boutique l'envoie elle-même). */
function useWhatsAppTo() {
  const { toast, settings } = useApp();
  return (o: Order) => {
    const phone = o.customer_phone ? toE164(o.customer_phone, dialFor(settings.country)).replace(/\D/g, "") : "";
    // Message au client : dans la langue de la boutique (comme le ticket).
    const text =
      o.status === "ready"
        ? o.balance_due > 0
          ? ts("Bonjour {0}, votre commande {1} est prête chez {2}. Reste à payer : {3}.", [o.customer_name ?? "", o.number, settings.shop_name, money(o.balance_due)])
          : ts("Bonjour {0}, votre commande {1} est prête chez {2}. Elle est déjà payée.", [o.customer_name ?? "", o.number, settings.shop_name])
        : ts("Bonjour {0}, nous vous rappelons votre commande {1} chez {2}, à retirer le {3}.", [o.customer_name ?? "", o.number, settings.shop_name, dateTime(o.due_at)]);
    return {
      href: `https://wa.me/${phone}?text=${encodeURIComponent(text)}`,
      ok: phone.length >= 8,
      open: async (e: MouseEvent) => {
        if (!isTauri) return; // navigateur : le lien wa.me s'ouvre normalement
        e.preventDefault();
        try {
          await invoke("open_contact", { kind: "whatsapp_to", number: `${phone}|${text}` });
        } catch (err) {
          toast.error(err);
        }
      },
    };
  };
}

// ───────────── Nouvelle commande / modification ─────────────

interface DraftLine {
  key: number;
  /** Ligne déjà enregistrée (garde son prix figé). */
  id?: number | null;
  product_id: number | null;
  packaging_id?: number | null;
  variant_id?: number | null;
  name: string;
  unit: string;
  /** Prix unitaire affiché (catalogue ou prix figé) ; pour un article libre, le prix tapé. */
  price: number;
  /** Article libre : prix tel qu'il est tapé (le champ ne se reformate pas pendant la saisie). */
  priceText?: string;
  quantity: string;
  discount?: number;
  note: string;
}

/** Commande préparée par la caisse (« Mettre en commande ») : client et lignes du panier. */
export interface OrderDraft {
  customer: Customer | null;
  lines: { product_id: number | null; packaging_id: number | null; variant_id: number | null; name: string; unit: string; price: number; quantity: number; discount: number }[];
}

let lineSeq = 0;
const nextKey = () => (lineSeq += 1);

/** Client de la commande : seuls son identifiant, son nom et son téléphone servent ici. */
type OrderCustomer = Pick<Customer, "id" | "name" | "phone">;

function CustomerChooser({ value, onChange }: { value: OrderCustomer | null; onChange: (c: OrderCustomer | null) => void }) {
  const { toast } = useApp();
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Customer[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  useEffect(() => {
    if (!search.trim()) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => api.listCustomers({ search }).then((r) => setResults(r.slice(0, 8))).catch(toast.error), 150);
    return () => clearTimeout(t);
  }, [search, toast]);
  const create = async () => {
    if (!name.trim() || !phone.trim()) return;
    try {
      const c = await api.saveCustomer(null, { name: name.trim(), phone: phone.trim() });
      onChange(c);
      setCreating(false);
    } catch (e) {
      toast.error(e);
    }
  };
  if (value) {
    return (
      <div className="order-customer">
        <strong>{value.name}</strong>
        <span className="muted">{value.phone ?? tl("sans téléphone")}</span>
        <button type="button" className="btn btn-sm" onClick={() => onChange(null)}>{tl("Changer")}</button>
      </div>
    );
  }
  if (creating) {
    return (
      <div className="form-grid">
        <Field label={tl("Nom du client")}><input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field label={tl("Téléphone (WhatsApp)")}><input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <div className="row-actions" style={{ gridColumn: "1 / -1" }}>
          <button type="button" className="btn btn-sm" onClick={() => setCreating(false)}>{tl("Annuler")}</button>
          <button type="button" className="btn btn-sm btn-primary" disabled={!name.trim() || !phone.trim()} onClick={create}>{tl("Créer le client")}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="order-customer-search">
      <div className="search-box">
        <Search size={16} />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tl("Nom ou téléphone du client…")} />
      </div>
      {results.length > 0 && (
        <div className="order-customer-results">
          {results.map((c) => (
            <button type="button" key={c.id} className="list-btn" onClick={() => onChange(c)}>
              <strong>{c.name}</strong> <span className="muted">{c.phone ?? ""}</span>
            </button>
          ))}
        </div>
      )}
      <button type="button" className="btn btn-sm" onClick={() => { setCreating(true); setName(search); }}>
        <UserPlus size={14} />  {tl("Nouveau client")}</button>
    </div>
  );
}

export function OrderFormModal({
  order,
  draft,
  onClose,
  onSaved,
}: {
  order?: Order | null;
  draft?: OrderDraft | null;
  onClose: () => void;
  onSaved: (o: Order) => void;
}) {
  const { toast, settings, user, askPin } = useApp();
  const editing = !!order;
  const [customer, setCustomer] = useState<OrderCustomer | null>(
    order?.customer_id ? { id: order.customer_id, name: order.customer_name ?? "", phone: order.customer_phone } : draft?.customer ?? null,
  );
  const [day, setDay] = useState(order?.due_at?.slice(0, 10) ?? isoDate(new Date(Date.now() + 86_400_000)));
  const [time, setTime] = useState(order?.due_at?.slice(11, 16) ?? "16:00");
  const [lines, setLines] = useState<DraftLine[]>(() =>
    order
      ? order.items.map((i) => ({
          key: nextKey(),
          id: i.id,
          product_id: i.product_id,
          packaging_id: i.packaging_id,
          variant_id: i.variant_id,
          name: i.name,
          unit: i.unit,
          price: i.unit_price,
          quantity: String(i.quantity),
          discount: i.discount,
          note: i.note ?? "",
        }))
      : (draft?.lines ?? []).map((l) => ({ key: nextKey(), ...l, quantity: String(l.quantity), note: "" })),
  );
  const [description, setDescription] = useState(order?.description ?? "");
  const [photo, setPhoto] = useState<number | null>(order?.photo_id ?? null);
  const [delivery, setDelivery] = useState(order?.delivery ?? false);
  const [address, setAddress] = useState(order?.address ?? "");
  const [note, setNote] = useState(order?.note ?? "");
  const [deposit, setDeposit] = useState("");
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [clientRef] = useState(() => newRef("cmd"));

  const lineTotal = (l: DraftLine) => Math.max(0, Math.round((Number(l.quantity.replace(",", ".")) || 0) * l.price) - (l.discount ?? 0));
  const total = lines.reduce((s, l) => s + lineTotal(l), 0);
  const depositValue = toMinor(deposit || "0");
  const update = (key: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const submit = async () => {
    if (busy) return;
    if (!customer) return toast.error(tl("Choisissez le client de la commande."));
    if (!lines.length) return toast.error(tl("Ajoutez au moins une ligne : un produit, ou un article libre avec son prix (gâteau sur mesure…)."));
    const items: OrderItemInput[] = lines.map((l) => ({
      id: l.id ?? null,
      product_id: l.product_id,
      packaging_id: l.packaging_id ?? null,
      variant_id: l.variant_id ?? null,
      quantity: Number(l.quantity.replace(",", ".")) || 0,
      discount: l.discount ?? 0,
      free_price: l.product_id ? null : l.price,
      free_name: l.product_id ? null : l.name,
      note: l.note.trim() || null,
    }));
    // Articles libres : même règle qu'en caisse (réglage « Articles libres »).
    let freePin: string | null = null;
    const freeLevel = settings.free_item_level || "cashier";
    if (items.some((i) => !i.product_id) && freeLevel !== "off" && (LEVEL[user?.role ?? "cashier"] ?? 1) < (LEVEL[freeLevel] ?? 1)) {
      freePin = await askPin({ title: tl("Article libre à valider"), level: freeLevel === "admin" ? "admin" : "manager" });
      if (!freePin) return;
    }
    // Remises des lignes (reprises du panier) au-delà du seuil : PIN d'un responsable, comme en caisse.
    let discountPin: string | null = null;
    const gross = lines.reduce((s, l) => s + Math.round((Number(l.quantity.replace(",", ".")) || 0) * l.price), 0);
    const allDiscount = lines.reduce((s, l) => s + (l.discount ?? 0), 0);
    const freePercent = Math.min(100, Math.max(0, Number(settings.discount_free_percent ?? "5") || 0));
    const discountLevel = (settings.pin_discount_level || "manager") as "cashier" | "manager" | "admin";
    if (allDiscount > 0 && allDiscount * 100 > freePercent * gross && (LEVEL[user?.role ?? "cashier"] ?? 1) < (LEVEL[discountLevel] ?? 2)) {
      discountPin = await askPin({ title: tl("Valider la remise"), level: discountLevel });
      if (!discountPin) return;
    }
    setBusy(true);
    try {
      const o = await api.saveOrder(order?.id ?? null, {
        customer_id: customer.id,
        due_at: `${day} ${time}`,
        delivery,
        address: delivery ? address.trim() || null : null,
        description: description.trim() || null,
        photo_id: photo,
        note: note.trim() || null,
        discount: null,
        items,
        client_ref: editing ? null : clientRef,
        deposit: !editing && depositValue > 0 ? { amount: depositValue, method, reference: method === "cash" ? null : reference.trim() || null } : null,
        free_pin: freePin,
        discount_pin: discountPin,
      });
      toast.success(editing ? tl("Commande {0} modifiée.", [o.number]) : tl("Commande {0} enregistrée.", [o.number]));
      onSaved(o);
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={editing ? tl("Modifier la commande {0}", [order!.number]) : tl("Nouvelle commande")}
      onClose={onClose}
      width={760}
      footer={
        <>
          <span className="muted" style={{ marginRight: "auto" }}>{tl("Total estimé :")} <strong>{money(total)}</strong></span>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || !customer || !lines.length} onClick={submit}>
            {editing ? tl("Enregistrer") : tl("Enregistrer la commande")}
          </button>
        </>
      }
    >
      <div className="order-form">
        <section>
          <h3 className="section-title">{tl("Client")}</h3>
          <CustomerChooser value={customer} onChange={setCustomer} />
        </section>
        <section className="form-grid">
          <Field label={tl("Date de retrait")}><input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
          <Field label={tl("Heure")}><input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
          <label className="check" style={{ gridColumn: "1 / -1" }}>
            <input type="checkbox" checked={delivery} onChange={(e) => setDelivery(e.target.checked)} />  {tl("Livraison chez le client")}</label>
          {delivery && <Field label={tl("Adresse de livraison")} span={2}><input value={address} onChange={(e) => setAddress(e.target.value)} /></Field>}
        </section>
        <section>
          <h3 className="section-title">{tl("Ce qui est commandé")}</h3>
          <div className="order-lines">
            {lines.map((l) => (
              <div key={l.key} className="order-line">
                {l.product_id ? (
                  <span className="order-line-name">{l.name}</span>
                ) : (
                  <input className="order-line-name" value={l.name} onChange={(e) => update(l.key, { name: e.target.value })} placeholder={tl("Gâteau sur mesure")} aria-label={tl("Nom de l'article")} />
                )}
                <input className="order-line-qty" inputMode="decimal" value={l.quantity} onChange={(e) => update(l.key, { quantity: e.target.value })} aria-label={tl("Quantité")} />
                {l.product_id ? (
                  <span className="order-line-price">{money(l.price)}</span>
                ) : (
                  <input className="order-line-price" inputMode="decimal" value={l.priceText ?? (l.price ? minorToInput(l.price) : "")} onChange={(e) => update(l.key, { priceText: e.target.value, price: toMinor(e.target.value || "0") })} aria-label={tl("Prix ({0})", [currencySymbol()])} />
                )}
                <strong className="order-line-total">{money(lineTotal(l))}</strong>
                <button type="button" className="icon-btn" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} aria-label={tl("Retirer la ligne")}><Trash2 size={16} /></button>
                <input className="order-line-note" value={l.note} onChange={(e) => update(l.key, { note: e.target.value })} placeholder={tl("Note : écrire « Joyeux anniversaire », sans piment…")} />
              </div>
            ))}
          </div>
          <div className="order-add">
            <ProductPicker
              placeholder={tl("Ajouter un produit…")}
              onPick={(p) => setLines((ls) => [...ls, { key: nextKey(), product_id: p.id, name: p.name, unit: p.unit, price: p.sale_price, quantity: "1", note: "" }])}
            />
            <button type="button" className="btn btn-sm" onClick={() => setLines((ls) => [...ls, { key: nextKey(), product_id: null, name: "", unit: "pce", price: 0, quantity: "1", note: "" }])}>
              <Plus size={14} />  {tl("Article sur mesure (prix tapé)")}</button>
          </div>
          <p className="muted small">{tl("Le prix est figé à la commande : il ne change plus, même si le prix du produit change avant le retrait.")}</p>
        </section>
        <section className="form-grid">
          <Field label={tl("Description (forme, parfum, texte à écrire…)")} span={2}>
            <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <ImageField value={photo} onChange={setPhoto} label={tl("Photo du modèle (facultatif)")} size={96} maxSize={900} />
          <Field label={tl("Note interne")}><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </section>
        {!editing && (
          <section className="form-grid">
            <h3 className="section-title" style={{ gridColumn: "1 / -1" }}>{tl("Acompte (facultatif)")}</h3>
            <Field label={tl("Montant reçu ({0})", [currencySymbol()])}>
              <input inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} />
            </Field>
            <Field label={tl("Mode de paiement")}><MethodSelect value={method} onChange={setMethod} /></Field>
            {method !== "cash" && method !== "other" && depositValue > 0 && (
              <Field label={tl("ID de transaction")}><input className="mono" value={reference} onChange={(e) => setReference(e.target.value.trim())} /></Field>
            )}
            {depositValue > 0 && (
              <p className="muted small" style={{ gridColumn: "1 / -1", margin: 0 }}>
                {tl("L'acompte entre dans votre caisse ; il est réservé à cette commande et déduit au retrait. Reste à payer estimé : {0}.", [money(Math.max(0, total - depositValue))])}
              </p>
            )}
          </section>
        )}
      </div>
    </Modal>
  );
}

// ───────────── Acompte, retrait, annulation ─────────────

export function OrderDepositModal({ order, onClose, onSaved }: { order: Order; onClose: () => void; onSaved: (o: Order) => void }) {
  const { toast } = useApp();
  const [amount, setAmount] = useState(minorToInput(order.balance_due));
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const value = toMinor(amount || "0");
  const submit = async () => {
    if (value <= 0 || busy) return;
    setBusy(true);
    try {
      const o = await api.orderAddDeposit(order.id, { amount: value, method, reference: method === "cash" ? null : reference.trim() || null });
      toast.success(tl("Acompte enregistré. Reste à payer : {0}", [money(o.balance_due)]));
      onSaved(o);
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={tl("Acompte — {0}", [order.number])}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={value <= 0 || value > order.balance_due || busy} onClick={submit}>{tl("Encaisser l'acompte")}</button>
        </>
      }
    >
      <div className="alert alert-info">
        {tl("Total : {0} · déjà reçu : {1} · reste : {2}", [money(order.total), money(order.deposit), money(order.balance_due)])}
      </div>
      <div className="form-grid one">
        <Field label={tl("Montant reçu ({0})", [currencySymbol()])}>
          <input className="input-lg" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
        </Field>
        <Field label={tl("Mode de paiement")}><MethodSelect value={method} onChange={setMethod} /></Field>
        {method !== "cash" && method !== "other" && (
          <Field label={tl("ID de transaction")}><input className="mono" value={reference} onChange={(e) => setReference(e.target.value.trim())} /></Field>
        )}
      </div>
    </Modal>
  );
}

/** Retrait : vente aux prix figés, payée d'abord par l'acompte ; le caissier encaisse le reste. */
export function CollectModal({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: (sale: Sale) => void }) {
  const { toast, settings } = useApp();
  const rest = order.balance_due;
  const [method, setMethod] = useState("cash");
  const [amount, setAmount] = useState(minorToInput(rest));
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [sale, setSale] = useState<Sale | null>(null);
  const [clientRef] = useState(() => newRef("retrait"));
  const value = toMinor(amount || "0");
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const payments =
        rest <= 0
          ? []
          : method === "account"
            ? [{ method: "account", amount: rest, reference: null, phone: null }]
            : [{ method, amount: method === "cash" ? value : Math.min(value, rest), reference: method === "cash" ? null : reference.trim() || null, phone: null }];
      const s = await api.orderCollect(order.id, { payments, client_ref: clientRef });
      setSale(s);
      onDone(s);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  if (sale) {
    return (
      <Modal
        title={tl("Commande {0} retirée", [order.number])}
        onClose={onClose}
        width={440}
        footer={
          <>
            <button className="btn" onClick={() => printReceipt(sale, settings).catch(toast.error)}><Printer size={16} />  {tl("Imprimer le ticket")}</button>
            <button className="btn btn-primary" onClick={onClose}>{tl("Terminer")}</button>
          </>
        }
      >
        <div className="order-done">
          <Check size={36} />
          <strong>{tl("Vente {0}", [sale.number])} · {money(sale.total)}</strong>
          {sale.change_due > 0 && <span className="big-change">{tl("Monnaie à rendre : {0}", [money(sale.change_due)])}</span>}
          {sale.credit_amount > 0 && <span className="muted">{tl("Reste à crédit : {0}", [money(sale.credit_amount)])}</span>}
        </div>
      </Modal>
    );
  }
  const short = method === "cash" && rest > 0 && value < rest;
  return (
    <Modal
      title={tl("Retirer la commande {0}", [order.number])}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || (rest > 0 && method !== "account" && value <= 0)} onClick={submit}>
            <ShoppingBag size={16} />  {tl("Valider le retrait")}</button>
        </>
      }
    >
      <div className="order-collect-summary">
        <div className="kv"><span>{tl("Client")}</span><strong>{order.customer_name}</strong></div>
        {order.items.map((i) => (
          <div key={i.id} className="kv small"><span>{tl("{0} × {1}", [qty(i.quantity), i.name])}</span><span>{money(i.total)}</span></div>
        ))}
        <div className="kv kv-strong"><span>{tl("Total")}</span><span>{money(order.total)}</span></div>
        <div className="kv"><span>{tl("Acompte déjà reçu")}</span><span>-{money(order.deposit)}</span></div>
        <div className="grand-total"><span>{tl("Reste à payer")}</span><span>{money(rest)}</span></div>
      </div>
      {rest > 0 ? (
        <div className="form-grid one">
          <Field label={tl("Mode de paiement du reste")}>
            <select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="cash">{tl("Espèces")}</option>
              <option value="orange_money">{paymentLabel("orange_money")}</option>
              {/* Opérateurs de la boutique (Wave, Moov, PI-SPI…), comme en caisse. */}
              {operatorMethods().map((m) => (
                <option key={m} value={m}>{paymentLabel(m)}</option>
              ))}
              <option value="mobile_money">{paymentLabel("mobile_money")}</option>
              <option value="card">{tl("Carte bancaire")}</option>
              <option value="other">{tl("Autre")}</option>
              <option value="account">{tl("Sur le compte du client (fonds, puis crédit)")}</option>
            </select>
          </Field>
          {method !== "account" && (
            <Field label={method === "cash" ? tl("Montant remis par le client ({0})", [currencySymbol()]) : tl("Montant ({0})", [currencySymbol()])}>
              <input className="input-lg" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
            </Field>
          )}
          {method === "cash" && value > rest && <div className="alert alert-success">{tl("Monnaie à rendre : {0}", [money(value - rest)])}</div>}
          {short && <div className="alert alert-warning">{tl("Il manque {0} : le reste ira sur le compte du client (crédit, s'il y a droit).", [money(rest - value)])}</div>}
          {method !== "cash" && method !== "other" && method !== "account" && (
            <Field label={tl("ID de transaction")}><input className="mono" value={reference} onChange={(e) => setReference(e.target.value.trim())} /></Field>
          )}
        </div>
      ) : (
        <div className="alert alert-success">{tl("Déjà payée par l'acompte : rien à encaisser.")}</div>
      )}
    </Modal>
  );
}

export function CancelOrderModal({ order, onClose, onSaved }: { order: Order; onClose: () => void; onSaved: (o: Order) => void }) {
  const { toast, askPin } = useApp();
  const [reason, setReason] = useState("");
  const [outcome, setOutcome] = useState<"funds" | "refund" | "kept">("funds");
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const hasDeposit = order.deposit > 0;
  const submit = async () => {
    if (!reason.trim() || busy) return;
    const input: OrderCancelInput = {
      reason: reason.trim(),
      outcome: hasDeposit ? outcome : null,
      method: outcome === "refund" ? method : null,
      reference: outcome === "refund" && method !== "cash" ? reference.trim() || null : null,
    };
    let pin: string | undefined;
    if (hasDeposit && outcome !== "funds") {
      const p = await askPin({ title: outcome === "refund" ? tl("Rendre l'acompte de {0}", [order.number]) : tl("Garder l'acompte de {0}", [order.number]), level: "manager" });
      if (!p) return;
      pin = p;
    }
    setBusy(true);
    try {
      const o = await api.orderCancel(order.id, input, pin);
      toast.success(tl("Commande {0} annulée.", [o.number]));
      onSaved(o);
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={tl("Annuler la commande {0}", [order.number])}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Retour")}</button>
          <button className="btn btn-danger" disabled={!reason.trim() || busy} onClick={submit}>{tl("Annuler la commande")}</button>
        </>
      }
    >
      <div className="form-grid one">
        <Field label={tl("Motif")}><input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder={tl("Fête reportée, client injoignable…")} /></Field>
        {hasDeposit && (
          <>
            <div className="alert alert-warning">{tl("Le client a versé un acompte de {0}. Que devient-il ?", [money(order.deposit)])}</div>
            <label className="radio-row">
              <input type="radio" checked={outcome === "funds"} onChange={() => setOutcome("funds")} />
              <span><strong>{tl("Laissé sur le compte du client")}</strong><span className="muted small"> — {tl("il le dépensera en caisse (« Compte client »).")}</span></span>
            </label>
            <label className="radio-row">
              <input type="radio" checked={outcome === "refund"} onChange={() => setOutcome("refund")} />
              <span><strong>{tl("Rendu au client")}</strong><span className="muted small"> — {tl("espèces sorties de votre caisse ou paiement mobile ; PIN d'un gestionnaire.")}</span></span>
            </label>
            <label className="radio-row">
              <input type="radio" checked={outcome === "kept"} onChange={() => setOutcome("kept")} />
              <span><strong>{tl("Gardé par la boutique")}</strong><span className="muted small"> — {tl("dédommagement : il passe en chiffre d'affaires ; PIN d'un gestionnaire.")}</span></span>
            </label>
            {outcome === "refund" && (
              <>
                <Field label={tl("Mode de remboursement")}><MethodSelect value={method} onChange={setMethod} /></Field>
                {method !== "cash" && method !== "other" && (
                  <Field label={tl("ID de transaction")}><input className="mono" value={reference} onChange={(e) => setReference(e.target.value.trim())} /></Field>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

// ───────────── Carte d'une commande ─────────────

export function OrderCard({
  order,
  onChange,
  onEdit,
  compact,
}: {
  order: Order;
  onChange: (o: Order) => void;
  onEdit?: (o: Order) => void;
  compact?: boolean;
}) {
  const { toast, settings, user } = useApp();
  const whatsapp = useWhatsAppTo();
  const [modal, setModal] = useState<null | "deposit" | "collect" | "cancel">(null);
  const open = order.status === "todo" || order.status === "ready";
  const wa = whatsapp(order);
  const setReady = (ready: boolean) => api.orderSetReady(order.id, ready).then(onChange).catch(toast.error);
  const reload = () => api.getOrder(order.id).then(onChange).catch(toast.error);
  return (
    <div className={`order-card status-${order.status} ${isLate(order) ? "late" : ""}`}>
      <div className="order-head">
        <CalendarClock size={16} />
        <strong>{dueText(order.due_at)}</strong>
        <StatusBadge o={order} />
        {order.delivery && <Badge>{tl("Livraison")}</Badge>}
        <span className="mono muted small" style={{ marginLeft: "auto" }}>{order.number}</span>
      </div>
      <div className="order-body">
        {order.photo_id && <Thumb imageId={order.photo_id} name={order.number} size={compact ? 48 : 72} />}
        <div className="order-main">
          <div><strong>{order.customer_name}</strong> {order.customer_phone && <span className="muted">· {order.customer_phone}</span>}</div>
          {order.description && <div className="order-desc">{order.description}</div>}
          <ul className="order-items">
            {order.items.map((i) => (
              <li key={i.id}>
                {tl("{0} × {1}", [qty(i.quantity), i.name])}
                {i.note && <span className="muted small"> — {i.note}</span>}
              </li>
            ))}
          </ul>
          {order.delivery && order.address && <div className="muted small">{tl("Livrer à : {0}", [order.address])}</div>}
          {order.status === "cancelled" && order.cancel_reason && <div className="muted small">{tl("Motif : {0}", [order.cancel_reason])}</div>}
        </div>
        <div className="order-money">
          <div className="kv"><span>{tl("Total")}</span><strong>{money(order.total)}</strong></div>
          <div className="kv"><span>{tl("Acompte")}</span><span>{money(order.deposit)}</span></div>
          {open && <div className={`kv ${order.balance_due > 0 ? "text-danger" : "text-success"}`}><span>{tl("Reste")}</span><strong>{money(order.balance_due)}</strong></div>}
          {order.sale_number && <div className="muted small">{tl("Vente {0}", [order.sale_number])}</div>}
        </div>
      </div>
      <div className="order-actions">
        {open && order.status === "todo" && <button className="btn btn-sm" onClick={() => setReady(true)}><Check size={14} />  {tl("Prête")}</button>}
        {open && order.status === "ready" && <button className="btn btn-sm" onClick={() => setReady(false)}><Undo2 size={14} />  {tl("À refaire")}</button>}
        {open && user?.role === "cashier" && (
          <button className="btn btn-sm btn-primary" onClick={() => setModal("collect")}><ShoppingBag size={14} />  {tl("Retrait")}</button>
        )}
        {open && order.balance_due > 0 && <button className="btn btn-sm" onClick={() => setModal("deposit")}><Wallet size={14} />  {tl("Acompte")}</button>}
        {open && wa.ok && (
          <a className="btn btn-sm" href={wa.href} target="_blank" rel="noreferrer" onClick={wa.open}><MessageCircle size={14} />  {tl("Prévenir")}</a>
        )}
        <button className="btn btn-sm" onClick={() => printOrder(order, settings, false)} title={tl("Bon de commande remis au client")}><Printer size={14} />  {tl("Bon")}</button>
        {open && <button className="btn btn-sm" onClick={() => printOrder(order, settings, true)} title={tl("Fiche de préparation, sans les prix")}><Printer size={14} />  {tl("Fiche")}</button>}
        {open && onEdit && <button className="btn btn-sm" onClick={() => onEdit(order)}><Pencil size={14} />  {tl("Modifier")}</button>}
        {open && <button className="btn btn-sm btn-danger-outline" onClick={() => setModal("cancel")}><X size={14} />  {tl("Annuler")}</button>}
      </div>
      {open && user?.role !== "cashier" && !compact && <div className="muted small">{tl("Le retrait se fait à la caisse, par un caissier (bouton « Commandes »).")}</div>}
      {modal === "deposit" && <OrderDepositModal order={order} onClose={() => setModal(null)} onSaved={(o) => { setModal(null); onChange(o); }} />}
      {modal === "collect" && <CollectModal order={order} onClose={() => { setModal(null); reload(); }} onDone={() => undefined} />}
      {modal === "cancel" && <CancelOrderModal order={order} onClose={() => setModal(null)} onSaved={(o) => { setModal(null); onChange(o); }} />}
    </div>
  );
}

// ───────────── Bandeau (tableau de bord, caisse) ─────────────

/** Compteurs des commandes en cours, relus chaque minute (et quand `refreshKey` change). */
export function useOrderSummary(refreshKey = 0): OrderSummary | null {
  const [sum, setSum] = useState<OrderSummary | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => api.ordersSummary().then((s) => alive && setSum(s)).catch(() => undefined);
    load();
    const t = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [refreshKey]);
  return sum;
}

/** « 3 commandes à retirer aujourd'hui · 2 pour demain · 1 en retard ». Rien s'il n'y a aucune commande en cours. */
export function OrdersBanner() {
  const sum = useOrderSummary();
  if (!sum || sum.open === 0) return null;
  const parts = [
    sum.today > 0 ? tl("{0} à retirer aujourd'hui", [sum.today]) : "",
    sum.tomorrow > 0 ? tl("{0} pour demain", [sum.tomorrow]) : "",
    sum.late > 0 ? tl("{0} en retard", [sum.late]) : "",
    sum.ready > 0 ? tl("{0} prête(s)", [sum.ready]) : "",
  ].filter(Boolean);
  return (
    <div className={`alert ${sum.late > 0 ? "alert-warning" : "alert-info"} orders-banner`}>
      <CalendarClock size={18} />
      <span>
        <strong>{tl("Commandes :")}</strong> {parts.length ? parts.join(" · ") : tl("{0} en cours", [sum.open])}
        {sum.deposits_held > 0 && <span className="muted"> · {tl("acomptes reçus : {0}", [money(sum.deposits_held)])}</span>}
      </span>
      <Link className="btn btn-sm" to="/orders">{tl("Voir les commandes")}</Link>
    </div>
  );
}

/** Caisse : commandes en cours (en retard et du jour d'abord), à retirer. */
export function OrdersQuickModal({ onClose }: { onClose: () => void }) {
  const { toast } = useApp();
  const [list, setList] = useState<Order[] | null>(null);
  const [search, setSearch] = useState("");
  const load = useCallback(() => {
    api.listOrders({ view: "open", search: search.trim() || undefined }).then(setList).catch(toast.error);
  }, [search, toast]);
  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [load]);
  const replace = (o: Order) => setList((l) => (l ?? []).map((x) => (x.id === o.id ? o : x)).filter((x) => x.status === "todo" || x.status === "ready"));
  return (
    <Modal title={tl("Commandes à retirer")} onClose={onClose} width={760}>
      <div className="search-box" style={{ marginBottom: 10 }}>
        <Search size={16} />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tl("Client, téléphone ou numéro de commande…")} autoFocus />
      </div>
      {list === null ? null : list.length === 0 ? (
        <Empty title={tl("Aucune commande en cours")} />
      ) : (
        <div className="order-list">
          {list.map((o) => <OrderCard key={o.id} order={o} onChange={replace} compact />)}
        </div>
      )}
    </Modal>
  );
}

// ───────────── Page ─────────────

const VIEWS: { id: OrderView; label: () => string; count?: (s: OrderSummary) => number }[] = [
  { id: "open", label: () => tl("En cours"), count: (s) => s.open },
  { id: "today", label: () => tl("Aujourd'hui"), count: (s) => s.today },
  { id: "tomorrow", label: () => tl("Demain"), count: (s) => s.tomorrow },
  { id: "upcoming", label: () => tl("À venir") },
  { id: "late", label: () => tl("En retard"), count: (s) => s.late },
  { id: "ready", label: () => tl("Prêtes"), count: (s) => s.ready },
  { id: "collected", label: () => tl("Retirées") },
  { id: "cancelled", label: () => tl("Annulées") },
];

export default function OrdersPage() {
  const { toast, settings } = useApp();
  const [view, setView] = useState<OrderView>("open");
  const [search, setSearch] = useState("");
  const [list, setList] = useState<Order[] | null>(null);
  const [sum, setSum] = useState<OrderSummary | null>(null);
  const [editing, setEditing] = useState<Order | "new" | null>(null);

  const load = useCallback(() => {
    api.listOrders({ view, search: search.trim() || undefined }).then(setList).catch(toast.error);
    api.ordersSummary().then(setSum).catch(() => undefined);
  }, [view, search, toast]);
  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [load]);

  const replace = (o: Order) => {
    setList((l) => (l ?? []).map((x) => (x.id === o.id ? o : x)));
    api.ordersSummary().then(setSum).catch(() => undefined);
  };
  /** Liste « à faire » pour le laboratoire : quantités par article, commandes du jour choisi. */
  const productionList = useMemo(() => {
    const open = (list ?? []).filter((o) => o.status === "todo");
    const by = new Map<string, number>();
    for (const o of open) for (const i of o.items) by.set(i.name, (by.get(i.name) ?? 0) + i.quantity);
    return [...by.entries()].sort((a, b) => b[1] - a[1]);
  }, [list]);
  const printProduction = () => {
    const open = (list ?? []).filter((o) => o.status === "todo");
    if (!open.length) return;
    printProductionList(open, productionList, settings, VIEWS.find((v) => v.id === view)?.label() ?? "");
  };

  return (
    <div className="page">
      <PageHeader
        help="orders"
        title={tl("Commandes à l'avance")}
        subtitle={
          sum && (
            <>
              {tl("{0} commande(s) en cours", [sum.open])}
              {sum.deposits_held > 0 && <> · {tl("acomptes reçus pour des commandes pas encore retirées :")} <strong>{money(sum.deposits_held)}</strong></>}
            </>
          )
        }
        actions={<button className="btn btn-primary" onClick={() => setEditing("new")}><Plus size={16} />  {tl("Nouvelle commande")}</button>}
      />
      <div className="tabbar small-tabs">
        {VIEWS.map((v) => {
          const n = sum && v.count ? v.count(sum) : 0;
          return (
            <button key={v.id} className={`tab-item ${view === v.id ? "active" : ""}`} onClick={() => setView(v.id)}>
              {v.label()} {n > 0 && <span className="count-pill inline">{n}</span>}
            </button>
          );
        })}
      </div>
      <div className="toolbar">
        <div className="search-box"><Search size={16} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tl("Client, téléphone, numéro ou description…")} /></div>
        <button className="btn" onClick={printProduction} disabled={!productionList.length} title={tl("Quantités à préparer pour les commandes affichées, sans les prix")}>
          <Printer size={16} />  {tl("Liste à préparer")}</button>
      </div>
      {list === null ? null : list.length === 0 ? (
        <Empty title={tl("Aucune commande")}>
          <p className="muted">{tl("Gâteau d'anniversaire, plateau traiteur, repas de fête : notez la date de retrait, l'acompte et le modèle. Le jour venu, la caisse retire la commande et encaisse le reste.")}</p>
        </Empty>
      ) : (
        <div className="order-list">
          {list.map((o) => <OrderCard key={o.id} order={o} onChange={replace} onEdit={(x) => setEditing(x)} />)}
        </div>
      )}
      {editing && (
        <OrderFormModal
          order={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}
