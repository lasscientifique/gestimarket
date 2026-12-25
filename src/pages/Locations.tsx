import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Armchair,
  Box,
  Boxes,
  Camera,
  Copy,
  CopyPlus,
  Download,
  FileImage,
  Footprints,
  History,
  Map as MapIcon,
  Repeat,
  Search,
  SquareDashedMousePointer,
  WandSparkles,
  X,
  Eye,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Printer,
  Redo2,
  RotateCw,
  Settings2,
  Tag,
  Trash2,
  Undo2,
} from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { HelpTip } from "../components/Help";
import { Field, Modal, PageHeader, StatCard } from "../components/ui";
import { activitiesOf, BusinessTypeGrid, useBusinessProfiles } from "../components/BusinessType";
import { PlanProposal, defaultProposal, proposalInput, type ProposalValue } from "../components/plan/PlanProposal";
import { BackdropModal } from "../components/plan/BackdropModal";
import { PlanVersions } from "../components/plan/PlanVersions";
import { DRAG_TYPE, StoreMap, geometryOf, problemMessage, type Geometry } from "../components/plan/StoreMap";
import {
  DisplayBar,
  DisplayLegend,
  FixtureLabels,
  GroupPanel,
  SalesPanel,
  StockPanel,
  lastDays,
  salesOverlay,
  stockOverlay,
  tintsOf,
  type PlanDisplay,
  type SalesMetric,
  type SalesPeriod,
} from "../components/plan/PlanInsights";
import { FixtureFront } from "../components/plan/FixtureFront";
import { FixturePreview, PartsFields } from "../components/plan/PartsFields";
import { COMPOSED, cleanParts, decodeParts, encodeParts, isComposed, type Parts } from "../components/plan3d/compose";
import { printHtml } from "../lib/receipt";
import type { Fixture, FixtureCategory, FixtureType, Floor, FloorStatus, FloorStyle, SalesMap, StorePlanData } from "../types";
import { collision, footprint, isTable, placementProblem, seatChoices, seatedSize, seatsOf, seatStyleOf, type Point, type SeatStyle } from "../components/plan3d/geometry";
import { saveView, savedView, webglAvailable, type PlanView } from "../components/plan3d/support";
import { tl, tm } from "../lib/i18n";
import { useFloorFill } from "../lib/useFloorFill";
import { useFullScreen } from "../lib/useFullScreen";
import { openSlot, placedSlot, planSlot } from "../lib/assistant";

const GROUPS: { key: FixtureCategory; label: string }[] = [
  { key: "rayon", label: tl("Rayons") },
  { key: "froid", label: tl("Froid") },
  { key: "presentation", label: tl("Présentation") },
  { key: "rangement", label: tl("Rangement et réserve") },
  { key: "salle", label: tl("Salle (tables, chaises)") },
  { key: "cuisine", label: tl("Cuisine et laboratoire") },
  { key: "zone", label: tl("Pièces") },
  { key: "batiment", label: tl("Bâtiment") },
];
const CATEGORY_LABELS: Record<FixtureCategory, string> = {
  rayon: tl("Rayon"),
  froid: tl("Froid"),
  presentation: tl("Présentation"),
  rangement: tl("Rangement"),
  salle: tl("Salle (tables, chaises)"),
  cuisine: tl("Cuisine et laboratoire"),
  zone: tl("Pièce / zone"),
  batiment: tl("Bâtiment (mur, porte…)"),
};
// La 3D (three.js) n'est chargée qu'à l'ouverture du plan.
const Store3D = lazy(() => import("../components/plan3d/Store3D"));
const PrepareProducts = lazy(() => import("../components/PrepareProducts"));
const VIEW_KEY = "gm-plan-view";
const FLOOR_STYLES: { key: FloorStyle; label: string }[] = [
  { key: "tiles", label: tl("Carrelage") },
  { key: "concrete", label: tl("Béton") },
  { key: "wood", label: tl("Parquet") },
  { key: "vinyl", label: tl("Lino") },
];

const meters = (n: number) => `${String(Math.round(n * 100) / 100).replace(".", ",")} m`;
const round2 = (n: number) => Math.round(n * 100) / 100;

interface UndoStep {
  before: Geometry[];
  after: Geometry[];
}

/**
 * Plan de la boutique, comme un plan d'architecte : le gestionnaire pose ses meubles (gondoles,
 * frigos, congélateurs, vitrines, présentoirs, réserve…) sur le plan à l'échelle, puis range les
 * produits dans leurs étages et leurs cases. Il suffit ensuite de regarder le plan pour trouver un produit.
 */
