import type { AccountOptions, Packaging, Product, Variant } from "../types";
import type { ProposalValue } from "../components/plan/PlanProposal";
import { compressImage } from "./media";
import { getLang } from "./i18n";

// Assistant boutique (0.44) : types échangés avec l'appareil serveur (voir src-tauri/src/shop_ai.rs) et passages de
// la carte flottante vers les écrans (panier de la caisse, plan proposé).

export type AiKind = "question" | "photo" | "invoice" | "plan";
/** Ce que la personne choisit : « shelf » (une étagère en photo, 0.45) se paie et part comme « photo ». */
export type AiMode = AiKind | "shelf";
export const kindOf = (m: AiMode): AiKind => (m === "shelf" ? "photo" : m);

/** Nombre venu de l'IA, écrit comme dans un champ de saisie (vide : inconnu). */
export const num = (n: number) => (n ? String(n).replace(".", getLang() === "fr" ? "," : ".") : "");

export interface AiPack {
  price: number;
  credits: number;
}

/** Recharge déclarée : « declared » (à valider par Eden Dev), « validated » ou « refused ». */
export interface AiTopup {
  created_at: string;
  price: number;
  credits: number;
  method: string;
  status: "declared" | "validated" | "refused";
  note: string | null;
}

export interface AiRemote {
  open: boolean;
  active: boolean;
  plan: string;
  trial: boolean;
  included: number;
  included_left: number;
  bought_left: number;
  left: number;
  bought_until: string | null;
  renews_at: string | null;
  costs: Record<AiKind, number>;
  packs?: AiPack[];
  /** Moyens de paiement d'Eden Dev (visibles du propriétaire seulement). */
  payment?: AccountOptions["payment"] | null;
  topups?: AiTopup[];
}

export interface AiStatus {
  enabled: boolean;
  allowed: boolean;
  roles: string[];
  linked: boolean;
  accepted_at: string;
  accepted_by: string;
  remote?: AiRemote;
  /** Eden Dev n'a pas répondu (pas d'Internet…). */
  error?: string;
}

export interface GuideSection {
  chapter: string;
  title: string;
  text: string;
}

export interface CartInput {
  message: string;
  lines: { product_id: number; name: string; quantity: number; packaging_id: number; doubt: string }[];
  missing: string[];
}
export interface ProductsInput {
  message: string;
  products: {
    name: string; category: string; brand: string; unit: string; sale_price: number; purchase_price: number; quantity: number;
    barcode: string; description: string; photo: number; shape: string; height_cm: number; doubts: string[];
  }[];
  existing: string[];
}
export interface PurchaseInput {
  message: string;
  supplier: string;
  number: string;
  date: string;
  total: number;
  lines: {
    product_id: number; name: string; unit: string; quantity: number; unit_cost: number; sale_price: number; category: string;
    barcode: string; doubts: string[];
  }[];
}
export interface PlanInput {
  message: string;
  name: string; width: number; depth: number; height: number; entry: ProposalValue["entry"]; storage_room: boolean; upstairs: boolean;
  activities: string[]; format: string; covers: number; terrace: number; kitchen: boolean; bar: boolean; seat: string; assumptions: string[];
}
export interface ShapesInput {
  message: string;
  products: { product_id: number; name: string; shape: string; height_cm: number }[];
}

/** Meuble du plan décrit d'après sa photo (0.45). */
export interface ShelfInput {
  message: string;
  photo: number;
  /** Code du meuble de base le plus ressemblant. */
  model: string;
  /** Pièces d'un meuble ouvert, pour le dessiner tel qu'il est (0.47) ; absentes pour un frigo, une vitrine… */
  parts?: Record<string, unknown>;
  /** Meuble fermé ou froid : dessiné avec sa forme de base. */
  closed?: boolean;
  name: string;
  levels: number;
  sections: number;
  color: string;
  width: number;
  height: number;
  depth: number;
  products: { product_id: number; name: string; level: number; section: number; doubt: string }[];
  doubts: string[];
}

export type AiProposal =
  | { id: string; name: "propose_cart"; input: CartInput }
  | { id: string; name: "propose_products"; input: ProductsInput }
  | { id: string; name: "propose_purchase"; input: PurchaseInput }
  | { id: string; name: "propose_plan"; input: PlanInput }
  | { id: string; name: "propose_shapes"; input: ShapesInput }
  | { id: string; name: "propose_shelf"; input: ShelfInput };

export interface AiAnswer {
  state: "done" | "free" | "refused";
  /** Refus avant l'appel : « credits », « off », « plan », « hour »… */
  code?: string;
  text: string;
  proposal: AiProposal | null;
  /** Autre mode proposé (prix différent) : la personne accepte ou non. */
  mode?: AiMode | null;
  charged: number;
  /** Fait partie de la conversation : sinon, l'appareil serveur a retiré la demande et ses photos. */
  kept?: boolean;
  left: number | null;
}

