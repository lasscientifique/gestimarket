import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, Eye, EyeOff, ImagePlus, Loader2, Search } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import type { Product, Shape3d } from "../types";
import { tl } from "../lib/i18n";
import { chooseAndUploadImage } from "../lib/media";
import { Badge, Empty, Loading, Modal, Thumb, useShowMore } from "./ui";
import { PhotoAdvice, ShapeSelect, heightOf, heightText } from "./Product3D";
import { articleSize, cutImage, loadPhoto, type CutShape, type PhotoState } from "./plan3d/article";
import type { ArticleInfo } from "./plan3d/shapes";
import { webglAvailable } from "./plan3d/support";

const ProductView = lazy(() => import("./plan3d/ProductView"));

type Filter = "all" | PhotoState;

const infoOf = (p: Product): ArticleInfo & { color: string | null } => ({
  name: p.name,
  category: p.category_name,
  parent_category: p.parent_category_name,
  sugu_code: p.sugu_code,
  shape: p.shape3d ?? null,
  height_cm: p.height_cm ?? null,
  color: p.category_color,
});

/** Photos examinées une fois par session (une photo ne change jamais de contenu : une nouvelle a un autre numéro). */
const seen = new Map<number, CutShape>();
const UNREADABLE: CutShape = { ok: false, w: 1, h: 1, fill: 1, skew: 0 };

/**
 * « Préparer les produits » : quelles photos donneront un bel article en 3D, lesquelles sont à reprendre, quels
 * produits n'en ont pas ; forme et hauteur se corrigent sur place.
 */
