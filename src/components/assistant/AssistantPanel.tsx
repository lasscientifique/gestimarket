import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowLeft, BookOpen, ImagePlus, Loader2, MessageCircleQuestion, RotateCcw, Send, X } from "lucide-react";
import { api } from "../../api";
import { errorMessage, useApp } from "../../context/AppContext";
import { MiniText } from "./MiniText";
import { ProposalCard } from "./Proposals";
import { fitPhotos, kindOf, photoForAi, SAVED_EVENT, type AiAnswer, type AiMode, type AiPhoto, type AiStatus, type GuideSection } from "../../lib/assistant";
import { pickImageFile } from "../../lib/media";
import { getLang, tl, tm } from "../../lib/i18n";

const MAX_PHOTOS = 4;

/** Nom de l'écran ouvert, donné à l'IA avec la demande. */
const PAGES: Record<string, string> = {
  "/pos": "Caisse", "/products": "Produits", "/categories": "Catégories", "/stock": "Stock & inventaire", "/purchases": "Achats / réceptions",
  "/locations": "Plan de la boutique", "/finder": "Localiser un produit", "/sales": "Historique des ventes", "/orders": "Commandes à l'avance",
  "/cash": "Sessions de caisse", "/returns": "Retours & avoirs", "/customers": "Clients", "/promotions": "Promotions", "/suppliers": "Fournisseurs",
  "/dashboard": "Tableau de bord", "/my-dashboard": "Mon tableau de bord", "/reports": "Rapports", "/users": "Personnel", "/settings": "Paramètres",
};

/** Ce que montrent les photos jointes (le prix en dépend). */
const PHOTO_KINDS: { key: AiMode; label: string }[] = [
  { key: "photo", label: tl("Des produits") },
  { key: "shelf", label: tl("Une étagère, un rayon") },
  { key: "invoice", label: tl("Une facture") },
  { key: "plan", label: tl("Un plan, un croquis") },
];
const MODE_LABELS: Record<AiMode, string> = {
  question: tl("Question"),
  photo: tl("Reconnaître des produits en photo"),
  shelf: tl("Créer une étagère d'après une photo"),
  invoice: tl("Lire une facture"),
  plan: tl("Dessiner le plan"),
};
const STEPS: Record<string, string> = {
  thinking: tl("L'assistant réfléchit…"),
  search: tl("Il cherche dans vos produits…"),
  guide: tl("Il lit le mode d'emploi…"),
  numbers: tl("Il lit les chiffres de la boutique…"),
};

type Item =
  | { id: number; who: "me"; text: string; photos: AiPhoto[] }
  | { id: number; who: "ai"; answer: AiAnswer; photos: AiPhoto[]; done: boolean; closed: boolean }
  | { id: number; who: "error"; text: string; recharge?: boolean };

interface Example {
  label: string;
  text: string;
}

/** Exemples selon la personne, et à la caisse pour qui vend. */
function examples(role: string, selling: boolean): Example[] {
  if (selling) {
    return [
      { label: tl("Préparer un panier"), text: tl("3 savons, 2 sucres et 1 lait en poudre") },
      { label: tl("Trouver un produit"), text: tl("Où se trouve le riz ?") },
      { label: tl("Une difficulté à la caisse"), text: tl("Le client veut rendre un article. Que faire ?") },
    ];
  }
  return [
    { label: tl("Ajouter des produits"), text: tl("Ajoute : savon de Marseille 300 g à 500 F, achat 350, 40 en stock ; ") },
    { label: tl("Dessiner la boutique"), text: tl("Ma boutique fait 6 m sur 9 m, l'entrée est au milieu devant, avec une réserve au fond.") },
    { label: tl("Préparer la 3D des produits"), text: tl("Prépare la forme et la hauteur de mes boissons pour la 3D des rayons.") },
    ...(role === "admin" ? [{ label: tl("Chiffres du mois"), text: tl("Combien avons-nous vendu ce mois-ci, et quels sont les meilleurs produits ?") }] : []),
  ];
}

