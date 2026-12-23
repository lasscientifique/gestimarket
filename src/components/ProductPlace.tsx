import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Box, Eye, Footprints, LocateFixed, Map as MapIcon, Maximize2, Minimize2, Package, Pause, Play, RotateCcw, Star } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { money, qty } from "../lib/format";
import { tl, tm } from "../lib/i18n";
import { useFloorFill } from "../lib/useFloorFill";
import { useFullScreen } from "../lib/useFullScreen";
import type { Place, Product, StorePlanData } from "../types";
import { FixtureFront } from "./plan/FixtureFront";
import { StoreMap } from "./plan/StoreMap";
import type { TourState } from "./plan3d/engine";
import type { Point } from "./plan3d/geometry";
import type { TourControls } from "./plan3d/Store3D";
import { saveView, savedView, webglAvailable, type PlanView } from "./plan3d/support";
import { Badge, Loading, Modal, Thumb } from "./ui";

const Store3D = lazy(() => import("./plan3d/Store3D"));
/** Clic sur l'emplacement : la 3D d'abord, même après une visite (seul le choix du plan vu de dessus est retenu). */
const PLACE_VIEW = "gm-place-view";

/**
 * L'emplacement d'un produit : meuble, étage et case en grand, puis la boutique en 3D avec l'article sorti de son
 * étagère (ou la visite, ou le plan vu de dessus), et le meuble vu de face. `viewKey` : vue retenue sur ce poste.
 */
