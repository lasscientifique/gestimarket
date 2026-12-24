import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Ban, Check, Gift, Pencil, Plus, Power, Printer, RefreshCw, Store, Trash2, TriangleAlert, X } from "lucide-react";
import type { Me, Nav } from "../App";
import { errText, isAndroid, rpc } from "../lib/sb";
import { dateOnly, dateTime, METHOD, money, PAY_STATUS } from "../lib/fmt";
import { ActionModal, Badge, Empty, ErrorBox, Field, Modal, Spinner, Stat, Tabs, useLoad, useToast } from "../ui";

/**
 * Assistant boutique (GestiMarket 0.44) : marche/arrêt, boutiques pilotes ou toutes les boutiques, consommation et coût chez Anthropic, recharges à valider,
 * cartes de recharge, tarif, crédits inclus, modèles et plafonds. Aucune question ni réponse n'est visible ici :
 * la base n'en garde que le compte.
 */

/** Cours prudent pour comparer le coût (dollars) aux ventes (FCFA). */
const FCFA_PER_USD = 650;
const KINDS: [string, string][] = [["question", "Question, panier, produit par texte"], ["photo", "Photo de produits"], ["invoice", "Facture en photo"], ["plan", "Plan de la boutique"]];
const PLANS: [string, string][] = [["starter", "STARTER, par mois"], ["pro", "PRO, par mois"], ["business", "BUSINESS, par mois"], ["trial", "Essai de 14 jours, une fois"]];
const LIMITS: [string, string, string][] = [
  ["ai_store_hour", "Par boutique et par heure", "demandes"],
  ["ai_store_day", "Par boutique et par jour", "demandes"],
  ["ai_day_cap", "Toutes les boutiques, par jour", "crédits"],
  ["ai_month_usd", "Dépense chez Anthropic, par mois", "dollars"],
];
const MODELS: [string, string][] = [["claude-opus-5-6", "Opus 5.6 (le plus fort, le plus cher)"], ["claude-sonnet-5-6", "Sonnet 5.6 (moitié moins cher)"], ["claude-haiku-5-5", "Haiku 5.5 (le moins cher)"]];
const EFFORTS: [string, string][] = [["low", "léger"], ["medium", "moyen"], ["high", "fort"]];

type Pack = { price: number; credits: number };
type Topup = {
  id: string; created_at: string; price: number; credits: number; method: string; reference: string; payer_phone: string; status: string; note: string;
  store_id: string; store_code: string; store_name: string;
};
type Pilot = {
  store_id: string; code: string; name: string; status: string; added_at: string; plan: string | null; trial: boolean; balance: number; requests: number;
  last_request: string | null; version: string;
};
type Batch = { batch: string; created_at: string; price: number; credits: number; total: number; used: number; cancelled: number };
type Data = {
  config: Record<string, string>;
  pilots: Pilot[];
  month: { requests: number; free: number; failed: number; credits: number; credits_bought: number; cost_micro: number; stores: number };
  today: { credits: number; cost_micro: number };
  kinds: { kind: string; model: string; done: number; free: number; failed: number; credits: number; cost_micro: number }[];
  stores: { store_id: string; code: string; name: string; requests: number; credits: number; cost_micro: number; balance: number }[];
  sales: { topups: number; cards: number };
  topups: Topup[];
  batches: Batch[];
};
type NewCards = { batch: string; price: number; credits: number; cards: { serial: string; code: string }[] };
type Tab = "use" | "topups" | "cards" | "settings";

