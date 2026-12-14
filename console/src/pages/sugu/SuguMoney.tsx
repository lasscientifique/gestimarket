import { useState } from "react";
import { Check, Copy, RefreshCw, Search, Send, Store, X } from "lucide-react";
import type { Me, Nav } from "../../App";
import { rpc } from "../../lib/sb";
import { dateTime, money } from "../../lib/fmt";
import { ActionModal, Badge, Empty, ErrorBox, Spinner, Tabs, useLoad, useToast } from "../../ui";
import { SUGU_PAY_METHOD, SUGU_PAYOUT_STATUS, SUGU_REFUND_STATUS } from "./common";

type Payout = {
  id: string; store_id: string; store_code: string; store_name: string; owner_name: string; owner_phone: string;
  amount: number; fee: number; to_send: number; method: string; account_name: string; account_number: string;
  status: string; reference: string | null; failure_reason: string | null; created_at: string; processed_at: string | null;
};

type Refund = {
  id: string; order_id: string; order_number: string; amount: number; method: string; status: string; reference: string | null;
  created_at: string; processed_at: string | null; payment_method: string; payment_ref: string | null; order_total: number;
  buyer_name: string | null; buyer_phone: string; buyer_email: string; store_name: string; store_code: string; dispute_number: string | null;
};

type Ask =
  | { kind: "payout"; row: Payout; decision: "paid" | "failed" }
  | { kind: "refund"; row: Refund; decision: "refunded" | "failed" };

export function SuguMoney({ nav, tab }: { me: Me; nav: Nav; tab?: string }) {
  const [view, setView] = useState<"payouts" | "refunds">(tab === "refunds" ? "refunds" : "payouts");
  return (
    <div className="stack-lg">
      <Tabs value={view} onChange={setView} items={[["payouts", "Retraits des vendeurs"], ["refunds", "Remboursements des clientes"]]} />
      {view === "payouts" ? <Payouts nav={nav} /> : <Refunds />}
    </div>
  );
}

function Filters({ status, setStatus, items, onSearch, reload, busy, placeholder }: {
  status: string; setStatus: (s: string) => void; items: [string, string][]; onSearch: (q: string) => void; reload: () => void; busy: boolean; placeholder: string;
}) {
  const [q, setQ] = useState("");
  return (
    <>
      <div className="chips">
        {items.map(([k, l]) => (
          <button key={k} className={`chip-btn${status === k ? " active" : ""}`} onClick={() => setStatus(k)}>
            {l}
          </button>
        ))}
      </div>
      <form className="toolbar wrap" onSubmit={(e) => (e.preventDefault(), onSearch(q))}>
        <div className="search">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
        </div>
        <button className="btn">Chercher</button>
        <button type="button" className="btn" onClick={reload} disabled={busy} aria-label="Actualiser">
          <RefreshCw size={15} />
        </button>
      </form>
    </>
  );
}

function CopyBtn({ text }: { text: string }) {
  const toast = useToast();
  return (
    <button type="button" className="icon-btn" title="Copier" aria-label="Copier"
      onClick={() => navigator.clipboard.writeText(text).then(() => toast.info("Copié."), () => undefined)}>
      <Copy size={14} />
    </button>
  );
}