export function ProductPlace({ product, plan, viewKey = "gm-finder-view", height = 320 }: { product: Product; plan: StorePlanData | null; viewKey?: string; height?: number | string }) {
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [focus, setFocus] = useState(0);
  const [view, setViewState] = useState<PlanView>(() => savedView(viewKey, "3d"));
  // Visite guidée : état de la marche et commandes.
  const [tour, setTour] = useState<TourState | null>(null);
  const tourRef = useRef<TourControls | null>(null);
  const [fast, setFast] = useState(false);
  // « Je suis ici » : le chemin part de l'endroit touché sur le sol (sinon de l'entrée principale).
  const [picking, setPicking] = useState(false);
  const [here, setHere] = useState<{ floorId: number; p: Point } | null>(null);
  const screen = useRef<HTMLDivElement>(null);
  const [full, setFull] = useFullScreen(screen);
  const setView = (v: PlanView) => {
    setViewState(v);
    saveView(viewKey, v === "walk" && viewKey === PLACE_VIEW ? "3d" : v);
  };

  useEffect(() => {
    let stale = false;
    setFocus(0);
    api
      .productPlaces(product.id)
      .then((l) => !stale && setPlaces(l))
      .catch(() => !stale && setPlaces([]));
    return () => {
      stale = true;
    };
  }, [product.id]);

  const place = places?.[Math.min(focus, places.length - 1)] ?? null;
  const floor = place && plan ? plan.floors.find((f) => f.id === place.floor_id) ?? null : null;
  const floorId = floor?.id ?? null;
  // Meubles du niveau : même liste d'un affichage à l'autre (la 3D ne se reconstruit pas à chaque image).
  const fixtures = useMemo(() => (plan && floorId ? plan.fixtures.filter((f) => f.floor_id === floorId) : []), [plan, floorId]);
  const fill = useFloorFill(floorId, view !== "plan");

  if (!places) return <Loading />;
  if (!place) {
    return (
      <div className="finder-location none">
        <div className="fl-none"><Package size={18} />  {tl("Ce produit n'a pas encore d'emplacement sur le plan.")}</div>
      </div>
    );
  }
  const where = [tm(place.fixture_name), place.etage && tl("étage {0}", [place.etage]), place.rangee && tl("case {0}", [place.rangee])].filter(Boolean).join(" ");

  return (
    <>
      <div className="finder-location">
        <div className="fl-part wide"><span>{tm(place.floor_name)}</span><strong>{tm(place.fixture_name)}</strong></div>
        {place.etage && <div className="fl-part"><span>{tl("Étage")}</span><strong>{place.etage}</strong></div>}
        {place.rangee && <div className="fl-part"><span>{tl("Case")}</span><strong>{place.rangee}</strong></div>}
      </div>
      {places.length > 1 && (
        <div className="finder-places">
          {places.map((pl, i) => (
            <button key={pl.location_id} className={`chip ${i === focus ? "active" : ""}`} onClick={() => setFocus(i)}>
              {pl.primary && <Star size={12} />} {pl.fixture_code}{pl.etage ? tl(" · É{0}", [pl.etage]) : ""}{pl.rangee ? tl(" · C{0}", [pl.rangee]) : ""}
            </button>
          ))}
        </div>
      )}
      {floor && (
        <div className={`finder-3d${full ? " full" : ""}`} ref={screen}>
          <div className="finder-bar">
            {full && <div className="finder-bar-title"><strong>{product.name}</strong><span className="muted small">{where}</span></div>}
            {webglAvailable() && (
              <div className="segmented finder-views">
                <button className={view === "plan" ? "active" : ""} onClick={() => setView("plan")}><MapIcon size={14} />  {tl("Dessus")}</button>
                <button className={view === "3d" ? "active" : ""} onClick={() => setView("3d")}><Box size={14} />  {tl("3D et chemin")}</button>
                <button className={view === "walk" ? "active" : ""} onClick={() => setView("walk")}><Footprints size={14} />  {tl("Visite")}</button>
              </div>
            )}
            {view === "3d" && (
              <button type="button" className={`btn btn-sm${picking ? " btn-primary" : ""}`} onClick={() => setPicking(!picking)}>
                <LocateFixed size={14} />  {picking ? tl("Touchez le sol à l'endroit où vous êtes") : tl("Je suis ici")}
              </button>
            )}
            {view === "3d" && here?.floorId === floor.id && !picking && (
              <button type="button" className="link-btn small" onClick={() => setHere(null)}>{tl("Partir de l'entrée")}</button>
            )}
            <button type="button" className="btn btn-sm full-toggle" onClick={() => setFull(!full)} title={full ? tl("Revenir à la page (Échap)") : tl("Voir le plan sur tout l'écran")}>
              {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}  {full ? tl("Réduire") : tl("Plein écran")}
            </button>
          </div>
          {view === "walk" && plan!.floors.length > 1 && floor.id !== plan!.floors[0].id && (
            <div className="alert alert-info">{tl("Le produit est à « {0} » : montez, puis suivez la visite depuis l'entrée de cet étage.", [tm(floor.name)])}</div>
          )}
          <div className="finder-stage">
            {view === "plan" ? (
              <StoreMap
                floor={floor}
                fixtures={fixtures}
                selectedId={place.fixture_id}
                highlightIds={places.filter((pl) => pl.floor_id === floor.id).map((pl) => pl.fixture_id)}
                height={full ? "100%" : height}
              />
            ) : (
              <Suspense fallback={<div className="plan3d plan3d-loading" style={{ height: full ? "100%" : height }}>{tl("Chargement de la 3D…")}</div>}>
                <Store3D
                  floor={floor}
                  fixtures={fixtures}
                  fill={fill}
                  mode={view === "walk" ? "walk" : "orbit"}
                  highlight={{ fixtureId: place.fixture_id, level: place.level, section: place.section, productId: product.id }}
                  showPath
                  tour={view === "walk"}
                  onTourState={setTour}
                  tourRef={tourRef}
                  onUnavailable={() => setView("plan")}
                  onPreferPlan={() => setView("plan")}
                  tapping={picking && view === "3d"}
                  onTap={(p) => {
                    setHere({ floorId: floor.id, p });
                    setPicking(false);
                  }}
                  start={here?.floorId === floor.id ? here.p : null}
                  height={full ? "100%" : height}
                  compact
                />
              </Suspense>
            )}
          </div>
          {view === "walk" && (
            <div className="finder-tour">
              <div className="finder-tour-bar"><span style={{ width: `${Math.round((tour?.progress ?? 0) * 100)}%` }} /></div>
              <span className="finder-tour-text">
                {!tour
                  ? tl("Visite libre : flèches ou boutons pour marcher.")
                  : tour.done
                    ? `${tl("Vous y êtes :")} ${where}`
                    : tl("Encore {0} m", [tour.remaining.toFixed(0)])}
              </span>
              {tour && !tour.done && (
                <button type="button" className="icon-btn" onClick={() => tourRef.current?.pause(!tour.paused)} aria-label={tour.paused ? tl("Reprendre") : tl("Pause")} title={tour.paused ? tl("Reprendre") : tl("Pause")}>
                  {tour.paused ? <Play size={16} /> : <Pause size={16} />}
                </button>
              )}
              <button type="button" className="icon-btn" onClick={() => tourRef.current?.restart()} aria-label={tl("Recommencer depuis l'entrée")} title={tl("Recommencer depuis l'entrée")}><RotateCcw size={16} /></button>
              {tour && !tour.done && (
                <button type="button" className="btn btn-sm" onClick={() => { tourRef.current?.speed(fast ? 1 : 2); setFast(!fast); }} title={tl("Vitesse de la visite")}>{fast ? "×2" : "×1"}</button>
              )}
              {tour && (
                <button type="button" className="btn btn-sm" onClick={() => tourRef.current?.stop()} title={tl("Marcher librement à partir d'ici")}><Eye size={14} />  {tl("Regarder autour")}</button>
              )}
            </div>
          )}
        </div>
      )}
      <FixtureFront key={place.fixture_id} fixtureId={place.fixture_id} highlightLocationId={place.location_id} highlightProductId={product.id} compact />
    </>
  );
}

/** Clic sur la pastille d'emplacement d'un produit : son étagère en 3D, sans passer par « Localiser un produit ». */
export function ProductPlaceModal({ product, onClose }: { product: Product; onClose: () => void }) {
  const { toast } = useApp();
  const [plan, setPlan] = useState<StorePlanData | null>(null);
  useEffect(() => {
    api.planGet().then(setPlan).catch(toast.error);
  }, [toast]);
  // Échap ferme cette fenêtre seule (pas celle qui est dessous) ; en plein écran, il revient d'abord à la fenêtre.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".finder-3d.full")) return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <Modal
      width={1080}
      onClose={onClose}
      title={
        <span className="place-title">
          <Thumb imageId={product.image_id} name={product.name} color={product.category_color} size={40} rounded={10} />
          <span>{product.name}</span>
          <span className="finder-price">{money(product.sale_price)}</span>
          {product.track_stock && (
            <Badge tone={product.stock <= 0 ? "danger" : product.stock <= product.min_stock ? "warning" : "success"}>
              {product.stock <= 0 ? tl("Rupture") : tl("{0} {1} en stock", [qty(product.stock), product.unit])}
            </Badge>
          )}
        </span>
      }
    >
      <ProductPlace product={product} plan={plan} viewKey={PLACE_VIEW} height="min(52vh, 520px)" />
    </Modal>
  );
}
