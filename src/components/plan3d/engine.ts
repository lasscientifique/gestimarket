// Moteur de la vue 3D du plan : scène, caméra (vue d'ensemble ou visite), meubles, produits dans les cases,
// sélection, déplacement aimanté, ouverture des portes, recherche d'un produit (meuble qui clignote, chemin au sol).
// Le dessin n'est recalculé que lorsque quelque chose bouge (ordinateurs modestes).
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { CellFill, Fixture, Floor, ShelfItem } from "../../types";
import { buildFixture, cellItems, disposeObject, type Built, type FixtureSpec, type Item } from "./models";
import { floorTexture, FLOOR_COLOR, surface, textTexture } from "./materials";
import { articleMesh, disposeMesh, makeArticle, photoCutout, tiltOf } from "./article";
import { shopLight, StillRender } from "./light";
import { Shelves, type FoundArticle, type ShelfCell } from "./shelves";
import { approachPoints, entryPoint, findPath, footprint, frontDir, isObstacle, isTable, placementProblem, seatsOf, snapPosition, type PlacementProblem, type Point } from "./geometry";
import { tl, tm } from "../../lib/i18n";

export type ViewMode = "orbit" | "walk";
/** Simple : ni ombres ni reflets. Équilibrée : ombres douces et reflets. Réaliste : en plus, image fine et creux assombris. */
export type Quality = "simple" | "balanced" | "realistic";

export interface EngineOptions {
  quality: Quality;
  products: boolean;
  /** Murs à pleine hauteur en vue d'ensemble (sinon coupés pour voir l'intérieur). */
  highWalls: boolean;
}

export interface EngineCallbacks {
  onSelect: (id: number | null) => void;
  onOpen: (id: number) => void;
  onMove: (id: number, x: number, y: number) => void;
  onBlocked: (problem: PlacementProblem) => void;
  /** Qualité trop lente sur cet appareil (mesurée pendant que la vue bouge) : la page descend d'un niveau. */
  onSlow?: () => void;
  /** Même en « Simple », moins de 12 images par seconde : le plan vu de dessus sera plus agréable. */
  onTooSlow?: () => void;
  /** Mode « toucher le sol » (poser un meuble, « Je suis ici ») : point du plan touché. */
  onTap?: (p: Point) => void;
  /** Texte du prix sur les étiquettes des rayons. */
  price?: (item: ShelfItem) => string;
  /** Produit recherché : il sort de son étagère (null : il y retourne). */
  onFound?: (f: { item: ShelfItem; present: boolean } | null) => void;
}

/** Visite guidée (Localiser un produit) : où en est la marche jusqu'au produit. */
export interface TourState {
  /** 0 à 1 */
  progress: number;
  paused: boolean;
  done: boolean;
  speed: number;
  /** Mètres restants jusqu'au meuble. */
  remaining: number;
}

/** Position dans la visite guidée : distance parcourue (m), vitesse, pause. */
export interface TourProgress {
  t: number;
  speed: number;
  paused: boolean;
}

export interface Highlight {
  fixtureId: number;
  level?: number | null;
  section?: number | null;
  /** Produit recherché : il sort de l'étagère. */
  productId?: number | null;
}

interface Entry {
  fixture: Fixture;
  built: Built;
  group: THREE.Group;
  key: string;
  label: THREE.Sprite | null;
  /** Nom écrit sur les enseignes du meuble. */
  sign: string;
}

/** Produit trouvé, sorti de son étagère : il vient devant la caméra et tourne. */
interface Show {
  item: ShelfItem;
  pivot: THREE.Group;
  mesh: THREE.Mesh;
  from: THREE.Vector3;
  t0: number;
  done: boolean;
}

interface Anim {
  t0: number;
  ms: number;
  step: (k: number) => void;
  done?: () => void;
  /** Déplace la caméra : arrêtée dès que l'utilisateur prend la main. */
  camera?: boolean;
}

const EYE = 1.6;
const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const ACCENT = "#2563eb";
const DANGER = "#dc2626";
const FIND = "#f97316";
/** Le produit trouvé tourne un moment puis reste de face (batterie). */
const TURN_MS = 13000;

