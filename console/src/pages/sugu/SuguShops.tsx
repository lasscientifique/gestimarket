import { useState } from "react";
import { ArrowLeft, BadgeCheck, MessageCircle, RefreshCw, Search, ShieldX, Store } from "lucide-react";
import type { Me, Nav } from "../../App";
import { openUrl, rpc, waLink } from "../../lib/sb";
import { dateOnly, dateTime, money } from "../../lib/fmt";
import { ActionModal, Badge, Empty, ErrorBox, Spinner, useLoad, useToast } from "../../ui";
import { PrivatePhoto, SUGU_ORDER_STATUS, SUGU_PAY_METHOD, SUGU_PAYOUT_STATUS, SUGU_VERIF } from "./common";

type Row = {
  store_id: string; code: string; name: string; slug: string; country: string; city: string; shop_type: string | null; source: string;
  active: boolean; online: boolean; products: number; created_at: string; owner_name: string | null; phone: string | null;
  verification: string; orders_delivered: number;
};

type Detail = {
  store: { id: string; code: string; name: string; owner_name: string | null; phone: string | null; email: string | null; country: string;
    city: string; status: string; source: string | null; created_at: string };
  shop: { slug: string; name: string; city: string; country: string; shop_type: string | null; description: string | null; whatsapp: string | null;
    active: boolean; visible_until: string | null; products: number; online: boolean; created_at: string } | null;
  verification: { seller_type: string; id_front_path: string; id_back_path: string | null; selfie_path: string; business_path: string | null;
    status: string; review_note: string | null; submitted_at: string | null; reviewed_at: string | null } | null;
  docs_bucket: string;
  wallet: { available: number; held: number };
  orders: { total: number; delivered: number; refused: number; cancelled: number; sales: number };
  disputes: number;
  recent_orders: { number: string; status: string; total: number; payment_method: string; created_at: string }[];
  payouts: { id: string; amount: number; status: string; reference: string | null; created_at: string }[];
};

/** arg : « pending » (filtre papiers à vérifier) ou « id:<boutique> » (fiche). */
export function SuguShops({ me, nav, arg }: { me: Me; nav: Nav; arg?: string }) {
  if (arg?.startsWith("id:")) return <ShopDetail me={me} nav={nav} id={arg.slice(3)} />;
  return <ShopList nav={nav} initial={arg === "pending" ? "pending" : "all"} />;
}