const usd = (micro: number) => `${(Number(micro) / 1e6).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
const fcfa = (micro: number) => money((Number(micro) / 1e6) * FCFA_PER_USD);
const parse = <T,>(text: string | undefined, fallback: T): T => {
  try {
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
};

export function Assistant({ me, nav, tab }: { me: Me; nav: Nav; tab?: string }) {
  const first: Tab = tab === "topups" || tab === "cards" || tab === "settings" ? tab : "use";
  const [t, setT] = useState<Tab>(first);
  useEffect(() => setT(first), [first]);
  const { data, error, busy, reload } = useLoad(() => rpc<Data>("gm_console_ai"), []);
  if (error && !data) return <ErrorBox error={error} retry={reload} />;
  if (!data) return <Spinner />;
  const waiting = data.topups.filter((x) => x.status === "declared").length;
  return (
    <div className="stack-lg">
      {error && <ErrorBox error={error} retry={reload} />}
      <Tabs
        value={t}
        onChange={setT}
        items={[["use", "Utilisation"], ["topups", waiting ? `Recharges (${waiting})` : "Recharges"], ["cards", "Cartes de recharge"], ["settings", "Réglages"]]}
      />
      {t === "use" && <Use me={me} nav={nav} data={data} busy={busy} reload={reload} onTopups={() => setT("topups")} />}
      {t === "topups" && <Topups me={me} nav={nav} rows={data.topups} reload={reload} />}
      {t === "cards" && <RechargeCards me={me} data={data} reload={reload} />}
      {t === "settings" && <AiSettings me={me} config={data.config} reload={reload} />}
    </div>
  );
}

// ───────────────────────────── Utilisation ─────────────────────────────

function Use({ me, nav, data, busy, reload, onTopups }: { me: Me; nav: Nav; data: Data; busy: boolean; reload: () => void; onTopups: () => void }) {
  const toast = useToast();
  const [power, setPower] = useState(false);
  const [gift, setGift] = useState<string | null>(null);
  const on = data.config.ai_enabled === "true";
  const all = data.config.ai_scope === "all";
  const pilots = data.pilots.length;
  const { month: m, today, sales } = data;
  const cap = Number(data.config.ai_month_usd ?? 0);
  const spent = m.cost_micro / 1e6;
  const sold = Number(sales.topups) + Number(sales.cards);
  const waiting = data.topups.filter((x) => x.status === "declared").length;
  return (
    <>
      <div className={`alert ${on && (all || pilots) ? "alert-info" : "alert-warning"}`}>
        <Power size={18} />
        <span>
          <strong>
            {!on ? "L'assistant est coupé." : all ? "L'assistant est ouvert à toutes les boutiques." : pilots ? `L'assistant est ouvert à ${pilots} boutique(s) pilote(s).` : "L'assistant est en marche, mais ouvert à personne."}
          </strong>{" "}
          {!on
            ? "Aucune demande ne part. Dans les boutiques, l'aide gratuite et la caisse continuent."
            : all
              ? "Celles dont le propriétaire l'a activé peuvent poser leurs questions."
              : pilots
                ? "Pour les autres, il reste en pause."
                : "Ajoutez une boutique pilote ci-dessous."}
        </span>
        {me.role === "direction" && (
          <button className={`btn btn-sm ${on ? "btn-danger-outline" : "btn-primary"}`} onClick={() => setPower(true)}>
            {on ? "Couper l'assistant" : "Mettre en marche"}
          </button>
        )}
        <button className="btn btn-sm" onClick={reload} disabled={busy} aria-label="Actualiser">
          <RefreshCw size={15} />
        </button>
      </div>
      <div className="stats">
        <Stat label="Demandes réussies ce mois" value={m.requests} hint={`${m.stores} boutique(s) · ${m.free} sans réponse et ${m.failed} ratée(s), gratuites`} />
        <Stat label="Coût chez Anthropic ce mois" value={usd(m.cost_micro)} tone={cap && spent >= cap * 0.8 ? "danger" : "default"} hint={`environ ${fcfa(m.cost_micro)} · plafond ${cap} $`} />
        <Stat label="Recharges vendues ce mois" value={money(sold)} tone="success" hint={`${money(sales.topups)} par téléphone, ${money(sales.cards)} par carte`} />
        <Stat label="Crédits utilisés ce mois" value={m.credits} hint={`dont ${m.credits_bought} achetés · aujourd'hui ${today.credits}`} />
        <Stat label="Recharges à valider" value={waiting} tone={waiting ? "danger" : "success"} onClick={onTopups} />
      </div>
      <Pilots me={me} nav={nav} rows={data.pilots} on={on} all={all} reload={reload} />
      <section className="card">
        <h3 className="card-title">Coût par type de demande</h3>
        <p className="muted small">
          Coût moyen d'une demande réussie, à comparer à son prix en crédits. Calculé à {FCFA_PER_USD} FCFA pour 1 dollar, demandes ratées comprises.
        </p>
        {!data.kinds.length ? (
          <Empty>Aucune demande ce mois-ci.</Empty>
        ) : (
          <div className="table-scroll">
            <table className="table compact">
              <thead>
                <tr>
                  <th>Demande</th>
                  <th>Modèle</th>
                  <th>Réussies</th>
                  <th>Gratuites</th>
                  <th>Crédits</th>
                  <th>Coût</th>
                  <th>Coût par demande</th>
                </tr>
              </thead>
              <tbody>
                {data.kinds.map((k) => (
                  <tr key={`${k.kind}-${k.model}`}>
                    <td>{KINDS.find(([v]) => v === k.kind)?.[1] ?? k.kind}</td>
                    <td className="small">{MODELS.find(([v]) => v === k.model)?.[1].split(" (")[0] ?? (k.model || "—")}</td>
                    <td>{k.done}</td>
                    <td>{k.free + k.failed}</td>
                    <td>{k.credits}</td>
                    <td>{usd(k.cost_micro)}</td>
                    <td>{k.done ? fcfa(k.cost_micro / k.done) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="card">
        <div className="page-head">
          <h3 className="card-title">Boutiques qui s'en servent le plus ce mois</h3>
          {me.role !== "paiements" && (
            <button className="btn btn-sm" onClick={() => setGift("")}>
              <Gift size={15} /> Offrir des crédits
            </button>
          )}
        </div>
        {!data.stores.length ? (
          <Empty>Aucune boutique ce mois-ci.</Empty>
        ) : (
          <div className="table-scroll">
            <table className="table compact">
              <thead>
                <tr>
                  <th>Boutique</th>
                  <th>Demandes</th>
                  <th>Crédits utilisés</th>
                  <th>Coût</th>
                  <th>Solde</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.stores.map((s) => (
                  <tr key={s.store_id}>
                    <td>
                      <button className="link-btn" onClick={() => nav("stores", s.store_id)}>
                        <Store size={13} /> {s.name} ({s.code})
                      </button>
                    </td>
                    <td>{s.requests}</td>
                    <td>{s.credits}</td>
                    <td>{fcfa(s.cost_micro)}</td>
                    <td>{s.balance}</td>
                    <td>
                      {me.role !== "paiements" && (
                        <button className="link-btn" onClick={() => setGift(s.code)}>
                          Offrir
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">Les questions, les photos et les réponses ne sont pas gardées : seul leur nombre est connu.</p>
      </section>
      {power && (
        <ActionModal
          title={on ? "Couper l'assistant" : "Mettre l'assistant en marche"}
          intro={
            on
              ? "Plus aucune demande ne part, dans toutes les boutiques, tout de suite. Leurs crédits restent intacts."
              : `${all ? "Toutes les boutiques qui activent l'assistant pourront s'en servir." : pilots ? `Seulement ${pilots} boutique(s) pilote(s) pourront s'en servir, si leur propriétaire l'active.` : "Aucune boutique pilote n'est choisie : l'assistant ne sera ouvert à personne."} Vérifiez d'abord les prix, les modèles et les plafonds (onglet Réglages), et la clé Anthropic dans les secrets de Supabase.`
          }
          confirm={on ? "Couper" : "Mettre en marche"}
          danger={on}
          onClose={() => setPower(false)}
          onSubmit={async (_v, reason) => {
            await rpc("gm_console_ai_set", { p_key: "ai_enabled", p_value: on ? "false" : "true", p_reason: reason });
            toast.ok(on ? "Assistant coupé." : "Assistant en marche.");
            reload();
          }}
        />
      )}
      {gift !== null && (
        <ActionModal
          title="Offrir des crédits"
          intro="Valables 12 mois, ajoutés tout de suite au solde de la boutique."
          fields={[
            { key: "code", label: "Code de la boutique *", value: gift, hint: "Exemple : GM-000123" },
            { key: "credits", label: "Nombre de crédits *", type: "number", value: "20", hint: "De 1 à 500." },
          ]}
          confirm="Offrir"
          onClose={() => setGift(null)}
          onSubmit={async (v, reason) => {
            const r = await rpc<{ store: string; left: number }>("gm_console_ai_gift", { p_store_code: v.code, p_credits: Number(v.credits), p_reason: reason });
            toast.ok(`${v.credits} crédits offerts à ${r.store} : il lui en reste ${r.left}.`);
            reload();
          }}
        />
      )}
    </>
  );
}

// ───────────────────────────── Boutiques pilotes ─────────────────────────────

/** L'assistant existe dans GestiMarket depuis la version 0.44. */
const tooOld = (version: string) => {
  const [major, minor] = version.split(".").map(Number);
  return major === 0 && minor < 44;
};

function Pilots({ me, nav, rows, on, all, reload }: { me: Me; nav: Nav; rows: Pilot[]; on: boolean; all: boolean; reload: () => void }) {
  const toast = useToast();
  const [act, setAct] = useState<"add" | "scope" | Pilot | null>(null);
  const isDir = me.role === "direction";
  const close = () => setAct(null);
  return (
    <section className="card">
      <div className="page-head">
        <h3 className="card-title">
          Boutiques pilotes <Badge tone={all ? "warning" : "info"}>{all ? "Ouvert à toutes" : "Réservé aux pilotes"}</Badge>
        </h3>
        {isDir && (
          <div className="row">
            <button className="btn btn-sm" onClick={() => setAct("scope")}>
              {all ? "Réserver aux pilotes" : "Ouvrir à toutes"}
            </button>
            <button className="btn btn-sm btn-primary" onClick={() => setAct("add")}>
              <Plus size={15} /> Ajouter une boutique
            </button>
          </div>
        )}
      </div>
      <p className="muted small">
        {all
          ? "La liste ne sert plus : toutes les boutiques peuvent activer l'assistant. Elle est gardée pour le réserver de nouveau aux pilotes."
          : "Seules ces boutiques peuvent se servir de l'assistant. Chez elles, le propriétaire doit encore l'activer : Paramètres → Assistant boutique."}
      </p>
      {!rows.length ? (
        <Empty>Aucune boutique pilote.</Empty>
      ) : (
        <div className="table-scroll">
          <table className="table compact">
            <thead>
              <tr>
                <th>Boutique</th>
                <th>Formule</th>
                <th>GestiMarket</th>
                <th>Demandes</th>
                <th>Dernière demande</th>
                <th>Crédits</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.store_id}>
                  <td>
                    <button className="link-btn" onClick={() => nav("stores", p.store_id)}>
                      <Store size={13} /> {p.name} ({p.code})
                    </button>{" "}
                    {p.status !== "active" && <Badge tone="danger">Suspendue</Badge>}
                  </td>
                  <td>{p.plan ? `${p.plan.toUpperCase()}${p.trial ? " (essai)" : ""}` : <Badge tone="danger">Sans abonnement</Badge>}</td>
                  <td>
                    {p.version || "—"} {tooOld(p.version) && <Badge tone="warning">À mettre à jour</Badge>}
                  </td>
                  <td>{p.requests}</td>
                  <td>{p.last_request ? dateTime(p.last_request) : "—"}</td>
                  <td>{p.balance}</td>
                  <td>
                    {isDir && (
                      <button className="link-btn" onClick={() => setAct(p)}>
                        <X size={13} /> Retirer
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {act === "add" && <AddPilot known={rows.map((p) => p.store_id)} onClose={close} reload={reload} />}
      {act === "scope" && (
        <ActionModal
          title={all ? "Réserver l'assistant aux boutiques pilotes" : "Ouvrir l'assistant à toutes les boutiques"}
          intro={
            all
              ? `Il sera ouvert seulement aux ${rows.length} boutique(s) de la liste. Pour les autres, il se met en pause tout de suite ; leurs crédits restent intacts.`
              : `Chaque propriétaire pourra activer l'assistant dans sa boutique${on ? ", dès maintenant" : ", quand vous le mettrez en marche"}. À faire quand l'essai des boutiques pilotes est bon.`
          }
          confirm={all ? "Réserver aux pilotes" : "Ouvrir à toutes"}
          danger={!all}
          onClose={close}
          onSubmit={async (_v, reason) => {
            await rpc("gm_console_ai_set", { p_key: "ai_scope", p_value: all ? "pilots" : "all", p_reason: reason });
            toast.ok(all ? "Assistant réservé aux boutiques pilotes." : "Assistant ouvert à toutes les boutiques.");
            reload();
          }}
        />
      )}
      {act && typeof act === "object" && (
        <ActionModal
          title={`Retirer ${act.name}`}
          intro={all ? "L'assistant est ouvert à toutes les boutiques : celle-ci pourra encore s'en servir." : "L'assistant se met en pause dans cette boutique, tout de suite. Ses crédits restent intacts."}
          confirm="Retirer"
          danger
          onClose={close}
          onSubmit={async (_v, reason) => {
            await rpc("gm_console_ai_pilot", { p_store_code: act.code, p_on: false, p_reason: reason });
            toast.ok(`${act.name} retirée des boutiques pilotes.`);
            reload();
          }}
        />
      )}
    </section>
  );
}

/** Choix de la boutique par son nom : les boutiques actives qui ne sont pas déjà dans la liste. */
function AddPilot({ known, onClose, reload }: { known: string[]; onClose: () => void; reload: () => void }) {
  const toast = useToast();
  const { data, error, reload: again } = useLoad(
    () => rpc<{ id: string; code: string; name: string; city: string; status: string; plan_label: string | null }[]>("gm_console_stores", { p_search: "", p_filter: "" }),
    [],
  );
  if (!data)
    return (
      <Modal title="Ajouter une boutique pilote" onClose={onClose}>
        {error ? <ErrorBox error={error} retry={again} /> : <Spinner />}
      </Modal>
    );
  const stores = data.filter((s) => s.status === "active" && !known.includes(s.id)).sort((a, b) => a.name.localeCompare(b.name, "fr"));
  return (
    <ActionModal
      title="Ajouter une boutique pilote"
      intro="Prévenez d'abord le propriétaire. Il lui faut GestiMarket 0.44 ou plus récent, et il active l'assistant lui-même. La formule STARTER n'a pas de crédits inclus : offrez-lui-en."
      fields={[
        {
          key: "code",
          label: "Boutique *",
          type: "select",
          options: [["", "Choisissez…"], ...stores.map((s): [string, string] => [s.code, `${s.name} (${s.code}) · ${[s.city, s.plan_label ?? "sans abonnement"].filter(Boolean).join(" · ")}`])],
        },
      ]}
      confirm="Ajouter"
      onClose={onClose}
      onSubmit={async (v, reason) => {
        if (!v.code) throw new Error("Choisissez une boutique.");
        const r = await rpc<{ store: string }>("gm_console_ai_pilot", { p_store_code: v.code, p_on: true, p_reason: reason });
        toast.ok(`${r.store} ajoutée aux boutiques pilotes.`);
        reload();
      }}
    />
  );
}

// ───────────────────────────── Recharges ─────────────────────────────

function Topups({ me, nav, rows, reload }: { me: Me; nav: Nav; rows: Topup[]; reload: () => void }) {
  const toast = useToast();
  const [act, setAct] = useState<{ row: Topup; ok: boolean } | null>(null);
  const canDecide = me.role !== "assistance";
  const paid = (p: Topup) =>
    `${money(p.price)} ${METHOD[p.method] ?? p.method}${p.payer_phone ? `, payé par ${p.payer_phone}` : ""}${p.reference ? `, réf. ${p.reference}` : ""}, le ${dateTime(p.created_at)} (${p.credits} crédits).`;
  return (
    <>
      <p className="muted small">
        Avant de valider : vérifiez sur le téléphone marchand que le montant est bien arrivé, du numéro indiqué. La validation donne les crédits tout de suite.
      </p>
      {!rows.length ? (
        <Empty>Aucune recharge déclarée.</Empty>
      ) : (
        <div className="pay-list">
          {rows.map((p) => (
            <article key={p.id} className="pay-card">
              <div className="pay-main">
                <div>
                  <strong>{money(p.price)}</strong> · {p.credits} crédits · {METHOD[p.method] ?? p.method}{" "}
                  <Badge tone={PAY_STATUS[p.status]?.[1]}>{PAY_STATUS[p.status]?.[0] ?? p.status}</Badge>
                </div>
                <div>
                  <button className="link-btn" onClick={() => nav("stores", p.store_id)}>
                    <Store size={13} /> {p.store_name} ({p.store_code})
                  </button>
                </div>
                <div className="muted small">
                  {p.payer_phone && (
                    <>
                      Payé par <strong>{p.payer_phone}</strong> ·{" "}
                    </>
                  )}
                  Réf. <span className="mono">{p.reference || "sans ID"}</span> · {dateTime(p.created_at)}
                </div>
                {p.note && <div className="muted small">{p.note}</div>}
              </div>
              {p.status === "declared" && canDecide && (
                <div className="pay-actions">
                  <button className="btn btn-primary" onClick={() => setAct({ row: p, ok: true })}>
                    <Check size={16} /> Valider
                  </button>
                  <button className="btn btn-danger-outline" onClick={() => setAct({ row: p, ok: false })}>
                    <X size={16} /> Refuser
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
      {act?.ok && (
        <ActionModal
          title={`Valider la recharge de ${act.row.store_name}`}
          intro={`${paid(act.row)} Vérifiez d'abord le SMS de l'opérateur : même montant, même numéro.`}
          fields={[{ key: "reference", label: "ID de la transaction (facultatif)", value: act.row.reference, hint: "Copié du SMS de l'opérateur : jamais deux fois le même." }]}
          reason={false}
          confirm="Valider"
          onClose={() => setAct(null)}
          onSubmit={async (v) => {
            await rpc("gm_console_ai_topup", { p_id: act.row.id, p_decision: "validate", p_reason: "", p_reference: v.reference ?? "" });
            toast.ok(`${act.row.credits} crédits donnés à ${act.row.store_name}.`);
            reload();
          }}
        />
      )}
      {act && !act.ok && (
        <ActionModal
          title={`Refuser la recharge de ${act.row.store_name}`}
          intro={`${paid(act.row)} Le motif est affiché à la boutique.`}
          reasonLabel="Motif visible par la boutique *"
          confirm="Refuser"
          danger
          onClose={() => setAct(null)}
          onSubmit={async (_v, reason) => {
            await rpc("gm_console_ai_topup", { p_id: act.row.id, p_decision: "refuse", p_reason: reason });
            toast.ok("Recharge refusée.");
            reload();
          }}
        />
      )}
    </>
  );
}

// ───────────────────────────── Cartes de recharge ─────────────────────────────

function RechargeCards({ me, data, reload }: { me: Me; data: Data; reload: () => void }) {
  const toast = useToast();
  const [create, setCreate] = useState(false);
  const [cancel, setCancel] = useState<Batch | null>(null);
  const [printed, setPrinted] = useState<NewCards | null>(null);
  const isDir = me.role === "direction";
  return (
    <>
      <div className="page-head">
        <p className="muted small">Cartes à code pour les crédits de l'assistant : vendues en boutique ou chez un revendeur, crédits immédiats. À ne pas confondre avec les cartes de bon (abonnement).</p>
        {isDir && (
          <button className="btn btn-primary" onClick={() => setCreate(true)}>
            <Plus size={16} /> Nouveau lot
          </button>
        )}
      </div>
      {!data.batches.length ? (
        <Empty>Aucune carte de recharge.</Empty>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Lot</th>
                <th>Créé le</th>
                <th>Carte</th>
                <th>Utilisées</th>
                <th>Annulées</th>
                <th>Restantes</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.batches.map((b) => {
                const left = b.total - b.used - b.cancelled;
                return (
                  <tr key={b.batch}>
                    <td className="mono">{b.batch}</td>
                    <td>{dateOnly(b.created_at)}</td>
                    <td>
                      {money(b.price)} <span className="muted small">{b.credits} crédits</span>
                    </td>
                    <td>
                      {b.used} / {b.total}
                    </td>
                    <td>{b.cancelled}</td>
                    <td>{left}</td>
                    <td>
                      {isDir && left > 0 && (
                        <button className="link-btn" onClick={() => setCancel(b)}>
                          <Ban size={13} /> Annuler
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {create && (
        <NewBatch
          packs={parse<Pack[]>(data.config.ai_packs, [])}
          onClose={() => setCreate(false)}
          onDone={(r) => {
            setCreate(false);
            setPrinted(r);
            reload();
          }}
        />
      )}
      {printed && <PrintRecharges lot={printed} onClose={() => setPrinted(null)} />}
      {cancel && (
        <ActionModal
          title={`Annuler le lot ${cancel.batch}`}
          intro={`Les ${cancel.total - cancel.used - cancel.cancelled} carte(s) pas encore utilisées ne vaudront plus rien (lot perdu ou volé). Les crédits déjà donnés restent.`}
          confirm="Annuler le lot"
          danger
          onClose={() => setCancel(null)}
          onSubmit={async (_v, reason) => {
            const r = await rpc<{ count: number }>("gm_console_ai_cards_cancel", { p_batch: cancel.batch, p_reason: reason });
            toast.ok(`${r.count} carte(s) annulée(s).`);
            reload();
          }}
        />
      )}
    </>
  );
}

function NewBatch({ packs, onClose, onDone }: { packs: Pack[]; onClose: () => void; onDone: (r: NewCards) => void }) {
  const [f, setF] = useState({ price: String(packs[0]?.price ?? ""), count: "10", note: "", reason: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      onDone(await rpc<NewCards>("gm_console_ai_cards", { p_price: Number(f.price), p_count: Number(f.count), p_note: f.note, p_reason: f.reason }));
    } catch (x) {
      setError(errText(x));
      setBusy(false);
    }
  };
  return (
    <Modal title="Nouveau lot de cartes de recharge" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="form-grid">
          <Field label="Recharge *">
            <select value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })}>
              {packs.map((p) => (
                <option key={p.price} value={p.price}>
                  {money(p.price)} : {p.credits} crédits
                </option>
              ))}
            </select>
          </Field>
          <Field label="Nombre de cartes *" hint="De 1 à 200 (10 par page A4).">
            <input type="number" min={1} max={200} value={f.count} onChange={(e) => setF({ ...f, count: e.target.value })} />
          </Field>
        </div>
        <Field label="Note (revendeur, destination…)">
          <input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
        <Field label="Motif (inscrit au journal) *">
          <input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Ex. stock pour le revendeur du marché" />
        </Field>
        <div className="alert alert-warning small">
          <TriangleAlert size={16} /> Les codes ne s'affichent qu'une seule fois, juste après : imprimez-les tout de suite
          {isAndroid ? " (impression depuis le PC de la console)" : ""}.
        </div>
        {error && <ErrorBox error={error} />}
        <div className="row-end">
          <button type="button" className="btn" onClick={onClose}>
            Fermer
          </button>
          <button className="btn btn-primary" disabled={busy || !(Number(f.count) >= 1) || f.reason.trim().length < 3}>
            {busy ? "Création…" : "Créer le lot"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Cartes du lot qui vient d'être créé : 10 par page A4. Codes affichés une seule fois. */
function PrintRecharges({ lot, onClose }: { lot: NewCards; onClose: () => void }) {
  const [printedOnce, setPrintedOnce] = useState(false);
  const close = () => {
    if (!printedOnce && !window.confirm("Les codes ne pourront plus être affichés. Fermer sans imprimer ?")) return;
    onClose();
  };
  const sheet = (
    <div className="print-sheet">
      {lot.cards.map((c) => (
        <div key={c.serial} className="vcard">
          <header>
            <span className="vbrand">GestiMarket · Eden Dev</span>
            <span className="vplan">Assistant · {lot.credits} crédits</span>
          </header>
          <div className="vcode">{c.code}</div>
          <div className="vhow">Dans GestiMarket : Paramètres → Assistant boutique → Recharger → Carte de recharge, puis saisissez le code. Crédits immédiats, valables 12 mois, carte utilisable une seule fois.</div>
          <div className="vmeta">
            <span>N° {c.serial}</span>
            <span>{money(lot.price)}</span>
          </div>
        </div>
      ))}
    </div>
  );
  return (
    <>
      <Modal title={`Lot ${lot.batch} : ${lot.cards.length} carte(s)`} onClose={close} wide>
        <div className="stack">
          <div className="alert alert-warning small">
            <TriangleAlert size={16} /> Imprimez maintenant : ces codes ne seront plus jamais affichés. Gardez les cartes en lieu sûr.
          </div>
          <div className="row">
            <button
              className="btn btn-primary"
              disabled={isAndroid}
              onClick={() => {
                setPrintedOnce(true);
                window.print();
              }}
            >
              <Printer size={16} /> Imprimer (A4, 10 cartes par page)
            </button>
            {isAndroid && <span className="muted small">L'impression se fait depuis la console sur PC.</span>}
          </div>
          <div className="print-preview">{sheet}</div>
        </div>
      </Modal>
      {createPortal(<div className="print-only">{sheet}</div>, document.body)}
    </>
  );
}

// ───────────────────────────── Réglages ─────────────────────────────

type Edit = "ai_costs" | "ai_included" | "ai_packs" | "ai_models" | { limit: string; label: string; unit: string };

function AiSettings({ me, config, reload }: { me: Me; config: Record<string, string>; reload: () => void }) {
  const toast = useToast();
  const [edit, setEdit] = useState<Edit | null>(null);
  const isDir = me.role === "direction";
  const costs = parse<Record<string, number>>(config.ai_costs, {});
  const included = parse<Record<string, number>>(config.ai_included, {});
  const packs = parse<Pack[]>(config.ai_packs, []);
  const models = parse<Record<string, { model: string; effort: string }>>(config.ai_models, {});
  const save = async (key: string, value: string, reason: string) => {
    await rpc("gm_console_ai_set", { p_key: key, p_value: value, p_reason: reason });
    toast.ok("Réglage enregistré : il vaut dès la prochaine demande.");
    reload();
  };
  const title = (label: string, key: Edit) => (
    <h3 className="card-title">
      {label}
      {isDir && (
        <button className="icon-btn" aria-label={`Modifier : ${label}`} onClick={() => setEdit(key)}>
          <Pencil size={14} />
        </button>
      )}
    </h3>
  );
  return (
    <>
      <p className="muted">
        {isDir ? "Les changements valent pour toutes les boutiques, sans nouvelle version de GestiMarket. Chacun est inscrit au journal." : "Réglages modifiables par la Direction."}
      </p>
      <div className="grid-2">
        <section className="card">
          {title("Prix d'une demande (crédits)", "ai_costs")}
          <dl className="kv">
            {KINDS.map(([k, l]) => (
              <div key={k}>
                <dt>{l}</dt>
                <dd>{costs[k] ?? "—"}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="card">
          {title("Crédits inclus", "ai_included")}
          <dl className="kv">
            {PLANS.map(([k, l]) => (
              <div key={k}>
                <dt>{l}</dt>
                <dd>{included[k] ?? "—"}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="card">
          {title("Recharges", "ai_packs")}
          <dl className="kv">
            {packs.map((p) => (
              <div key={p.price}>
                <dt>{money(p.price)}</dt>
                <dd>
                  {p.credits} crédits <span className="muted small">{(p.price / p.credits).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} F le crédit</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="card">
          {title("Modèle de Claude par demande", "ai_models")}
          <dl className="kv">
            {KINDS.map(([k, l]) => (
              <div key={k}>
                <dt>{l}</dt>
                <dd>
                  {MODELS.find(([v]) => v === models[k]?.model)?.[1].split(" (")[0] ?? "—"}
                  <span className="muted small">réflexion {EFFORTS.find(([v]) => v === models[k]?.effort)?.[1] ?? "—"}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="card">
          <h3 className="card-title">Plafonds</h3>
          <p className="muted small">Au-delà, l'assistant répond qu'il fait une pause. La caisse n'en dépend jamais.</p>
          <dl className="kv">
            {LIMITS.map(([k, l, unit]) => (
              <div key={k}>
                <dt>{l}</dt>
                <dd>
                  <span>
                    {config[k] ?? "—"} {unit}
                  </span>
                  {isDir && (
                    <button className="icon-btn" aria-label={`Modifier : ${l}`} onClick={() => setEdit({ limit: k, label: l, unit })}>
                      <Pencil size={14} />
                    </button>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
      {(edit === "ai_costs" || edit === "ai_included") && (
        <ActionModal
          title={edit === "ai_costs" ? "Prix d'une demande" : "Crédits inclus"}
          intro={edit === "ai_costs" ? "En crédits. Les boutiques voient ce prix avant d'envoyer." : "Remis à neuf le 1er de chaque mois ; ceux de l'essai ne sont donnés qu'une fois."}
          fields={(edit === "ai_costs" ? KINDS : PLANS).map(([key, label]) => ({ key, label, type: "number" as const, value: String((edit === "ai_costs" ? costs : included)[key] ?? 0) }))}
          confirm="Enregistrer"
          onClose={() => setEdit(null)}
          onSubmit={(v, reason) => save(edit, JSON.stringify(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Number(x)]))), reason)}
        />
      )}
      {edit === "ai_models" && (
        <ActionModal
          title="Modèle de Claude par demande"
          intro="Le modèle change la qualité et le coût. Choisissez d'après l'essai comparé, puis surveillez « Coût par type de demande »."
          fields={KINDS.flatMap(([k, l]) => [
            { key: `${k}.model`, label: l, type: "select" as const, options: MODELS, value: models[k]?.model ?? MODELS[0][0] },
            { key: `${k}.effort`, label: "Réflexion", type: "select" as const, options: EFFORTS, value: models[k]?.effort ?? "low" },
          ])}
          confirm="Enregistrer"
          onClose={() => setEdit(null)}
          onSubmit={(v, reason) => save("ai_models", JSON.stringify(Object.fromEntries(KINDS.map(([k]) => [k, { model: v[`${k}.model`], effort: v[`${k}.effort`] }]))), reason)}
        />
      )}
      {edit === "ai_packs" && <PacksModal packs={packs} onClose={() => setEdit(null)} onSave={(p, reason) => save("ai_packs", JSON.stringify(p), reason)} />}
      {edit && typeof edit === "object" && (
        <ActionModal
          title={edit.label}
          fields={[{ key: "value", label: `Plafond (${edit.unit}) *`, type: "number", value: config[edit.limit] ?? "" }]}
          confirm="Enregistrer"
          onClose={() => setEdit(null)}
          onSubmit={(v, reason) => save(edit.limit, v.value, reason)}
        />
      )}
    </>
  );
}

function PacksModal({ packs, onClose, onSave }: { packs: Pack[]; onClose: () => void; onSave: (packs: Pack[], reason: string) => Promise<void> }) {
  const [rows, setRows] = useState(packs.map((p) => ({ price: String(p.price), credits: String(p.credits) })));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (i: number, key: "price" | "credits", value: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave(rows.map((r) => ({ price: Number(r.price), credits: Number(r.credits) })).sort((a, b) => a.price - b.price), reason.trim());
      onClose();
    } catch (x) {
      setError(errText(x));
      setBusy(false);
    }
  };
  return (
    <Modal title="Recharges" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted">Une carte déjà imprimée garde ses crédits, même si la recharge change.</p>
        {rows.map((r, i) => (
          <div key={i} className="row">
            <input type="number" min={1} value={r.price} onChange={(e) => set(i, "price", e.target.value)} aria-label="Prix en FCFA" placeholder="Prix (FCFA)" />
            <input type="number" min={1} value={r.credits} onChange={(e) => set(i, "credits", e.target.value)} aria-label="Crédits" placeholder="Crédits" />
            <button type="button" className="icon-btn" aria-label="Retirer cette recharge" disabled={rows.length < 2} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {rows.length < 6 && (
          <button type="button" className="link-btn" onClick={() => setRows([...rows, { price: "", credits: "" }])}>
            <Plus size={14} /> Ajouter une recharge
          </button>
        )}
        <Field label="Motif (inscrit au journal) *">
          <input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {error && <ErrorBox error={error} />}
        <div className="row-end">
          <button type="button" className="btn" onClick={onClose}>
            Annuler
          </button>
          <button className="btn btn-primary" disabled={busy || reason.trim().length < 3}>
            {busy ? "Un instant…" : "Enregistrer"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