export type AiPoll =
  | { state: "working"; step: "thinking" | "search" | "guide" | "numbers" }
  | { state: "done"; result: AiAnswer }
  | { state: "error"; message: string };

/** Photo gardée par la carte : envoyée à l'IA, puis fiche du produit si la personne valide. */
export interface AiPhoto {
  mime: string;
  data: string;
}

// ───────────── De la carte vers un écran ─────────────

/** Passage à un écran ouvert ou sur le point de l'être : ce qui arrive avant lui l'attend. */
function slot<T>() {
  let listener: ((v: T) => void) | null = null;
  let waiting: { v: T } | null = null;
  return {
    listen(fn: (v: T) => void) {
      listener = fn;
      if (waiting) {
        const { v } = waiting;
        waiting = null;
        fn(v);
      }
      return () => {
        if (listener === fn) listener = null;
      };
    },
    send(v: T) {
      if (listener) listener(v);
      else waiting = { v };
    },
  };
}

export interface CartAddition {
  product: Product;
  packaging: Packaging | null;
  variant: Variant | null;
  quantity: number;
}
/** Lignes à ajouter au ticket en cours (la caissière encaisse elle-même). */
export const saleSlot = slot<CartAddition[]>();
/** Plan proposé, à ouvrir dans « Créer ma boutique ». */
export const planSlot = slot<{ value: ProposalValue; kept: () => void }>();
/** Meubles posés d'après une photo, à montrer sur le plan. */
export const placedSlot = slot<{ floor_id: number; ids: number[] }>();
/** Ouvre la carte (Paramètres, plan), avec un texte déjà écrit ou un mode déjà choisi. */
export const openSlot = slot<{ text?: string; mode?: AiMode }>();

/** Des fiches ou du stock viennent d'être enregistrés : la liste affichée se relit (voir Layout). */
export const SAVED_EVENT = "gm-assistant-saved";
const LISTS = ["/products", "/categories", "/stock", "/purchases", "/suppliers"];
export const showsSavedList = (pathname: string) => LISTS.includes(pathname);

// ───────────── Réglages de cet appareil ─────────────

const HIDDEN = "gm-assistant-hidden";
const PLACE = "gm-assistant-place";

export function assistantHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN) === "1";
  } catch {
    return false;
  }
}
export function hideAssistant(hidden: boolean) {
  try {
    if (hidden) localStorage.setItem(HIDDEN, "1");
    else localStorage.removeItem(HIDDEN);
  } catch {
    /* stockage indisponible */
  }
  window.dispatchEvent(new Event("gm-assistant"));
}

/** Place du bouton, comptée depuis le coin bas droit. */
export function buttonPlace(): { right: number; bottom: number } {
  try {
    const p = JSON.parse(localStorage.getItem(PLACE) ?? "null") as { right?: unknown; bottom?: unknown } | null;
    if (p && typeof p.right === "number" && typeof p.bottom === "number") return { right: p.right, bottom: p.bottom };
  } catch {
    /* place par défaut */
  }
  return { right: 20, bottom: 20 };
}
export function saveButtonPlace(p: { right: number; bottom: number }) {
  try {
    localStorage.setItem(PLACE, JSON.stringify(p));
  } catch {
    /* stockage indisponible */
  }
}

/** Photo réduite pour l'IA : assez nette pour lire une facture, moins de 1 Mo une fois écrite en texte. */
export async function photoForAi(file: Blob, max = 1_000_000): Promise<AiPhoto> {
  for (const size of [1600, 1200, 900]) {
    const p = await compressImage(file, size);
    if (p.data.length < max) return p;
  }
  return compressImage(file, 640);
}

const blobOf = (p: AiPhoto) => new Blob([Uint8Array.from(atob(p.data), (c) => c.charCodeAt(0))], { type: p.mime });

/** Une demande envoyée par le Wi-Fi à l'appareil serveur ne dépasse pas 2 Mo : à plusieurs, les photos sont réduites. */
export async function fitPhotos(photos: AiPhoto[], total = 1_800_000): Promise<AiPhoto[]> {
  if (photos.reduce((n, p) => n + p.data.length, 0) <= total) return photos;
  const each = Math.floor(total / photos.length);
  return Promise.all(photos.map((p) => (p.data.length < each ? p : photoForAi(blobOf(p), each))));
}

/** Photo de la fiche d'un produit, tirée de celle envoyée à l'IA. */
export async function photoForProduct(p: AiPhoto): Promise<AiPhoto> {
  return compressImage(blobOf(p), 600);
}