export default function LocationsPage() {
  const { toast, confirm, askPin, settings, isAdmin } = useApp();
  const [plan, setPlan] = useState<StorePlanData | null>(null);
  const [floorId, setFloorId] = useState<number | null>(null);
  const [edit, setEditState] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // Plusieurs meubles sélectionnés (Maj + clic, cadre, appui long) : déplacés, alignés, supprimés ensemble.
  const [multi, setMulti] = useState<number[]>([]);
  // Affichage : plan, état du stock ou ventes (consultation seulement).
  const [display, setDisplay] = useState<PlanDisplay>("plan");
  const [status, setStatus] = useState<FloorStatus | null>(null);
  const [sales, setSales] = useState<SalesMap | null>(null);
  const [period, setPeriod] = useState<SalesPeriod>(() => lastDays(30));
  const [metric, setMetric] = useState<SalesMetric>("revenue");
  const [labelsFor, setLabelsFor] = useState<Fixture | null>(null);
  const setEdit = (on: boolean) => {
    setEditState(on);
    setMulti([]);
    if (on) setDisplay("plan");
  };
  const select = (id: number | null) => {
    setSelectedId(id);
    setMulti([]);
  };
  const [front, setFront] = useState<number | null>(null);
  const [undo, setUndo] = useState<UndoStep[]>([]);
  const [redo, setRedo] = useState<UndoStep[]>([]);
  const [drafted, setDrafted] = useState<{ value: ProposalValue; kept: () => void } | null>(null);
  const [modal, setModal] = useState<null | "floor-new" | Floor | "type-new" | FixtureType | "generate" | "wizard" | "export" | "backdrop" | "versions" | "products3d">(null);
  // Capture de la vue 3D ouverte (export en photo ou PDF).
  const snapshotRef = useRef<(() => string | null) | null>(null);
  const [view, setViewState] = useState<PlanView>(() => savedView(VIEW_KEY, "3d"));
  const setView = (v: PlanView) => {
    setViewState(v);
    saveView(VIEW_KEY, v);
  };
  const centerRef = useRef<() => Point>(() => ({ x: 2, y: 2 }));
  // Meuble choisi au doigt dans la palette : posé là où l'on touche le plan.
  const [placing, setPlacing] = useState<FixtureType | null>(null);
  // Mode « Sélection » (au doigt) : cadre et appuis ajoutent des meubles à la sélection.
  const [selectMode, setSelectMode] = useState(false);
  // Plein écran : plan, niveaux et outils couvrent tout l'écran ; Échap annule d'abord une pose ou une sélection.
  const screenRef = useRef<HTMLDivElement>(null);
  const [full, setFull] = useFullScreen(screenRef, !!placing || multi.length > 0);
  // Téléphone : la palette s'ouvre en tiroir.
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Meubles copiés (Ctrl+C), collés sur le niveau affiché (Ctrl+V).
  const clipboard = useRef<Fixture[]>([]);
  // Fin de la modification : plus de pose en attente, ni de mode sélection, ni de tiroir ouvert.
  useEffect(() => {
    if (edit) return;
    setPlacing(null);
    setSelectMode(false);
    setPaletteOpen(false);
  }, [edit]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const profiles = useBusinessProfiles();

  const load = useCallback(async () => {
    try {
      const p = await api.planGet();
      setPlan(p);
      setFloorId((id) => (id && p.floors.some((f) => f.id === id) ? id : p.floors[0]?.id ?? null));
    } catch (e) {
      toast.error(e);
    }
  }, [toast]);
  useEffect(() => {
    load();
  }, [load]);

  // Plan préparé par l'assistant boutique : ouvert dans « Créer ma boutique », où l'on vérifie avant de garder.
  useEffect(
    () =>
      planSlot.listen((d) => {
        setDrafted(d);
        setModal("wizard");
      }),
    [],
  );

  // Meubles posés d'après une photo : le plan se relit et les montre, prêts à être glissés à leur vraie place.
  useEffect(
    () =>
      placedSlot.listen(async ({ floor_id, ids }) => {
        await load();
        if (floor_id) setFloorId(floor_id);
        setEditState(true);
        setDisplay("plan");
        // Vu de dessus, les nouveaux meubles se voient et se glissent tout de suite ; la vue préférée ne change pas.
        setViewState("plan");
        setSelectedId(ids.length === 1 ? ids[0] : null);
        setMulti(ids.length > 1 ? ids : []);
        // Sur téléphone, le plan est plus bas dans la page.
        setTimeout(() => document.querySelector(".plan-canvas-card")?.scrollIntoView({ block: "center" }), 200);
      }),
    [load],
  );
  // « D'après une photo » : seulement si l'assistant est ouvert à cette personne (un vieil appareil serveur ne le connaît pas).
  const [photoShelf, setPhotoShelf] = useState(false);
  useEffect(() => {
    api.aiStatus(false).then((s) => setPhotoShelf(s.allowed && (s.enabled || isAdmin))).catch(() => undefined);
  }, [isAdmin]);

  const floor = plan?.floors.find((f) => f.id === floorId) ?? null;
  // Contenu des cases (produits dessinés dans les meubles en 3D).
  const fill = useFloorFill(floorId, view !== "plan", plan);
  const fixtures = useMemo(() => plan?.fixtures.filter((f) => f.floor_id === floorId) ?? [], [plan, floorId]);
  useEffect(() => {
    if (display !== "stock" || !floorId) return;
    api.planFloorStatus(floorId).then(setStatus).catch((e) => toast.error(e));
  }, [display, floorId, plan, toast]);
  useEffect(() => {
    if (display !== "sales") return;
    setSales(null);
    api.planSalesMap(period.from, period.to).then(setSales).catch((e) => toast.error(e));
  }, [display, period.from, period.to, toast]);
  const sold = useMemo(() => salesOverlay(fixtures, sales, metric), [fixtures, sales, metric]);
  const overlay = useMemo(
    () => (display === "stock" ? stockOverlay(fixtures, status) : display === "sales" ? sold.overlay : null),
    [display, fixtures, status, sold],
  );
  const tints = useMemo(() => tintsOf(overlay), [overlay]);
  const group = fixtures.filter((f) => multi.includes(f.id));
  const selected = fixtures.find((f) => f.id === selectedId) ?? null;
  const storage = plan?.fixtures.filter((f) => f.storage) ?? [];
  const emptyFloor = fixtures.every((f) => f.category === "zone");
  const placed = storage.reduce((s, f) => s + f.product_count, 0);
  const slots = storage.reduce((s, f) => s + f.levels * f.sections, 0);
  // Couverts du niveau : places des tables, banquettes et comptoirs de bar.
  const covers = fixtures.reduce((s, f) => s + (f.category === "salle" || isTable(f) || f.model === "comptoir_bar" ? seatsOf(f) : 0), 0);
  const tables = fixtures.filter(isTable).length;

  // Meubles proposés pour le type de commerce (en tête de la palette).
  const suggested = useMemo(() => {
    const codes = profiles?.profiles.find((p) => p.id === settings.business_type)?.fixtures ?? [];
    return codes.map((c) => plan?.types.find((t) => t.code === c)).filter(Boolean) as FixtureType[];
  }, [profiles, settings.business_type, plan]);

  const applyGeometry = async (items: Geometry[]) => {
    setPlan((p) => p && { ...p, fixtures: p.fixtures.map((f) => ({ ...f, ...(items.find((g) => g.id === f.id) ?? {}) })) });
    try {
      await api.planMoveFixtures(items);
    } catch (e) {
      toast.error(e);
      load();
    }
  };
  const onGeometry = (after: Geometry[], before: Geometry[]) => {
    applyGeometry(after);
    setUndo((u) => [...u.slice(-49), { before, after }]);
    setRedo([]);
  };
  /** Déplacement au clavier, rotation, alignement : contrôlé avant d'être envoyé (place occupée, hors du niveau). */
  const applyChecked = (after: Geometry[], before: Geometry[]) => {
    if (!floor) return;
    const problem = placementProblem(fixtures, Object.fromEntries(after.map((g) => [g.id, g])), floor);
    if (problem) return void toast.error(problemMessage(problem));
    onGeometry(after, before);
  };
  const doUndo = () => {
    const step = undo[undo.length - 1];
    if (!step) return;
    setUndo((u) => u.slice(0, -1));
    setRedo((r) => [...r, step]);
    applyGeometry(step.before);
  };
  const doRedo = () => {
    const step = redo[redo.length - 1];
    if (!step) return;
    setRedo((r) => r.slice(0, -1));
    setUndo((u) => [...u, step]);
    applyGeometry(step.after);
  };

  /**
   * Prendre un meuble dans la palette et le poser : au point de dépôt (ou touché), sinon au centre de la vue ;
   * le serveur le décale à la place libre la plus proche (le niveau ne s'agrandit pas : un message le propose).
   */
  const addFixture = async (t: FixtureType, at?: Point) => {
    if (!floor) return;
    setPlacing(null);
    setPaletteOpen(false);
    try {
      const c = at ?? centerRef.current();
      const pos = { x: round2(Math.max(0, c.x - t.width / 2)), y: round2(Math.max(0, c.y - t.depth / 2)) };
      const f = await api.planSaveFixture(null, { type_id: t.id, floor_id: floor.id, ...pos });
      setPlan((p) => p && { ...p, fixtures: [...p.fixtures, f], types: p.types.map((x) => (x.id === t.id ? { ...x, used: x.used + 1 } : x)) });
      select(f.id);
      if (f.storage) toast.success(tl("{0} posé sur le plan. Double-cliquez dessus pour y ranger des produits.", [tm(f.name)]));
    } catch (e) {
      toast.error(e);
    }
  };

  /** Meuble choisi au doigt : le prochain appui sur le plan le pose (« Poser au centre » reste possible). */
  const armFixture = (t: FixtureType) => {
    setPlacing(t);
    setPaletteOpen(false);
  };

  /** Colle les meubles copiés sur le niveau affiché, à la place libre la plus proche de leur position. */
  const paste = async () => {
    if (!floor || !clipboard.current.length) return;
    const copies: Fixture[] = [];
    try {
      for (const f of clipboard.current) {
        const same = f.floor_id === floor.id;
        copies.push(
          await api.planSaveFixture(null, {
            type_id: f.type_id,
            floor_id: floor.id,
            x: round2(f.x + (same ? 0.5 : 0)),
            y: round2(f.y + (same ? 0.5 : 0)),
            w: f.w,
            h: f.h,
            rotation: f.rotation,
            levels: f.levels,
            sections: f.sections,
            color: f.custom_color,
            height: f.custom_height ?? 0,
            seats: f.custom_seats ?? 0,
            seat_style: f.seat_style,
          }),
        );
      }
      toast.success(tl("{0} meuble(s) collé(s) sur « {1} ».", [copies.length, tm(floor.name)]));
    } catch (e) {
      toast.error(e);
    }
    setPlan((pl) => pl && { ...pl, fixtures: [...pl.fixtures, ...copies] });
    if (copies.length === 1) select(copies[0].id);
    else if (copies.length) setMulti(copies.map((c) => c.id));
  };

  /** Copie de tout le niveau (meubles compris, codes suivants), pour un étage semblable. */
  const duplicateFloor = async () => {
    if (!floor) return;
    try {
      const id = await api.planDuplicateFloor(floor.id);
      toast.success(tl("Niveau dupliqué : renommez-le avec le bouton ⚙."));
      setFloorId(id);
      select(null);
      load();
    } catch (e) {
      toast.error(e);
    }
  };

  const duplicate = async (f: Fixture) => {
    try {
      const copy = await api.planSaveFixture(null, {
        type_id: f.type_id,
        floor_id: f.floor_id,
        name: undefined,
        x: round2(f.x + 0.5),
        y: round2(f.y + 0.5),
        w: f.w,
        h: f.h,
        rotation: f.rotation,
        levels: f.levels,
        sections: f.sections,
        color: f.custom_color,
        height: f.custom_height ?? 0,
        seats: f.custom_seats ?? 0,
        seat_style: f.seat_style,
      });
      setPlan((p) => p && { ...p, fixtures: [...p.fixtures, copy] });
      select(copy.id);
    } catch (e) {
      toast.error(e);
    }
  };

  /** Trois copies côte à côte, séparées d'une allée de 1,30 m, du côté où il y a de la place. */
  const repeat = async (f: Fixture) => {
    if (!floor) return;
    const a = (f.rotation * Math.PI) / 180;
    const across = f.w >= f.h;
    const step = (across ? f.h : f.w) + 1.3;
    const dir = across ? { x: -Math.sin(a), y: Math.cos(a) } : { x: Math.cos(a), y: Math.sin(a) };
    const tryDir = (sign: number) =>
      [1, 2, 3].map((k) => ({ x: round2(f.x + sign * dir.x * step * k), y: round2(f.y + sign * dir.y * step * k) }));
    const fits = (pts: { x: number; y: number }[]) =>
      pts.every((p) => {
        const r = footprint({ ...f, ...p });
        return r.x >= -0.01 && r.y >= -0.01 && r.x + r.w <= floor.width + 0.01 && r.y + r.h <= floor.depth + 0.01 && !collision(f, r, fixtures);
      });
    const plus = tryDir(1);
    const minus = tryDir(-1);
    const pts = fits(plus) ? plus : fits(minus) ? minus : plus;
    try {
      const copies: Fixture[] = [];
      for (const p of pts) {
        copies.push(
          await api.planSaveFixture(null, {
            type_id: f.type_id,
            floor_id: f.floor_id,
            x: p.x,
            y: p.y,
            w: f.w,
            h: f.h,
            rotation: f.rotation,
            levels: f.levels,
            sections: f.sections,
            color: f.custom_color,
            height: f.custom_height ?? 0,
            seats: f.custom_seats ?? 0,
            seat_style: f.seat_style,
          }),
        );
      }
      setPlan((pl) => pl && { ...pl, fixtures: [...pl.fixtures, ...copies] });
      toast.success(tl("Rangée créée : {0} meubles de plus.", [copies.length]));
    } catch (e) {
      toast.error(e);
      load();
    }
  };

  const remove = async (f: Fixture) => {
    const msg = f.product_count
      ? tl("Supprimer {0} ? Les {1} produit(s) rangés dedans gardent leurs autres emplacements, sinon deviennent « non rangés ».", [f.name, f.product_count])
      : tl("Supprimer {0} du plan ?", [f.name]);
    if (!(await confirm({ title: tl("Supprimer du plan"), message: msg, danger: true, confirmLabel: tl("Supprimer") }))) return;
    try {
      let pin: string | null = null;
      if (f.product_count) {
        pin = await askPin({ title: tl("Supprimer un meuble garni"), level: "manager" });
        if (!pin) return;
      }
      await api.planDeleteFixture(f.id, pin);
      select(null);
      load();
    } catch (e) {
      toast.error(e);
    }
  };

  const rotate = (f: Fixture) => applyChecked([{ ...geometryOf(f), rotation: (f.rotation + 90) % 360 }], [geometryOf(f)]);
  const rotateGroup = () => applyChecked(group.map((f) => ({ ...geometryOf(f), rotation: (f.rotation + 90) % 360 })), group.map(geometryOf));

  /** Supprime les meubles sélectionnés (PIN d'un responsable demandé une fois s'ils contiennent des produits). */
  const removeGroup = async () => {
    const garnished = group.filter((f) => f.product_count > 0);
    if (!(await confirm({ title: tl("Supprimer du plan"), message: tl("Supprimer les {0} meubles sélectionnés ?", [group.length]), danger: true, confirmLabel: tl("Supprimer") }))) return;
    let pin: string | null = null;
    if (garnished.length) {
      pin = await askPin({ title: tl("Supprimer des meubles garnis"), level: "manager" });
      if (!pin) return;
    }
    try {
      for (const f of group) await api.planDeleteFixture(f.id, f.product_count ? pin : null);
      toast.success(tl("{0} meuble(s) supprimé(s).", [group.length]));
    } catch (e) {
      toast.error(e);
    }
    select(null);
    load();
  };

  // Raccourcis du mode modification : Suppr, R, flèches, Ctrl+Z / Ctrl+Y, Ctrl+D, Ctrl+C / Ctrl+V, Échap.
  useEffect(() => {
    if (!edit) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || front || modal) return;
      if (e.key === "Escape" && placing) return void setPlacing(null);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && (group.length || selected)) {
        clipboard.current = group.length > 1 ? group : selected ? [selected] : [];
        toast.info(tl("{0} meuble(s) copié(s) : Ctrl+V pour les coller, sur ce niveau ou un autre.", [clipboard.current.length]));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && clipboard.current.length) {
        e.preventDefault();
        return void paste();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        return e.shiftKey ? doRedo() : doUndo();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        return doRedo();
      }
      if (e.key === "Escape" && multi.length) return void setMulti([]);
      if (group.length > 1) {
        if (e.key === "Delete") return void removeGroup();
        if (e.key.toLowerCase() === "r" && !e.ctrlKey) return rotateGroup();
        const step = e.shiftKey ? 1 : 0.1;
        const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
        if (d) {
          e.preventDefault();
          applyChecked(group.map((f) => ({ ...geometryOf(f), x: round2(f.x + d[0]), y: round2(f.y + d[1]) })), group.map(geometryOf));
        }
        return;
      }
      if (!selected) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        return void duplicate(selected);
      }
      if (e.key === "Delete") return void remove(selected);
      if (e.key.toLowerCase() === "r" && !e.ctrlKey) return rotate(selected);
      const step = e.shiftKey ? 1 : 0.1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (d) {
        e.preventDefault();
        applyChecked([{ ...geometryOf(selected), x: round2(selected.x + d[0]), y: round2(selected.y + d[1]) }], [geometryOf(selected)]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** Plan imprimable : dessin du niveau et légende des meubles. */
  const printPlan = () => {
    if (view !== "plan") {
      setView("plan");
      window.setTimeout(() => printRef.current(), 400);
      return;
    }
    if (!floor || !svgRef.current) return;
    const svg = svgRef.current.outerHTML;
    const byCode = (a: Fixture, b: Fixture) => a.code.localeCompare(b.code, undefined, { numeric: true });
    const rows = fixtures
      .filter((f) => f.storage)
      .sort(byCode)
      .map((f) => `<tr><td><strong>${f.code}</strong></td><td>${tm(f.name)}</td><td>${tm(f.type_name)}</td><td>${f.levels} × ${f.sections}</td><td>${f.product_count}</td></tr>`)
      .join("");
    const tableRows = fixtures
      .filter(isTable)
      .sort(byCode)
      .map((f) => `<tr><td><strong>${f.code}</strong></td><td>${tm(f.type_name)}</td><td>${seatsOf(f)}</td></tr>`)
      .join("");
    printHtml(`
      <div class="report-print plan-print">
        <h1>${settings.shop_name ?? ""} — ${tl("Plan : {0}", [tm(floor.name)])}</h1>
        <div class="plan-print-svg">${svg}</div>
        ${rows ? `<table><thead><tr><th>${tl("Code")}</th><th>${tl("Meuble")}</th><th>${tl("Type")}</th><th>${tl("Étages × cases")}</th><th>${tl("Produits")}</th></tr></thead><tbody>${rows}</tbody></table>` : ""}
        ${tableRows ? `<h2>${tl("Tables : {0} couverts", [covers])}</h2><table><thead><tr><th>${tl("Table")}</th><th>${tl("Type")}</th><th>${tl("Places")}</th></tr></thead><tbody>${tableRows}</tbody></table>` : ""}
      </div>`);
  };

  const printRef = useRef(printPlan);
  printRef.current = printPlan;

  if (!plan || !floor) {
    return (
      <div className="page">
        <PageHeader title={tl("Plan de la boutique")} />
        <p className="muted">{tl("Chargement…")}</p>
      </div>
    );
  }

  return (
    <div className="page plan-page">
      <PageHeader
        help="locations"
        title={tl("Plan de la boutique")}
        subtitle={tl("Dessinez votre boutique à l'échelle, posez vos meubles, puis rangez-y les produits : il suffit de regarder le plan pour trouver un produit.")}
        actions={
          <>
            <button className="btn" onClick={() => setModal("wizard")}><WandSparkles size={16} />  {tl("Créer ma boutique")}</button>
            {webglAvailable() && (
              <button className="btn" onClick={() => setModal("products3d")} title={tl("Photos, formes et tailles des articles dans les rayons en 3D")}><Box size={16} />  {tl("Préparer les produits")}</button>
            )}
            <button className="btn" onClick={printPlan}><Printer size={16} />  {tl("Imprimer le plan")}</button>
            <button className="btn" onClick={() => setModal("export")}><Download size={16} />  {tl("Exporter")}</button>
            {edit ? (
              <button className="btn btn-primary" onClick={() => setEdit(false)}>{tl("Terminer la modification")}</button>
            ) : (
              <button className="btn btn-primary" onClick={() => setEdit(true)}><Pencil size={16} />  {tl("Modifier le plan")}</button>
            )}
          </>
        }
      />

      <div className="stats">
        <StatCard label={tl("Meubles de rangement")} value={storage.length} icon={<LayoutGrid size={18} />} tone="accent" />
        <StatCard label={tl("Cases")} value={slots} icon={<Boxes size={18} />} />
        <StatCard label={tl("Produits rangés")} value={placed} tone="success" />
        <StatCard label={tl("Produits non rangés")} value={plan.unplaced} tone={plan.unplaced ? "warning" : "default"} />
        {tables > 0 && <StatCard label={tl("Couverts du niveau")} value={covers} icon={<Armchair size={18} />} hint={tl("{0} table(s)", [tables])} />}
      </div>

      <div className={`plan-screen${full ? " full" : ""}`} ref={screenRef}>
      <div className="plan-floors">
        {webglAvailable() && (
          <div className="segmented plan-views" role="tablist">
            <button className={view === "plan" ? "active" : ""} onClick={() => setView("plan")} title={tl("Plan vu de dessus, précis et imprimable")}><MapIcon size={15} />  {tl("Dessus")}</button>
            <button className={view === "3d" ? "active" : ""} onClick={() => setView("3d")} title={tl("Boutique en 3D : tourner autour, zoomer, déplacer les meubles")}><Box size={15} />  {tl("3D")}</button>
            <button className={view === "walk" ? "active" : ""} onClick={() => setView("walk")} title={tl("Se promener dans les allées, à hauteur d'homme")}><Footprints size={15} />  {tl("Visite")}</button>
          </div>
        )}
        {!edit && (
          <DisplayBar
            display={display}
            onDisplay={(d) => {
              setDisplay(d);
              setMulti([]);
            }}
            canSales={isAdmin}
            period={period}
            onPeriod={setPeriod}
            metric={metric}
            onMetric={setMetric}
          />
        )}
        {plan.floors.map((f) => (
          <button key={f.id} className={`chip ${f.id === floorId ? "active" : ""}`} onClick={() => { setFloorId(f.id); select(null); }}>
            {tm(f.name)}
          </button>
        ))}
        {edit && (
          <>
            <button className="chip" onClick={() => setModal("floor-new")}><Plus size={14} />  {tl("Niveau")}</button>
            <button className="icon-btn" title={tl("Nom et dimensions de ce niveau")} onClick={() => setModal(floor)}><Settings2 size={16} /></button>
            <button className="chip" title={tl("Photo ou PDF du plan du bâtiment, en fond du plan")} onClick={() => setModal("backdrop")}>
              <FileImage size={14} />  {floor.backdrop_id ? tl("Dessin du bâtiment ✓") : tl("Dessin du bâtiment")}
            </button>
            <button className="chip" title={tl("Enregistrer le plan ou revenir à une version d'avant")} onClick={() => setModal("versions")}>
              <History size={14} />  {tl("Versions")}
            </button>
            <button className="chip" title={tl("Copie de ce niveau et de ses meubles (étage semblable, autre salle)")} onClick={duplicateFloor}>
              <CopyPlus size={14} />  {tl("Dupliquer le niveau")}
            </button>
            <button className="chip palette-toggle" onClick={() => setPaletteOpen(true)}>
              <Armchair size={14} />  {tl("Meubles")}
            </button>
            {view === "plan" && (
              <button
                className={`chip select-toggle${selectMode ? " active" : ""}`}
                title={tl("Au doigt : glisser trace un cadre, toucher un meuble l'ajoute à la sélection")}
                onClick={() => {
                  setSelectMode(!selectMode);
                  if (selectMode) setMulti([]);
                }}
              >
                <SquareDashedMousePointer size={14} />  {tl("Sélection")}
              </button>
            )}
            <span className="plan-undo">
              <button className="icon-btn" title={tl("Annuler (Ctrl+Z)")} disabled={!undo.length} onClick={doUndo}><Undo2 size={16} /></button>
              <button className="icon-btn" title={tl("Rétablir (Ctrl+Y)")} disabled={!redo.length} onClick={doRedo}><Redo2 size={16} /></button>
            </span>
          </>
        )}
        <button className="btn btn-sm full-toggle" onClick={() => setFull(!full)} title={full ? tl("Revenir à la page (Échap)") : tl("Voir le plan sur tout l'écran")}>
          {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}  {full ? tl("Réduire") : tl("Plein écran")}
        </button>
      </div>

      <div className={`plan-layout${edit ? " editing" : ""}${full && !edit && !selected && display === "plan" ? " alone" : ""}`}>
        {edit && (
          <Palette
            types={plan.types}
            suggested={suggested}
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            onArm={armFixture}
            onAdd={(t) => addFixture(t)}
            onNewType={() => setModal("type-new")}
            onEditType={(t) => setModal(t)}
            onGenerate={() => setModal("generate")}
            onWizard={() => setModal("wizard")}
            onPhoto={photoShelf ? () => { setPaletteOpen(false); openSlot.send({ mode: "shelf" }); } : undefined}
          />
        )}
        <div className="card plan-canvas-card">
          {edit && placing && (
            <div className="plan-placing" role="status">
              <span>{view === "plan" ? tl("Touchez le plan à l'endroit où poser « {0} ».", [tm(placing.name)]) : tl("Touchez le sol à l'endroit où poser « {0} ».", [tm(placing.name)])}</span>
              <button className="btn btn-sm btn-primary" onClick={() => addFixture(placing)}>{tl("Poser au centre")}</button>
              <button className="btn btn-sm" onClick={() => setPlacing(null)}><X size={14} />  {tl("Annuler")}</button>
            </div>
          )}
          {emptyFloor && (
            <div className="plan-empty">
              <WandSparkles size={26} />
              <div>
                <strong>{tl("Ce niveau est vide")}</strong>
                <span className="muted small">{tl("Donnez les dimensions de la salle (longueur, largeur, hauteur) : GestiMarket propose un plan selon vos activités (murs, caisse, frigos, allées, rayons). Vous pouvez aussi importer le dessin du bâtiment.")}</span>
              </div>
              <button className="btn btn-primary" onClick={() => setModal("wizard")}>{tl("Créer ma boutique")}</button>
            </div>
          )}
          {view !== "plan" ? (
            <Suspense fallback={<div className="plan3d plan3d-loading" style={{ height: "min(68vh, 720px)" }}>{tl("Chargement de la 3D…")}</div>}>
              <Store3D
                floor={floor}
                fixtures={fixtures}
                fill={fill}
                mode={view === "walk" ? "walk" : "orbit"}
                editable={edit && view === "3d"}
                selectedId={selectedId}
                openFixtureId={front}
                onSelect={(f) => select(f?.id ?? null)}
                onOpen={(f) => f.storage && setFront(f.id)}
                onGeometry={onGeometry}
                onDropType={(id, x, y) => {
                  const t = plan.types.find((x) => x.id === id);
                  if (t) addFixture(t, { x, y });
                }}
                onUnavailable={() => setView("plan")}
                onPreferPlan={() => setView("plan")}
                tints={tints}
                height={full ? "100%" : "min(68vh, 720px)"}
                snapshotRef={snapshotRef}
                viewCenterRef={centerRef}
                tapping={edit && !!placing}
                onTap={(pt) => placing && addFixture(placing, pt)}
              />
            </Suspense>
          ) : (
          <StoreMap
            floor={floor}
            fixtures={fixtures}
            editable={edit}
            selectedId={selectedId}
            selectedIds={multi}
            onSelect={(f) => select(f?.id ?? null)}
            onSelectMany={(ids) => {
              setMulti(ids);
              setSelectedId(ids.length === 1 ? ids[0] : null);
            }}
            onOpen={(f) => f.storage && setFront(f.id)}
            onGeometry={onGeometry}
            onBlocked={(m) => toast.error(m)}
            overlay={overlay}
            onDropType={(id, x, y) => {
              const t = plan.types.find((x) => x.id === id);
              if (t) addFixture(t, { x, y });
            }}
            viewCenterRef={centerRef}
            svgRef={svgRef}
            height={full ? "100%" : "min(68vh, 720px)"}
            placing={edit && placing ? { w: placing.width, d: placing.depth, color: placing.color } : null}
            onPlace={(pt) => placing && addFixture(placing, pt)}
            selectMode={edit && selectMode}
          />
          )}
          <DisplayLegend display={display} status={status} fixtures={fixtures} max={sold.max} metric={metric} />
          <p className="muted small plan-hint">
            {view === "walk"
              ? tl("Visite : flèches (ou Z Q S D) pour marcher et tourner, glisser pour regarder autour, double-clic sur un meuble pour l'ouvrir.")
              : view === "3d"
                ? edit
                  ? tl("Glissez un meuble de la palette dans la boutique, déplacez-le à la souris ou au doigt : il s'aligne tout seul sur les murs et ses voisins. R : tourner.")
                  : tl("Glisser : tourner autour ; molette ou deux doigts : zoomer ; clic droit : déplacer la vue. Double-clic sur un meuble : l'ouvrir et voir ses produits.")
                : edit
              ? tl("Glissez un meuble de la palette sur le plan (ou cliquez dessus), déplacez-le, agrandissez-le par son coin, tournez-le avec R. Flèches : déplacer de 10 cm (Maj : 1 m). Maj + clic ou cadre tracé avec Maj (appui long au doigt) : plusieurs meubles.")
                  : tl("Cliquez sur un meuble pour le sélectionner, double-cliquez pour voir ses étages et ranger des produits. Molette ou deux doigts : zoom ; glisser le fond : déplacer la vue.")}
          </p>
        </div>
        <aside className="card plan-side">
          {display === "stock" ? (
            <StockPanel fixture={selected} status={status} fixtures={fixtures} />
          ) : display === "sales" ? (
            <SalesPanel fixture={selected} map={sales} fixtures={fixtures} metric={metric} />
          ) : edit && group.length > 1 ? (
            <GroupPanel group={group} onApply={(next) => applyChecked(next, group.map(geometryOf))} onRotate={rotateGroup} onDelete={removeGroup} onClear={() => select(null)} />
          ) : selected ? (
            <FixturePanel
              key={selected.id}
              fixture={selected}
              floors={plan.floors}
              edit={edit}
              onOpen={() => setFront(selected.id)}
              onSaved={(f) => {
                // Une seule entrée principale par niveau ; un meuble changé de niveau y est suivi.
                setPlan((p) => p && { ...p, fixtures: p.fixtures.map((x) => (x.id === f.id ? f : f.main_entry && x.floor_id === f.floor_id ? { ...x, main_entry: false } : x)) });
                if (f.floor_id !== floorId) setFloorId(f.floor_id);
              }}
              onRotate={() => rotate(selected)}
              onDuplicate={() => duplicate(selected)}
              onRepeat={() => repeat(selected)}
              onDelete={() => remove(selected)}
              onLabels={() => setLabelsFor(selected)}
            />
          ) : (
            <div className="plan-side-empty">
              <LayoutGrid size={28} strokeWidth={1.4} />
              <strong>{tl("Aucun meuble sélectionné")}</strong>
              <span className="muted small">
                {edit ? tl("Prenez un meuble dans la palette et posez-le sur le plan.") : tl("Cliquez sur un meuble du plan. Passez en « Modifier le plan » pour dessiner votre boutique.")}
              </span>
            </div>
          )}
        </aside>
      </div>
      </div>

      {labelsFor && <FixtureLabels fixture={labelsFor} onClose={() => setLabelsFor(null)} />}
      {front && (
        <Modal title={tl("Vue de face et rangement")} onClose={() => setFront(null)} width={1180}>
          <FixtureFront fixtureId={front} editable onChanged={load} />
        </Modal>
      )}
      {(modal === "floor-new" || (modal && typeof modal === "object" && "depth" in modal && !("category" in modal))) && (
        <FloorForm
          floor={modal === "floor-new" ? null : (modal as Floor)}
          canDelete={plan.floors.length > 1}
          onClose={() => setModal(null)}
          onSaved={(id) => {
            setModal(null);
            if (id) setFloorId(id);
            load();
          }}
        />
      )}
      {(modal === "type-new" || (modal && typeof modal === "object" && "category" in modal)) && (
        <TypeForm type={modal === "type-new" ? null : (modal as FixtureType)} types={plan.types} onClose={() => setModal(null)} onSaved={() => { setModal(null); load(); }} />
      )}
      {modal === "wizard" && (
        <WizardModal
          key={drafted ? JSON.stringify(drafted.value) : "wizard"}
          floor={floor}
          empty={emptyFloor}
          initial={drafted?.value}
          onClose={() => {
            setModal(null);
            setDrafted(null);
          }}
          onDone={(id) => {
            setModal(null);
            drafted?.kept();
            setDrafted(null);
            setFloorId(id);
            select(null);
            if (webglAvailable()) setView("3d");
            load();
          }}
        />
      )}
      {modal === "generate" && <GenerateModal onClose={() => setModal(null)} onDone={() => { setModal(null); load(); }} />}
      {modal === "export" && (
        <ExportModal
          floor={floor}
          fixtures={fixtures}
          shopName={settings.shop_name ?? ""}
          snapshot={view !== "plan" ? snapshotRef.current : null}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "products3d" && (
        <Suspense fallback={null}>
          <PrepareProducts
            onClose={(changed) => {
              setModal(null);
              if (changed) load();
            }}
          />
        </Suspense>
      )}
      {modal === "versions" && (
        <PlanVersions
          onClose={() => setModal(null)}
          onRestored={() => {
            // Le plan a changé d'un coup : l'historique « Annuler / Rétablir » ne correspond plus.
            setUndo([]);
            setRedo([]);
            select(null);
            load();
          }}
        />
      )}
      {modal === "backdrop" && (
        <BackdropModal
          floor={floor}
          fixtures={fixtures}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            setView("plan");
            load();
          }}
        />
      )}
    </div>
  );
}

/** Palette des meubles : glisser sur le plan (ou cliquer pour poser à une place libre). */
/** Miniatures 3D des meubles (calculées une fois, en arrière-plan). */
function useThumbnails(types: FixtureType[]): Record<number, string> {
  const [map, setMap] = useState<Record<number, string>>({});
  useEffect(() => {
    if (!webglAvailable()) return;
    let alive = true;
    import("../components/plan3d/thumbs")
      .then(({ thumbnail }) => {
        let i = 0;
        const next = () => {
          if (!alive) return;
          const batch: Record<number, string> = {};
          for (let k = 0; k < 4 && i < types.length; k++, i++) {
            const url = thumbnail(types[i]);
            if (url) batch[types[i].id] = url;
          }
          setMap((m) => ({ ...m, ...batch }));
          if (i < types.length) window.setTimeout(next, 20);
        };
        next();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [types]);
  return map;
}

/** Recherche sans accents ni majuscules. */
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function Palette({
  types,
  suggested,
  open,
  onClose,
  onAdd,
  onArm,
  onNewType,
  onEditType,
  onGenerate,
  onWizard,
  onPhoto,
}: {
  types: FixtureType[];
  suggested: FixtureType[];
  /** Téléphone : tiroir ouvert. */
  open: boolean;
  onClose: () => void;
  /** Souris : pose tout de suite au centre de la vue. */
  onAdd: (t: FixtureType) => void;
  /** Doigt ou stylet : le prochain appui sur le plan pose le meuble. */
  onArm: (t: FixtureType) => void;
  onNewType: () => void;
  onEditType: (t: FixtureType) => void;
  onGenerate: () => void;
  onWizard: () => void;
  /** Meuble créé par l'assistant d'après sa photo (absent : assistant fermé). */
  onPhoto?: () => void;
}) {
  const custom = types.filter((t) => !t.builtin);
  const thumbs = useThumbnails(types);
  const [q, setQ] = useState("");
  const pointer = useRef("mouse");
  const found = q.trim() ? types.filter((t) => fold(`${tm(t.name)} ${t.name} ${t.prefix}`).includes(fold(q.trim()))) : null;
  const item = (t: FixtureType, keyPrefix = "") => (
    <div
      key={keyPrefix + t.id}
      className="palette-item"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, String(t.id));
        e.dataTransfer.effectAllowed = "copy";
      }}
      onPointerDown={(e) => {
        pointer.current = e.pointerType;
      }}
      onClick={() => (pointer.current === "mouse" ? onAdd(t) : onArm(t))}
      title={tl("Glissez sur le plan, ou cliquez pour le poser au centre de la vue")}
    >
      {thumbs[t.id] ? (
        <img className="palette-thumb" src={thumbs[t.id]} alt="" draggable={false} />
      ) : (
        <span className={`palette-swatch cat-${t.category}`} style={{ background: t.color }} />
      )}
      <span className="palette-name">
        {tm(t.name)}
        <small>{t.storage ? tl("{0} × {1} · {2} ét. × {3}", [meters(t.width), meters(t.depth), t.levels, t.sections]) : tl("{0} × {1}", [meters(t.width), meters(t.depth)])}</small>
      </span>
      {!t.builtin && (
        <button
          type="button"
          className="icon-btn"
          title={tl("Modifier ce meuble personnalisé")}
          onClick={(e) => {
            e.stopPropagation();
            onEditType(t);
          }}
        >
          <Pencil size={13} />
        </button>
      )}
    </div>
  );
  return (
    <aside className={`card palette${open ? " open" : ""}`}>
      <div className="palette-head">
        <label className="palette-search">
          <Search size={14} />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tl("Chercher un meuble (table, frigo…)")} aria-label={tl("Chercher un meuble")} />
        </label>
        <button type="button" className="icon-btn palette-close" onClick={onClose} title={tl("Fermer")}>
          <X size={16} />
        </button>
      </div>
      {found && (
        <div className="palette-group">
          <h5>{tl("{0} résultat(s)", [found.length])}</h5>
          {found.map((t) => item(t, "q"))}
        </div>
      )}
      <div className="palette-actions">
        <button className="btn btn-sm btn-primary" onClick={onWizard}><WandSparkles size={14} />  {tl("Créer ma boutique")}</button>
        <button className="btn btn-sm" onClick={onNewType}><Plus size={14} />  {tl("Meuble personnalisé")}</button>
        {onPhoto && <button className="btn btn-sm" onClick={onPhoto} title={tl("Photographiez une étagère : l'assistant prépare le même meuble")}><Camera size={14} />  {tl("D'après une photo")}</button>}
        <button className="btn btn-sm" onClick={onGenerate} title={tl("Plusieurs gondoles d'un coup (rayons A à F…)")}><LayoutGrid size={14} />  {tl("Série de rayons")}</button>
      </div>
      {!found && suggested.length > 0 && (
        <div className="palette-group">
          <h5>{tl("Pour votre commerce")}</h5>
          {suggested.map((t) => item(t, "s"))}
        </div>
      )}
      {!found && custom.length > 0 && (
        <div className="palette-group">
          <h5>{tl("Mes meubles")}</h5>
          {custom.map((t) => item(t))}
        </div>
      )}
      {!found && GROUPS.map((g) => (
        <div key={g.key} className="palette-group">
          <h5>{g.label}</h5>
          {types.filter((t) => t.builtin && t.category === g.key).map((t) => item(t))}
        </div>
      ))}
    </aside>
  );
}

