// Demandes d'essai gratuit (Console 1.6) : envoyées depuis gestimarket.shop/essai/ (et /en/trial/), ou par WhatsApp
// (Console 1.7 : le commerçant écrit ESSAI, un robot pose les questions ; Console 1.11 : Eden Dev lui envoie le questionnaire,
// voir Questionnaire.tsx).
// Liste par statut et par source, fiche complète (réponses au questionnaire, accord aux conditions), suivi Eden Dev
// (cadre « Réservé à Eden Dev » du formulaire papier), liaison avec la boutique, effacement sur demande (Direction).
// Conversations WhatsApp en cours (pas encore finies) : écrire au commerçant, arrêter ou rendre le robot, effacer.
// Base : supabase/gestimarket_demandes_essai.sql et gestimarket_essai_whatsapp.sql (gm_console_essais,
// gm_console_essai, gm_console_essai_suivi, gm_console_essai_effacer, gm_console_essais_wa,
// gm_console_essai_wa_action). Rôles : Direction et Assistance.
import { Fragment, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Bot, ClipboardCheck, Link2, MessageCircle, Pause, Play, Printer, RefreshCw, Save, Search, Store, Trash2 } from "lucide-react";
import type { Me, Nav } from "../App";
import { openUrl, rpc, waLink } from "../lib/sb";
import { ago, dateOnly, dateTime, type Tone } from "../lib/fmt";
import { ActionModal, Badge, Empty, ErrorBox, Field, Spinner, useLoad, useToast } from "../ui";
import { Questionnaire } from "./Questionnaire";

export const ESSAI_STATUT: Record<string, [string, Tone]> = {
  nouvelle: ["Nouvelle", "warning"],
  contactee: ["Contactée", "info"],
  installation: ["Installation prévue", "info"],
  essai: ["En essai", "info"],
  abonnee: ["Abonnée", "success"],
  perdue: ["Perdue", "default"],
};

const SOURCES: [string, string][] = [
  ["", "Toutes sources"],
  ["site", "Site"],
  ["whatsapp", "WhatsApp"],
];

const FILTRES: [string, string][] = [
  ["a_traiter", "À traiter"],
  ["en_cours", "En cours"],
  ["abonnees", "Abonnées"],
  ["perdues", "Perdues"],
  ["toutes", "Toutes"],
];

type Row = {
  id: string; numero: string; created_at: string; statut: string; nom: string; boutique: string; ville: string; pays: string;
  types: string[]; whatsapp: string; email: string; formule: string; demarrage: string; langue: string; suivi_par_email: string;
  debut: string | null; fin: string | null; store_code: string | null; source?: string;
};

type Conversation = {
  phone: string; nom: string | null; boutique: string | null; ville: string | null; langue: string | null; step: string | null;
  pos: number | null; total: number | null; created_at: string; updated_at: string; paused_until: string | null;
};

type Suivi = Partial<Record<"serveur" | "appareils" | "produits" | "formule_conseillee" | "debut" | "fin" | "appel_j3" | "rappel" | "resultat" | "notes", string>>;

type Demande = Row & {
  updated_at: string; fonction: string; telephone: string; quartier: string; date_souhaitee: string;
  fiche: { titre: string; lignes: { q: string; r: string }[] }[];
  accords: { signature: string; at: string; canal?: string; versions: Record<string, string> };
  suivi: Suivi; store_id: string | null;
};

type Detail = {
  demande: Demande;
  store: { id: string; code: string; name: string; city: string; status: string } | null;
  suggestions: { code: string; name: string; city: string; created_at: string }[];
  historique: { at: string; email: string; action: string; detail: Record<string, unknown> }[];
  can_delete: boolean;
};

type Liste = { rows: Row[]; counts: Record<string, number> };

const phone = (d: string) => (d ? `+${d}` : "—");

function bonjour(d: { nom: string; numero: string; boutique: string; langue: string }) {
  return d.langue === "en"
    ? `Hello ${d.nom}, this is Eden Dev (GestiMarket). We have received your trial request ${d.numero} for ${d.boutique}.`
    : `Bonjour ${d.nom}, ici Eden Dev (GestiMarket). Nous avons bien reçu votre demande d'essai ${d.numero} pour ${d.boutique}.`;
}

