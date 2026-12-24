import { lazy, Suspense, useState } from "react";
import { Box, Check, TriangleAlert } from "lucide-react";
import type { Shape3d } from "../types";
import { tl } from "../lib/i18n";
import { parseNumber } from "../lib/format";
import { articleSpec, type ArticleInfo } from "./plan3d/shapes";
import { webglAvailable } from "./plan3d/support";
import type { ArticleReport } from "./plan3d/ProductView";
import { HelpTip } from "./Help";

// La 3D (three.js) n'est chargée qu'à l'ouverture de l'aperçu.
const ProductView = lazy(() => import("./plan3d/ProductView"));

export const SHAPE_LABELS: Record<Shape3d, string> = {
  box: tl("Boîte"),
  round: tl("Bouteille ou conserve"),
  soft: tl("Souple (sachet, vêtement, fruit)"),
};

/** Forme trouvée par GestiMarket, dite en un mot. */
const AUTO_LABELS: Record<Shape3d, string> = { box: tl("Auto : boîte"), round: tl("Auto : ronde"), soft: tl("Auto : souple") };

/** Hauteur saisie en centimètres ; vide : automatique ; NaN : refusée (1 à 300 cm). */
export function heightOf(text: string): number | null {
  if (!text.trim()) return null;
  const n = parseNumber(text);
  return Number.isFinite(n) && n >= 1 && n <= 300 ? n : NaN;
}

export const heightText = (cm: number | null | undefined) => (cm ? String(cm).replace(".", ",") : "");

export function ShapeSelect({ value, auto, onChange }: { value: Shape3d | null; auto?: Shape3d | null; onChange: (s: Shape3d | null) => void }) {
  return (
    <select value={value ?? ""} aria-label={tl("Forme de l'article en 3D")} onChange={(e) => onChange((e.target.value || null) as Shape3d | null)}>
      <option value="">{auto ? AUTO_LABELS[auto] : tl("Automatique")}</option>
      {(Object.keys(SHAPE_LABELS) as Shape3d[]).map((s) => <option key={s} value={s}>{SHAPE_LABELS[s]}</option>)}
    </select>
  );
}

/** Conseil selon la photo : bonne, à reprendre ou absente (un gâteau, un pain ou un plat reconnu a déjà sa vraie forme). */
export function PhotoAdvice({ photo, info }: { photo: ArticleReport["photo"]; info: ArticleInfo }) {
  if (photo === "good") return <span className="photo-advice good"><Check size={13} />  {tl("Bonne photo pour la 3D.")}</span>;
  if (photo === "redo")
    return (
      <span className="photo-advice redo"><TriangleAlert size={13} />  {tl("Photo à reprendre pour la 3D : l'article seul, de face, bien éclairé, sur un fond uni.")}</span>
    );
  return (
    <span className="photo-advice">
      {articleSpec(info).food ? tl("Aliment reconnu : il a déjà sa vraie forme, même sans photo.") : tl("Sans photo, l'article porte un emballage simple avec son nom.")}
    </span>
  );
}

/** Fiche produit : l'article tel qu'il paraîtra dans les rayons en 3D, sa forme et sa hauteur (facultatives). */
export function Product3D({
  info,
  imageId,
  shape,
  height,
  onShape,
  onHeight,
}: {
  info: Omit<ArticleInfo, "shape" | "height_cm"> & { color?: string | null };
  imageId: number | null;
  shape: Shape3d | null;
  height: string;
  onShape: (s: Shape3d | null) => void;
  onHeight: (h: string) => void;
}) {
  const [report, setReport] = useState<ArticleReport | null>(null);
  const cm = heightOf(height);
  const source = { ...info, shape, height_cm: Number.isNaN(cm) ? null : cm };
  const usual = Math.round(articleSpec({ ...info, shape }).height * 100);
  const auto = !shape ? report?.shape : null;
  return (
    <div className="product-3d">
      <span className="field-label"><Box size={14} />  {tl("En 3D dans les rayons")} <HelpTip k="shape3d" /></span>
      {webglAvailable() && (
        <Suspense fallback={<div className="product-view" style={{ height: 190 }} />}>
          <ProductView info={source} imageId={imageId} onArticle={setReport} />
        </Suspense>
      )}
      {report && <PhotoAdvice photo={report.photo} info={source} />}
      <ShapeSelect value={shape} auto={auto} onChange={onShape} />
      <label className="product-3d-height">
        <span>{tl("Hauteur (cm)")}</span>
        <input inputMode="decimal" value={height} aria-invalid={Number.isNaN(cm)} placeholder={String(report && !height ? Math.round(report.cm) : usual)} onChange={(e) => onHeight(e.target.value)} />
      </label>
      {Number.isNaN(cm) && <span className="text-danger small">{tl("Entre 1 et 300 cm.")}</span>}
    </div>
  );
}