export function AssistantPanel({ open, right, status, prefill, onStatus, onClose }: {
  open: boolean;
  /** Largeur du ticket de la caisse, à laisser libre. */
  right: number;
  status: AiStatus;
  /** Demande venue d'un écran : texte déjà écrit, mode déjà choisi. */
  prefill: { text?: string; mode?: AiMode };
  onStatus: (s: AiStatus) => void;
  onClose: () => void;
}) {
  const { user, confirm, toast } = useApp();
  const { pathname } = useLocation();
  const [items, setItems] = useState<Item[]>([]);
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<AiPhoto[]>([]);
  const [photoKind, setPhotoKind] = useState<AiMode | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [help, setHelp] = useState<GuideSection[]>([]);
  const [section, setSection] = useState<GuideSection | null>(null);
  const conversation = useRef("");
  /** Photos de la conversation : la fiche d'un produit reprend la sienne. */
  const sent = useRef<AiPhoto[]>([]);
  const next = useRef(1);
  const alive = useRef(true);
  const body = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const role = user?.role ?? "cashier";
  const selling = role === "cashier" || pathname === "/pos";
  const admin = role === "admin";
  const remote = status.remote;
  const left = remote?.left ?? null;
  const ready = status.enabled && status.linked && !!remote?.open && !!remote.active;
  const kind: AiMode = photos.length ? (photoKind ?? "photo") : "question";
  const price = (m: AiMode) => remote?.costs[kindOf(m)];
  const cost = price(kind) ?? 1;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // Solde et tarif relus à chaque ouverture.
  useEffect(() => {
    if (!open) return;
    api.aiStatus(true).then(onStatus).catch(() => undefined);
    input.current?.focus();
  }, [open, onStatus]);
  useEffect(() => {
    if (prefill.text) setText(prefill.text);
    if (prefill.mode) setPhotoKind(prefill.mode);
  }, [prefill]);
  useEffect(() => {
    body.current?.scrollTo(0, body.current.scrollHeight);
  }, [items, step]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".modal-backdrop")) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Aide gratuite pendant la frappe : cherchée dans le mode d'emploi, sans Internet.
  useEffect(() => {
    const q = text.trim();
    if (q.length < 3 || photos.length) return setHelp([]);
    let live = true;
    const t = setTimeout(() => {
      api.aiGuide(q, getLang() === "en" ? "en" : "fr").then((l) => live && setHelp(l)).catch(() => live && setHelp([]));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text, photos.length]);

  const push = (...add: ({ who: "me"; text: string; photos: AiPhoto[] } | { who: "ai"; answer: AiAnswer; photos: AiPhoto[]; done: boolean; closed: boolean } | { who: "error"; text: string; recharge?: boolean })[]) =>
    setItems((l) => [...l, ...add.map((i) => ({ ...i, id: next.current++ }) as Item)]);

  const setLeft = useCallback((n: number | null) => {
    if (n !== null && status.remote) onStatus({ ...status, remote: { ...status.remote, left: n } });
  }, [status, onStatus]);

  /** Rend `kept` : la demande fait partie de la conversation (et ses photos gardent leur numéro) ; `failed` : à reposer. */
  const run = async (ask: { kind: AiMode; text: string; images: AiPhoto[]; accept?: boolean }): Promise<"kept" | "dropped" | "failed"> => {
    setStep("thinking");
    try {
      const r = await api.aiAsk({ ...ask, kind: kindOf(ask.kind), subject: ask.kind === "shelf" ? "shelf" : "", conversation: conversation.current, page: PAGES[pathname] ?? "" });
      // Conversation oubliée par l'appareil serveur : il en a ouvert une autre, où seules ces photos-ci sont connues.
      if (conversation.current && r.conversation !== conversation.current) sent.current = ask.images;
      conversation.current = r.conversation;
      let failures = 0;
      while (alive.current) {
        await new Promise((ok) => setTimeout(ok, 900));
        let p;
        try {
          p = await api.aiPoll(r.task);
          failures = 0;
        } catch (e) {
          // Réseau qui coupe un instant : la demande continue sur l'appareil serveur.
          if (++failures > 8) throw e;
          continue;
        }
        if (p.state === "working") {
          setStep(p.step);
          continue;
        }
        if (p.state === "error") {
          push({ who: "error", text: tm(p.message) });
        } else if (p.result.state === "refused") {
          push({ who: "error", text: tm(p.result.text), recharge: p.result.code === "credits" });
          setLeft(p.result.left);
        } else {
          push({ who: "ai", answer: p.result, photos: sent.current, done: false, closed: false });
          setLeft(p.result.left);
          return p.result.kept ? "kept" : "dropped";
        }
        break;
      }
    } catch (e) {
      push({ who: "error", text: errorMessage(e) });
    } finally {
      if (alive.current) setStep(null);
    }
    return "failed";
  };

  const send = async () => {
    const t = text.trim();
    if (step || (!t && !photos.length)) return;
    if (!ready) return; // l'aide gratuite est déjà affichée
    if (cost >= 8 && !(await confirm({ title: MODE_LABELS[kind], message: tl("Cette demande coûte {0} crédits. Il vous en reste {1}.", [cost, left ?? 0]), confirmLabel: tl("Continuer") }))) return;
    push({ who: "me", text: t, photos });
    sent.current = [...sent.current, ...photos];
    setText("");
    setPhotos([]);
    setPhotoKind(null);
    setHelp([]);
    const end = await run({ kind, text: t, images: photos });
    if (end !== "kept") sent.current = sent.current.slice(0, sent.current.length - photos.length);
    if (end === "failed" && alive.current) {
      // Rien n'a été compté : le texte et les photos reviennent dans la case, prêts à être renvoyés.
      setText((now) => now || t);
      setPhotos((now) => (now.length ? now : photos));
      if (photos.length) setPhotoKind(kind);
    }
  };

  const accept = async (item: Extract<Item, { who: "ai" }>, mode: AiMode) => {
    // Produits, étagère et facture se lisent sur une photo : on la demande avant de compter des crédits.
    if (mode !== "plan" && !item.photos.length) {
      setPhotoKind(mode);
      return addPhoto();
    }
    setItems((l) => l.map((i) => (i.id === item.id ? { ...i, closed: true } : i)));
    push({ who: "me", text: MODE_LABELS[mode], photos: [] });
    if ((await run({ kind: mode, text: "", images: [], accept: true })) === "failed" && alive.current)
      setItems((l) => l.map((i) => (i.id === item.id ? { ...i, closed: false } : i)));
  };

  const addPhoto = async () => {
    try {
      const file = await pickImageFile();
      if (!file) return;
      const p = await photoForAi(file);
      setPhotos(await fitPhotos([...photos, p].slice(0, MAX_PHOTOS)));
      setPhotoKind((k) => k ?? (pathname === "/purchases" ? "invoice" : pathname === "/locations" ? "plan" : null));
    } catch (e) {
      toast.error(e);
    }
  };

  const restart = () => {
    if (conversation.current) api.aiReset(conversation.current).catch(() => undefined);
    conversation.current = "";
    sent.current = [];
    setItems([]);
    setSection(null);
    input.current?.focus();
  };

  const onDone = (item: Extract<Item, { who: "ai" }>, count: number) => {
    setItems((l) => l.map((i) => (i.id === item.id ? { ...i, done: true } : i)));
    const name = item.answer.proposal?.name;
    if (name === "propose_products" || name === "propose_purchase") window.dispatchEvent(new Event(SAVED_EVENT));
    if (item.answer.proposal) api.aiDecision(conversation.current, item.answer.proposal.name, count, true).catch(() => undefined);
  };

  /** Sur téléphone, la carte prend presque tout l'écran : elle se ferme pour laisser voir le plan. */
  const onPlan = () => {
    if (window.matchMedia("(max-width: 900px)").matches) onClose();
  };

  /** Pourquoi l'IA ne répond pas ; l'aide gratuite marche toujours. */
  const why = !status.enabled
    ? admin ? tl("Activez l'assistant dans Paramètres → Assistant boutique pour qu'il réponde, prépare un panier ou lise une facture.") : ""
    : !status.linked
      ? tl("Reliez la boutique à son compte (Abonnement & licence) pour utiliser l'assistant.")
      : status.error
        ? tm(status.error)
        : !remote
          ? tl("Connexion à Eden Dev…")
          : !remote.open
            ? tl("L'assistant est en pause chez Eden Dev. L'aide gratuite reste disponible.")
            : !remote.active
              ? tl("L'abonnement de la boutique n'est pas en cours : renouvelez-le pour utiliser l'assistant.")
              : "";
  const empty = ready && (left ?? 0) < cost;

  return (
    <section className="ai-panel" style={{ right: right ? right + 14 : undefined, display: open ? undefined : "none" }} role="dialog" aria-label={tl("Assistant boutique")}>
      <header className="ai-head">
        <MessageCircleQuestion size={20} />
        <strong>{tl("Assistant boutique")}</strong>
        {ready && left !== null && <span className={`ai-credits${left < 10 ? " low" : ""}`}>{tl("{0} crédit(s)", [left])}</span>}
        <span className="spacer" />
        {items.length > 0 && <button className="icon-btn" disabled={!!step} title={tl("Nouvelle conversation")} aria-label={tl("Nouvelle conversation")} onClick={restart}><RotateCcw size={17} /></button>}
        <button className="icon-btn" aria-label={tl("Fermer")} onClick={onClose}><X size={19} /></button>
      </header>

      <div className="ai-body" ref={body}>
        {section ? (
          <article className="ai-section">
            <button className="link-btn" onClick={() => setSection(null)}><ArrowLeft size={15} /> {tl("Retour")}</button>
            <h3>{section.title}</h3>
            <MiniText text={section.text} />
          </article>
        ) : (
          <>
            {items.length === 0 && (
              <div className="ai-start">
                <p>{ready ? tl("Dites ce que vous voulez faire : l'assistant prépare, vous validez.") : tl("Tapez votre question : l'aide gratuite cherche dans le mode d'emploi, même sans Internet.")}</p>
                {ready && examples(role, selling).map((e) => <button key={e.label} className="chip" onClick={() => { setText(e.text); input.current?.focus(); }}>{e.label}</button>)}
                {ready && role !== "cashier" && (
                  <button className="chip" onClick={() => { setPhotoKind("shelf"); void addPhoto(); }}>{MODE_LABELS.shelf}</button>
                )}
                {why && <p className="small muted">{why}{" "}{!status.enabled && admin && <Link to="/settings?tab=assistant" onClick={onClose}>{tl("Ouvrir les réglages")}</Link>}</p>}
              </div>
            )}
            {items.map((i) =>
              i.who === "me" ? (
                <div key={i.id} className="ai-me">
                  {i.photos.length > 0 && <div className="ai-thumbs">{i.photos.map((p, k) => <img key={k} src={`data:${p.mime};base64,${p.data}`} alt="" />)}</div>}
                  {i.text && <p>{i.text}</p>}
                </div>
              ) : i.who === "error" ? (
                <div key={i.id} className="ai-error-box">
                  {i.text}
                  {i.recharge && (admin ? <> <Link to="/settings?tab=assistant" onClick={onClose}>{tl("Recharger")}</Link></> : <> {tl("Demandez au propriétaire de recharger.")}</>)}
                </div>
              ) : (
                <div key={i.id} className="ai-answer">
                  {i.answer.text && <MiniText text={i.answer.text} />}
                  {i.answer.proposal && <ProposalCard proposal={i.answer.proposal} photos={i.photos} done={i.done} onDone={(n) => onDone(i, n)} onPlan={onPlan} />}
                  {i.answer.mode && role !== "cashier" && !i.closed && (
                    <div className="ai-proposal">
                      <button className="btn btn-primary" disabled={!!step} onClick={() => accept(i, i.answer.mode!)}>{MODE_LABELS[i.answer.mode]} · {tl("{0} crédit(s)", [price(i.answer.mode) ?? 0])}</button>
                    </div>
                  )}
                  <span className="ai-cost">{i.answer.charged ? tl("{0} crédit(s) utilisé(s)", [i.answer.charged]) : tl("Aucun crédit utilisé")}</span>
                </div>
              ),
            )}
            {step && <div className="ai-wait"><Loader2 size={16} className="spin" /> {STEPS[step] ?? STEPS.thinking}</div>}
          </>
        )}
      </div>

      {!section && help.length > 0 && !step && (
        <div className="ai-help">
          <span className="small muted"><BookOpen size={13} /> {tl("Aide gratuite")}</span>
          {help.slice(0, ready ? 3 : 6).map((h) => <button key={h.chapter + h.title} className="ai-help-item" onClick={() => setSection(h)}>{h.title}</button>)}
        </div>
      )}

      <footer className="ai-foot">
        {photos.length > 0 && (
          <div className="ai-thumbs">
            {photos.map((p, k) => (
              <button key={k} title={tl("Retirer la photo")} aria-label={tl("Retirer la photo")} onClick={() => setPhotos(photos.filter((_, j) => j !== k))}>
                <img src={`data:${p.mime};base64,${p.data}`} alt="" /><X size={13} />
              </button>
            ))}
          </div>
        )}
        {photos.length > 0 && (
          <div className="chips" role="radiogroup" aria-label={tl("Que montre la photo ?")}>
            {PHOTO_KINDS.map((k) => (
              <button key={k.key} role="radio" aria-checked={kind === k.key} className={`chip${kind === k.key ? " active" : ""}`} onClick={() => setPhotoKind(k.key)}>{k.label} · {price(k.key) ?? ""}</button>
            ))}
          </div>
        )}
        {ready && role !== "cashier" && photoKind === "shelf" && (
          <div className="ai-shelf-hint">
            <span>{tl("Prenez l'étagère entière, bien en face, avec ses deux bords. L'assistant dessine un meuble qui lui ressemble ; vous tapez sa largeur.")}</span>
            {!photos.length && <button className="btn btn-primary" disabled={!!step} onClick={addPhoto}><ImagePlus size={16} /> {tl("Photo de l'étagère")}</button>}
          </div>
        )}
        <div className="ai-input">
          {ready && role !== "cashier" && (
            <button className="icon-btn" disabled={!!step || photos.length >= MAX_PHOTOS} title={tl("Joindre une photo : produits, étagère, facture ou croquis")} aria-label={tl("Joindre une photo")} onClick={addPhoto}><ImagePlus size={20} /></button>
          )}
          <textarea
            ref={input}
            rows={2}
            maxLength={2000}
            value={text}
            placeholder={ready ? (selling ? tl("Ex. 3 savons et 2 sucres") : tl("Décrivez ce que vous voulez faire")) : tl("Ex. annuler une vente")}
            onChange={(e) => {
              setText(e.target.value);
              setSection(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          {ready && (
            <button className="btn btn-primary ai-send" disabled={!!step || empty || (!text.trim() && !photos.length)} onClick={send} aria-label={tl("Envoyer")}>
              <Send size={17} /><small>{tl("{0} cr.", [cost])}</small>
            </button>
          )}
        </div>
        {empty && <p className="small ai-doubt">{tl("Il ne reste pas assez de crédits.")} {admin ? <Link to="/settings?tab=assistant" onClick={onClose}>{tl("Recharger")}</Link> : tl("Demandez au propriétaire de recharger.")}</p>}
        <p className="ai-note">{ready ? tl("Réponses d'une IA (Claude) : vérifiez avant de valider. Micro du clavier : dictez votre demande.") : why && items.length > 0 ? why : ""}</p>
      </footer>
    </section>
  );
}