export function Essais({ me, nav, id }: { me: Me; nav: Nav; id?: string }) {
  return id ? <EssaiDetail id={id} nav={nav} me={me} /> : <EssaiList nav={nav} />;
}

function EssaiList({ nav }: { nav: Nav }) {
  const [filtre, setFiltre] = useState("a_traiter");
  const [source, setSource] = useState("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [envois, setEnvois] = useState(0); // questionnaire envoyé : conversations relues
  const { data, error, busy, reload } = useLoad(
    () => rpc<Liste>("gm_console_essais", { p_filtre: filtre, p_search: search, p_source: source }),
    [filtre, search, source],
  );
  return (
    <div className="stack-lg">
      <p className="muted">
        Demandes envoyées depuis la page <strong>gestimarket.shop/essai</strong> ou par <strong>WhatsApp</strong> (le commerçant écrit ESSAI au
        +223 97 12 62 02 et un robot pose les questions). Prenez une demande en main dès qu'elle arrive : le commerçant attend un message sur
        WhatsApp sous 1 jour ouvré.
      </p>
      <Questionnaire nav={nav} onSent={() => setEnvois((n) => n + 1)} />
      <Conversations key={envois} />
      <div className="chips">
        {SOURCES.map(([k, l]) => (
          <button key={k || "toutes"} className={`chip-btn${source === k ? " active" : ""}`} onClick={() => setSource(k)}>
            {l}
          </button>
        ))}
      </div>
      <div className="chips">
        {FILTRES.map(([k, l]) => (
          <button key={k} className={`chip-btn${filtre === k ? " active" : ""}`} onClick={() => setFiltre(k)}>
            {l}
            {data?.counts?.[k] ? ` (${data.counts[k]})` : ""}
          </button>
        ))}
      </div>
      <form className="toolbar wrap" onSubmit={(e) => (e.preventDefault(), setSearch(q))}>
        <div className="search">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="N° ESS-…, nom, boutique, ville, téléphone, e-mail, code GM-…" />
        </div>
        <button className="btn">Chercher</button>
        <button type="button" className="btn" onClick={reload} disabled={busy} aria-label="Actualiser">
          <RefreshCw size={15} />
        </button>
      </form>
      {error && <ErrorBox error={error} retry={reload} />}
      {!data ? <Spinner /> : !data.rows.length ? (
        <Empty>{filtre === "a_traiter" ? "Aucune demande à traiter." : "Aucune demande."}</Empty>
      ) : (
        <div className="pay-list">
          {data.rows.map((d) => (
            <article key={d.id} className="pay-card">
              <div className="pay-main">
                <div>
                  <strong>{d.boutique}</strong> · {d.ville} ({d.pays}){" "}
                  <Badge tone={ESSAI_STATUT[d.statut]?.[1]}>{ESSAI_STATUT[d.statut]?.[0] ?? d.statut}</Badge>
                  {d.langue === "en" && <> <Badge>EN</Badge></>}
                  {d.source === "whatsapp" && <> <Badge tone="success">WhatsApp</Badge></>}
                </div>
                <div>
                  {d.nom} · {phone(d.whatsapp)}{d.email ? ` · ${d.email}` : ""}
                </div>
                <div className="muted small">
                  {d.numero} · reçue {ago(d.created_at)} · {d.types.join(", ")}
                  {d.formule && ` · formule visée : ${d.formule}`}
                  {d.debut && ` · essai du ${dateOnly(d.debut)} au ${dateOnly(d.fin)}`}
                  {d.store_code && ` · boutique ${d.store_code}`}
                  {d.suivi_par_email && ` · suivie par ${d.suivi_par_email}`}
                </div>
              </div>
              <div className="pay-actions">
                <button className="btn btn-sm" title="Écrire sur WhatsApp" onClick={() => void openUrl(waLink(d.whatsapp, bonjour(d)))}>
                  <MessageCircle size={14} />
                </button>
                <button className={`btn${d.statut === "nouvelle" ? " btn-primary" : ""}`} onClick={() => nav("trials", d.id)}>
                  <ClipboardCheck size={15} /> {d.statut === "nouvelle" ? "Prendre en main" : "Ouvrir"}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

/** Conversations WhatsApp pas encore finies : le robot pose les questions ; Eden Dev peut reprendre la main. */
function Conversations() {
  const toast = useToast();
  const { data, error, reload } = useLoad(() => rpc<Conversation[]>("gm_console_essais_wa", {}), []);
  const [efface, setEfface] = useState<Conversation | null>(null);
  const [busy, setBusy] = useState("");
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!data?.length) return null;

  const act = async (c: Conversation, action: "pause" | "reprendre" | "effacer") => {
    setBusy(c.phone);
    try {
      await rpc("gm_console_essai_wa_action", { p_phone: c.phone, p_action: action });
      toast.ok(action === "pause" ? "Robot arrêté pour 24 heures : vous répondez vous-même." : action === "reprendre"
        ? "Robot rendu : il répond au prochain message du commerçant." : "Conversation effacée.");
      reload();
    } catch (e) {
      toast.fail(e);
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="card">
      <div className="card-head">
        <h3 className="card-title"><Bot size={17} /> Conversations WhatsApp en cours ({data.length})</h3>
        <button className="btn btn-sm" onClick={reload} aria-label="Actualiser"><RefreshCw size={15} /></button>
      </div>
      <p className="muted small">
        Le robot pose les questions ; la demande arrive dans la liste quand le commerçant touche « J'accepte ». Si vous lui écrivez depuis
        l'application WhatsApp Business, le robot se tait 24 heures pour ce numéro. Une conversation sans nouvelles est effacée après 7 jours.
      </p>
      <div className="pay-list">
        {data.map((c) => (
          <article key={c.phone} className="pay-card">
            <div className="pay-main">
              <div>
                <strong>{c.boutique || c.nom || phone(c.phone)}</strong>
                {c.ville ? ` · ${c.ville}` : ""}{" "}
                {c.paused_until ? <Badge tone="warning">Robot arrêté</Badge> : <Badge tone="info">Robot actif</Badge>}
                {c.langue === "en" && <> <Badge>EN</Badge></>}
              </div>
              <div>{[c.nom, phone(c.phone)].filter(Boolean).join(" · ")}</div>
              <div className="muted small">
                {c.step === "recap" ? "au résumé, n'a pas encore accepté" : c.pos ? `question ${c.pos} sur ${c.total}` : "vient de commencer"}
                {" · "}dernier message {ago(c.updated_at)}
                {c.paused_until && ` · robot muet jusqu'au ${dateTime(c.paused_until)}`}
              </div>
            </div>
            <div className="pay-actions">
              <button className="btn btn-sm" title="Écrire sur WhatsApp" onClick={() => void openUrl(waLink(c.phone))}>
                <MessageCircle size={14} />
              </button>
              {c.paused_until ? (
                <button className="btn btn-sm" disabled={busy === c.phone} onClick={() => void act(c, "reprendre")}>
                  <Play size={14} /> Rendre au robot
                </button>
              ) : (
                <button className="btn btn-sm" disabled={busy === c.phone} onClick={() => void act(c, "pause")}>
                  <Pause size={14} /> Arrêter le robot
                </button>
              )}
              <button className="btn btn-sm btn-danger-outline" title="Effacer la conversation" disabled={busy === c.phone} onClick={() => setEfface(c)}>
                <Trash2 size={14} />
              </button>
            </div>
          </article>
        ))}
      </div>
      {efface && (
        <ActionModal
          title="Effacer la conversation"
          intro={<>Les réponses déjà données par {efface.nom || phone(efface.phone)} sont effacées. S'il écrit de nouveau ESSAI, le robot recommence au début.</>}
          reason={false}
          confirm="Effacer"
          danger
          onClose={() => setEfface(null)}
          onSubmit={async () => {
            await act(efface, "effacer");
            setEfface(null);
          }}
        />
      )}
    </section>
  );
}

const SERVEURS = ["", "Ordinateur", "Tablette", "Téléphone", "Poste unique"];
const PRODUITS = ["", "Oui", "Non", "Saisie pendant l'installation"];
const FORMULES = ["", "STARTER", "PRO", "BUSINESS"];

function plusJours(iso: string | undefined, n: number): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function EssaiDetail({ id, nav, me }: { id: string; nav: Nav; me: Me }) {
  const toast = useToast();
  const { data: d, error, busy, reload } = useLoad(() => rpc<Detail>("gm_console_essai", { p_id: id }), [id]);
  const [statut, setStatut] = useState("nouvelle");
  const [suivi, setSuivi] = useState<Suivi>({});
  const [code, setCode] = useState("");
  const [saving, setSaving] = useState(false);
  const [efface, setEfface] = useState(false);

  useEffect(() => {
    if (!d) return;
    setStatut(d.demande.statut === "nouvelle" ? "contactee" : d.demande.statut);
    setSuivi(d.demande.suivi ?? {});
    setCode(d.store?.code ?? "");
  }, [d]);

  const fin = useMemo(() => plusJours(suivi.debut, 14), [suivi.debut]);

  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!d) return <Spinner />;
  const x = d.demande;
  const set = (k: keyof Suivi, v: string) => setSuivi((s) => ({ ...s, [k]: v }));

  const save = async (codeBoutique = code) => {
    setSaving(true);
    try {
      await rpc("gm_console_essai_suivi", { p_id: x.id, p_statut: statut, p_suivi: suivi, p_store_code: codeBoutique.trim() });
      toast.ok(`Demande ${x.numero} enregistrée : ${ESSAI_STATUT[statut]?.[0] ?? statut}.`);
      reload();
    } catch (e) {
      toast.fail(e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="stack-lg">
      <div className="row-between">
        <button className="btn btn-sm" onClick={() => nav("trials")}>
          <ArrowLeft size={15} /> Demandes d'essai
        </button>
        <div className="row">
          <button className="btn btn-sm" onClick={reload} disabled={busy}>
            <RefreshCw size={15} /> Actualiser
          </button>
          <button className="btn btn-sm" onClick={() => window.print()}>
            <Printer size={15} /> Imprimer la fiche
          </button>
          {d.can_delete && (
            <button className="btn btn-sm btn-danger-outline" onClick={() => setEfface(true)}>
              <Trash2 size={15} /> Effacer
            </button>
          )}
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <h3 className="card-title">
            {x.boutique} <Badge tone={ESSAI_STATUT[x.statut]?.[1]}>{ESSAI_STATUT[x.statut]?.[0] ?? x.statut}</Badge>
          </h3>
          <span className="muted small">
            {x.numero} · reçue {dateTime(x.created_at)}
            {x.source === "whatsapp" ? " · par WhatsApp" : " · par le site"}
            {x.langue === "en" ? (x.source === "whatsapp" ? " · conversation en anglais" : " · page en anglais") : ""}
          </span>
        </div>
        <div className="grid-2">
          <dl className="kv">
            <div><dt>Nom</dt><dd>{x.nom}{x.fonction ? ` (${x.fonction})` : ""}</dd></div>
            <div><dt>WhatsApp</dt><dd>{phone(x.whatsapp)}
              <button className="btn btn-sm" title="Écrire sur WhatsApp" onClick={() => void openUrl(waLink(x.whatsapp, bonjour(x)))}><MessageCircle size={14} /></button>
            </dd></div>
            {x.telephone && <div><dt>Autre téléphone</dt><dd>{x.telephone}</dd></div>}
            <div><dt>E-mail</dt><dd>{x.email || "—"}</dd></div>
          </dl>
          <dl className="kv">
            <div><dt>Lieu</dt><dd>{[x.quartier, x.ville, x.pays].filter(Boolean).join(", ")}</dd></div>
            <div><dt>Commerce</dt><dd>{x.types.join(", ")}</dd></div>
            <div><dt>Démarrage</dt><dd>{x.demarrage || "—"}{x.date_souhaitee ? ` · souhaité le ${x.date_souhaitee}` : ""}</dd></div>
            <div><dt>Formule visée</dt><dd>{x.formule || "—"}</dd></div>
          </dl>
        </div>
        <p className="muted small">
          Conditions acceptées {x.accords?.canal === "whatsapp" ? "sur WhatsApp (bouton « J'accepte ») " : ""}le {dateTime(x.accords?.at)} par
          « {x.accords?.signature} » · versions : essai {x.accords?.versions?.essai},
          conditions d'utilisation {x.accords?.versions?.conditions}, données personnelles {x.accords?.versions?.donnees}.
        </p>
      </section>

      <section className="card">
        <h3 className="card-title">Suivi Eden Dev</h3>
        <div className="grid-2">
          <div className="stack">
            <Field label="Statut">
              <select value={statut} onChange={(e) => setStatut(e.target.value)}>
                {Object.entries(ESSAI_STATUT).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Field>
            <Field label="Appareil serveur choisi" hint="L'appareil qui garde les données de la boutique.">
              <select value={suivi.serveur ?? ""} onChange={(e) => set("serveur", e.target.value)}>
                {SERVEURS.map((v) => <option key={v} value={v}>{v || "—"}</option>)}
              </select>
            </Field>
            <Field label="Autres appareils installés">
              <input value={suivi.appareils ?? ""} onChange={(e) => set("appareils", e.target.value)} placeholder="Ex. 2 téléphones Android, 1 imprimante" />
            </Field>
            <Field label="Liste de produits importée">
              <select value={suivi.produits ?? ""} onChange={(e) => set("produits", e.target.value)}>
                {PRODUITS.map((v) => <option key={v} value={v}>{v || "—"}</option>)}
              </select>
            </Field>
            <Field label="Formule conseillée">
              <select value={suivi.formule_conseillee ?? ""} onChange={(e) => set("formule_conseillee", e.target.value)}>
                {FORMULES.map((v) => <option key={v} value={v}>{v || "—"}</option>)}
              </select>
            </Field>
          </div>
          <div className="stack">
            <Field label="Début de l'essai" hint={fin ? `Fin de l'essai : ${dateOnly(fin)} · appel de suivi le ${dateOnly(plusJours(suivi.debut, 3))} · rappel le ${dateOnly(plusJours(suivi.debut, 11))}` : "La fin est calculée : début + 14 jours."}>
              <input type="date" value={suivi.debut ?? ""} onChange={(e) => set("debut", e.target.value)} />
            </Field>
            <Field label="Appel de suivi (3e jour) fait le">
              <input type="date" value={suivi.appel_j3 ?? ""} onChange={(e) => set("appel_j3", e.target.value)} />
            </Field>
            <Field label="Rappel (3 jours avant la fin) fait le">
              <input type="date" value={suivi.rappel ?? ""} onChange={(e) => set("rappel", e.target.value)} />
            </Field>
            <Field label="Résultat">
              <input value={suivi.resultat ?? ""} onChange={(e) => set("resultat", e.target.value)} placeholder="Ex. Abonnée PRO, essai prolongé, arrêt : trop cher…" />
            </Field>
            <Field label="Boutique liée (code GM-…)" hint={d.store ? `${d.store.name} · ${d.store.city}` : "Vide : aucune boutique liée."}>
              <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="GM-…" />
            </Field>
          </div>
        </div>
        <Field label="Notes">
          <textarea rows={4} value={suivi.notes ?? ""} onChange={(e) => set("notes", e.target.value)} />
        </Field>
        {d.suggestions.length > 0 && (
          <div className="alert alert-info">
            <Link2 size={16} />
            <span>
              Boutique créée avec le même téléphone ou e-mail :{" "}
              {d.suggestions.map((s) => (
                <button key={s.code} className="link-btn" onClick={() => { setCode(s.code); void save(s.code); }}>
                  <Store size={13} /> {s.name} ({s.code}, {s.city}) : lier
                </button>
              ))}
            </span>
          </div>
        )}
        <div className="row-end">
          {d.store && (
            <button className="btn" onClick={() => nav("stores", d.store!.id)}>
              <Store size={15} /> Voir la boutique {d.store.code}
            </button>
          )}
          <button className="btn btn-primary" onClick={() => void save()} disabled={saving}>
            <Save size={15} /> {saving ? "Enregistrement…" : x.statut === "nouvelle" ? "Prendre en main et enregistrer" : "Enregistrer"}
          </button>
        </div>
        {x.suivi_par_email && <p className="muted small">Suivie par {x.suivi_par_email} · mise à jour {ago(x.updated_at)}</p>}
      </section>

      <section className="card">
        <h3 className="card-title">Réponses au questionnaire</h3>
        {!x.fiche?.length ? <p className="muted">Aucune réponse en plus de la demande.</p> : x.fiche.map((s, k) => (
          <div key={k} className="stack">
            <strong>{s.titre}</strong>
            <dl className="kv">
              {s.lignes.map((l, i) => <div key={i}><dt>{l.q}</dt><dd>{l.r}</dd></div>)}
            </dl>
          </div>
        ))}
      </section>

      {d.historique.length > 0 && (
        <section className="card">
          <h3 className="card-title">Historique</h3>
          <ul className="list">
            {d.historique.map((h, k) => (
              <li key={k}>
                <span>{h.action}{typeof h.detail?.statut === "string" ? ` · ${h.detail.statut}` : ""}{typeof h.detail?.boutique === "string" ? ` · boutique ${h.detail.boutique}` : ""}</span>
                <span className="muted small">{h.email} · {dateTime(h.at)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {efface && (
        <ActionModal
          title={`Effacer la demande ${x.numero}`}
          intro="À faire seulement si le commerçant le demande (droit à l'effacement). La demande et ses réponses sont effacées pour de bon ; le journal garde le numéro et le motif."
          confirm="Effacer pour de bon"
          danger
          onClose={() => setEfface(false)}
          onSubmit={async (_v, reason) => {
            await rpc("gm_console_essai_effacer", { p_id: x.id, p_reason: reason });
            toast.ok(`Demande ${x.numero} effacée.`);
            nav("trials");
          }}
        />
      )}

      {createPortal(<FichePrint d={x} by={me.email} />, document.body)}
    </div>
  );
}

/** Fiche imprimable (A4), comme le formulaire papier. */
function FichePrint({ d, by }: { d: Demande; by: string }) {
  const s = d.suivi ?? {};
  return (
    <div className="print-only essai-print">
      <h1>Demande d'essai {d.numero}</h1>
      <p>
        {d.boutique} · {[d.quartier, d.ville, d.pays].filter(Boolean).join(", ")} · reçue le {dateTime(d.created_at)} · statut{" "}
        {ESSAI_STATUT[d.statut]?.[0] ?? d.statut}
      </p>
      <h2>Contact</h2>
      <dl>
        <dt>Nom</dt><dd>{d.nom}{d.fonction ? ` (${d.fonction})` : ""}</dd>
        <dt>WhatsApp</dt><dd>{phone(d.whatsapp)}</dd>
        {d.telephone && <><dt>Autre téléphone</dt><dd>{d.telephone}</dd></>}
        <dt>E-mail</dt><dd>{d.email || "—"}</dd>
        <dt>Type de commerce</dt><dd>{d.types.join(", ")}</dd>
      </dl>
      {d.fiche?.map((sec, k) => (
        <div key={k}>
          <h2>{sec.titre}</h2>
          <dl>{sec.lignes.map((l, i) => <Fragment key={i}><dt>{l.q}</dt><dd>{l.r}</dd></Fragment>)}</dl>
        </div>
      ))}
      <h2>Accord</h2>
      <p>
        Conditions acceptées le {dateTime(d.accords?.at)} par « {d.accords?.signature} » (essai {d.accords?.versions?.essai}, conditions
        d'utilisation {d.accords?.versions?.conditions}, données personnelles {d.accords?.versions?.donnees}).
      </p>
      <h2>Réservé à Eden Dev</h2>
      <dl>
        <dt>Suivi par</dt><dd>{d.suivi_par_email || "—"}</dd>
        <dt>Appareil serveur</dt><dd>{s.serveur || "—"}</dd>
        <dt>Autres appareils</dt><dd>{s.appareils || "—"}</dd>
        <dt>Liste de produits importée</dt><dd>{s.produits || "—"}</dd>
        <dt>Formule conseillée</dt><dd>{s.formule_conseillee || "—"}</dd>
        <dt>Essai</dt><dd>{s.debut ? `du ${dateOnly(s.debut)} au ${dateOnly(s.fin)}` : "—"}</dd>
        <dt>Appel de suivi</dt><dd>{s.appel_j3 ? dateOnly(s.appel_j3) : "—"}</dd>
        <dt>Rappel</dt><dd>{s.rappel ? dateOnly(s.rappel) : "—"}</dd>
        <dt>Résultat</dt><dd>{s.resultat || "—"}</dd>
        <dt>Notes</dt><dd>{s.notes || "—"}</dd>
      </dl>
      <p className="essai-print-pied">Console Eden Dev · imprimé par {by} le {dateTime(new Date().toISOString())}</p>
    </div>
  );
}