export class StoreEngine {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, 1, 0.05, 800);
  private controls: OrbitControls;
  private sun = new THREE.DirectionalLight("#fff6e8", 1.7);
  private fixturesRoot = new THREE.Group();
  private productsRoot = new THREE.Group();
  private overlay = new THREE.Group();
  private floorGroup = new THREE.Group();
  private grid: THREE.GridHelper | null = null;
  private entries = new Map<number, Entry>();
  private floor: Floor | null = null;
  private fixtures: Fixture[] = [];
  private fill: CellFill[] = [];
  private editable = false;
  private selectedId: number | null = null;
  private highlight: Highlight | null = null;
  private showPath = false;
  private mode: ViewMode = "orbit";
  private opts: EngineOptions;
  private anims: Anim[] = [];
  private frame = 0;
  /** Mesure de fluidité : temps entre deux images quand la vue bouge (qualité « Réaliste » seulement). */
  private perf = { last: 0, samples: [] as number[], done: false };
  private dampUntil = 0;
  private openId: number | null = null;
  private pendingReset = false;
  /** Meuble en cours de déplacement : ses produits sont masqués jusqu'au dépôt. */
  private hiddenFixture: number | null = null;
  private selectionBox: THREE.LineSegments | null = null;
  private findBits: { box: THREE.Mesh | null; arrow: THREE.Mesh; outline: THREE.LineSegments } | null = null;
  private down: { x: number; y: number; moved: boolean } | null = null;
  private drag: { id: number; orig: Point; offset: Point; pos: Point; moved: boolean; blocked: PlacementProblem | null } | null = null;
  /** Affichages « État du stock » et « Ventes » : couleur de chaque meuble (halo au sol et contour). */
  private tints: Record<number, string> | null = null;
  private look: { x: number; y: number; yaw: number; pitch: number } | null = null;
  private walk = { x: 0, z: 0, yaw: 0, pitch: -0.05, forward: 0, turn: 0 };
  /** Visite guidée : chemin depuis l'entrée, distance parcourue, vitesse (m/s). */
  private tour: { path: Point[]; dist: number[]; total: number; t: number; speed: number; paused: boolean; done: boolean; target: number } | null = null;
  private onTourState: ((s: TourState | null) => void) | null = null;
  private tourEmitted = 0;
  private keys = new Set<string>();
  private lastTick = 0;
  private resize: { disconnect(): void };
  private raycaster = new THREE.Raycaster();
  private shelves: Shelves;
  private env: { key: string; target: THREE.WebGLRenderTarget } | null = null;
  private still: StillRender | null = null;
  /** Rendu soigné de la vue arrêtée : force déjà affichée (0 à 1), et attente avant de commencer. */
  private stillK = 0;
  private stillTimer = 0;
  private show: Show | null = null;
  private showTimer = 0;
  private busyUntil = 0;
  private dead = false;
  /** Recherche d'un produit : début de l'animation (elle s'arrête après 10 s, à 30 images par seconde). */
  private findStart = 0;
  private timer = 0;
  /** Toucher le sol appelle `onTap` au lieu de sélectionner (poser un meuble, « Je suis ici »). */
  private tapping = false;
  /** Départ du chemin choisi par l'utilisateur (« Je suis ici ») ; sinon l'entrée. */
  private start: Point | null = null;
  private hereMark: THREE.Mesh | null = null;

  constructor(
    private container: HTMLElement,
    private cb: EngineCallbacks,
    options: EngineOptions,
  ) {
    this.opts = { ...options };
    // « Simple » : sans anticrénelage, ni ombres, ni rendu photographique (la page recrée le moteur si la qualité change).
    const fine = options.quality !== "simple";
    this.renderer = new THREE.WebGLRenderer({ antialias: fine, powerPreference: options.quality === "realistic" ? "high-performance" : "default" });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = fine ? THREE.NeutralToneMapping : THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.shadowMap.enabled = fine;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Ombres recalculées seulement quand un objet bouge (pas quand la caméra bouge).
    this.renderer.shadowMap.autoUpdate = false;
    this.applyQuality();
    const canvas = this.renderer.domElement;
    canvas.className = "plan3d-canvas";
    canvas.tabIndex = 0;
    container.appendChild(canvas);

    this.scene.background = new THREE.Color("#dde5ee");
    if (fine) {
      // La lumière ambiante et les reflets viennent de la « photo » de la pièce (voir buildLight).
      this.sun.color.set("#fff8ee");
      this.sun.intensity = 1.25;
    } else {
      this.sun.intensity = 1.1;
      this.scene.add(new THREE.HemisphereLight("#ffffff", "#d9d4ca", 2.3));
      const fill = new THREE.DirectionalLight("#eaf1fb", 0.5);
      fill.position.set(-10, 8, -6);
      this.scene.add(fill);
    }
    const map = options.quality === "realistic" ? 2048 : 1024;
    this.sun.shadow.mapSize.set(map, map);
    this.sun.shadow.radius = 4;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.015;
    this.shelves = new Shelves(this.renderer, options.quality, {
      changed: (shadows) => {
        if (shadows) this.shadows();
        this.render();
      },
      price: (i) => this.cb.price?.(i) ?? String(i.price),
      moving: () => performance.now() < this.busyUntil,
    });
    this.scene.add(this.sun, this.sun.target, this.floorGroup, this.fixturesRoot, this.productsRoot, this.shelves.group, this.overlay);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    this.controls.minDistance = 0.5;
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener("change", this.render);
    this.controls.addEventListener("start", () => {
      // La main de l'utilisateur l'emporte sur un déplacement automatique de la caméra.
      this.anims = this.anims.filter((a) => !a.camera);
      this.dampUntil = Infinity;
    });
    this.controls.addEventListener("end", () => {
      this.dampUntil = performance.now() + 900;
      this.render();
    });

    canvas.addEventListener("pointerdown", this.onPointerDown, { capture: true });
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    canvas.addEventListener("dblclick", this.onDblClick);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("keydown", this.onKey);
    canvas.addEventListener("keyup", this.onKey);
    canvas.addEventListener("blur", () => this.keys.clear());
    // iOS 13.0 à 13.3 n'a pas ResizeObserver : on suit alors la taille de la fenêtre.
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => this.onResize());
      ro.observe(container);
      this.resize = ro;
    } else {
      const onWin = () => this.onResize();
      window.addEventListener("resize", onWin);
      this.resize = { disconnect: () => window.removeEventListener("resize", onWin) };
    }
    this.onResize();
  }

  // ───────────────────────────── Données ─────────────────────────────

  setFloor(floor: Floor) {
    const changed = !this.floor || this.floor.id !== floor.id;
    const restyle = changed || this.floor!.floor_style !== floor.floor_style || this.floor!.width !== floor.width || this.floor!.depth !== floor.depth;
    const walls = !!this.floor && this.floor.wall_height !== floor.wall_height;
    this.floor = floor;
    if (restyle) this.buildFloor();
    if (walls) this.setFixtures(this.fixtures);
    if (changed) {
      this.pendingReset = true;
      this.resetView(false);
      if (this.mode === "walk") this.startWalk();
    }
    this.render();
  }

  setFixtures(list: Fixture[]) {
    this.fixtures = list;
    const seen = new Set<number>();
    for (const f of list) {
      seen.add(f.id);
      const spec = this.specOf(f);
      const key = JSON.stringify(spec);
      let e = this.entries.get(f.id);
      if (!e || e.key !== key) {
        if (e) this.removeEntry(e);
        e = this.createEntry(f, spec, key);
      }
      e.fixture = f;
      if (!this.drag || this.drag.id !== f.id) this.place(e, f.x, f.y);
    }
    for (const [id, e] of this.entries) if (!seen.has(id)) this.removeEntry(e);
    this.fixturesRoot.updateMatrixWorld(true);
    this.buildLight();
    this.buildProducts();
    this.shadows();
    if (this.pendingReset && list.length) {
      this.pendingReset = false;
      this.resetView(false);
    }
    this.updateSelection();
    this.updateFind();
    this.applyTints();
    this.render();
  }

  /** Couleur de chaque meuble (affichages « État du stock » et « Ventes ») ; null : couleurs normales. */
  setTints(tints: Record<number, string> | null) {
    this.tints = tints;
    this.applyTints();
    this.render();
  }

  setFill(cells: CellFill[]) {
    this.fill = cells;
    this.buildProducts();
    this.render();
  }

  setEditable(on: boolean) {
    this.editable = on;
    if (this.grid) this.grid.visible = on;
    this.render();
  }

  setSelected(id: number | null) {
    this.selectedId = id;
    this.updateSelection();
    this.render();
  }

  setHighlight(h: Highlight | null, path: boolean) {
    const was = this.highlight;
    const same = h && was && h.fixtureId === was.fixtureId && h.level === was.level && h.section === was.section && h.productId === was.productId;
    this.highlight = h;
    this.showPath = path;
    this.updateFind();
    if (!same) {
      this.putBack();
      this.goToFound();
    }
    this.render();
  }

  /** Va devant le meuble du produit recherché. */
  private goToFound() {
    const h = this.highlight;
    if (!h) return;
    this.flyTo(h.fixtureId);
    // Le temps de voir le meuble et le chemin, puis l'article sort de son étagère (en visite guidée : à l'arrivée).
    if (h.productId) this.showLater(this.mode === "walk" ? 1000 : 2000);
  }

  setOptions(o: Partial<EngineOptions>) {
    const prev = this.opts;
    this.opts = { ...prev, ...o };
    if (prev.quality !== this.opts.quality) {
      this.applyQuality();
      this.onResize();
      this.buildFloor();
    }
    if (prev.highWalls !== this.opts.highWalls || prev.quality !== this.opts.quality) this.setFixtures(this.fixtures);
    else if (prev.products !== this.opts.products) this.buildProducts();
    this.render();
  }

  setMode(mode: ViewMode) {
    if (mode === this.mode) return;
    if (mode !== "walk" && this.tour) this.stopTour();
    this.mode = mode;
    this.putBack();
    this.controls.enabled = mode === "orbit";
    this.keys.clear();
    this.walk.forward = this.walk.turn = 0;
    // Les murs sont à pleine hauteur pendant la visite.
    this.setFixtures(this.fixtures);
    if (mode === "walk") this.startWalk();
    else this.resetView(true);
    // Le produit recherché ressort aussi dans la nouvelle vue.
    this.goToFound();
    this.render();
  }

  // ───────────────────────────── Visite guidée ─────────────────────────────
  // À hauteur d'homme, la caméra part de l'entrée et marche toute seule jusqu'au meuble du produit
  // recherché (même chemin que les chevrons verts), puis se tourne vers la case qui clignote.

  /** Démarre (ou recommence) la visite guidée vers le meuble mis en évidence. Faux si aucun chemin. */
  startTour(onState?: (s: TourState | null) => void, from?: TourProgress | null): boolean {
    if (onState) this.onTourState = onState;
    const target = this.highlight ? this.entries.get(this.highlight.fixtureId)?.fixture : undefined;
    if (!target || !this.floor) return false;
    const path = this.bestPath(target);
    if (!path || path.length < 2) return false;
    if (this.mode !== "walk") this.setMode("walk");
    this.anims = [];
    this.putBack();
    const dist = [0];
    for (let i = 1; i < path.length; i++) dist.push(dist[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
    const speed = from?.speed ?? this.tour?.speed ?? 1.1;
    this.tour = { path, dist, total: dist[dist.length - 1], t: 0, speed, paused: false, done: false, target: target.id };
    this.walk.x = path[0].x;
    this.walk.z = path[0].y;
    this.walk.yaw = Math.atan2(-(path[1].x - path[0].x), -(path[1].y - path[0].y));
    if (from && from.t > 0) {
      // Reprise (moteur recréé, par exemple passage automatique en « Simple ») : au même endroit du chemin.
      const t = this.tour;
      t.t = Math.min(from.t, t.total);
      t.paused = from.paused;
      const p = this.tourPoint(t.t);
      const ahead = this.tourPoint(t.t + 0.9);
      this.walk.x = p.x;
      this.walk.z = p.y;
      if (Math.hypot(ahead.x - p.x, ahead.y - p.y) > 0.05) this.walk.yaw = Math.atan2(-(ahead.x - p.x), -(ahead.y - p.y));
    }
    this.walk.pitch = -0.05;
    this.applyWalkCamera();
    this.lastTick = performance.now();
    if (this.tour.t >= this.tour.total) this.stepTour(0); // déjà arrivé : face au meuble
    this.emitTour();
    this.render();
    return true;
  }

  /** Où en est la visite guidée (pour la reprendre sur un moteur recréé). */
  tourProgress(): TourProgress | null {
    const t = this.tour;
    return t ? { t: t.t, speed: t.speed, paused: t.paused } : null;
  }

  /** Pause ou reprise de la visite guidée. */
  pauseTour(paused: boolean) {
    if (!this.tour || this.tour.done) return;
    this.tour.paused = paused;
    this.lastTick = performance.now();
    this.emitTour();
    this.render();
  }

  /** Vitesse de marche : ×1 (pas tranquille) ou ×2. */
  setTourSpeed(factor: number) {
    if (!this.tour) return;
    this.tour.speed = 1.1 * factor;
    this.emitTour();
  }

  /** « Regarder autour » : fin de la visite guidée, la visite libre continue d'ici. */
  stopTour() {
    this.tour = null;
    this.emitTour();
    this.render();
  }

  /** État de la visite pour l'écran : au plus 5 fois par seconde pendant la marche (sinon tout de suite). */
  private emitTour(force = true) {
    const t = this.tour;
    const now = performance.now();
    if (!force && now - this.tourEmitted < 200) return;
    this.tourEmitted = now;
    this.onTourState?.(
      t ? { progress: t.total ? Math.min(1, t.t / t.total) : 1, paused: t.paused, done: t.done, speed: t.speed / 1.1, remaining: Math.max(0, t.total - t.t) } : null,
    );
  }

  /** Point du chemin à la distance d (mètres depuis l'entrée). */
  private tourPoint(d: number): Point {
    const t = this.tour!;
    const k = Math.max(0, Math.min(t.total, d));
    let i = 1;
    while (i < t.dist.length - 1 && t.dist[i] < k) i++;
    const a = t.path[i - 1];
    const b = t.path[i];
    const seg = t.dist[i] - t.dist[i - 1] || 1;
    const r = (k - t.dist[i - 1]) / seg;
    return { x: a.x + (b.x - a.x) * r, y: a.y + (b.y - a.y) * r };
  }

  /** Avance la visite guidée de dt secondes (appelé à chaque image). */
  private stepTour(dt: number) {
    const t = this.tour!;
    t.t = Math.min(t.total, t.t + t.speed * Math.max(0, dt));
    const p = this.tourPoint(t.t);
    // Regard un peu en avant sur le chemin (virages adoucis).
    const ahead = this.tourPoint(t.t + 0.9);
    const want = Math.hypot(ahead.x - p.x, ahead.y - p.y) > 0.05 ? Math.atan2(-(ahead.x - p.x), -(ahead.y - p.y)) : this.walk.yaw;
    this.walk.x = p.x;
    this.walk.z = p.y;
    this.walk.yaw += shortAngle(want - this.walk.yaw) * Math.min(1, dt * 4);
    this.walk.pitch = -0.05;
    this.applyWalkCamera();
    if (t.t >= t.total) {
      t.done = true;
      // Arrivée : face au meuble, regard vers la case qui clignote.
      this.arriveAt(t.target);
      this.animate(720, () => undefined, () => {
        this.lookAtFoundCell();
        if (this.highlight?.productId) this.showLater(1100);
      });
    }
    this.emitTour(t.done);
  }

  /**
   * Fin de la visite : au bout du chemin (dans l'allée, devant le meuble), un pas de recul si la place le permet
   * (jamais à travers un mur ou un autre meuble, même dans une petite réserve), puis tourné vers le meuble.
   */
  private arriveAt(id: number) {
    const e = this.entries.get(id);
    if (!e) return;
    const f = e.fixture;
    const c = { x: f.x + f.w / 2, y: f.y + f.h / 2 };
    const n = Math.hypot(this.walk.x - c.x, this.walk.z - c.y) || 1;
    const ux = (this.walk.x - c.x) / n;
    const uz = (this.walk.z - c.y) / n;
    let back = 0;
    for (let k = 0.1; k <= 1.15 + 1e-6; k += 0.1) {
      if (this.walkBlocked(this.walk.x + ux * k, this.walk.z + uz * k)) break;
      back = k;
    }
    const p = { x: this.walk.x + ux * back, y: this.walk.z + uz * back };
    const yaw = Math.atan2(-(c.x - p.x), -(c.y - p.y));
    const from = { ...this.walk };
    this.animate(700, (k) => {
      this.walk.x = from.x + (p.x - from.x) * k;
      this.walk.z = from.z + (p.y - from.z) * k;
      this.walk.yaw = from.yaw + shortAngle(yaw - from.yaw) * k;
      this.walk.pitch = from.pitch + (-0.12 - from.pitch) * k;
      this.applyWalkCamera();
    });
  }

  /** Incline le regard vers la case du produit (haute ou basse). */
  private lookAtFoundCell(at?: THREE.Vector3) {
    const box = this.findBits?.box;
    if ((!at && !box) || this.mode !== "walk") return;
    const w = at ? at.clone() : box!.getWorldPosition(new THREE.Vector3());
    const horiz = Math.hypot(w.x - this.walk.x, w.z - this.walk.z) || 1;
    const pitch = Math.max(-0.75, Math.min(0.5, Math.atan2(w.y - EYE, horiz)));
    const yaw = Math.atan2(-(w.x - this.walk.x), -(w.z - this.walk.z));
    const from = { pitch: this.walk.pitch, yaw: this.walk.yaw };
    this.animate(500, (k) => {
      this.walk.pitch = from.pitch + (pitch - from.pitch) * k;
      this.walk.yaw = from.yaw + shortAngle(yaw - from.yaw) * k;
      this.applyWalkCamera();
    });
  }

  /** Commandes de la visite (boutons à l'écran) : avancer / reculer, tourner. */
  setWalkInput(forward: number, turn: number) {
    this.walk.forward = forward;
    this.walk.turn = turn;
    this.lastTick = performance.now();
    this.render();
  }

  // ───────────────────────────── Caméra ─────────────────────────────

  /** Vue d'ensemble de tout le niveau, de trois quarts depuis l'entrée. */
  resetView(animate = true) {
    if (!this.floor) return;
    if (this.mode === "walk") return this.startWalk();
    const { width: W, depth: D } = this.floor;
    const size = Math.max(W, D);
    const target = new THREE.Vector3(W / 2, 0, D / 2);
    const entry = entryPoint(this.fixtures, this.floor);
    const dir = new THREE.Vector3(entry.x - W / 2, 0, entry.y - D / 2);
    if (dir.lengthSq() < 0.01) dir.set(0, 0, 1);
    dir.normalize();
    // Écran plus haut que large (téléphone) : la caméra recule pour garder toute la boutique.
    const back = Math.min(1.8, Math.max(1, 1.05 / this.camera.aspect));
    const pos = target.clone().addScaledVector(dir, size * 0.75 * back).add(new THREE.Vector3(0, size * 0.8 * back, 0));
    this.controls.maxDistance = size * 3 + 10;
    this.moveCamera(pos, target, animate);
  }

  /** La caméra se place devant un meuble. */
  flyTo(id: number) {
    const e = this.entries.get(id);
    if (!e) return;
    const f = e.fixture;
    const c = { x: f.x + f.w / 2, y: f.y + f.h / 2 };
    const fd = frontDir(f.rotation);
    if (this.mode === "walk") {
      const dist = f.h / 2 + 1.7;
      const p = { x: c.x + fd.x * dist, y: c.y + fd.y * dist };
      const yaw = Math.atan2(-(c.x - p.x), -(c.y - p.y));
      const from = { ...this.walk };
      this.animate(700, (k) => {
        this.walk.x = from.x + (p.x - from.x) * k;
        this.walk.z = from.z + (p.y - from.z) * k;
        this.walk.yaw = from.yaw + shortAngle(yaw - from.yaw) * k;
        this.walk.pitch = from.pitch + (-0.12 - from.pitch) * k;
        this.applyWalkCamera();
      });
      return;
    }
    const top = Math.min(e.built.top, 2.4);
    const target = new THREE.Vector3(c.x, top * 0.5, c.y);
    const dist = Math.min(9, Math.max(2.4, Math.max(f.w, top) * 1.5));
    // Au-dessus des meubles voisins si la caméra doit passer par-dessus (allées étroites).
    let over = 0;
    for (let k = f.h / 2 + 0.2; k <= dist; k += 0.15) {
      const p = { x: c.x + fd.x * k, y: c.y + fd.y * k };
      for (const o of this.entries.values()) {
        if (o === e || !isObstacle(o.fixture)) continue;
        const r = footprint(o.fixture);
        if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) over = Math.max(over, o.built.top);
      }
    }
    const lift = Math.max(dist * 0.45, over ? over + 0.7 - target.y : 0);
    const pos = target.clone().add(new THREE.Vector3(fd.x * dist, lift, fd.y * dist));
    this.moveCamera(pos, target, true);
  }

  /** Ouvre un meuble : la caméra s'approche, les portes s'ouvrent, puis la vue de face s'affiche. */
  open(id: number) {
    const e = this.entries.get(id);
    if (!e) return;
    this.flyTo(id);
    this.openId = id;
    if (e.built.doors.length) {
      this.animate(550, (k) => this.swing(e, (d) => d.open * k), () => this.cb.onOpen(id));
    } else {
      window.setTimeout(() => this.cb.onOpen(id), 450);
    }
  }

  closeDoors() {
    const e = this.openId ? this.entries.get(this.openId) : null;
    this.openId = null;
    if (!e || !e.built.doors.length) return;
    const from = e.built.doors.map((d) => d.pivot.rotation.y);
    this.animate(400, (k) => this.swing(e, (_, i) => from[i] * (1 - k)));
  }

  private swing(e: Entry, angle: (d: Built["doors"][number], i: number) => number) {
    e.built.doors.forEach((d, i) => (d.pivot.rotation.y = angle(d, i)));
    this.shadows();
  }

  /** Point du sol (mètres du plan) sous le pointeur (dépôt d'un meuble de la palette). */
  floorPointAt(clientX: number, clientY: number): Point | null {
    const p = this.groundHit(clientX, clientY);
    return p ? { x: p.x, y: p.y } : null;
  }

  /** Centre de la vue (ajout d'un meuble depuis la palette) : point regardé, ou 1,5 m devant soi pendant la visite. */
  viewCenter(): Point {
    const W = this.floor?.width ?? 4;
    const D = this.floor?.depth ?? 4;
    const p =
      this.mode === "walk"
        ? { x: this.walk.x - Math.sin(this.walk.yaw) * 1.5, y: this.walk.z - Math.cos(this.walk.yaw) * 1.5 }
        : { x: this.controls.target.x, y: this.controls.target.z };
    return { x: Math.min(W, Math.max(0, p.x)), y: Math.min(D, Math.max(0, p.y)) };
  }

  /** Mode « toucher le sol » : le prochain appui sur le plan appelle `onTap` (pas de sélection). */
  setTapping(on: boolean) {
    this.tapping = on;
    this.renderer.domElement.style.cursor = on ? "crosshair" : "";
  }

  /** Départ du chemin (« Je suis ici ») ; null : l'entrée. */
  setStart(p: Point | null) {
    this.start = p;
    if (this.hereMark) {
      this.scene.remove(this.hereMark);
      this.hereMark.geometry.dispose();
      (this.hereMark.material as THREE.Material).dispose();
      this.hereMark = null;
    }
    if (p) {
      this.hereMark = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 1.7, 20), new THREE.MeshBasicMaterial({ color: "#16a34a", transparent: true, opacity: 0.55 }));
      this.hereMark.position.set(p.x, 0.85, p.y);
      this.hereMark.raycast = () => undefined;
      this.scene.add(this.hereMark);
    }
    this.updateFind();
    this.render();
  }

  dispose() {
    this.dead = true;
    cancelAnimationFrame(this.frame);
    window.clearTimeout(this.timer);
    window.clearTimeout(this.stillTimer);
    window.clearTimeout(this.showTimer);
    this.dropShow();
    this.shelves.dispose();
    this.still?.dispose();
    this.env?.target.dispose();
    this.resize.disconnect();
    this.controls.dispose();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onPointerDown, { capture: true });
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("pointercancel", this.onPointerUp);
    canvas.removeEventListener("dblclick", this.onDblClick);
    canvas.removeEventListener("wheel", this.onWheel);
    canvas.removeEventListener("keydown", this.onKey);
    canvas.removeEventListener("keyup", this.onKey);
    for (const e of this.entries.values()) disposeObject(e.group);
    this.clearGroup(this.productsRoot);
    this.clearGroup(this.overlay);
    this.clearGroup(this.floorGroup);
    this.renderer.dispose();
    canvas.remove();
  }

  // ───────────────────────────── Construction de la scène ─────────────────────────────

  private applyQuality() {
    const q = this.opts.quality;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q === "realistic" ? 2 : q === "balanced" ? 1.5 : 1));
    this.sun.castShadow = q !== "simple";
  }

  /** Lumière ambiante et reflets de la pièce, aux couleurs du sol et des meubles (sauf en « Simple »). */
  private buildLight() {
    if (this.opts.quality === "simple" || !this.floor) return;
    const colors = [...new Set(this.fixtures.filter((f) => f.storage).map((f) => f.color))].slice(0, 6);
    const key = `${this.floor.floor_style}|${colors.join()}`;
    if (this.env?.key === key) return;
    this.env?.target.dispose();
    const target = shopLight(this.renderer, colors, FLOOR_COLOR[this.floor.floor_style] ?? "#dcd8d0", this.opts.quality === "realistic" ? 256 : 128);
    this.env = { key, target };
    this.scene.environment = target.texture;
    this.scene.environmentIntensity = 0.9;
  }

  /** Un objet a bougé : ombres à recalculer à la prochaine image. */
  private shadows() {
    this.renderer.shadowMap.needsUpdate = true;
  }

  private specOf(f: Fixture): FixtureSpec {
    return {
      seats: f.seats,
      ...(f.seat_style ? { seatStyle: f.seat_style } : {}),
      light: this.opts.quality === "simple",
      model: f.model || f.type_code,
      w: f.w,
      d: f.h,
      height: f.height,
      color: f.color,
      levels: f.levels,
      sections: f.sections,
      wallHeight: this.floor?.wall_height ?? 3,
      lowWalls: this.mode === "orbit" && !this.opts.highWalls,
      label: f.storage ? "" : f.name,
    };
  }

  private createEntry(f: Fixture, spec: FixtureSpec, key: string): Entry {
    const built = buildFixture(spec);
    const group = built.group;
    group.userData.fixtureId = f.id;
    let label: THREE.Sprite | null = null;
    // Meubles de rangement : leur code ; tables : leur numéro et leurs places.
    const table = isTable(f);
    if (f.storage || table) {
      const text = table ? tl("{0} · {1} pl.", [f.code, seatsOf(f)]) : f.code;
      const { texture, aspect } = textTexture(text, { background: table ? "rgba(255,247,237,0.95)" : "rgba(255,255,255,0.92)", color: "#0f172a", height: 64 });
      label = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true }));
      label.scale.set(0.24 * aspect, 0.24, 1);
      label.position.set(0, built.top + 0.28, 0);
      label.renderOrder = 20;
      label.raycast = () => undefined;
      group.add(label);
    }
    const e: Entry = { fixture: f, built, group, key, label, sign: "" };
    this.entries.set(f.id, e);
    this.fixturesRoot.add(group);
    return e;
  }

  private removeEntry(e: Entry) {
    this.fixturesRoot.remove(e.group);
    disposeObject(e.group);
    this.entries.delete(e.fixture.id);
    if (this.selectionBox && this.selectionBox.parent === e.group) this.selectionBox = null;
  }

  /** Position d'un meuble : coin (x, y) du plan → centre de la scène, rotation autour de la verticale. */
  private place(e: Entry, x: number, y: number) {
    const f = e.fixture;
    e.group.position.set(x + f.w / 2, 0, y + f.h / 2);
    e.group.rotation.y = (-f.rotation * Math.PI) / 180;
  }

  private buildFloor() {
    this.clearGroup(this.floorGroup);
    if (!this.floor) return;
    const { width: W, depth: D } = this.floor;
    const light = this.opts.quality === "simple";
    const { texture, size: motif } = floorTexture(this.floor.floor_style, !light);
    const tex = texture.clone();
    tex.needsUpdate = true;
    tex.repeat.set(W / motif, D / motif);
    // Sol ciré : il reflète un peu la lumière (béton : mat).
    const floorMat = surface({ map: tex, ...(light ? {} : { color: "#d6d6d6" }), roughness: this.floor.floor_style === "concrete" ? 0.55 : 0.34 }, light);
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(W, D), floorMat);
    plane.rotation.x = -Math.PI / 2;
    plane.position.set(W / 2, 0, D / 2);
    plane.receiveShadow = true;
    plane.userData.ground = true;
    const outside = new THREE.Mesh(new THREE.PlaneGeometry(W * 4 + 40, D * 4 + 40), surface({ color: light ? "#c9d1da" : "#aeb6bf", roughness: 1 }, light));
    outside.rotation.x = -Math.PI / 2;
    outside.position.set(W / 2, -0.01, D / 2);
    outside.receiveShadow = true;
    outside.userData.ground = true;
    this.floorGroup.add(plane, outside);
    this.grid = new THREE.GridHelper(Math.ceil(Math.max(W, D)), Math.ceil(Math.max(W, D)), "#94a3b8", "#cbd5e1");
    this.grid.position.set(Math.ceil(Math.max(W, D)) / 2, 0.002, Math.ceil(Math.max(W, D)) / 2);
    (this.grid.material as THREE.Material).transparent = true;
    (this.grid.material as THREE.Material).opacity = 0.35;
    this.grid.visible = this.editable;
    this.floorGroup.add(this.grid);
    // Soleil au-dessus du niveau : les ombres couvrent tout le plan.
    const size = Math.max(W, D);
    this.sun.position.set(W / 2 + size * 0.35, size * 0.9 + 6, D / 2 + size * 0.25);
    this.sun.target.position.set(W / 2, 0, D / 2);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -size * 0.8;
    cam.right = cam.top = size * 0.8;
    cam.near = 1;
    cam.far = size * 3 + 20;
    cam.updateProjectionMatrix();
  }

  /**
   * Produits dans les cases : les vrais articles, d'après leur photo (voir shelves.ts). Appareil serveur d'une
   * version avant la 0.43 (contenu des cases inconnu) : articles colorés comme avant.
   */
  private buildProducts() {
    this.clearGroup(this.productsRoot, true);
    const on = this.opts.products;
    const cells: ShelfCell[] = [];
    const old: CellFill[] = [];
    const places = new Map<number, number>();
    const names = new Map<number, Map<string, number>>();
    for (const cell of this.fill) {
      const e = this.entries.get(cell.fixture_id);
      if (!e) continue;
      for (const i of cell.items ?? []) {
        places.set(i.id, (places.get(i.id) ?? 0) + 1);
        const c = i.category ?? i.parent_category;
        if (!c) continue;
        const count = names.get(e.fixture.id) ?? new Map<string, number>();
        names.set(e.fixture.id, count.set(c, (count.get(c) ?? 0) + 1));
      }
      if (!on || cell.fixture_id === this.hiddenFixture) continue;
      if (!cell.items) {
        old.push(cell);
        continue;
      }
      if (!cell.items.length) continue;
      const boxes = e.built.cells(cell.level, cell.section);
      const seed = cell.fixture_id * 977 + cell.level * 131 + cell.section * 17;
      // Gondole à deux faces : les produits sont partagés entre les deux allées, ou répétés s'il y en a peu.
      const share = boxes.length > 1 && cell.items.length > 5;
      boxes.forEach((box, bi) => {
        const items = share ? cell.items!.filter((_, k) => k % boxes.length === bi) : bi ? cell.items!.map((i) => ({ ...i, primary: false })) : cell.items!;
        cells.push({ fixtureId: cell.fixture_id, level: cell.level, section: cell.section, matrix: e.group.matrixWorld.clone(), box, items, seed: seed + bi });
        if (!share && bi) for (const i of items) places.set(i.id, (places.get(i.id) ?? 0) + 1);
      });
    }
    this.shelves.setPlaces(places);
    this.shelves.set(cells, this.camera.position);
    this.buildOldProducts(old);
    for (const e of this.entries.values()) this.writeSigns(e, names.get(e.fixture.id));
  }

  private buildOldProducts(fill: CellFill[]) {
    if (!fill.length) return;
    const shapes: Record<Item["shape"], { m: THREE.Matrix4; c: THREE.Color }[]> = { box: [], cyl: [], sphere: [] };
    const base = new THREE.Color();
    const carton = new THREE.Color("#b98b5a");
    const pallet = new THREE.Color("#c9a46a");
    const q = new THREE.Quaternion();
    // « Simple » : moins d'articles dessinés par case.
    const light = this.opts.quality === "simple";
    for (const cell of fill) {
      const e = this.entries.get(cell.fixture_id)!;
      const colour = cell.color ?? e.fixture.color;
      e.built.cells(cell.level, cell.section).forEach((b, bi) => {
        const items = cellItems(b, light ? Math.min(1, cell.products) : cell.products, cell.fixture_id * 977 + cell.level * 131 + cell.section * 17 + bi);
        for (const it of items) {
          base.set(colour);
          let c: THREE.Color;
          if (it.material === "carton") c = carton.clone().offsetHSL(0, 0, it.tint * 0.15);
          else if (it.material === "pallet") c = pallet.clone();
          else c = base.clone().offsetHSL(it.tint * 0.04, 0, it.tint * 0.18);
          const m = new THREE.Matrix4().compose(new THREE.Vector3(it.x, it.y, it.z), q, new THREE.Vector3(it.sx, it.sy, it.sz));
          m.premultiply(e.group.matrixWorld);
          shapes[it.shape].push({ m, c });
        }
      });
    }
    const geos: Record<Item["shape"], THREE.BufferGeometry> = {
      box: new THREE.BoxGeometry(1, 1, 1),
      cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 12),
      sphere: new THREE.SphereGeometry(0.5, 14, 10),
    };
    for (const shape of Object.keys(shapes) as Item["shape"][]) {
      const list = shapes[shape];
      if (!list.length) {
        geos[shape].dispose();
        continue;
      }
      const mesh = new THREE.InstancedMesh(geos[shape], surface({ roughness: shape === "cyl" ? 0.3 : 0.65, metalness: 0.02 }, light), list.length);
      list.forEach((it, i) => {
        mesh.setMatrixAt(i, it.m);
        mesh.setColorAt(i, it.c);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.receiveShadow = true;
      mesh.raycast = () => undefined;
      this.productsRoot.add(mesh);
    }
  }

  /**
   * Nom du rayon sur les enseignes : le nom donné au meuble ; s'il a gardé son nom de départ (« Gondole GO1 »),
   * la catégorie d'au moins la moitié de ses produits.
   */
  private writeSigns(e: Entry, categories?: Map<string, number>) {
    if (!e.built.signs.length) return;
    const f = e.fixture;
    let text = f.name;
    if (f.name.endsWith(f.code) || f.name === f.type_name) {
      const list = [...(categories ?? [])].sort((a, b) => b[1] - a[1]);
      const total = list.reduce((s, [, n]) => s + n, 0);
      if (list.length && list[0][1] * 2 >= total) text = list[0][0];
    }
    if (e.sign === text) return;
    e.sign = text;
    for (const old of e.group.children.filter((c) => c.userData.sign)) {
      e.group.remove(old);
      disposeObject(old);
    }
    const { texture, aspect } = textTexture(tm(text), { color: "#ffffff", height: 96 });
    for (const s of e.built.signs) {
      const h = Math.min(s.h * 0.86, (s.w * 0.94) / aspect);
      const mat = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(h * aspect, h), mat);
      m.position.set(s.x, s.y, s.z + s.facing * 0.002);
      if (s.facing < 0) m.rotation.y = Math.PI;
      m.raycast = () => undefined;
      m.userData.sign = true;
      e.group.add(m);
    }
  }

  // ───────────────────────────── Produit trouvé ─────────────────────────────

  private showLater(ms: number) {
    window.clearTimeout(this.showTimer);
    this.showTimer = window.setTimeout(() => void this.takeOut(), ms);
  }

  /** L'article recherché sort de son étagère, vient devant la caméra et tourne sur lui-même. */
  private async takeOut() {
    const h = this.highlight;
    const e = h ? this.entries.get(h.fixtureId) : null;
    if (!h?.productId || !e || this.show || !this.opts.products) return;
    // En visite guidée, on attend d'être arrivé.
    if (this.tour && !this.tour.done) return;
    const at = this.fill.filter((c) => c.fixture_id === h.fixtureId && c.items?.some((i) => i.id === h.productId));
    const cell = at.find((c) => c.level === h.level && c.section === h.section) ?? at[0];
    const item = cell?.items?.find((i) => i.id === h.productId);
    if (!cell || !item) return;
    const photo = item.image_id ? await photoCutout(item.image_id, 512) : null;
    if (this.highlight !== h || this.show || this.dead) return;
    const found = this.shelves.take(item.id, { fixtureId: h.fixtureId, level: cell.level, section: cell.section }) ?? this.cellPlace(e, cell, item);
    const article = makeArticle(item, photo, 512);
    const mesh = articleMesh(article, this.opts.quality === "simple");
    mesh.raycast = () => undefined;
    mesh.castShadow = false;
    if (!found.present) {
      // Rupture : l'article paraît en transparence devant sa place vide.
      const m = mesh.material as THREE.Material;
      m.transparent = true;
      m.opacity = 0.55;
    }
    const pivot = new THREE.Group();
    pivot.add(mesh);
    const from = new THREE.Vector3().setFromMatrixPosition(found.matrix);
    pivot.position.copy(from);
    pivot.quaternion.setFromRotationMatrix(new THREE.Matrix4().extractRotation(found.matrix));
    pivot.scale.setScalar(found.scale);
    this.scene.add(pivot);
    // Le cadre et la flèche ont fait leur travail : ils cacheraient l'article.
    if (this.findBits) for (const o of [this.findBits.box, this.findBits.arrow, this.findBits.outline]) if (o) o.visible = false;
    this.show = { item, pivot, mesh, from, t0: performance.now(), done: false };
    const view = this.mode === "walk" ? this.camera.position.clone() : this.standBack(e, from, found.outward);
    // Place de l'article : entre la caméra et l'étagère, un peu moins de la moitié de la hauteur de l'image.
    const toCell = from.clone().sub(view);
    const reach = toCell.length();
    const dir = toCell.normalize();
    const D = Math.max(0.35, Math.min(0.85, reach * 0.55));
    const to = view.clone().addScaledVector(dir, D);
    const size = 2 * D * Math.tan((this.camera.fov * Math.PI) / 360);
    const tilt = tiltOf(article);
    const tall = article.h * Math.cos(tilt) + article.w * Math.sin(tilt);
    const scale = Math.min((size * 0.46) / tall, (size * Math.min(1, this.camera.aspect) * 0.5) / Math.max(article.w, article.d));
    const side = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
    // Face vers la caméra.
    const face = new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, Math.atan2(view.x - to.x, view.z - to.z), 0, "YXZ"));
    const q0 = pivot.quaternion.clone();
    const s0 = found.scale;
    const mid = from.clone().addScaledVector(found.outward, Math.min(0.35, reach * 0.3));
    if (this.mode === "walk") {
      // Le regard se tourne vers la case ; l'article se tient au-dessus des boutons de marche.
      this.lookAtFoundCell(from);
      to.y += size * 0.08;
    } else this.moveCamera(view, from.clone(), true, 900);
    this.animate(1500, (k) => {
      if (this.show?.pivot !== pivot) return;
      // D'abord droit hors de l'étagère, puis vers la caméra.
      const a = Math.min(1, k * 2.2);
      const b = Math.max(0, (k - 0.35) / 0.65);
      pivot.position.lerpVectors(from, mid, a).lerp(to, b);
      pivot.position.addScaledVector(side, Math.sin(Math.PI * b) * -0.04);
      pivot.quaternion.slerpQuaternions(q0, face, a);
      pivot.scale.setScalar(s0 + (scale - s0) * b);
    });
    this.cb.onFound?.({ item, present: found.present });
    this.render();
  }

  /** Place de l'article si les rayons ne sont pas encore prêts : le milieu de sa case. */
  private cellPlace(e: Entry, cell: CellFill, item: ShelfItem): FoundArticle {
    const box = e.built.cells(cell.level, cell.section)[0];
    const m = new THREE.Matrix4();
    if (box) m.setPosition(box.x, box.y, box.z);
    m.premultiply(e.group.matrixWorld);
    const outward = new THREE.Vector3(0, 0, box?.facing ?? 1).transformDirection(e.group.matrixWorld);
    return { item, matrix: m, scale: 1, outward, present: (item.stock ?? 1) > 0 };
  }

  /** Point de vue devant une case, sans traverser le meuble d'en face ni le mur. */
  private standBack(e: Entry, at: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    let free = 0.7;
    for (let k = 0.7; k <= 2.1; k += 0.1) {
      const x = at.x + out.x * k;
      const z = at.z + out.z * k;
      if (this.floor && (x < 0.1 || z < 0.1 || x > this.floor.width - 0.1 || z > this.floor.depth - 0.1)) break;
      const hit = this.fixtures.some((f) => {
        if (f.id === e.fixture.id || !isObstacle(f)) return false;
        const r = footprint(f);
        return x > r.x - 0.05 && x < r.x + r.w + 0.05 && z > r.y - 0.05 && z < r.y + r.h + 0.05;
      });
      if (hit) break;
      free = k;
    }
    // À hauteur d'homme, sans jamais passer sous le sol ; légère vue de côté.
    const y = Math.max(0.55, Math.min(EYE, at.y + 0.28));
    const side = new THREE.Vector3(out.z, 0, -out.x);
    return new THREE.Vector3(at.x, y, at.z).addScaledVector(out, free).addScaledVector(side, free * 0.12);
  }

  private dropShow() {
    if (!this.show) return;
    this.scene.remove(this.show.pivot);
    disposeMesh(this.show.mesh);
    this.show = null;
  }

  /** L'article retourne dans son étagère. */
  putBack() {
    window.clearTimeout(this.showTimer);
    if (!this.show) return;
    this.dropShow();
    if (this.findBits) for (const o of [this.findBits.box, this.findBits.arrow, this.findBits.outline]) if (o) o.visible = true;
    this.shelves.take(null);
    this.cb.onFound?.(null);
    this.render();
  }

  private updateSelection() {
    if (this.selectionBox) {
      this.selectionBox.parent?.remove(this.selectionBox);
      this.selectionBox.geometry.dispose();
      (this.selectionBox.material as THREE.Material).dispose();
      this.selectionBox = null;
    }
    const e = this.selectedId ? this.entries.get(this.selectedId) : null;
    if (!e) return;
    this.selectionBox = this.outline(e, ACCENT);
    e.group.add(this.selectionBox);
  }

  /** Halo coloré au sol autour de chaque meuble, et contour de la même couleur. */
  private applyTints() {
    for (const e of this.entries.values()) {
      for (const old of e.group.children.filter((c) => c.userData.tint)) {
        e.group.remove(old);
        disposeObject(old);
      }
      const color = this.tints?.[e.fixture.id];
      if (!color) continue;
      const halo = new THREE.Mesh(
        new THREE.PlaneGeometry(e.fixture.w + 0.36, e.fixture.h + 0.36),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.75, depthWrite: false }),
      );
      halo.rotation.x = -Math.PI / 2;
      halo.position.y = 0.015;
      halo.renderOrder = 2;
      halo.raycast = () => undefined;
      halo.userData.tint = true;
      const line = this.outline(e, color);
      line.userData.tint = true;
      e.group.add(halo, line);
    }
  }

  private outline(e: Entry, color: string): THREE.LineSegments {
    const top = Math.max(0.05, e.built.top);
    const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(e.fixture.w + 0.08, top + 0.06, e.fixture.h + 0.08));
    const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }));
    line.position.y = (top + 0.06) / 2;
    line.renderOrder = 15;
    line.raycast = () => undefined;
    return line;
  }

  /** Recherche d'un produit : meuble entouré, case qui clignote, flèche au-dessus, chemin au sol. */
  private updateFind() {
    if (this.findBits) {
      const { box, arrow, outline } = this.findBits;
      for (const o of [box, arrow, outline]) {
        if (!o) continue;
        o.parent?.remove(o);
        (o as THREE.Mesh).geometry.dispose();
        ((o as THREE.Mesh).material as THREE.Material).dispose();
      }
      this.findBits = null;
    }
    this.clearGroup(this.overlay, true);
    const h = this.highlight;
    const e = h ? this.entries.get(h.fixtureId) : null;
    if (!h || !e) return;
    const outline = this.outline(e, FIND);
    e.group.add(outline);
    let box: THREE.Mesh | null = null;
    const cell = h.level && h.section ? e.built.cells(h.level, h.section)[0] : null;
    if (cell) {
      box = new THREE.Mesh(
        new THREE.BoxGeometry(cell.w + 0.04, cell.h + 0.04, cell.d + 0.04),
        new THREE.MeshBasicMaterial({ color: FIND, transparent: true, opacity: 0.35, depthWrite: false }),
      );
      box.position.set(cell.x, cell.y, cell.z);
      box.renderOrder = 12;
      box.raycast = () => undefined;
      e.group.add(box);
    }
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.38, 20), new THREE.MeshStandardMaterial({ color: FIND, emissive: FIND, emissiveIntensity: 0.4 }));
    arrow.rotation.x = Math.PI;
    arrow.position.set(0, e.built.top + 0.75, 0);
    arrow.raycast = () => undefined;
    e.group.add(arrow);
    this.findBits = { box, arrow, outline };
    this.findStart = performance.now();
    if (this.showPath && this.floor) this.drawPath(e.fixture);
  }

  /** Chemin le plus court de l'entrée jusque devant un meuble (évite les autres meubles). */
  private bestPath(target: Fixture): Point[] | null {
    if (!this.floor) return null;
    const obstacles = this.fixtures.filter((f) => f.id !== target.id && isObstacle(f)).map((f) => footprint(f));
    const from = this.start ?? entryPoint(this.fixtures, this.floor);
    let best: Point[] | null = null;
    let bestLen = Infinity;
    for (const goal of approachPoints(target)) {
      const path = findPath(from, goal, obstacles, this.floor);
      if (!path) continue;
      const len = path.reduce((s, p, i) => (i ? s + Math.hypot(p.x - path[i - 1].x, p.y - path[i - 1].y) : 0), 0);
      if (len < bestLen) {
        best = path;
        bestLen = len;
      }
    }
    return best;
  }

  private drawPath(target: Fixture) {
    const best = this.bestPath(target);
    if (!best || best.length < 2) return;
    // Chevrons verts tous les 50 cm.
    const shape = new THREE.Shape();
    shape.moveTo(0, 0.16);
    shape.lineTo(0.16, -0.06);
    shape.lineTo(0.08, -0.06);
    shape.lineTo(0, 0.05);
    shape.lineTo(-0.08, -0.06);
    shape.lineTo(-0.16, -0.06);
    shape.closePath();
    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: "#16a34a", transparent: true, opacity: 0.9, depthWrite: false });
    for (let i = 1; i < best.length; i++) {
      const a = best[i - 1];
      const b = best[i];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const yaw = Math.atan2(b.x - a.x, b.y - a.y);
      for (let s = 0.25; s < len; s += 0.5) {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(a.x + ((b.x - a.x) * s) / len, 0.015, a.y + ((b.y - a.y) * s) / len);
        // Pointe du chevron (vers -Z du dessin) tournée vers b.
        m.rotation.y = yaw + Math.PI;
        m.raycast = () => undefined;
        this.overlay.add(m);
      }
    }
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.32, 32), new THREE.MeshBasicMaterial({ color: "#16a34a", transparent: true, opacity: 0.9, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    const end = best[best.length - 1];
    ring.position.set(end.x, 0.016, end.y);
    this.overlay.add(ring);
    const start = new THREE.Mesh(new THREE.CircleGeometry(0.22, 32), new THREE.MeshBasicMaterial({ color: "#16a34a" }));
    start.rotation.x = -Math.PI / 2;
    start.position.set(best[0].x, 0.016, best[0].y);
    this.overlay.add(start);
  }

  private clearGroup(g: THREE.Group, disposeMaterials = false) {
    for (const child of [...g.children]) {
      g.remove(child);
      child.traverse((n) => {
        const m = n as THREE.Mesh;
        m.geometry?.dispose();
        if (disposeMaterials && m.material) (m.material as THREE.Material).dispose();
      });
    }
  }

  // ───────────────────────────── Rendu ─────────────────────────────

  private render = () => {
    window.clearTimeout(this.timer);
    window.clearTimeout(this.stillTimer);
    this.timer = this.stillTimer = 0;
    this.stillK = 0;
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  };

  private tick = (now: number) => {
    this.frame = 0;
    this.measure(now);
    let more = false;
    // Animation de la recherche seule : 30 images par seconde, arrêtée après 10 s (batterie).
    let slowAnim = false;
    if (this.anims.length) {
      this.anims = this.anims.filter((a) => {
        const k = Math.min(1, (now - a.t0) / a.ms);
        a.step(ease(k));
        if (k >= 1) a.done?.();
        return k < 1;
      });
      more = true;
    }
    if (this.mode === "orbit" && this.controls.enabled) {
      if (this.controls.update() || now < this.dampUntil) more = true;
    }
    if (this.mode === "walk") {
      const elapsed = (now - (this.lastTick || now)) / 1000;
      const dt = Math.min(0.05, elapsed);
      this.lastTick = now;
      const fwd = this.walk.forward + (this.keys.has("f") ? 1 : 0) - (this.keys.has("b") ? 1 : 0);
      const turn = this.walk.turn + (this.keys.has("l") ? 1 : 0) - (this.keys.has("r") ? 1 : 0);
      // L'utilisateur marche lui-même : la visite guidée s'arrête là.
      if ((fwd || turn) && this.tour) this.stopTour();
      if (this.tour && !this.tour.paused && !this.tour.done) {
        // Vitesse réelle même sur un appareil lent (peu d'images par seconde).
        this.stepTour(Math.min(0.3, elapsed));
        more = true;
      }
      if (fwd || turn) {
        this.walk.yaw += turn * 1.6 * dt;
        this.stepWalk(fwd * 2.2 * dt);
        more = true;
      }
    }
    if (this.findBits && now - this.findStart < 10000) {
      const t = now / 1000;
      this.findBits.arrow.position.y = (this.entries.get(this.highlight!.fixtureId)?.built.top ?? 1) + 0.7 + Math.sin(t * 4) * 0.08;
      if (this.findBits.box) ((this.findBits.box.material as THREE.MeshBasicMaterial).opacity = 0.2 + 0.25 * (0.5 + 0.5 * Math.sin(t * 6)));
      slowAnim = true;
    }
    const show = this.show;
    if (show && !show.done) {
      // Un tour complet, lentement, puis l'article reste de face.
      const t = Math.max(0, now - show.t0 - 1200) / TURN_MS;
      show.mesh.rotation.y = -Math.PI * 2 * (t < 1 ? t * t * (3 - 2 * t) : 1);
      show.done = t >= 1;
      if (this.mode === "orbit" || !show.done) slowAnim = true;
    }
    if (more) this.busyUntil = now + 160;
    this.shelves.look(this.camera.position);
    // Étiquettes masquées tout près de la caméra (elles cacheraient le meuble regardé).
    const wp = new THREE.Vector3();
    for (const e of this.entries.values()) {
      if (!e.label) continue;
      e.label.getWorldPosition(wp);
      e.label.visible = wp.distanceTo(this.camera.position) > 3.2;
    }
    this.renderer.render(this.scene, this.camera);
    // Seules les images qui se suivent (vue en mouvement, photos déjà prêtes) disent si la 3D est fluide.
    this.perf.last = more && !this.shelves.pending ? now : 0;
    if (more) this.render();
    else if (slowAnim) this.timer = window.setTimeout(this.render, 33);
    if (!more && !(show && !show.done)) this.stillTimer = window.setTimeout(this.finish, 180);
  };

  /** Vue arrêtée : photos fines des articles proches, puis (« Réaliste ») creux assombris, en douceur. */
  private finish = () => {
    this.stillTimer = 0;
    if (this.dead) return;
    if (!this.stillK) this.shelves.sharpen(this.camera, this.renderer.domElement.clientHeight);
    if (this.opts.quality !== "realistic" || (this.findBits && performance.now() - this.findStart < 10000)) return;
    this.still ??= new StillRender(this.renderer, this.scene, this.camera);
    this.stillK = Math.min(1, this.stillK + 0.25);
    this.still.render(this.stillK);
    if (this.stillK < 1) this.stillTimer = window.setTimeout(this.finish, 30);
  };

  /**
   * Fluidité mesurée une fois, sur les premières images en mouvement : moins de 20 images par seconde en
   * « Réaliste » ou « Équilibrée », la 3D descend d'un niveau ; moins de 12 en « Simple », la page propose
   * le plan vu de dessus.
   */
  private measure(now: number) {
    const p = this.perf;
    const fine = this.opts.quality !== "simple";
    if (p.done || !p.last || !(fine ? this.cb.onSlow : this.cb.onTooSlow)) return;
    const dt = now - p.last;
    // Onglet caché ou appareil en veille : écart sans rapport avec la fluidité.
    if (dt > 1000) return;
    p.samples.push(dt);
    if (p.samples.length < 45) return;
    p.done = true;
    const sorted = [...p.samples].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    if (fine && median > 50) this.cb.onSlow?.();
    else if (!fine && median > 83) this.cb.onTooSlow?.();
  }

  /** Attend que les rayons soient garnis (export du plan), au plus `ms`. */
  async filled(ms: number) {
    const end = performance.now() + ms;
    do await new Promise((r) => window.setTimeout(r, 150));
    while (this.shelves.pending && performance.now() < end);
  }

  /** Image PNG de la vue actuelle (export du plan) ; vide si le navigateur la refuse (photos d'une autre origine). */
  snapshot(): string | null {
    try {
      if (this.opts.quality === "realistic") {
        this.still ??= new StillRender(this.renderer, this.scene, this.camera);
        this.still.render(1);
      } else this.renderer.render(this.scene, this.camera);
      return this.renderer.domElement.toDataURL("image/png");
    } catch {
      return null;
    }
  }

  private animate(ms: number, step: (k: number) => void, done?: () => void, camera = false) {
    this.anims.push({ t0: performance.now(), ms, step, done, camera });
    this.render();
  }

  private moveCamera(pos: THREE.Vector3, target: THREE.Vector3, animate: boolean, ms = 700) {
    this.anims = this.anims.filter((a) => !a.camera);
    if (!animate) {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
      this.render();
      return;
    }
    const p0 = this.camera.position.clone();
    const t0 = this.controls.target.clone();
    this.animate(
      ms,
      (k) => {
        this.camera.position.lerpVectors(p0, pos, k);
        this.controls.target.lerpVectors(t0, target, k);
        this.camera.lookAt(this.controls.target);
      },
      undefined,
      true,
    );
  }

  private onResize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  // ───────────────────────────── Visite ─────────────────────────────

  private startWalk() {
    if (!this.floor) return;
    const p = entryPoint(this.fixtures, this.floor);
    const c = { x: this.floor.width / 2, y: this.floor.depth / 2 };
    this.walk.x = p.x;
    this.walk.z = p.y;
    this.walk.yaw = Math.atan2(-(c.x - p.x), -(c.y - p.y));
    this.walk.pitch = -0.05;
    this.applyWalkCamera();
  }

  private applyWalkCamera() {
    this.camera.position.set(this.walk.x, EYE, this.walk.z);
    this.camera.rotation.order = "YXZ";
    this.camera.rotation.set(this.walk.pitch, this.walk.yaw, 0);
  }

  /** Avance (ou recule) en glissant le long des meubles et des murs. */
  /** Ce point est-il interdit à la marche (hors de la boutique, dans un meuble ou un mur, 25 cm de marge) ? */
  private walkBlocked(x: number, z: number) {
    if (this.floor && (x < 0.2 || z < 0.2 || x > this.floor.width - 0.2 || z > this.floor.depth - 0.2)) return true;
    return this.fixtures.some((f) => {
      if (!isObstacle(f)) return false;
      const r = footprint(f);
      return x > r.x - 0.25 && x < r.x + r.w + 0.25 && z > r.y - 0.25 && z < r.y + r.h + 0.25;
    });
  }

  private stepWalk(dist: number) {
    const dx = -Math.sin(this.walk.yaw) * dist;
    const dz = -Math.cos(this.walk.yaw) * dist;
    const blocked = (x: number, z: number) => this.walkBlocked(x, z);
    if (!blocked(this.walk.x + dx, this.walk.z + dz)) {
      this.walk.x += dx;
      this.walk.z += dz;
    } else if (!blocked(this.walk.x + dx, this.walk.z)) this.walk.x += dx;
    else if (!blocked(this.walk.x, this.walk.z + dz)) this.walk.z += dz;
    this.applyWalkCamera();
  }

  // ───────────────────────────── Souris, doigt, clavier ─────────────────────────────

  private ndc(clientX: number, clientY: number) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  }

  private pick(clientX: number, clientY: number): Entry | null {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const hits = this.raycaster.intersectObjects(this.fixturesRoot.children, true);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      while (o && o.userData.fixtureId === undefined) o = o.parent;
      if (o) return this.entries.get(o.userData.fixtureId as number) ?? null;
    }
    return null;
  }

  private groundHit(clientX: number, clientY: number): Point | null {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const p = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p) ? { x: p.x, y: p.z } : null;
  }

  private onPointerDown = (ev: PointerEvent) => {
    this.renderer.domElement.focus({ preventScroll: true });
    if (ev.button !== 0) return;
    this.down = { x: ev.clientX, y: ev.clientY, moved: false };
    const hit = this.tapping ? null : this.pick(ev.clientX, ev.clientY);
    if (this.mode === "orbit" && this.editable && hit) {
      // Une pièce (grande surface au sol) ne se déplace qu'une fois sélectionnée : sinon, on tourne autour.
      const f = hit.fixture;
      if (f.category !== "zone" || this.selectedId === f.id) {
        const p = this.groundHit(ev.clientX, ev.clientY);
        if (p) {
          this.controls.enabled = false;
          this.drag = {
            id: f.id,
            orig: { x: f.x, y: f.y },
            offset: { x: p.x - (f.x + f.w / 2), y: p.y - (f.y + f.h / 2) },
            pos: { x: f.x, y: f.y },
            moved: false,
            blocked: null,
          };
          this.renderer.domElement.setPointerCapture(ev.pointerId);
          if (this.selectedId !== f.id) this.cb.onSelect(f.id);
          return;
        }
      }
    }
    if (this.mode === "walk" && !hit) {
      this.look = { x: ev.clientX, y: ev.clientY, yaw: this.walk.yaw, pitch: this.walk.pitch };
      this.renderer.domElement.setPointerCapture(ev.pointerId);
    }
  };

  private onPointerMove = (ev: PointerEvent) => {
    if (this.down && Math.hypot(ev.clientX - this.down.x, ev.clientY - this.down.y) > 5) this.down.moved = true;
    const canvas = this.renderer.domElement;
    if (this.drag && this.floor) {
      const p = this.groundHit(ev.clientX, ev.clientY);
      const e = this.entries.get(this.drag.id);
      if (!p || !e) return;
      const f = e.fixture;
      const raw = { x: p.x - this.drag.offset.x - f.w / 2, y: p.y - this.drag.offset.y - f.h / 2 };
      const others = this.fixtures.filter((o) => o.id !== f.id);
      const s = snapPosition(f, raw.x, raw.y, others, this.floor);
      if (!this.drag.moved && Math.hypot(s.x - this.drag.orig.x, s.y - this.drag.orig.y) > 0.02) {
        this.drag.moved = true;
        this.hiddenFixture = f.id;
        this.buildProducts();
      }
      this.drag.pos = s;
      this.place(e, s.x, s.y);
      this.shadows();
      this.drag.blocked = placementProblem(this.fixtures, { [f.id]: { ...f, x: s.x, y: s.y } }, this.floor);
      if (this.selectionBox) (this.selectionBox.material as THREE.LineBasicMaterial).color.set(this.drag.blocked ? DANGER : ACCENT);
      canvas.style.cursor = "grabbing";
      this.render();
      return;
    }
    if (this.look) {
      this.walk.yaw = this.look.yaw - (ev.clientX - this.look.x) * 0.004;
      this.walk.pitch = Math.max(-0.7, Math.min(0.5, this.look.pitch - (ev.clientY - this.look.y) * 0.003));
      this.applyWalkCamera();
      this.render();
      return;
    }
    if (ev.pointerType === "mouse" && !ev.buttons) {
      const hit = this.pick(ev.clientX, ev.clientY);
      canvas.style.cursor = hit ? (this.editable && this.mode === "orbit" && hit.fixture.category !== "zone" ? "grab" : "pointer") : "";
    }
  };

  private onPointerUp = (ev: PointerEvent) => {
    const canvas = this.renderer.domElement;
    if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
    if (this.drag) {
      const d = this.drag;
      this.drag = null;
      this.hiddenFixture = null;
      this.controls.enabled = this.mode === "orbit";
      canvas.style.cursor = "";
      const e = this.entries.get(d.id);
      if (e && d.moved) {
        if (d.blocked) {
          const from = { ...d.pos };
          this.animate(
            250,
            (k) => this.place(e, from.x + (d.orig.x - from.x) * k, from.y + (d.orig.y - from.y) * k),
            () => {
              this.updateSelection();
              this.fixturesRoot.updateMatrixWorld(true);
              this.buildProducts();
            },
          );
          this.cb.onBlocked(d.blocked);
        } else {
          this.cb.onMove(d.id, d.pos.x, d.pos.y);
        }
      }
      if (this.selectionBox) (this.selectionBox.material as THREE.LineBasicMaterial).color.set(ACCENT);
      this.down = null;
      this.render();
      return;
    }
    this.look = null;
    // Simple clic (sans faire tourner la vue) : sélection, ou point touché en mode « toucher le sol ».
    if (this.down && !this.down.moved && ev.button === 0) {
      if (this.tapping) {
        const p = this.groundHit(ev.clientX, ev.clientY);
        if (p && this.floor && p.x >= 0 && p.y >= 0 && p.x <= this.floor.width && p.y <= this.floor.depth) this.cb.onTap?.(p);
      } else {
        const hit = this.pick(ev.clientX, ev.clientY);
        this.cb.onSelect(hit ? hit.fixture.id : null);
      }
    }
    this.down = null;
  };

  private onDblClick = (ev: MouseEvent) => {
    if (this.tapping) return;
    const hit = this.pick(ev.clientX, ev.clientY);
    if (hit && hit.fixture.storage) this.open(hit.fixture.id);
  };

  private onWheel = (ev: WheelEvent) => {
    if (this.mode !== "walk") return;
    ev.preventDefault();
    this.stepWalk(ev.deltaY < 0 ? 0.5 : -0.5);
    this.render();
  };

  private onKey = (ev: KeyboardEvent) => {
    if (this.mode !== "walk") return;
    const map: Record<string, string> = { ArrowUp: "f", z: "f", w: "f", ArrowDown: "b", s: "b", ArrowLeft: "l", q: "l", a: "l", ArrowRight: "r", d: "r" };
    const k = map[ev.key] ?? map[ev.key.toLowerCase()];
    if (!k) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.type === "keydown") this.keys.add(k);
    else this.keys.delete(k);
    this.lastTick = performance.now();
    this.render();
  };
}

/** Écart d'angle ramené entre -π et π. */
function shortAngle(a: number) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

