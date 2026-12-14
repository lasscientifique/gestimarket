import { useState } from "react";
import { ArrowLeft, Gavel, MessageCircle, RefreshCw, Search, Store } from "lucide-react";
import type { Me, Nav } from "../../App";
import { openUrl, rpc, waLink } from "../../lib/sb";
import { dateTime, money } from "../../lib/fmt";
import { Badge, Empty, ErrorBox, Field, Modal, Spinner, useLoad, useToast } from "../../ui";
import { errText } from "../../lib/sb";
import {
  PrivatePhoto, SUGU_DISPUTE_REASON, SUGU_DISPUTE_STATUS, SUGU_DISPUTE_WISH, SUGU_ORDER_STATUS, SUGU_OUTCOME, SUGU_PAY_METHOD,
} from "./common";

type Row = {
  id: string; number: string; status: string; reason: string; wish: string; amount_claimed: number; offer_amount: number | null;
  outcome: string | null; refund_amount: number | null; created_at: string; updated_at: string; order_number: string; order_total: number;
  buyer_name: string | null; store_name: string; store_code: string;
};

type Detail = {
  dispute: Row & { description: string; photos: string[]; resolution_note: string | null; resolved_by: string | null;
    seller_deadline: string | null; buyer_deadline: string | null; resolved_at: string | null };
  order: { id: string; number: string; status: string; payment_method: string; payment_status: string; subtotal: number; delivery_fee: number;
    total: number; created_at: string; delivered_at: string | null;
    items: { name: string; color: string | null; size: string | null; quantity: number; unit_price: number; line_total: number }[];
    events: { status: string; actor: string; note: string | null; created_at: string }[] };
  buyer: { name: string | null; phone: string | null; email: string | null; city: string | null } | null;
  shop: { store_id: string; code: string; name: string; owner_name: string; phone: string; email: string } | null;
  messages: { author: string; body: string; photos: string[] | null; created_at: string }[];
  photo_bucket: string;
  can_resolve: boolean;
};

const AUTHOR: Record<string, string> = { buyer: "Cliente", seller: "Vendeur", support: "Sugu Eden", system: "Sugu" };

export function SuguDisputes({ nav, id }: { me: Me; nav: Nav; id?: string }) {
  return id ? <DisputeDetail id={id} nav={nav} /> : <DisputeList nav={nav} />;
}