function ShopList({ nav, initial }: { nav: Nav; initial: string }) {
  const [filter, setFilter] = useState(initial);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const { data, error, busy, reload } = useLoad(() => rpc<Row[]>("sugu_console_shops", { p_search: search, p_filter: filter }), [search, filter]);
  return (
    <div className="stack-lg">
      <div className="chips">
        {[["all", "Toutes"], ["pending", "Papiers à vérifier"], ["verified", "Vérifiées"], ["offline", "Hors ligne"]].map(([k, l]) => (
          <button key={k} className={`chip-btn${filter === k ? " active" : ""}`} onClick={() => setFilter(k)}>
            {l}
          </button>
        ))}
      </div>
      <form className="toolbar wrap" onSubmit={(e) => (e.preventDefault(), setSearch(q))}>
        <div className="search">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Code GM, nom, téléphone, propriétaire" />
        </div>
        <button className="btn">Chercher</button>
        <button type="button" className="btn" onClick={reload} disabled={busy} aria-label="Actualiser">
          <RefreshCw size={15} />
        </button>
      </form>
      {error && <ErrorBox error={error} retry={reload} />}
      {!data ? <Spinner /> : !data.length ? <Empty>Aucune boutique.</Empty> : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr><th>Boutique</th><th>Ville</th><th>Vitrine</th><th>Papiers</th><th className="num">Produits</th><th className="num">Livrées</th><th>Depuis</th></tr>
            </thead>
            <tbody>
              {data.map((s) => (
                <tr key={s.store_id} className="row-link" onClick={() => nav("sugu-shops", `id:${s.store_id}`)}>
                  <td><strong>{s.name}</strong> <span className="muted small">{s.code}</span><div className="muted small">{s.owner_name}{s.phone ? ` · ${s.phone}` : ""}</div></td>
                  <td>{s.city}</td>
                  <td>{s.online ? <Badge tone="success">en ligne</Badge> : <Badge>hors ligne</Badge>}{s.source === "pc" && <span className="muted small"> depuis GestiMarket</span>}</td>
                  <td><Badge tone={SUGU_VERIF[s.verification]?.[1]}>{SUGU_VERIF[s.verification]?.[0] ?? s.verification}</Badge></td>
                  <td className="num">{s.products}</td>
                  <td className="num">{s.orders_delivered}</td>
                  <td>{dateOnly(s.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ShopDetail({ me, nav, id }: { me: Me; nav: Nav; id: string }) {
  const toast = useToast();
  const { data: d, error, busy, reload } = useLoad(() => rpc<Detail>("sugu_console_shop", { p_store_id: id }), [id]);
  const [ask, setAsk] = useState<"verified" | "rejected" | null>(null);
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!d) return <Spinner />;
  const v = d.verification;
  const canReview = me.role !== "paiements" && v && v.status !== "verified";
  const phone = d.shop?.whatsapp || d.store.phone;

  return (
    <div className="stack-lg">
      <div className="row-between">
        <button className="btn btn-sm" onClick={() => nav("sugu-shops")}>
          <ArrowLeft size={15} /> Boutiques
        </button>
        <div className="row">
          <button className="btn btn-sm" onClick={() => nav("stores", d.store.id)} title="Fiche GestiMarket (abonnement, appareils)">
            <Store size={15} /> Fiche GestiMarket
          </button>
          <button className="btn btn-sm" onClick={reload} disabled={busy}>
            <RefreshCw size={15} /> Actualiser
          </button>
        </div>
      </div>

      <div className="grid-2">
        <section className="card">
          <h3 className="card-title">
            {d.shop?.name ?? d.store.name} <span className="muted">{d.store.code}</span>{" "}
            {d.shop?.online ? <Badge tone="success">vitrine en ligne</Badge> : <Badge>vitrine hors ligne</Badge>}
          </h3>
          <dl className="kv">
            <div><dt>Propriétaire</dt><dd>{d.store.owner_name || "—"}</dd></div>
            <div><dt>Téléphone</dt><dd>{phone || "—"}{phone && (
              <button className="btn btn-sm" title="Écrire sur WhatsApp" onClick={() => void openUrl(waLink(phone))}><MessageCircle size={14} /></button>
            )}</dd></div>
            <div><dt>E-mail</dt><dd>{d.store.email || "—"}</dd></div>
            <div><dt>Ville</dt><dd>{d.shop?.city ?? d.store.city}, {d.shop?.country ?? d.store.country}</dd></div>
            {d.shop && <div><dt>Adresse Sugu</dt><dd className="mono">/{d.shop.slug}</dd></div>}
            <div><dt>Produits</dt><dd>{d.shop?.products ?? 0}</dd></div>
            <div><dt>Créée</dt><dd>{dateOnly(d.shop?.created_at ?? d.store.created_at)} {d.store.source === "sugu" ? "(depuis l'app Sugu)" : ""}</dd></div>
          </dl>
          {d.shop?.description && <p className="muted small">{d.shop.description}</p>}
        </section>

        <section className="card">
          <h3 className="card-title">Ventes</h3>
          <dl className="kv">
            <div><dt>Commandes</dt><dd>{d.orders.total} · {d.orders.delivered} livrée(s) · {d.orders.refused} refusée(s) · {d.orders.cancelled} annulée(s)</dd></div>
            <div><dt>Ventes livrées</dt><dd>{money(d.orders.sales)}</dd></div>
            <div><dt>Litiges</dt><dd>{d.disputes}</dd></div>
            <div><dt>Solde disponible</dt><dd>{money(d.wallet.available)}{d.wallet.available < 0 && <Badge tone="danger">dû à Sugu</Badge>}</dd></div>
            <div><dt>Bloqué (délai)</dt><dd>{money(d.wallet.held)}</dd></div>
          </dl>
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <h3 className="card-title">
            Papiers du vendeur{" "}
            <Badge tone={SUGU_VERIF[v?.status ?? "none"]?.[1]}>{SUGU_VERIF[v?.status ?? "none"]?.[0]}</Badge>
          </h3>
          {canReview && (
            <div className="row">
              <button className="btn btn-primary" onClick={() => setAsk("verified")}><BadgeCheck size={16} /> Valider</button>
              <button className="btn btn-danger-outline" onClick={() => setAsk("rejected")}><ShieldX size={16} /> Refuser</button>
            </div>
          )}
        </div>
        {!v ? <p className="muted">Le vendeur n'a pas encore envoyé ses papiers.</p> : (
          <>
            <p className="muted small">
              {v.seller_type === "entreprise" ? "Entreprise" : "Particulier"} · envoyés {dateTime(v.submitted_at)}
              {v.reviewed_at && ` · décision ${dateTime(v.reviewed_at)}`}{v.review_note && ` · ${v.review_note}`}
            </p>
            <div className="sugu-photos">
              <PrivatePhoto bucket={d.docs_bucket} path={v.id_front_path} label="Pièce d'identité (recto)" />
              {v.id_back_path && <PrivatePhoto bucket={d.docs_bucket} path={v.id_back_path} label="Verso" />}
              <PrivatePhoto bucket={d.docs_bucket} path={v.selfie_path} label="Selfie avec la pièce" />
              {v.business_path && <PrivatePhoto bucket={d.docs_bucket} path={v.business_path} label="Registre de commerce" />}
            </div>
            <p className="muted small">Vérifiez : même visage sur le selfie et la pièce, nom identique au propriétaire, pièce non expirée et lisible.</p>
          </>
        )}
      </section>

      <div className="grid-2">
        <section className="card">
          <h3 className="card-title">Dernières commandes</h3>
          {!d.recent_orders.length ? <p className="muted">Aucune commande.</p> : (
            <table className="table compact">
              <tbody>
                {d.recent_orders.map((o) => (
                  <tr key={o.number}>
                    <td>{o.number}<div className="muted small">{dateTime(o.created_at)}</div></td>
                    <td>{SUGU_ORDER_STATUS[o.status] ?? o.status}<div className="muted small">{SUGU_PAY_METHOD[o.payment_method] ?? o.payment_method}</div></td>
                    <td className="num">{money(o.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <section className="card">
          <h3 className="card-title">Retraits</h3>
          {!d.payouts.length ? <p className="muted">Aucun retrait.</p> : (
            <table className="table compact">
              <tbody>
                {d.payouts.map((p) => (
                  <tr key={p.id}>
                    <td>{dateTime(p.created_at)}{p.reference && <div className="muted small mono">{p.reference}</div>}</td>
                    <td><Badge tone={SUGU_PAYOUT_STATUS[p.status]?.[1]}>{SUGU_PAYOUT_STATUS[p.status]?.[0] ?? p.status}</Badge></td>
                    <td className="num">{money(p.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      {ask && (
        <ActionModal
          title={ask === "verified" ? "Valider les papiers" : "Refuser les papiers"}
          intro={ask === "verified"
            ? "La boutique reçoit le badge « Vendeur vérifié » et le vendeur est prévenu."
            : "Le vendeur est prévenu avec votre explication et peut renvoyer ses papiers."}
          reason={ask === "rejected"}
          reasonLabel="Ce qui ne va pas (visible par le vendeur) *"
          confirm={ask === "verified" ? "Valider" : "Refuser"}
          danger={ask === "rejected"}
          onClose={() => setAsk(null)}
          onSubmit={async (_v, reason) => {
            await rpc("sugu_console_verification_decide", { p_store_id: id, p_decision: ask, p_note: reason || null });
            toast.ok(ask === "verified" ? "Boutique vérifiée." : "Papiers refusés : le vendeur est prévenu.");
            reload();
          }}
        />
      )}
    </div>
  );
}