/** Propriétés du meuble sélectionné (nom, code, taille, étages, cases, couleur). */
function FixturePanel({
  fixture: f,
  floors,
  edit,
  onOpen,
  onSaved,
  onRotate,
  onDuplicate,
  onRepeat,
  onDelete,
  onLabels,
}: {
  fixture: Fixture;
  floors: Floor[];
  edit: boolean;
  onOpen: () => void;
  onSaved: (f: Fixture) => void;
  onRotate: () => void;
  onDuplicate: () => void;
  onRepeat: () => void;
  onDelete: () => void;
  onLabels: () => void;
}) {
  const { toast } = useApp();
  const init = () => ({
    name: f.name,
    code: f.code,
    w: String(f.w).replace(".", ","),
    h: String(f.h).replace(".", ","),
    levels: String(f.levels),
    sections: String(f.sections),
    color: f.custom_color ?? "",
    notes: f.notes ?? "",
    height: f.custom_height ? String(f.custom_height).replace(".", ",") : "",
    x: String(f.x).replace(".", ","),
    y: String(f.y).replace(".", ","),
    rotation: String(f.rotation),
    floor: String(f.floor_id),
    seats: f.custom_seats ? String(f.custom_seats) : "",
    seat: seatStyleOf(f),
    main: f.main_entry,
  });
  const [v, setV] = useState(init);
  useEffect(
    () => setV(init()),
    [f.id, f.w, f.h, f.name, f.code, f.levels, f.sections, f.custom_color, f.custom_height, f.x, f.y, f.rotation, f.floor_id, f.custom_seats, f.main_entry, f.seat_style],
  );
  // Places : tables, banquettes, comptoir de bar… (tout meuble dont le modèle a des places).
  const hasSeats = isTable(f) || f.seats > 0;
  const door = f.type_code === "porte";
  const num = (s: string) => Number(s.replace(",", "."));
  const set = (k: keyof ReturnType<typeof init>) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  // Sièges d'une table : chaises, fauteuils… (tabourets pour un mange-debout).
  const seatOptions = seatChoices(f.model);
  const SEAT_LABELS: Record<SeatStyle, string> = {
    chaise: tl("Chaises"),
    club: tl("Fauteuils club"),
    rotin: tl("Fauteuils en rotin"),
    plastique: tl("Fauteuils plastique"),
    tabouret: tl("Tabourets"),
  };
  // Autres sièges : la table s'agrandit (ou rétrécit) autour de son plateau, sans bouger son centre.
  const changeSeat = (to: SeatStyle) => {
    const w = num(v.w);
    const h = num(v.h);
    const seats = v.seats.trim() ? Number(v.seats) : f.seats;
    if (!(w > 0 && h > 0)) return setV({ ...v, seat: to });
    const size = seatedSize(f.model, w, h, seats, v.seat, to);
    const cx = num(v.x) + w / 2;
    const cy = num(v.y) + h / 2;
    const dec = (n: number) => String(round2(n)).replace(".", ",");
    setV({ ...v, seat: to, w: dec(size.w), h: dec(size.d), x: dec(cx - size.w / 2), y: dec(cy - size.d / 2) });
  };

  const save = async () => {
    try {
      const saved = await api.planSaveFixture(f.id, {
        name: v.name,
        code: v.code,
        w: num(v.w),
        h: num(v.h),
        levels: f.storage ? Number(v.levels) : undefined,
        sections: f.storage ? Number(v.sections) : undefined,
        color: v.color,
        notes: v.notes,
        height: v.height.trim() ? num(v.height) : 0,
        x: num(v.x),
        y: num(v.y),
        rotation: Number(v.rotation) || 0,
        floor_id: Number(v.floor),
        seats: hasSeats ? (v.seats.trim() ? Number(v.seats) : 0) : undefined,
        seat_style: seatOptions.length ? v.seat : undefined,
        main_entry: door ? v.main : undefined,
      });
      onSaved(saved);
      toast.success(saved.floor_id !== f.floor_id ? tl("Meuble enregistré et déplacé sur « {0} ».", [tm(floors.find((x) => x.id === saved.floor_id)?.name ?? "")]) : tl("Meuble enregistré."));
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="fixture-panel">
      <div className="fixture-panel-head">
        <span className="front-swatch" style={{ background: f.color }} />
        <div>
          <strong>{tm(f.name)}</strong>
          <span className="muted small">{tm(f.type_name)} · {f.code}</span>
        </div>
      </div>
      {f.storage && (
        <div className="fixture-panel-stats">
          <span><strong>{f.levels}</strong>  {tl("étage(s) ×")} <strong>{f.sections}</strong>  {tl("case(s)")}</span>
          <span><strong>{f.product_count}</strong>  {tl("produit(s)")}</span>
        </div>
      )}
      {hasSeats && (
        <div className="fixture-panel-stats">
          <span><Armchair size={14} /> <strong>{seatsOf(f)}</strong>  {tl("place(s)")}</span>
          {isTable(f) && <span>{tl("Table {0}", [f.code])}</span>}
        </div>
      )}
      {f.storage && (
        <button className="btn btn-primary btn-block" onClick={onOpen}><Eye size={16} />  {tl("Vue de face et rangement")}</button>
      )}
      {f.storage && f.product_count > 0 && (
        <button className="btn btn-block" onClick={onLabels} title={tl("Prix, code-barres et case de chaque produit du meuble")}><Tag size={16} />  {tl("Étiquettes de rayon")}</button>
      )}
      {edit && (
        <>
          <div className="form-grid">
            <Field label={tl("Nom")} span={2}><input value={v.name} onChange={set("name")} /></Field>
            <Field label={tl("Code")}><input value={v.code} onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })} /></Field>
            <Field label={tl("Couleur")}>
              <span className="color-field">
                <input type="color" value={v.color || f.color} onChange={set("color")} />
                {v.color && <button type="button" className="link-btn small" onClick={() => setV({ ...v, color: "" })}>{tl("Par défaut")}</button>}
              </span>
            </Field>
            <Field label={tl("Largeur (m)")}><input inputMode="decimal" value={v.w} onChange={set("w")} /></Field>
            <Field label={tl("Profondeur (m)")}><input inputMode="decimal" value={v.h} onChange={set("h")} /></Field>
            <Field label={tl("Hauteur (m)")} hint={tl("Vide : hauteur du modèle ({0})", [meters(f.height)])}>
              <input inputMode="decimal" value={v.height} onChange={set("height")} placeholder={String(f.height).replace(".", ",")} />
            </Field>
            {f.storage && (
              <>
                <Field label={tl("Étages")}><input inputMode="numeric" value={v.levels} onChange={set("levels")} /></Field>
                <Field label={tl("Cases par étage")}><input inputMode="numeric" value={v.sections} onChange={set("sections")} /></Field>
              </>
            )}
            {hasSeats && (
              <Field label={tl("Places")} hint={tl("Vide : celles du modèle")}>
                <input inputMode="numeric" value={v.seats} onChange={set("seats")} placeholder={String(f.custom_seats ? "" : f.seats)} />
              </Field>
            )}
            {seatOptions.length > 0 && (
              <Field label={tl("Sièges")} hint={tl("Des fauteuils prennent plus de place : la table s'agrandit autour de son plateau.")}>
                <select value={v.seat} onChange={(e) => changeSeat(e.target.value as SeatStyle)}>
                  {seatOptions.map((k) => (
                    <option key={k} value={k}>{SEAT_LABELS[k]}</option>
                  ))}
                </select>
              </Field>
            )}
            <Field label={tl("X (m)")} hint={tl("Depuis le bord gauche")}><input inputMode="decimal" value={v.x} onChange={set("x")} /></Field>
            <Field label={tl("Y (m)")} hint={tl("Depuis le bord du haut")}><input inputMode="decimal" value={v.y} onChange={set("y")} /></Field>
            <Field label={tl("Angle (°)")}><input inputMode="numeric" value={v.rotation} onChange={set("rotation")} /></Field>
            {floors.length > 1 && (
              <Field label={tl("Niveau")}>
                <select value={v.floor} onChange={set("floor")}>
                  {floors.map((fl) => (
                    <option key={fl.id} value={fl.id}>{tm(fl.name)}</option>
                  ))}
                </select>
              </Field>
            )}
            {door && (
              <Field label={tl("Porte d'entrée")} span={2} hint={tl("Le chemin « Localiser un produit » part de cette porte.")}>
                <label className="check">
                  <input type="checkbox" checked={v.main} onChange={(e) => setV({ ...v, main: e.target.checked })} />  {tl("Entrée principale du niveau")}
                </label>
              </Field>
            )}
            <Field label={tl("Notes")} span={2}><input value={v.notes} onChange={set("notes")} placeholder={tl("Ex. boissons fraîches, porte à gauche")} /></Field>
          </div>
          <button className="btn btn-primary btn-block" onClick={save}>{tl("Enregistrer")}</button>
          <div className="fixture-panel-actions">
            <button className="btn btn-sm" onClick={onRotate} title={tl("Tourner de 90° (R)")}><RotateCw size={14} />  {tl("Tourner")}</button>
            <button className="btn btn-sm" onClick={onDuplicate} title={tl("Dupliquer (Ctrl+D)")}><Copy size={14} />  {tl("Dupliquer")}</button>
            <button className="btn btn-sm" onClick={onRepeat} title={tl("Trois copies en rangée, avec une allée de 1,30 m")}><Repeat size={14} />  {tl("Répéter ×3")}</button>
            <button className="btn btn-sm btn-danger-outline" onClick={onDelete} title={tl("Supprimer (Suppr)")}><Trash2 size={14} />  {tl("Supprimer")}</button>
          </div>
        </>
      )}
      {!edit && f.notes && <p className="muted small">{f.notes}</p>}
    </div>
  );
}