export default function PrepareProducts({ onClose }: { onClose: (changed: boolean) => void }) {
  const { toast } = useApp();
  const [products, setProducts] = useState<Product[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [placedOnly, setPlacedOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [, tick] = useState(0);
  const changed = useRef(false);

  useEffect(() => {
    api
      .listProducts({ limit: 5000 })
      .then((l) => {
        setProducts(l);
        setPlacedOnly(l.some((p) => p.fixture_id));
      })
      .catch((e) => {
        toast.error(e);
        setProducts([]);
      });
  }, [toast]);

  // Les photos des produits rangés passent en premier ; l'examen se fait par petits morceaux, l'écran reste fluide.
  useEffect(() => {
    if (!products) return;
    let alive = true;
    const queue = [...new Set([...products].sort((a, b) => Number(!!b.fixture_id) - Number(!!a.fixture_id)).map((p) => p.image_id))].filter((id): id is number => !!id && !seen.has(id));
    let next = 0;
    let shown = performance.now();
    const worker = async () => {
      while (alive && next < queue.length) {
        const id = queue[next++];
        const img = await loadPhoto(id, 160);
        if (!alive) return;
        const c = img && cutImage(img, 160, id);
        seen.set(id, c ? { ok: c.ok, w: c.w, h: c.h, fill: c.fill, skew: c.skew } : UNREADABLE);
        const now = performance.now();
        if (now - shown > 300 || next >= queue.length) {
          shown = now;
          tick((n) => n + 1);
        }
        await new Promise((r) => setTimeout(r, 0));
      }
    };
    void Promise.all([worker(), worker(), worker(), worker()]).then(() => alive && tick((n) => n + 1));
    return () => {
      alive = false;
    };
  }, [products]);

  const stateOf = (p: Product): PhotoState | "wait" => {
    if (!p.image_id) return "none";
    const c = seen.get(p.image_id);
    return c ? (c.ok ? "good" : "redo") : "wait";
  };
  const base = useMemo(() => (products ?? []).filter((p) => !placedOnly || p.fixture_id), [products, placedOnly]);
  const count = { all: base.length, good: 0, redo: 0, none: 0, wait: 0 };
  for (const p of base) count[stateOf(p)]++;
  const text = search.trim().toLowerCase();
  const list = base.filter((p) => (filter === "all" || stateOf(p) === filter) && (!text || p.name.toLowerCase().includes(text) || p.barcode === text));
  const shown = useShowMore(list, `${filter}|${placedOnly}|${text}`, 60);

  const save = useCallback(
    async (p: Product, input: { shape: Shape3d | null; height_cm: number | null; image_id?: number }) => {
      try {
        const saved = await api.productShapeSet(p.id, input);
        changed.current = true;
        setProducts((l) => l && l.map((x) => (x.id === p.id ? saved : x)));
      } catch (e) {
        toast.error(e);
      }
    },
    [toast],
  );

  const close = () => onClose(changed.current);
  // Appareil serveur d'une version plus ancienne : il n'enregistre ni la forme ni la hauteur.
  const old = !!products?.length && products[0].shape3d === undefined;
  const tabs: [Filter, string][] = [
    ["all", tl("Tous ({0})", [count.all])],
    ["good", tl("Bonnes photos ({0})", [count.good])],
    ["redo", tl("À reprendre ({0})", [count.redo])],
    ["none", tl("Sans photo ({0})", [count.none])],
  ];

  return (
    <Modal title={tl("Préparer les produits pour la 3D")} onClose={close} width={900} footer={<button className="btn btn-primary" onClick={close}>{tl("Terminé")}</button>}>
      <p className="muted">{tl("Une bonne photo suffit : l'article seul, de face, bien éclairé, sur un fond uni. GestiMarket en fait un article en 3D, à sa taille, dans le bon rayon.")}</p>
      {old && <p className="text-danger small">{tl("Mettez d'abord à jour GestiMarket sur l'appareil serveur : il ne connaît pas encore les articles en 3D.")}</p>}
      <div className="prep3d-bar">
        <div className="search-box">
          <Search size={16} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tl("Nom ou code-barres…")} />
        </div>
        <div className="segmented">
          {tabs.map(([k, label]) => <button key={k} className={filter === k ? "active" : ""} onClick={() => setFilter(k)}>{label}</button>)}
        </div>
        <label className="check">
          <input type="checkbox" checked={placedOnly} onChange={(e) => setPlacedOnly(e.target.checked)} />  {tl("Seulement les produits rangés sur le plan")}
        </label>
        {count.wait > 0 && <span className="muted small"><Loader2 className="spin" size={13} />  {tl("Examen des photos : encore {0}", [count.wait])}</span>}
      </div>
      {!products ? (
        <Loading />
      ) : list.length === 0 ? (
        <Empty title={tl("Aucun produit ici")} />
      ) : (
        <div className="prep3d-list">
          {shown.visible.map((p) => (
            <Row key={p.id} p={p} state={stateOf(p)} disabled={old} open={open === p.id} onOpen={() => setOpen((o) => (o === p.id ? null : p.id))} onSave={save} />
          ))}
          {shown.more}
        </div>
      )}
    </Modal>
  );
}

function Row({
  p,
  state,
  disabled,
  open,
  onOpen,
  onSave,
}: {
  p: Product;
  state: PhotoState | "wait";
  disabled: boolean;
  open: boolean;
  onOpen: () => void;
  onSave: (p: Product, input: { shape: Shape3d | null; height_cm: number | null; image_id?: number }) => Promise<void>;
}) {
  const { toast } = useApp();
  const [height, setHeight] = useState(heightText(p.height_cm));
  const [busy, setBusy] = useState(false);
  useEffect(() => setHeight(heightText(p.height_cm)), [p.height_cm]);
  const info = infoOf(p);
  const shape = p.shape3d ?? null;
  const cm = heightOf(height);
  // Forme et hauteur que GestiMarket choisit tout seul, avec la photo si elle est bonne.
  const auto = articleSize({ ...info, height_cm: null }, (p.image_id && seen.get(p.image_id)) || null);
  const saveHeight = () => {
    if (Number.isNaN(cm)) {
      toast.error(tl("La hauteur doit être comprise entre 1 et 300 cm."));
      setHeight(heightText(p.height_cm));
    } else if (cm !== (p.height_cm ?? null)) void onSave(p, { shape, height_cm: cm });
  };
  const photo = async () => {
    setBusy(true);
    try {
      const id = await chooseAndUploadImage({ maxSize: 1000 });
      if (id) await onSave(p, { shape, height_cm: p.height_cm ?? null, image_id: id });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`prep3d-row${open ? " open" : ""}`}>
      <Thumb imageId={p.image_id} name={p.name} color={p.category_color} size={48} />
      <div className="prep3d-name">
        <strong>{p.name}</strong>
        <span className="muted small">{[p.category_name, p.location_label].filter(Boolean).join(" · ")}</span>
      </div>
      <div className="prep3d-state">
        {state === "good" && <Badge tone="success">{tl("Bonne photo")}</Badge>}
        {state === "redo" && <Badge tone="warning">{tl("À reprendre")}</Badge>}
        {state === "none" && <Badge>{tl("Sans photo")}</Badge>}
        {state === "wait" && <Loader2 className="spin" size={14} />}
      </div>
      {webglAvailable() && (
        <button type="button" className="icon-btn" title={open ? tl("Fermer l'aperçu") : tl("Voir l'article en 3D")} onClick={onOpen}>
          {open ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      )}
      <fieldset className="prep3d-fields" disabled={disabled}>
        <ShapeSelect value={shape} auto={state === "wait" ? null : auto.shape} onChange={(s) => onSave(p, { shape: s, height_cm: p.height_cm ?? null })} />
        <label className="prep3d-height" title={tl("Hauteur de l'article, en centimètres (vide : habituelle)")}>
          <input
            inputMode="decimal"
            value={height}
            placeholder={String(Math.max(1, Math.round(auto.h * 100)))}
            aria-label={tl("Hauteur (cm)")}
            onChange={(e) => setHeight(e.target.value)}
            onBlur={saveHeight}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
          <span>cm</span>
        </label>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={photo}>
          {busy ? <Loader2 className="spin" size={14} /> : p.image_id ? <Camera size={14} /> : <ImagePlus size={14} />}  {p.image_id ? tl("Changer la photo") : tl("Ajouter une photo")}
        </button>
      </fieldset>
      {open && (
        <div className="prep3d-view">
          <Suspense fallback={<div className="product-view" style={{ height: 220 }} />}>
            <ProductView info={{ ...info, height_cm: Number.isNaN(cm) ? null : cm }} imageId={p.image_id} height={220} />
          </Suspense>
          {state !== "wait" && <PhotoAdvice photo={state} info={info} />}
        </div>
      )}
    </div>
  );
}