function DisputeList({ nav }: { nav: Nav }) {
  const [status, setStatus] = useState("escalated");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const { data, error, busy, reload } = useLoad(() => rpc<Row[]>("sugu_console_disputes", { p_status: status, p_search: search }), [status, search]);
  return (
    <div className="stack-lg">
      <div className="chips">
        {[["escalated", "À trancher"], ["open", "En cours (cliente / vendeur)"], ["resolved", "Clos"], ["all", "Tous"]].map(([k, l]) => (
          <button key={k} className={`chip-btn${status === k ? " active" : ""}`} onClick={() => setStatus(k)}>
            {l}
          </button>
        ))}
      </div>
      <form className="toolbar wrap" onSubmit={(e) => (e.preventDefault(), setSearch(q))}>
        <div className="search">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="N° de litige ou de commande, cliente, boutique" />
        </div>
        <button className="btn">Chercher</button>
        <button type="button" className="btn" onClick={reload} disabled={busy} aria-label="Actualiser">
          <RefreshCw size={15} />
        </button>
      </form>
      {error && <ErrorBox error={error} retry={reload} />}
      {!data ? <Spinner /> : !data.length ? <Empty>{status === "escalated" ? "Aucun litige à trancher." : "Aucun litige."}</Empty> : (
        <div className="pay-list">
          {data.map((d) => (
            <article key={d.id} className="pay-card">
              <div className="pay-main">
                <div>
                  <strong>{d.number}</strong> · {SUGU_DISPUTE_REASON[d.reason] ?? d.reason}{" "}
                  <Badge tone={SUGU_DISPUTE_STATUS[d.status]?.[1]}>{SUGU_DISPUTE_STATUS[d.status]?.[0] ?? d.status}</Badge>
                </div>
                <div>
                  {d.buyer_name || "Cliente"} contre {d.store_name} ({d.store_code}) · commande {d.order_number} ({money(d.order_total)})
                </div>
                <div className="muted small">
                  Demande : {SUGU_DISPUTE_WISH[d.wish] ?? d.wish}, {money(d.amount_claimed)}
                  {d.offer_amount ? ` · offre du vendeur ${money(d.offer_amount)}` : ""}
                  {d.outcome && ` · décision : ${SUGU_OUTCOME[d.outcome] ?? d.outcome}${d.refund_amount ? ` (${money(d.refund_amount)})` : ""}`}
                  {" · "}ouvert {dateTime(d.created_at)}
                </div>
              </div>
              <div className="pay-actions">
                <button className={`btn${d.status === "escalated" ? " btn-primary" : ""}`} onClick={() => nav("sugu-disputes", d.id)}>
                  <Gavel size={15} /> {d.status === "escalated" ? "Trancher" : "Ouvrir"}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function DisputeDetail({ id, nav }: { id: string; nav: Nav }) {
  const { data: d, error, busy, reload } = useLoad(() => rpc<Detail>("sugu_console_dispute", { p_id: id }), [id]);
  const [decide, setDecide] = useState(false);
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!d) return <Spinner />;
  const x = d.dispute;
  return (
    <div className="stack-lg">
      <div className="row-between">
        <button className="btn btn-sm" onClick={() => nav("sugu-disputes")}>
          <ArrowLeft size={15} /> Litiges
        </button>
        <div className="row">
          <button className="btn btn-sm" onClick={reload} disabled={busy}>
            <RefreshCw size={15} /> Actualiser
          </button>
          {d.can_resolve && (
            <button className="btn btn-primary" onClick={() => setDecide(true)}>
              <Gavel size={16} /> Trancher
            </button>
          )}
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <h3 className="card-title">
            Litige {x.number} <Badge tone={SUGU_DISPUTE_STATUS[x.status]?.[1]}>{SUGU_DISPUTE_STATUS[x.status]?.[0] ?? x.status}</Badge>
          </h3>
          <span className="muted small">ouvert {dateTime(x.created_at)}</span>
        </div>
        <dl className="kv">
          <div><dt>Motif</dt><dd>{SUGU_DISPUTE_REASON[x.reason] ?? x.reason}</dd></div>
          <div><dt>Demande</dt><dd>{SUGU_DISPUTE_WISH[x.wish] ?? x.wish} · {money(x.amount_claimed)}</dd></div>
          {x.offer_amount ? <div><dt>Offre du vendeur</dt><dd>{money(x.offer_amount)}</dd></div> : null}
          {x.outcome && <div><dt>Décision</dt><dd>{SUGU_OUTCOME[x.outcome] ?? x.outcome}{x.refund_amount ? ` · ${money(x.refund_amount)}` : ""} ({x.resolved_by === "support" ? "Sugu Eden" : x.resolved_by})</dd></div>}
          {x.resolution_note && <div><dt>Explication</dt><dd>{x.resolution_note}</dd></div>}
        </dl>
        <p>{x.description}</p>
        {x.photos?.length > 0 && (
          <div className="sugu-photos">
            {x.photos.map((p) => <PrivatePhoto key={p} bucket={d.photo_bucket} path={p} />)}
          </div>
        )}
      </section>

      <div className="grid-2">
        <section className="card">
          <h3 className="card-title">Cliente</h3>
          {d.buyer ? (
            <dl className="kv">
              <div><dt>Nom</dt><dd>{d.buyer.name || "—"}</dd></div>
              <div><dt>Téléphone</dt><dd>{d.buyer.phone || "—"}{d.buyer.phone && <WaBtn phone={d.buyer.phone} />}</dd></div>
              <div><dt>E-mail</dt><dd>{d.buyer.email || "—"}</dd></div>
              <div><dt>Ville</dt><dd>{d.buyer.city || "—"}</dd></div>
            </dl>
          ) : <p className="muted">Compte supprimé.</p>}
        </section>
        <section className="card">
          <h3 className="card-title">Boutique</h3>
          {d.shop && (
            <dl className="kv">
              <div><dt>Boutique</dt><dd>
                <button className="link-btn" onClick={() => nav("sugu-shops", `id:${d.shop!.store_id}`)}><Store size={13} /> {d.shop.name} ({d.shop.code})</button>
              </dd></div>
              <div><dt>Propriétaire</dt><dd>{d.shop.owner_name || "—"}</dd></div>
              <div><dt>Téléphone</dt><dd>{d.shop.phone || "—"}{d.shop.phone && <WaBtn phone={d.shop.phone} />}</dd></div>
            </dl>
          )}
        </section>
      </div>

      <section className="card">
        <h3 className="card-title">Commande {d.order.number}</h3>
        <p className="muted small">
          {SUGU_ORDER_STATUS[d.order.status] ?? d.order.status} · {SUGU_PAY_METHOD[d.order.payment_method] ?? d.order.payment_method} · passée{" "}
          {dateTime(d.order.created_at)}{d.order.delivered_at && ` · livrée ${dateTime(d.order.delivered_at)}`}
        </p>
        <table className="table compact">
          <tbody>
            {d.order.items.map((i, k) => (
              <tr key={k}>
                <td>{i.name}{[i.color, i.size].filter(Boolean).length ? <span className="muted"> · {[i.color, i.size].filter(Boolean).join(", ")}</span> : null}</td>
                <td className="num">{i.quantity} × {money(i.unit_price)}</td>
                <td className="num">{money(i.line_total)}</td>
              </tr>
            ))}
            {d.order.delivery_fee > 0 && <tr><td>Livraison</td><td /><td className="num">{money(d.order.delivery_fee)}</td></tr>}
            <tr><td><strong>Total payé</strong></td><td /><td className="num"><strong>{money(d.order.total)}</strong></td></tr>
          </tbody>
        </table>
        {d.order.events.length > 0 && (
          <details>
            <summary className="muted small">Historique de la commande ({d.order.events.length})</summary>
            <ul className="list">
              {d.order.events.map((e, k) => (
                <li key={k}><span>{SUGU_ORDER_STATUS[e.status] ?? e.status}{e.note ? ` · ${e.note}` : ""}</span><span className="muted small">{e.actor} · {dateTime(e.created_at)}</span></li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section className="card">
        <h3 className="card-title">Échanges ({d.messages.length})</h3>
        {!d.messages.length ? <p className="muted">Aucun message.</p> : (
          <div className="sugu-thread">
            {d.messages.map((m, k) => (
              <div key={k} className={`sugu-msg sugu-msg-${m.author}`}>
                <div className="muted small">{AUTHOR[m.author] ?? m.author} · {dateTime(m.created_at)}</div>
                <div>{m.body}</div>
                {m.photos && m.photos.length > 0 && (
                  <div className="sugu-photos">{m.photos.map((p) => <PrivatePhoto key={p} bucket={d.photo_bucket} path={p} />)}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {decide && <DecideModal d={d} onClose={() => setDecide(false)} onDone={reload} />}
    </div>
  );
}

function WaBtn({ phone }: { phone: string }) {
  return (
    <button className="btn btn-sm" title="Écrire sur WhatsApp" onClick={() => void openUrl(waLink(phone))}>
      <MessageCircle size={14} />
    </button>
  );
}

function DecideModal({ d, onClose, onDone }: { d: Detail; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const total = Number(d.order.total);
  const delivered = d.order.status === "delivered";
  const [choice, setChoice] = useState<"full" | "partial" | "none">(delivered && d.dispute.wish === "remboursement_partiel" ? "partial" : "full");
  const [amount, setAmount] = useState(String(d.dispute.offer_amount || d.dispute.amount_claimed || ""));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refund = choice === "full" ? total : choice === "none" ? 0 : Math.round(Number(amount) || 0);
  const ok = note.trim().length >= 10 && (choice !== "partial" || (refund > 0 && refund < total));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await rpc("sugu_console_dispute_resolve", { p_id: d.dispute.id, p_refund_amount: refund, p_note: note.trim() });
      toast.ok(refund ? `Litige clos : ${money(refund)} à rembourser à la cliente.` : "Litige clos sans remboursement.");
      onClose();
      onDone();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Trancher le litige ${d.dispute.number}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted">
          Commande de {money(total)}. La cliente demande : {SUGU_DISPUTE_WISH[d.dispute.wish] ?? d.dispute.wish}, {money(d.dispute.amount_claimed)}.
          La décision est définitive : la cliente et le vendeur la lisent.{" "}
          {delivered
            ? "Le remboursement est retiré du solde du vendeur, puis il apparaît dans Argent → Remboursements."
            : "Commande pas encore livrée : seul un remboursement total est possible, et la commande est annulée."}
        </p>
        <div className="chips">
          {([["full", `Rembourser tout (${money(total)})`], ["partial", "Rembourser une partie"], ["none", "Ne pas rembourser"]] as const)
            .filter(([k]) => delivered || k !== "partial").map(([k, l]) => (
            <button type="button" key={k} className={`chip-btn${choice === k ? " active" : ""}`} onClick={() => setChoice(k)}>{l}</button>
          ))}
        </div>
        {choice === "partial" && (
          <Field label="Montant à rembourser (FCFA) *" hint={`Entre 1 et ${money(total - 1)}.`}>
            <input type="number" min={1} max={total - 1} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
        )}
        <Field label="Explication de la décision *" hint="Visible par la cliente et le vendeur. Ex. « Les photos montrent l'écran fêlé à la livraison : remboursement total. »">
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error && <ErrorBox error={error} />}
        <div className="row-end">
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button className="btn btn-primary" disabled={busy || !ok}>
            {busy ? "Un instant…" : refund ? `Décider : rembourser ${money(refund)}` : "Décider : pas de remboursement"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