function FloorForm({ floor, canDelete, onClose, onSaved }: { floor: Floor | null; canDelete: boolean; onClose: () => void; onSaved: (id: number | null) => void }) {
  const { toast, askPin, confirm } = useApp();
  const [f, setF] = useState({
    name: floor?.name ?? tl("1er étage"),
    width: String(floor?.width ?? 20),
    depth: String(floor?.depth ?? 12),
    wall_height: String(floor?.wall_height ?? 3).replace(".", ","),
    floor_style: (floor?.floor_style ?? "tiles") as FloorStyle,
  });
  const num = (s: string) => Number(s.replace(",", "."));
  const submit = async () => {
    try {
      const id = await api.planSaveFloor(floor?.id ?? null, {
        name: f.name,
        width: num(f.width),
        depth: num(f.depth),
        wall_height: num(f.wall_height),
        floor_style: f.floor_style,
      });
      onSaved(id);
    } catch (e) {
      toast.error(e);
    }
  };
  const remove = async () => {
    if (!floor) return;
    if (!(await confirm({ title: tl("Supprimer le niveau"), message: tl("Supprimer « {0} » et ses meubles (vides) ?", [floor.name]), danger: true, confirmLabel: tl("Supprimer") }))) return;
    try {
      const pin = await askPin({ title: tl("Supprimer un niveau du plan"), level: "manager" });
      if (!pin) return;
      await api.planDeleteFloor(floor.id, pin);
      onSaved(null);
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <Modal
      title={floor ? tl("Niveau du bâtiment") : tl("Nouveau niveau")}
      onClose={onClose}
      width={460}
      footer={
        <>
          {floor && canDelete && <button className="btn btn-danger-outline" onClick={remove}><Trash2 size={15} />  {tl("Supprimer")}</button>}
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" onClick={submit}>{tl("Enregistrer")}</button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={tl("Nom *")} span={2} hint={tl("Ex. Rez-de-chaussée, 1er étage, Entrepôt, Magasin 2")}><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label={tl("Largeur (m)")}><input inputMode="decimal" value={f.width} onChange={(e) => setF({ ...f, width: e.target.value })} /></Field>
        <Field label={tl("Profondeur (m)")}><input inputMode="decimal" value={f.depth} onChange={(e) => setF({ ...f, depth: e.target.value })} /></Field>
        <Field label={tl("Hauteur sous plafond (m)")}><input inputMode="decimal" value={f.wall_height} onChange={(e) => setF({ ...f, wall_height: e.target.value })} /></Field>
        <Field label={tl("Sol")}>
          <select value={f.floor_style} onChange={(e) => setF({ ...f, floor_style: e.target.value as FloorStyle })}>
            {FLOOR_STYLES.map((s) => (
              <option key={s.key} value={s.key}>{s.label}</option>
            ))}
          </select>
        </Field>
      </div>
    </Modal>
  );
}

/** Meuble personnalisé : l'utilisateur n'est pas limité à la palette de base. */
function TypeForm({ type, types, onClose, onSaved }: { type: FixtureType | null; types: FixtureType[]; onClose: () => void; onSaved: () => void }) {
  const { toast, confirm } = useApp();
  const [f, setF] = useState({
    name: type?.name ?? "",
    category: (type?.category ?? "rangement") as FixtureCategory,
    prefix: type?.prefix ?? "M",
    color: type?.color ?? "#0d9488",
    width: String(type?.width ?? 1).replace(".", ","),
    depth: String(type?.depth ?? 0.6).replace(".", ","),
    levels: String(type?.levels ?? 4),
    sections: String(type?.sections ?? 2),
    model: isComposed(type?.model ?? "") ? COMPOSED : type?.model ?? "",
    height: String(type?.height ?? 1.8).replace(".", ","),
    seats: String(type?.seats ?? 0),
  });
  const [parts, setParts] = useState<Parts>(() => decodeParts(type?.model ?? "") ?? cleanParts(null));
  const num = (s: string) => Number(s.replace(",", "."));
  // Formes 3D : celles des meubles de base de la même famille d'abord.
  const shapes = types.filter((t) => t.builtin).sort((a, b) => Number(b.category === f.category) - Number(a.category === f.category));
  const storage = !["zone", "batiment", "salle"].includes(f.category);
  // Places assises : tables et sièges (salle), comptoir de bar.
  const seated = f.category === "salle" || Number(f.seats) > 0;
  const composed = storage && f.model === COMPOSED;
  const model = composed ? encodeParts(parts) : f.model === COMPOSED ? "" : f.model;
  const submit = async () => {
    try {
      await api.planSaveType(type?.id ?? null, {
        name: f.name,
        category: f.category,
        prefix: f.prefix,
        color: f.color,
        width: num(f.width),
        depth: num(f.depth),
        levels: Number(f.levels) || 1,
        sections: Number(f.sections) || 1,
        model: model || undefined,
        height: f.height.trim() ? num(f.height) : undefined,
        seats: seated ? Number(f.seats) || 0 : undefined,
      });
      toast.success(tl("Meuble personnalisé enregistré : il est dans la palette."));
      onSaved();
    } catch (e) {
      toast.error(e);
    }
  };
  const remove = async () => {
    if (!type || !(await confirm({ title: tl("Supprimer ce meuble de la palette"), message: tl("Supprimer « {0} » ?", [type.name]), danger: true, confirmLabel: tl("Supprimer") }))) return;
    try {
      await api.planDeleteType(type.id);
      onSaved();
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <Modal
      title={type ? tl("Meuble personnalisé") : tl("Nouveau meuble personnalisé")}
      onClose={onClose}
      width={560}
      footer={
        <>
          {type && <button className="btn btn-danger-outline" onClick={remove}><Trash2 size={15} />  {tl("Supprimer")}</button>}
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={!f.name.trim()} onClick={submit}>{tl("Enregistrer")}</button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={tl("Nom *")} span={2} hint={tl("Ex. Frigo à boissons Coca, Étagère à épices, Vitrine à pain, Casier à bouteilles de gaz")}>
          <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
        </Field>
        <Field label={tl("Famille")}>
          <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as FixtureCategory })}>
            {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
        </Field>
        <Field label={tl("Début des codes")} hint={tl("1 à 3 lettres : FB → FB1, FB2…")}>
          <input value={f.prefix} maxLength={3} onChange={(e) => setF({ ...f, prefix: e.target.value.toUpperCase().replace(/[^A-Z]/g, "") })} />
        </Field>
        <Field label={tl("Largeur (m)")}><input inputMode="decimal" value={f.width} onChange={(e) => setF({ ...f, width: e.target.value })} /></Field>
        <Field label={tl("Profondeur (m)")}><input inputMode="decimal" value={f.depth} onChange={(e) => setF({ ...f, depth: e.target.value })} /></Field>
        {storage && (
          <>
            <Field label={tl("Étages")}><input inputMode="numeric" value={f.levels} onChange={(e) => setF({ ...f, levels: e.target.value })} /></Field>
            <Field label={tl("Cases par étage")}><input inputMode="numeric" value={f.sections} onChange={(e) => setF({ ...f, sections: e.target.value })} /></Field>
          </>
        )}
        {seated && (
          <Field label={tl("Places assises")} hint={tl("Couverts d'une table : 2, 4, 6, 8…")}>
            <input inputMode="numeric" value={f.seats} onChange={(e) => setF({ ...f, seats: e.target.value })} />
          </Field>
        )}
        <Field label={tl("Couleur sur le plan")}><input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></Field>
        <Field label={tl("Hauteur (m)")}><input inputMode="decimal" value={f.height} onChange={(e) => setF({ ...f, height: e.target.value })} /></Field>
        <Field label={tl("Dessin en 3D")} span={2} hint={composed ? undefined : tl("Le meuble de base qui lui ressemble le plus (frigo vitré, étagère, vitrine…).")}>
          <select value={!storage && f.model === COMPOSED ? "" : f.model} onChange={(e) => setF({ ...f, model: e.target.value })}>
            <option value="">{tl("Selon la famille")}</option>
            {storage && <option value={COMPOSED}>{tl("Construit pièce par pièce")}</option>}
            {shapes.map((t) => (
              <option key={t.code} value={t.code}>{tm(t.name)}</option>
            ))}
          </select>
        </Field>
      </div>
      {composed && (
        <div className="ai-shelf-form ai-parts">
          <div className="ai-parts-view"><FixturePreview
            type={{
              id: 0, code: "etagere_murale", name: f.name || tl("Meuble"), prefix: f.prefix, builtin: false, sort: 0, used: 0, seats: 0, storage, category: f.category, color: f.color, model,
              width: num(f.width) || 1, depth: num(f.depth) || 0.5, height: num(f.height) || 1.8, levels: Number(f.levels) || 1, sections: Number(f.sections) || 1,
            }}
          /></div>
          <PartsFields parts={parts} height={num(f.height) || 1.8} depth={num(f.depth) || 0.5} sections={Number(f.sections) || 1} color={f.color} onChange={(patch) => setParts((p) => cleanParts({ ...p, ...patch }))} />
        </div>
      )}
      {!storage && f.category !== "salle" && <p className="muted small">{tl("Les pièces et les éléments du bâtiment (murs, portes…) servent à se repérer : ils ne reçoivent pas de produits.")}</p>}
      {f.category === "salle" && <p className="muted small">{tl("Tables et sièges ne reçoivent pas de produits. Une table est numérotée par son code (T1, T2…) : choisissez « Table… » comme dessin en 3D pour avoir ses chaises.")}</p>}
    </Modal>
  );
}

/** Série de gondoles d'un coup : rayons A à F, N étages × M cases. */
function GenerateModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [f, setF] = useState({ bloc: "A", bloc_to: "", label: "", etage_from: "1", etage_to: "5", rangee_from: "1", rangee_to: "6" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const n = (s: string) => Math.max(0, Math.floor(Number(s) || 0));
  const count = (() => {
    const a = f.bloc.trim().toUpperCase();
    const b = f.bloc_to.trim().toUpperCase();
    if (!b) return 1;
    if (/^[A-Z]$/.test(a) && /^[A-Z]$/.test(b)) return Math.max(0, b.charCodeAt(0) - a.charCodeAt(0) + 1);
    if (/^\d+$/.test(a) && /^\d+$/.test(b)) return Math.max(0, Number(b) - Number(a) + 1);
    return 0;
  })();
  const submit = async () => {
    try {
      const created = await api.generateLocations({
        bloc: f.bloc,
        bloc_to: f.bloc_to || null,
        label: f.label || null,
        etage_from: n(f.etage_from),
        etage_to: n(f.etage_to),
        rangee_from: n(f.rangee_from),
        rangee_to: n(f.rangee_to),
      });
      toast.success(tl("{0} rayon(s) posé(s) sur le plan, {1} case(s).", [count, created]));
      onDone();
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <Modal
      title={<>{tl("Série de rayons (gondoles)")} <HelpTip k="generate_blocs" /></>}
      onClose={onClose}
      width={520}
      footer={<><button className="btn" onClick={onClose}>{tl("Annuler")}</button><button className="btn btn-primary" disabled={!f.bloc.trim() || count === 0} onClick={submit}>{tl("Créer")} {count}  {tl("rayon(s)")}</button></>}
    >
      <div className="form-grid">
        <Field label={tl("Premier rayon *")} hint={tl("Lettre (A, B…) ou numéro")}><input value={f.bloc} onChange={(e) => setF({ ...f, bloc: e.target.value.toUpperCase() })} autoFocus /></Field>
        <Field label={tl("…jusqu'au rayon (facultatif)")} hint={tl("Ex. A à F : 6 rayons d'un coup")}><input value={f.bloc_to} onChange={(e) => setF({ ...f, bloc_to: e.target.value.toUpperCase() })} placeholder="—" /></Field>
        <Field label={tl("Nom (facultatif)")} span={2}><input value={f.label} onChange={set("label")} placeholder={tl("Ex. Épicerie, Boissons…")} /></Field>
        <Field label={tl("Étages : du")}><input inputMode="numeric" value={f.etage_from} onChange={set("etage_from")} /></Field>
        <Field label="au"><input inputMode="numeric" value={f.etage_to} onChange={set("etage_to")} /></Field>
        <Field label={tl("Cases : de")}><input inputMode="numeric" value={f.rangee_from} onChange={set("rangee_from")} /></Field>
        <Field label={tl("à")}><input inputMode="numeric" value={f.rangee_to} onChange={set("rangee_to")} /></Field>
      </div>
      <p className="muted small">{tl("Les rayons sont posés aux places libres du plan : déplacez-les ensuite où ils sont réellement.")}</p>
    </Modal>
  );
}

/** Assistant « Créer ma boutique » : activités, dimensions de la salle (longueur, largeur, hauteur), entrée ;
 *  aperçu du plan proposé avant de le garder. */
function WizardModal({ floor, empty, initial, onClose, onDone }: { floor: Floor; empty: boolean; /** Plan préparé par l'assistant boutique. */ initial?: ProposalValue; onClose: () => void; onDone: (floorId: number) => void }) {
  const { toast, confirm, settings } = useApp();
  const profiles = useBusinessProfiles();
  const [value, setValue] = useState<ProposalValue | null>(initial ?? null);
  const [target, setTarget] = useState<"replace" | "new">(empty ? "replace" : "new");
  const [pick, setPick] = useState(false);
  const [busy, setBusy] = useState(false);

  // Plan de départ : activités de la boutique, à leur taille habituelle.
  useEffect(() => {
    if (!profiles || value) return;
    setValue(defaultProposal(profiles.profiles, activitiesOf(settings), empty ? floor.name : tl("Boutique")));
  }, [profiles, value, settings, empty, floor]);

  const submit = async () => {
    if (!value || busy) return;
    const input = proposalInput(value);
    if (typeof input === "string") return toast.error(input);
    if (
      target === "replace" &&
      !empty &&
      !(await confirm({
        title: tl("Redessiner ce niveau"),
        message: tl("Les meubles actuels de « {0} » seront remplacés par le nouveau plan.", [tm(floor.name)]),
        confirmLabel: tl("Remplacer"),
        danger: true,
      }))
    )
      return;
    setBusy(true);
    try {
      const id = await api.planGenerateLayout({ ...input, floor_id: target === "replace" ? floor.id : null });
      toast.success(tl("Votre boutique est dessinée : ajustez les meubles si besoin, puis rangez-y les produits."));
      onDone(id);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const names = (value?.activities ?? []).map((id) => profiles?.profiles.find((p) => p.id === id)).filter((p) => !!p);

  return (
    <Modal
      title={tl("Créer ma boutique")}
      onClose={onClose}
      width={1040}
      footer={
        <>
          <button className="btn" onClick={onClose}>{tl("Annuler")}</button>
          <button className="btn btn-primary" disabled={!value || busy} onClick={submit}>
            <WandSparkles size={16} />  {busy ? tl("Création…") : tl("Garder ce plan")}
          </button>
        </>
      }
    >
      {!value || !profiles ? (
        <p className="muted">{tl("Chargement…")}</p>
      ) : (
        <>
          <div className="wizard-activities">
            <span className="field-label">{tl("Activités")}</span>
            <span>{names.length ? names.map((p) => tm(p!.label)).join(" + ") : tl("Meubles courants")}</span>
            <button type="button" className="link-btn" onClick={() => setPick(!pick)}>{pick ? tl("Fermer") : tl("Changer pour ce plan")}</button>
          </div>
          {pick && (
            <BusinessTypeGrid
              profiles={profiles.profiles}
              value={value.activities}
              onChange={(ids) => {
                const d = defaultProposal(profiles.profiles, ids, value.name);
                setValue({ ...value, activities: ids, width: d.width, depth: d.depth, storage: d.storage, format: "", covers: "", terrace: d.terrace });
              }}
            />
          )}
          <PlanProposal value={value} onChange={setValue} profiles={profiles.profiles} showUpstairs previewHeight={340} />
          <div className="wizard-target">
            <label className="check">
              <input type="radio" checked={target === "replace"} onChange={() => setTarget("replace")} />
              {tl("Dessiner sur « {0} »", [tm(floor.name)])}
              {!empty && <span className="muted small">  {tl("(ses meubles actuels seront remplacés)")}</span>}
            </label>
            <label className="check">
              <input type="radio" checked={target === "new"} onChange={() => setTarget("new")} />
              {tl("Nouveau niveau (nom ci-dessus)")}
            </label>
          </div>
        </>
      )}
    </Modal>
  );
}

/** Export du plan : photo (PNG) ou PDF détaillé. */
function ExportModal({
  floor,
  fixtures,
  shopName,
  snapshot,
  onClose,
}: {
  floor: Floor;
  fixtures: Fixture[];
  shopName: string;
  snapshot: (() => string | null) | null;
  onClose: () => void;
}) {
  const { toast } = useApp();
  const [contents, setContents] = useState(false);
  const [busy, setBusy] = useState<"" | "png" | "pdf">("");
  const run = async (kind: "png" | "pdf") => {
    setBusy(kind);
    try {
      const m = await import("../components/plan/exportPlan");
      const done = kind === "png" ? await m.exportPng(floor, fixtures, snapshot) : await m.exportPdf({ shopName, floor, fixtures, snapshot, contents });
      if (done) {
        toast.success(kind === "png" ? tl("Photo du plan enregistrée.") : tl("PDF du plan enregistré."));
        onClose();
      }
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy("");
    }
  };
  return (
    <Modal title={tl("Exporter le plan — {0}", [tm(floor.name)])} onClose={onClose} width={520}>
      <div className="export-choices">
        <button className="export-choice" disabled={!!busy} onClick={() => run("png")}>
          <FileImage size={26} />
          <strong>{tl("Photo (PNG)")}</strong>
          <span className="muted small">{snapshot ? tl("La vue 3D telle qu'elle est à l'écran.") : tl("Le plan vu de dessus, coté, meubles numérotés.")}</span>
          {busy === "png" && <span className="muted small">{tl("Préparation…")}</span>}
        </button>
        <button className="export-choice" disabled={!!busy} onClick={() => run("pdf")}>
          <Download size={26} />
          <strong>{tl("PDF détaillé")}</strong>
          <span className="muted small">{tl("Plan coté (longueur, largeur, hauteur, surface), liste des meubles avec leurs dimensions, vue 3D.")}</span>
          {busy === "pdf" && <span className="muted small">{tl("Préparation…")}</span>}
        </button>
      </div>
      <label className="check" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={contents} onChange={(e) => setContents(e.target.checked)} />
        {tl("PDF : ajouter le contenu de chaque meuble (produits par case)")}
      </label>
    </Modal>
  );
}
