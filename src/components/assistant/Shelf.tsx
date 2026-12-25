import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Check, LayoutGrid } from "lucide-react";
import { api } from "../../api";
import { useApp } from "../../context/AppContext";
import { Field, Modal } from "../ui";
import { FixturePreview, PartsFields } from "../plan/PartsFields";
import { CHOICES, COMPOSED, cleanParts, encodeParts, type Parts } from "../plan3d/compose";
import { parseNumber } from "../../lib/format";
import { num, placedSlot, type AiPhoto, type ShelfInput } from "../../lib/assistant";
import type { FixtureType, Product, StorePlanData } from "../../types";
import { tl, tm } from "../../lib/i18n";

// Étagère en photo (0.45) : l'assistant décrit le meuble, la personne tape sa largeur, corrige et le pose sur le plan.
// Un meuble ouvert est dessiné pièce par pièce (0.47) : montants, paniers ou tablettes, fond, panneau, roulettes, à corriger ici.
// Il peut rester dans « Mes meubles » : les étagères pareilles se posent ensuite sans nouvelle photo.

interface Props {
  input: ShelfInput;
  photos: AiPhoto[];
  onDone: (count: number) => void;
  onPlan: () => void;
}

const MAX_COPIES = 20;
const MAX_CELLS = 30;
const whole = (s: string, max: number) => Math.min(max, Math.max(1, Math.round(parseNumber(s)) || 1));
const meters = (s: string) => {
  const n = parseNumber(s);
  return n >= 0.1 && n <= 20 ? n : 0;
};

export function ShelfCard({ input, photos, onDone, onPlan }: Props) {
  const [open, setOpen] = useState(false);
  const known = input.products.filter((p) => p.product_id > 0).length;
  return (
    <div className="ai-proposal">
      <p><strong>{input.name || tl("Meuble")}</strong></p>
      <p className="small muted">
        {tl("{0} étage(s) × {1} case(s)", [input.levels, input.sections])}{known ? ` · ${tl("{0} produit(s) reconnu(s)", [known])}` : ""}
      </p>
      <button className="btn btn-primary" onClick={() => setOpen(true)}><LayoutGrid size={16} /> {tl("Vérifier et poser sur le plan")}</button>
      {open && <ShelfModal input={input} photos={photos} onClose={() => setOpen(false)} onDone={onDone} onPlan={onPlan} />}
    </div>
  );
}

interface Row {
  on: boolean;
  product: Product;
  level: string;
  section: string;
  doubt: string;
}

