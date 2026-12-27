// Réglages → Messages WhatsApp automatiques : messages qui partent même si le client n'a pas écrit depuis 24 heures.
// Base : supabase/gestimarket_whatsapp_modeles.sql (gm_console_wa_auto, gm_console_wa_auto_set) et
// gestimarket_questionnaire_console.sql (questionnaire d'essai, envoyé depuis Demandes d'essai).
import { useState } from "react";
import { Pencil } from "lucide-react";
import { rpc } from "../lib/sb";
import { ActionModal, Badge, ErrorBox, Spinner, useLoad, useToast } from "../ui";

type Model = {
  name: string; kind: string; title: string; body_fr: string; body_en: string; button: string;
  active: boolean; category: "utility" | "marketing"; stop_reason: string;
  sent: number; delivered: number; failed: number; waiting: number;
};
type Data = { budget: number; spent: number; rate_utility: number; rate_marketing: number; models: Model[] };

const usd = (n: number, digits = 2) => `${Number(n).toLocaleString("fr-FR", { minimumFractionDigits: digits, maximumFractionDigits: 4 })} $`;

/** Quand le message part (affiché sous son titre). */
const WHEN: Record<string, string> = {
  essai_recu: "Demande d'essai faite sur le site : dans les 5 minutes.",
  carte_prete: "Carte vendue à un client qui n'a pas écrit : tout de suite. Le code de la carte part seulement après sa réponse.",
  questionnaire: "Envoyé par vous, depuis Demandes d'essai → Envoyer le questionnaire. Les questions commencent quand il touche « Commencer ».",
};

export function WaAuto({ isDir }: { isDir: boolean }) {
  const toast = useToast();
  const { data, error, reload } = useLoad(() => rpc<Data>("gm_console_wa_auto"), []);
  const [budget, setBudget] = useState(false);
  const [model, setModel] = useState<Model | null>(null);
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!data) return <Spinner />;
  const rate = (m: Model) => (m.category === "marketing" ? data.rate_marketing : data.rate_utility);
  const left = Math.max(0, Math.floor((data.budget - data.spent) / data.rate_utility + 1e-6));

  return (
    <section className="card stack">
      <h3 className="card-title">Messages WhatsApp automatiques</h3>
      <p className="muted small">
        Ces messages partent même si le client n'a pas écrit depuis 24 heures. Meta les fait payer {usd(data.rate_utility, 3)} chacun
        ({usd(data.rate_marketing, 3)} s'il les classe en « marketing »), pris sur le moyen de
        paiement d'Eden Dev chez Meta. Si le client vient d'écrire, une réponse simple part à la place. Allumez un message seulement quand Meta a
        approuvé son modèle.
      </p>
      <dl className="kv">
        <div>
          <dt>Plafond par mois</dt>
          <dd>
            <strong>{Number(data.budget) === 0 ? "aucun envoi payant" : usd(data.budget)}</strong>
            {isDir && (
              <button className="icon-btn" aria-label="Modifier le plafond par mois" onClick={() => setBudget(true)}>
                <Pencil size={14} />
              </button>
            )}
          </dd>
        </div>
        <div>
          <dt>Dépensé ce mois</dt>
          <dd>
            {usd(data.spent, 3)} {data.budget > 0 && left === 0 ? <Badge tone="warning">plafond atteint</Badge> : <span className="muted small">encore {left} message(s)</span>}
          </dd>
        </div>
      </dl>
      {data.models.map((m) => (
        <div key={m.name} className="stack">
          <div className="page-head">
            <div>
              <strong>{m.title}</strong> {m.active ? <Badge tone="success">allumé</Badge> : <Badge>éteint</Badge>}{" "}
              {m.category === "marketing" && <Badge tone="warning">marketing : {usd(rate(m), 3)}</Badge>}
              <div className="muted small">{WHEN[m.kind]}</div>
            </div>
            {isDir && (
              <button className="btn btn-sm" onClick={() => setModel(m)}>
                {m.active ? "Éteindre" : "Allumer"}
              </button>
            )}
          </div>
          {m.stop_reason && <div className="small danger-text">Éteint tout seul : {m.stop_reason}</div>}
          <div className="muted small">
            Ce mois : {m.sent} envoyé(s), {m.delivered} remis{m.failed > 0 && `, ${m.failed} non remis`}
            {m.waiting > 0 && `, ${m.waiting} en attente`}
          </div>
          <details className="small">
            <summary>Voir le texte ({m.name})</summary>
            <p>{m.body_fr}</p>
            {m.button && <p>{m.button.includes(" · ") ? "Boutons" : "Bouton"} : {m.button}</p>}
            {m.body_en && <p>{m.body_en}</p>}
          </details>
        </div>
      ))}
      {budget && (
        <ActionModal
          title="Plafond par mois"
          intro="Quand le plafond est atteint, les messages automatiques payants s'arrêtent jusqu'au mois suivant et une alerte vous prévient. 0 : aucun envoi payant. Il ne compte ni les codes de connexion ni les réponses simples."
          fields={[{ key: "value", label: "Dollars par mois (0 à 50) *", value: String(data.budget).replace(".", ",") }]}
          confirm="Enregistrer"
          onClose={() => setBudget(false)}
          onSubmit={async (v, reason) => {
            await rpc("gm_console_wa_auto_set", { p_what: "budget", p_value: v.value, p_reason: reason });
            toast.ok("Plafond enregistré.");
            reload();
          }}
        />
      )}
      {model && (
        <ActionModal
          title={`${model.active ? "Éteindre" : "Allumer"} : ${model.title}`}
          intro={
            model.active
              ? "Les messages de cette sorte encore en attente sont annulés."
              : `Le modèle « ${model.name} » doit être approuvé par Meta. Sinon, le premier envoi est refusé et le message s'éteint tout seul. Prix : ${usd(rate(model), 3)} par message remis.`
          }
          confirm={model.active ? "Éteindre" : "Allumer"}
          onClose={() => setModel(null)}
          onSubmit={async (_, reason) => {
            await rpc("gm_console_wa_auto_set", { p_what: model.name, p_value: String(!model.active), p_reason: reason });
            toast.ok(model.active ? "Message éteint." : "Message allumé.");
            reload();
          }}
        />
      )}
    </section>
  );
}