function Payouts({ nav }: { nav: Nav }) {
  const toast = useToast();
  const [status, setStatus] = useState("todo");
  const [search, setSearch] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);
  const { data, error, busy, reload } = useLoad(() => rpc<Payout[]>("sugu_console_payouts", { p_status: status, p_search: search }), [status, search]);

  const mark = async (r: Payout) => {
    try {
      await rpc("sugu_console_payout_decide", { p_id: r.id, p_decision: "processing" });
      toast.ok("Marqué « envoi en cours » : le vendeur voit que vous vous en occupez.");
      reload();
    } catch (e) {
      toast.fail(e);
    }
  };

  return (
    <div className="stack">
      <Filters status={status} setStatus={setStatus} onSearch={setSearch} reload={reload} busy={busy} placeholder="Boutique, numéro, référence"
        items={[["todo", "À payer"], ["paid", "Payés"], ["failed", "Échoués"], ["cancelled", "Annulés"], ["all", "Tous"]]} />
      {status === "todo" && (
        <p className="muted small">
          Envoyez la somme « à envoyer » sur le numéro du vendeur depuis le téléphone marchand, puis touchez « Payé » et collez la référence du SMS de
          l'opérateur. Le vendeur est prévenu tout seul. « Échoué » remet la somme sur son solde.
        </p>
      )}
      {error && <ErrorBox error={error} retry={reload} />}
      {!data ? <Spinner /> : !data.length ? <Empty>{status === "todo" ? "Aucun retrait à payer." : "Aucun retrait."}</Empty> : (
        <div className="pay-list">
          {data.map((r) => (
            <article key={r.id} className="pay-card">
              <div className="pay-main">
                <div>
                  <strong>{money(r.to_send)}</strong> à envoyer · {SUGU_PAY_METHOD[r.method] ?? r.method}{" "}
                  <Badge tone={SUGU_PAYOUT_STATUS[r.status]?.[1]}>{SUGU_PAYOUT_STATUS[r.status]?.[0] ?? r.status}</Badge>
                </div>
                <div className="row">
                  Vers <strong className="mono">{r.account_number}</strong> <CopyBtn text={r.account_number} /> au nom de {r.account_name || "—"}
                </div>
                <div>
                  <button className="link-btn" onClick={() => nav("sugu-shops", `id:${r.store_id}`)}>
                    <Store size={13} /> {r.store_name} ({r.store_code})
                  </button>{" "}
                  <span className="muted small">{r.owner_name}{r.owner_phone ? ` · ${r.owner_phone}` : ""}</span>
                </div>
                <div className="muted small">
                  Demandé {dateTime(r.created_at)} · retrait {money(r.amount)}{r.fee ? `, frais ${money(r.fee)}` : ""}
                  {r.reference && <> · réf. <span className="mono">{r.reference}</span></>}
                  {r.processed_at && ` · traité ${dateTime(r.processed_at)}`}
                </div>
                {r.failure_reason && <div className="muted small">Motif : {r.failure_reason}</div>}
              </div>
              {(r.status === "requested" || r.status === "processing") && (
                <div className="pay-actions">
                  {r.status === "requested" && (
                    <button className="btn" onClick={() => mark(r)}>
                      <Send size={15} /> Envoi en cours
                    </button>
                  )}
                  <button className="btn btn-primary" onClick={() => setAsk({ kind: "payout", row: r, decision: "paid" })}>
                    <Check size={16} /> Payé
                  </button>
                  <button className="btn btn-danger-outline" onClick={() => setAsk({ kind: "payout", row: r, decision: "failed" })}>
                    <X size={16} /> Échoué
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
      {ask?.kind === "payout" && (
        <ActionModal
          title={ask.decision === "paid" ? `Retrait payé : ${ask.row.store_name}` : `Retrait échoué : ${ask.row.store_name}`}
          intro={ask.decision === "paid"
            ? <><strong>{money(ask.row.to_send)}</strong> envoyés au {ask.row.account_number}. Vérifiez le SMS de l'opérateur avant de confirmer.</>
            : <>La somme de {money(ask.row.amount)} revient sur le solde du vendeur. Il verra le motif.</>}
          fields={ask.decision === "paid" ? [{ key: "reference", label: "Référence du transfert *", hint: "Copiée du SMS de l'opérateur ; jamais deux fois la même." }] : []}
          reason={ask.decision === "failed"}
          reasonLabel="Motif visible par le vendeur *"
          confirm={ask.decision === "paid" ? "Confirmer le paiement" : "Marquer échoué"}
          danger={ask.decision === "failed"}
          onClose={() => setAsk(null)}
          onSubmit={async (v, reason) => {
            await rpc("sugu_console_payout_decide", { p_id: ask.row.id, p_decision: ask.decision, p_reference: v.reference ?? null, p_reason: reason || null });
            toast.ok(ask.decision === "paid" ? "Retrait payé : le vendeur est prévenu." : "Retrait marqué échoué : la somme est revenue sur son solde.");
            reload();
          }}
        />
      )}
    </div>
  );
}

function Refunds() {
  const toast = useToast();
  const [status, setStatus] = useState("todo");
  const [search, setSearch] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);
  const { data, error, busy, reload } = useLoad(() => rpc<Refund[]>("sugu_console_refunds", { p_status: status, p_search: search }), [status, search]);

  return (
    <div className="stack">
      <Filters status={status} setStatus={setStatus} onSearch={setSearch} reload={reload} busy={busy} placeholder="Commande, nom, téléphone, référence"
        items={[["todo", "À rembourser"], ["refunded", "Remboursés"], ["failed", "Échoués"], ["all", "Tous"]]} />
      {status === "todo" && (
        <p className="muted small">
          Renvoyez la somme à la cliente par le même moyen que son paiement, puis touchez « Remboursé » avec la référence du SMS de l'opérateur.
        </p>
      )}
      {error && <ErrorBox error={error} retry={reload} />}
      {!data ? <Spinner /> : !data.length ? <Empty>{status === "todo" ? "Aucun remboursement à faire." : "Aucun remboursement."}</Empty> : (
        <div className="pay-list">
          {data.map((r) => (
            <article key={r.id} className="pay-card">
              <div className="pay-main">
                <div>
                  <strong>{money(r.amount)}</strong> à rembourser · {SUGU_PAY_METHOD[r.payment_method] ?? r.payment_method}{" "}
                  <Badge tone={SUGU_REFUND_STATUS[r.status]?.[1]}>{SUGU_REFUND_STATUS[r.status]?.[0] ?? r.status}</Badge>
                </div>
                <div className="row">
                  {r.buyer_name || "Cliente"}
                  {r.buyer_phone && <> · <strong className="mono">{r.buyer_phone}</strong> <CopyBtn text={r.buyer_phone} /></>}
                  {r.buyer_email && <span className="muted small">{r.buyer_email}</span>}
                </div>
                <div className="muted small">
                  Commande {r.order_number} ({money(r.order_total)}) chez {r.store_name} ({r.store_code})
                  {r.dispute_number && ` · litige ${r.dispute_number}`}
                  {r.payment_ref && <> · paiement réf. <span className="mono">{r.payment_ref}</span></>}
                </div>
                <div className="muted small">
                  Créé {dateTime(r.created_at)}
                  {r.reference && <> · remboursé réf. <span className="mono">{r.reference}</span></>}
                  {r.processed_at && ` · traité ${dateTime(r.processed_at)}`}
                </div>
              </div>
              {(r.status === "pending" || r.status === "processing" || r.status === "failed") && (
                <div className="pay-actions">
                  <button className="btn btn-primary" onClick={() => setAsk({ kind: "refund", row: r, decision: "refunded" })}>
                    <Check size={16} /> Remboursé
                  </button>
                  {r.status !== "failed" && (
                    <button className="btn btn-danger-outline" onClick={() => setAsk({ kind: "refund", row: r, decision: "failed" })}>
                      <X size={16} /> Échoué
                    </button>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
      {ask?.kind === "refund" && (
        <ActionModal
          title={ask.decision === "refunded" ? `Remboursement fait : ${ask.row.order_number}` : `Remboursement échoué : ${ask.row.order_number}`}
          intro={ask.decision === "refunded"
            ? <><strong>{money(ask.row.amount)}</strong> renvoyés à {ask.row.buyer_name || "la cliente"}{ask.row.buyer_phone ? ` (${ask.row.buyer_phone})` : ""}. Vérifiez le SMS de l'opérateur.</>
            : <>Le remboursement reste à faire : vous pourrez le refaire plus tard.</>}
          fields={ask.decision === "refunded" ? [{ key: "reference", label: "Référence du remboursement *", hint: "Copiée du SMS de l'opérateur." }] : []}
          reason={ask.decision === "failed"}
          reasonLabel="Motif de l'échec (inscrit au journal) *"
          confirm={ask.decision === "refunded" ? "Confirmer le remboursement" : "Marquer échoué"}
          danger={ask.decision === "failed"}
          onClose={() => setAsk(null)}
          onSubmit={async (v, reason) => {
            await rpc("sugu_console_refund_decide", { p_id: ask.row.id, p_decision: ask.decision, p_reference: v.reference ?? null, p_reason: reason || null });
            toast.ok(ask.decision === "refunded" ? "Remboursement enregistré." : "Remboursement marqué échoué.");
            reload();
          }}
        />
      )}
    </div>
  );
}