function ShelfModal({ input, photos, onClose, onDone, onPlan }: Props & { onClose: () => void }) {
  const { toast } = useApp();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [plan, setPlan] = useState<StorePlanData | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [lost, setLost] = useState<string[]>([]);
  const [model, setModel] = useState(input.parts && !input.closed ? COMPOSED : input.model);
  const [parts, setParts] = useState<Parts>(() => cleanParts(input.parts));
  const [name, setName] = useState(input.name);
  const [width, setWidth] = useState("");
  const [height, setHeight] = useState(num(input.height));
  const [depth, setDepth] = useState(num(input.depth));
  const [levels, setLevels] = useState(String(input.levels));
  const [sections, setSections] = useState(String(input.sections));
  const [color, setColor] = useState(/^#[0-9a-f]{6}$/i.test(input.color) ? input.color : "#94a3b8");
  const [copies, setCopies] = useState("1");
  const [floor, setFloor] = useState(0);
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  /** Champs que la personne a touchés : plus en orange, et la hauteur ne suit plus la largeur. */
  const [seen, setSeen] = useState<string[]>([]);
  /** Déjà enregistré lors d'un essai interrompu : rien n'est créé deux fois. */
  const saved = useRef<{ type: number; fixtures: number[] }>({ type: 0, fixtures: [] });

  useEffect(() => {
    let live = true;
    api.planGet().then((p) => {
      if (!live) return;
      setPlan(p);
      setFloor(p.floors[0]?.id ?? 0);
    }).catch((e) => live && toast.error(e));
    // Les produits sont relus dans la boutique : le nom écrit par l'IA ne suffit pas.
    Promise.all(input.products.map((p) => (p.product_id > 0 ? api.getProduct(p.product_id).catch(() => null) : null))).then((found) => {
      if (!live) return;
      const list: Row[] = [];
      const unknown: string[] = [];
      found.forEach((product, i) => {
        const l = input.products[i];
        if (!product || !product.active) unknown.push(l.name);
        else if (!list.some((r) => r.product.id === product.id)) list.push({ on: !l.doubt, product, level: String(l.level), section: String(l.section), doubt: l.doubt });
      });
      setRows(list);
      setLost(unknown);
    });
    return () => {
      live = false;
    };
  }, [input, toast]);

  const touch = (k: string) => setSeen((s) => (s.includes(k) ? s : [...s, k]));
  const orange = (k: string) => (input.doubts.includes(k) && !seen.includes(k) ? "ai-orange" : undefined);
  const ratio = input.width > 0 && input.height > 0 ? input.height / input.width : 0;
  const typeWidth = (v: string) => {
    setWidth(v);
    const w = meters(v);
    // La photo donne les proportions, pas les mètres : la hauteur suit la largeur tant qu'on ne l'a pas tapée.
    if (w && ratio && !seen.includes("height")) setHeight(num(Math.round(w * ratio * 20) / 20));
  };

  const shapes = useMemo(() => (plan?.types ?? []).filter((t) => t.builtin && t.storage), [plan]);
  const composed = model === COMPOSED;
  // Un meuble composé garde la famille et les codes du meuble de base le plus proche.
  const base = shapes.find((t) => t.code === (composed ? input.model : model)) ?? shapes.find((t) => t.code === "etagere_murale") ?? null;
  const size = { w: meters(width), h: meters(height) || base?.height || 1.8, d: meters(depth) || base?.depth || 0.5 };
  const L = whole(levels, MAX_CELLS);
  const S = whole(sections, MAX_CELLS);
  const shown: FixtureType | null = base && { ...base, model: composed ? encodeParts(parts) : base.code, width: size.w || input.width || base.width, height: size.h, depth: size.d, levels: L, sections: S, color };
  const chosen = rows.filter((r) => r.on);
  const doubted = [...Object.keys(CHOICES), "low", "high", "upper", "tilt"].some((k) => input.doubts.includes(k));
  const update = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const photo = photos[input.photo - 1] ?? photos[photos.length - 1];

  const submit = async () => {
    if (!base || !shown) return;
    if (!size.w) return toast.error(tl("Tapez la largeur du meuble en mètres, par exemple 1,20."));
    setBusy(true);
    try {
      const label = name.trim();
      if ((keep || composed) && !saved.current.type) {
        saved.current.type = await api.planSaveType(null, {
          name: label || tm(base.name), category: base.category, prefix: base.prefix, color, width: size.w, depth: size.d, levels: L, sections: S, model: shown.model, height: size.h,
        });
      }
      const wanted = whole(copies, MAX_COPIES);
      while (saved.current.fixtures.length < wanted) {
        const f = await api.planSaveFixture(null, {
          type_id: saved.current.type || base.id, floor_id: floor || undefined, name: saved.current.type ? undefined : label || undefined, w: size.w, h: size.d, height: size.h, levels: L, sections: S, color,
        });
        saved.current.fixtures.push(f.id);
      }
      // Les produits reconnus vont dans le premier meuble, celui de la photo.
      let put = 0;
      if (chosen.length) {
        const { slots } = await api.planFixtureContents(saved.current.fixtures[0]);
        for (const r of chosen) {
          const slot = slots.find((s) => s.level === whole(r.level, L) && s.section === whole(r.section, S));
          if (!slot) continue;
          await api.planPut({ product_id: r.product.id, location_id: slot.id });
          put++;
        }
      }
      toast.success(
        put
          ? tl("{0} meuble(s) posé(s), {1} produit(s) rangé(s). Glissez le meuble à sa vraie place.", [wanted, put])
          : tl("{0} meuble(s) posé(s) à une place libre. Glissez-le(s) à la vraie place.", [wanted]),
      );
      placedSlot.send({ floor_id: floor, ids: saved.current.fixtures });
      if (pathname !== "/locations") navigate("/locations");
      onClose();
      onDone(wanted);
      onPlan();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={tl("Meuble d'après la photo")}
      onClose={onClose}
      width={980}
      footer={
        <>
          <span className="muted small spacer">{tl("Rien n'est posé sans votre accord. Les champs en orange sont à confirmer.")}</span>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={busy || !base} onClick={submit}><Check size={16} /> {busy ? tl("Enregistrement…") : tl("Poser sur le plan")}</button>
        </>
      }
    >
      <div className="ai-shelf-views">
        {photo && <figure><img src={`data:${photo.mime};base64,${photo.data}`} alt="" /><figcaption>{tl("Votre photo")}</figcaption></figure>}
        <figure>{shown && <FixturePreview type={shown} />}<figcaption>{tl("Le meuble dans GestiMarket")}</figcaption></figure>
      </div>
      <fieldset disabled={busy} className="ai-shelf-form">
        <div className="form-grid">
          <Field label={tl("Largeur (m)")} hint={input.width > 0 ? tl("Mesurez-la : une photo ne donne pas les mètres. Estimation : {0} m.", [num(input.width)]) : tl("Mesurez-la : une photo ne donne pas les mètres.")}>
            <input inputMode="decimal" autoFocus className={meters(width) ? undefined : "ai-orange"} placeholder={num(input.width)} value={width} onChange={(e) => typeWidth(e.target.value)} />
          </Field>
          <Field label={tl("Nom")}><input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label={tl("Hauteur (m)")}><input inputMode="decimal" className={orange("height")} value={height} onChange={(e) => { touch("height"); setHeight(e.target.value); }} /></Field>
          <Field label={tl("Profondeur (m)")}><input inputMode="decimal" className={orange("depth")} value={depth} onChange={(e) => { touch("depth"); setDepth(e.target.value); }} /></Field>
          <Field label={tl("Étages")}><input inputMode="numeric" className={orange("levels")} value={levels} onChange={(e) => { touch("levels"); setLevels(e.target.value); }} /></Field>
          <Field label={tl("Cases par étage")}><input inputMode="numeric" className={orange("sections")} value={sections} onChange={(e) => { touch("sections"); setSections(e.target.value); }} /></Field>
          <Field label={tl("Genre de meuble")}>
            <select className={orange("model")} value={composed ? COMPOSED : base?.code ?? ""} onChange={(e) => { touch("model"); setModel(e.target.value); }}>
              <option value={COMPOSED}>{tl("Construit pièce par pièce")}</option>
              {shapes.map((t) => <option key={t.code} value={t.code}>{tm(t.name)}</option>)}
            </select>
          </Field>
          <Field label={tl("Couleur")}><input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></Field>
          <Field label={tl("Combien de meubles pareils ?")} hint={tl("Une seule photo suffit pour tous.")}><input inputMode="numeric" value={copies} onChange={(e) => setCopies(e.target.value)} /></Field>
          {plan && plan.floors.length > 1 && (
            <Field label={tl("Niveau")}><select value={floor} onChange={(e) => setFloor(Number(e.target.value))}>{plan.floors.map((f) => <option key={f.id} value={f.id}>{tm(f.name)}</option>)}</select></Field>
          )}
        </div>
        {composed && (
          <details className="ai-parts" open={doubted}>
            <summary>{tl("Le dessin n'est pas tout à fait pareil ? Corrigez ses pièces.")}</summary>
            <div className="ai-parts-view">
              {photo && <img src={`data:${photo.mime};base64,${photo.data}`} alt={tl("Votre photo")} />}
              {shown && <FixturePreview type={shown} />}
            </div>
            <PartsFields
              parts={parts}
              height={size.h}
              depth={size.d}
              sections={S}
              color={color}
              mark={orange}
              onChange={(patch) => { Object.keys(patch).forEach(touch); setParts((p) => cleanParts({ ...p, ...patch })); }}
            />
          </details>
        )}
        <label className="check"><input type="checkbox" checked={keep || composed} disabled={composed || !!saved.current.type} onChange={(e) => setKeep(e.target.checked)} /> {tl("Garder ce rayon type dans « Mes meubles », pour en poser d'autres sans nouvelle photo")}</label>

        {rows.length > 0 && <h4>{tl("Produits reconnus, à ranger dans ce meuble")}</h4>}
        {rows.map((r, i) => (
          <div key={r.product.id} className={`ai-line${r.doubt ? " doubt" : ""}`}>
            <label className="check ai-line-main">
              <span><input type="checkbox" checked={r.on} onChange={(e) => update(i, { on: e.target.checked })} /> <strong>{r.product.name}</strong></span>
              {r.doubt && <span className="small ai-doubt">{r.doubt}</span>}
              {r.product.location_label && <span className="small muted">{tl("Déjà rangé en {0} : ce meuble sera un deuxième emplacement.", [r.product.location_label])}</span>}
            </label>
            <label className="small ai-cm">{tl("Étage")} <input className="ai-qty" inputMode="numeric" value={r.level} onChange={(e) => update(i, { level: e.target.value })} /></label>
            <label className="small ai-cm">{tl("Case")} <input className="ai-qty" inputMode="numeric" value={r.section} onChange={(e) => update(i, { section: e.target.value })} /></label>
          </div>
        ))}
        {lost.length > 0 && <p className="small muted">{tl("Vus sur la photo, mais pas encore dans la boutique :")} {lost.join(", ")}</p>}
      </fieldset>
    </Modal>
  );
}
