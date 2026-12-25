import { useEffect, useState } from "react";
import { Field } from "../ui";
import { parseNumber } from "../../lib/format";
import { num } from "../../lib/assistant";
import { tl, tm } from "../../lib/i18n";
import { CHOICES, type Parts } from "../plan3d/compose";
import type { FixtureType } from "../../types";

// Pièces d'un meuble construit pièce par pièce (0.47) : la même liste pour l'étagère en photo et le meuble personnalisé.

type ChoiceKey = "frame" | "support" | "back" | "sides" | "header" | "base";
const CHOICE_LABELS: Record<ChoiceKey, Record<string, string>> = {
  frame: { legs: tl("Quatre pieds, aux coins"), back: tl("Montants derrière seulement"), none: tl("Sans montants") },
  support: { shelf: tl("Tablettes pleines"), wire: tl("Tablettes en grille"), basket: tl("Paniers en fil"), crate: tl("Caisses ou cageots"), glass: tl("Tablettes en verre") },
  back: { none: tl("Sans fond"), panel: tl("Fond plein"), grid: tl("Fond en grille"), perforated: tl("Fond à trous") },
  sides: { none: tl("Côtés ouverts"), panel: tl("Côtés pleins"), grid: tl("Côtés en grille") },
  header: { none: tl("Sans panneau"), panel: tl("Panneau plein"), perforated: tl("Panneau à trous") },
  base: { feet: tl("Pieds"), wheels: tl("Roulettes"), plinth: tl("Socle plein") },
};
const PART_LABELS: Record<ChoiceKey, string> = {
  frame: tl("Montants"), support: tl("Étages en"), back: tl("Fond du meuble"), sides: tl("Côtés"), header: tl("Panneau du haut"), base: tl("Bas du meuble"),
};

interface Props {
  parts: Parts;
  onChange: (patch: Partial<Parts>) => void;
  /** Taille du meuble (mètres) : les hauteurs d'étages se tapent en mètres. */
  height: number;
  depth: number;
  sections: number;
  /** Couleur du meuble, prise par une pièce qui n'a pas la sienne. */
  color: string;
  /** Classe d'un champ à confirmer. */
  mark?: (key: string) => string | undefined;
}

export function PartsFields({ parts, onChange, height, depth, sections, color, mark }: Props) {
  const choice = (key: ChoiceKey) => (
    <Field label={PART_LABELS[key]}>
      <select className={mark?.(key)} value={parts[key]} onChange={(e) => onChange({ [key]: e.target.value })}>
        {CHOICES[key].map((v) => <option key={v} value={v}>{CHOICE_LABELS[key][v]}</option>)}
      </select>
    </Field>
  );
  const paint = (key: "support_color" | "back_color" | "header_color" | "rail_color", label: string) => (
    <Field label={label}><input type="color" value={parts[key] || color} onChange={(e) => onChange({ [key]: e.target.value })} /></Field>
  );
  const meters = (key: "low" | "high" | "upper", label: string, whole: number) => (
    <Field label={label}>
      <Meters className={mark?.(key)} value={(parts[key] * whole) / 100} onChange={(m) => onChange({ [key]: Math.round((m / whole) * 100) })} />
    </Field>
  );
  return (
    <>
      <div className="form-grid">
        {choice("frame")}
        {choice("support")}
        {paint("support_color", tl("Couleur des étages"))}
        {choice("base")}
        {choice("back")}
        {parts.back !== "none" && paint("back_color", tl("Couleur du fond"))}
        {choice("sides")}
        {choice("header")}
        {parts.header !== "none" && paint("header_color", tl("Couleur du panneau"))}
        {meters("low", tl("Hauteur du premier étage (m)"), height)}
        {meters("high", tl("Hauteur du dernier étage (m)"), height)}
        {meters("upper", tl("Profondeur des étages du haut (m)"), depth)}
        <Field label={tl("Pente des étages (degrés)")}>
          <Meters className={mark?.("tilt")} value={parts.tilt} onChange={(n) => onChange({ tilt: n })} />
        </Field>
        {parts.rail_color && paint("rail_color", tl("Couleur de la bande"))}
      </div>
      <label className="check"><input type="checkbox" checked={!!parts.rail_color} onChange={(e) => onChange({ rail_color: e.target.checked ? "#c2410c" : "" })} /> {tl("Bande de couleur au bord des étages")}</label>
      {sections > 1 && parts.support !== "basket" && parts.support !== "crate" && (
        <label className="check"><input type="checkbox" checked={parts.dividers === "yes"} onChange={(e) => onChange({ dividers: e.target.checked ? "yes" : "no" })} /> {tl("Cloisons entre les cases")}</label>
      )}
    </>
  );
}

/** Nombre à virgule : le texte tapé reste tel quel jusqu'à la sortie du champ. */
function Meters({ value, onChange, className }: { value: number; onChange: (n: number) => void; className?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      inputMode="decimal"
      className={className}
      value={draft ?? (num(Math.round(value * 100) / 100) || "0")}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = parseNumber(e.target.value);
        if (e.target.value.trim() && Number.isFinite(n) && n >= 0) onChange(n);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

/** Dessin 3D du meuble, refait un instant après chaque correction. */
export function FixturePreview({ type }: { type: FixtureType }) {
  const [url, setUrl] = useState<string | null>(null);
  const { code, model, category, storage, width, depth, height, levels, sections, seats, color } = type;
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      import("../plan3d/thumbs").then((m) => live && setUrl(m.picture({ code, model, category, storage, width, depth, height, levels, sections, seats, color }))).catch(() => undefined);
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [code, model, category, storage, width, depth, height, levels, sections, seats, color]);
  return url ? <img src={url} alt={tm(type.name)} /> : null;
}
