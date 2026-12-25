// Meuble construit pièce par pièce (0.47) : montants, supports, fond, côtés, panneau du haut, pied et couleurs.
// L'assistant décrit les pièces d'après une photo, la personne les corrige, `composed.ts` les dessine.
//
// Les pièces s'écrivent dans la forme 3D du meuble (`model`) : « compose:frame=legs;support=basket;… ». Rien de plus dans
// la base, et le meuble suit partout où sa forme suit (plan, copies, versions du plan). La même liste est contrôlée à
// l'enregistrement par `composed_ok` (src-tauri/src/services/plan.rs).

export const CHOICES = {
  /** Ce qui porte les étages : quatre montants aux coins, montants derrière (rayon de magasin), ou rien. */
  frame: ["legs", "back", "none"],
  /** Où l'on pose les produits : tablette pleine, grille, panier en fil, caisse ou bac, verre. */
  support: ["shelf", "wire", "basket", "crate", "glass"],
  back: ["none", "panel", "grid", "perforated"],
  sides: ["none", "panel", "grid"],
  /** Panneau du haut. */
  header: ["none", "panel", "perforated"],
  base: ["feet", "wheels", "plinth"],
  /** Séparations entre les cases. */
  dividers: ["no", "yes"],
} as const;

type Choices = { [K in keyof typeof CHOICES]: (typeof CHOICES)[K][number] };

export interface Parts extends Choices {
  /** Étages penchés vers le client, en degrés. */
  tilt: number;
  /** Profondeur des étages au-dessus du premier, en % de celle du meuble. */
  upper: number;
  /** Hauteur du premier et du dernier étage, en % de celle du meuble. */
  low: number;
  high: number;
  /** Couleurs, « » : celle du meuble (montants), ou pas de bande de prix pour `rail`. */
  support_color: string;
  back_color: string;
  header_color: string;
  rail_color: string;
}

/** Nombres : clé écrite, plus petit, plus grand. */
const NUMBERS = { tilt: [0, 35], upper: [30, 100], low: [0, 80], high: [5, 100] } as const;
const COLORS = { support_color: "cs", back_color: "cb", header_color: "ch", rail_color: "cr" } as const;

const PREFIX = "compose:";
/** Valeur de « Construit pièce par pièce » dans les listes de formes. */
export const COMPOSED = "compose";

export const DEFAULT_PARTS: Parts = {
  frame: "legs", support: "shelf", back: "none", sides: "none", header: "none", base: "feet", dividers: "no",
  tilt: 0, upper: 100, low: 6, high: 80, support_color: "", back_color: "", header_color: "", rail_color: "",
};

export const isComposed = (model: string) => model.startsWith(PREFIX);

const isColor = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
const entries = <T extends object>(o: T) => Object.entries(o) as [keyof T, T[keyof T]][];

/** Pièces sûres d'après n'importe quelle description : une valeur inconnue prend celle par défaut. */
export function cleanParts(raw: Partial<Record<keyof Parts, unknown>> | null | undefined): Parts {
  const p: Record<string, unknown> = { ...DEFAULT_PARTS };
  if (raw) {
    for (const [k, values] of entries(CHOICES)) if ((values as readonly unknown[]).includes(raw[k])) p[k] = raw[k];
    for (const [k, [min, max]] of entries(NUMBERS)) {
      const n = Number(raw[k]);
      if (raw[k] !== "" && raw[k] !== null && Number.isFinite(n)) p[k] = Math.round(Math.min(max, Math.max(min, n)));
    }
    for (const [k] of entries(COLORS)) if (isColor(raw[k])) p[k] = (raw[k] as string).toLowerCase();
  }
  const parts = p as unknown as Parts;
  // Le dernier étage est toujours au-dessus du premier.
  if (parts.high < parts.low + 5) parts.high = Math.min(100, parts.low + 5);
  return parts;
}

export function encodeParts(p: Parts): string {
  const c = cleanParts(p);
  return PREFIX + [
    ...entries(CHOICES).map(([k]) => `${k}=${c[k]}`),
    ...entries(NUMBERS).map(([k]) => `${k}=${c[k]}`),
    ...entries(COLORS).map(([k, short]) => `${short}=${c[k]}`),
  ].join(";");
}

/** Pièces écrites dans la forme d'un meuble ; null pour un meuble de base. */
export function decodeParts(model: string): Parts | null {
  if (!isComposed(model)) return null;
  const read = new Map(model.slice(PREFIX.length).split(";").map((s) => s.split("=", 2) as [string, string]));
  const raw: Partial<Record<keyof Parts, unknown>> = {};
  for (const [k] of entries(CHOICES)) raw[k] = read.get(k);
  for (const [k] of entries(NUMBERS)) raw[k] = read.get(k) ?? "";
  for (const [k, short] of entries(COLORS)) raw[k] = read.get(short);
  return cleanParts(raw);
}
