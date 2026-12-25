// L'argent de la boutique (0.47) : noms des types de dépenses, usage des sorties de caisse, moyens et mois.
import type { CashPurpose, MoneySource } from "../types";
import { isoDate } from "./format";
import { locale, tl } from "./i18n";

/** Types proposés par GestiMarket : traduits tant que la boutique ne les a pas renommés. */
const TYPE_NAMES: Record<string, string> = {
  Loyer: tl("Loyer"),
  Salaires: tl("Salaires"),
  "Électricité et eau": tl("Électricité et eau"),
  "Internet et téléphone": tl("Internet et téléphone"),
  "Transport et carburant": tl("Transport et carburant"),
  Emballages: tl("Emballages"),
  "Entretien et réparations": tl("Entretien et réparations"),
  Matériel: tl("Matériel"),
  "Impôts et taxes": tl("Impôts et taxes"),
  Publicité: tl("Publicité"),
  "Frais bancaires et mobile money": tl("Frais bancaires et mobile money"),
  Autre: tl("Autre"),
  "TVA reversée": tl("TVA reversée"),
};

export const typeName = (name: string, code?: string | null): string => (code ? TYPE_NAMES[name] ?? name : name);

export const SOURCES: { id: Exclude<MoneySource, "till">; label: string }[] = [
  { id: "safe", label: tl("Coffre ou poche") },
  { id: "mobile_money", label: tl("Mobile money") },
  { id: "bank", label: tl("Banque") },
];

export const sourceLabel = (s: MoneySource | null | undefined): string =>
  s === "till" ? tl("Tiroir-caisse") : SOURCES.find((x) => x.id === s)?.label ?? "—";

export const PURPOSES: { id: CashPurpose; label: string }[] = [
  { id: "expense", label: tl("Dépense de la boutique") },
  { id: "supplier", label: tl("Paiement d'un fournisseur") },
  { id: "bank", label: tl("Versement à la banque ou au coffre") },
  { id: "owner", label: tl("Retrait du propriétaire") },
];

export const purposeLabel = (p: CashPurpose | null | undefined): string => PURPOSES.find((x) => x.id === p)?.label ?? tl("À classer");

// ───────────── Mois « AAAA-MM » ─────────────

export const thisMonth = (): string => isoDate().slice(0, 7);

export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const i = y * 12 + m - 1 + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
}

/** « décembre 2026 ». */
export function monthLabel(month: string, short = false): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(locale(), { month: short ? "short" : "long", year: "numeric" });
}

export const lastDay = (month: string): string => {
  const [y, m] = month.split("-").map(Number);
  return isoDate(new Date(y, m, 0));
};
