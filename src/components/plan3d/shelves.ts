// Rayons remplis avec les vrais produits. Des milliers d'articles différents sont dessinés en quelques appels :
// une planche d'images commune (une case par produit) et trois volumes « à la demande » (boîte, objet rond, objet
// souple) dont le contour de chaque produit est lu dans une petite table par la carte graphique.
// Les articles proches sont dessinés finement, les lointains simplement ; la préparation des photos est découpée
// en petites tranches pour ne jamais bloquer l'écran.
import * as THREE from "three";
import type { Shape3d, ShelfItem } from "../../types";
import { cutImage, FINISH, loadPhoto, makeArticle, profile, reliefPoints, wrapText, wrapU, type Article, type PhotoState } from "./article";
import type { Cutout } from "./cutout";
import { cellItems, type CellBox } from "./models";
import { layoutCell, type Pose, type Spot, type Stored } from "./shelfLayout";

export type Detail = "simple" | "balanced" | "realistic";

/** Une case de rangement à remplir : sa place dans la scène et ses produits. */
export interface ShelfCell {
  fixtureId: number;
  level: number;
  section: number;
  matrix: THREE.Matrix4;
  box: CellBox;
  items: ShelfItem[];
  seed: number;
}

interface Budget {
  /** Triangles dessinés finement, puis simplement. */
  fine: number;
  light: number;
  /** Distances (m) au-delà desquelles le dessin se simplifie. */
  near: number;
  far: number;
  pages: number;
  loads: number;
}
const BUDGET: Record<Detail, Budget> = {
  realistic: { fine: 380_000, light: 300_000, near: 7, far: 18, pages: 4, loads: 8 },
  balanced: { fine: 150_000, light: 140_000, near: 4.5, far: 12, pages: 2, loads: 5 },
  simple: { fine: 30_000, light: 90_000, near: 2.5, far: 8, pages: 2, loads: 4 },
};

const PAGE = 2048;
const HD = 256;
/** Points du contour : objet rond (fin, léger, lointain) et côtés de la grille de l'objet souple (fin, léger). */
const RINGS = [12, 6, 4];
const SEGMENTS = [16, 9, 6];
const GRID = [12, 6];
const RING_TEXELS = RINGS[0] + RINGS[1] + RINGS[2];
const GRID_POINTS = (n: number) => (n + 1) * (n + 1);
const GRID_TEXELS = 2 * (GRID_POINTS(GRID[0]) + GRID_POINTS(GRID[1]));
const ROWS = 1024;
const SHAPES: Shape3d[] = ["box", "round", "soft"];
type Lod = 0 | 1 | 2;

/** Place dans une planche d'images : coin, taille (part de la planche), numéro de planche. */
type Tile = [number, number, number, number];

/** Article prêt à être posé : taille, matière, place de son image et de son contour. */
interface Ready extends Stored {
  key: string;
  item: ShelfItem;
  photo: PhotoState;
  /** Image en deux moitiés : le dessus, puis le côté. */
  topped: boolean;
  tile: number;
  slot: number;
  hd: number;
  carton: Ready | null;
}

/** Exemplaires d'un produit dans une case, déjà placés dans la scène. */
interface Group {
  id: number;
  art: Ready;
  shape: Shape3d;
  n: number;
  mats: Float32Array;
  rows: Uint8Array;
}

interface Placed {
  key: string;
  cell: ShelfCell;
  center: THREE.Vector3;
  groups: Group[];
  /** Étiquettes : le prix du moment (l'article préparé, lui, ne connaît que sa photo et sa forme). */
  tags: { item: ShelfItem; art: Ready; mat: THREE.Matrix4 }[];
  planks: { mat: THREE.Matrix4; color: number }[];
}

/** Produit retrouvé dans un rayon : sa place, pour le sortir de l'étagère. */
export interface FoundArticle {
  item: ShelfItem;
  matrix: THREE.Matrix4;
  /** Taille de l'exemplaire posé par rapport à la taille réelle. */
  scale: number;
  /** Côté ouvert du rayon, dans la scène. */
  outward: THREE.Vector3;
  /** Faux : rupture, la place est vide. */
  present: boolean;
}

export interface ShelfHooks {
  /** Quelque chose de nouveau est à dessiner ; `shadows` : les ombres changent aussi. */
  changed: (shadows: boolean) => void;
  /** Texte du prix sur l'étiquette. */
  price: (item: ShelfItem) => string;
  /** La vue bouge : la préparation prend moins de temps. */
  moving: () => boolean;
}

// ───────────────────────────── Planche d'images ─────────────────────────────

/** Texture remplie case par case, sans jamais renvoyer toute l'image à la carte graphique. */
class Atlas {
  readonly pages: THREE.FramebufferTexture[] = [];
  private free: number[] = [];
  private next = 0;
  private src: THREE.DataTexture;
  private dirty = new Set<number>();
  private pos = new THREE.Vector2();
  readonly canvas: HTMLCanvasElement;
  readonly g: CanvasRenderingContext2D;

  constructor(
    private renderer: THREE.WebGLRenderer,
    readonly cw: number,
    readonly ch: number,
    pages: number,
    anisotropy: number,
  ) {
    for (let i = 0; i < pages; i++) {
      const t = new THREE.FramebufferTexture(PAGE, PAGE);
      t.colorSpace = THREE.SRGBColorSpace;
      t.flipY = false;
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.anisotropy = anisotropy;
      this.pages.push(t);
    }
    this.src = new THREE.DataTexture(new Uint8Array(cw * ch * 4), cw, ch);
    this.canvas = document.createElement("canvas");
    this.canvas.width = cw;
    this.canvas.height = ch;
    this.g = this.canvas.getContext("2d", { willReadFrequently: true })!;
    this.g.imageSmoothingQuality = "high";
  }

  get perPage() {
    return Math.floor(PAGE / this.cw) * Math.floor(PAGE / this.ch);
  }

  alloc(): number {
    const f = this.free.pop();
    if (f !== undefined) return f;
    return this.next < this.perPage * this.pages.length ? this.next++ : -1;
  }

  release(i: number) {
    if (i >= 0) this.free.push(i);
  }

  rect(i: number, page = 0): Tile {
    const cols = Math.floor(PAGE / this.cw);
    const k = i % this.perPage;
    return [((k % cols) * this.cw) / PAGE, (Math.floor(k / cols) * this.ch) / PAGE, this.cw / PAGE, page + Math.floor(i / this.perPage)];
  }

  /** Envoie le contenu du canevas (ou ces points) dans la case i. */
  write(i: number, data?: Uint8ClampedArray) {
    const d = data ?? this.g.getImageData(0, 0, this.cw, this.ch).data;
    this.src.image.data = d as unknown as Uint8Array<ArrayBuffer>;
    const cols = Math.floor(PAGE / this.cw);
    const k = i % this.perPage;
    const p = Math.floor(i / this.perPage);
    this.pos.set((k % cols) * this.cw, Math.floor(k / cols) * this.ch);
    this.renderer.copyTextureToTexture(this.src, this.pages[p], null, this.pos);
    this.dirty.add(p);
  }

  /** Recalcule les versions réduites des planches modifiées (vues de loin), en une fois. */
  flush() {
    for (const p of this.dirty) {
      const t = this.pages[p];
      t.generateMipmaps = true;
      this.src.image = { data: new Uint8Array(4), width: 1, height: 1 };
      // Une copie d'un seul point, dans le coin inutilisé, déclenche le calcul.
      this.pos.set(PAGE - 1, PAGE - 1);
      this.renderer.copyTextureToTexture(this.src, t, null, this.pos);
      t.generateMipmaps = false;
    }
    this.src.image = { data: new Uint8Array(4), width: this.cw, height: this.ch };
    this.dirty.clear();
  }

  dispose() {
    this.pages.forEach((t) => t.dispose());
    this.src.dispose();
  }
}

// ───────────────────────────── Volumes et matières ─────────────────────────────

/** Boîte aux arêtes adoucies : 44 triangles, normales continues d'une face à l'autre. */
function boxUnit(bevel: boolean): THREE.BufferGeometry {
  if (!bevel) {
    const g = new THREE.BoxGeometry(1, 1, 1);
    remapSides(g);
    return g;
  }
  const b = 0.018;
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const add = (p: number[], n: number[], t: number[]) => {
    pos.push(...p);
    nor.push(...n);
    uv.push(...t);
    return pos.length / 3 - 1;
  };
  const uvOf = (p: number[], n: number[]) => {
    const [a, c, z] = p.map((v) => v + 0.5);
    if (n[0]) return [n[0] > 0 ? 0.995 - (1 - z) * 0.03 : 0.005 + (1 - z) * 0.03, c];
    if (n[1]) return [a, n[1] > 0 ? 0.995 - (1 - z) * 0.02 : 0.005 + (1 - z) * 0.02];
    return [n[2] > 0 ? a : 1 - a, c];
  };
  // Coin d'une face : signe sur chaque axe ; l'axe de la face est au bord, les deux autres en retrait.
  const corner = (axis: number, s: number[]) => {
    const p = s.map((v, i) => v * (i === axis ? 0.5 : 0.5 - b));
    const n = s.map((v, i) => (i === axis ? v : 0));
    return { p, n };
  };
  const tri = (a: number, c: number, d: number) => {
    const v = (i: number) => new THREE.Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    const A = v(a);
    const N = v(c).sub(A).cross(v(d).sub(A));
    // Vers l'extérieur : le centre de la boîte est l'origine.
    if (N.dot(A) >= 0) idx.push(a, c, d);
    else idx.push(a, d, c);
  };
  const face: Record<string, number> = {};
  for (let axis = 0; axis < 3; axis++)
    for (const s of [1, -1]) {
      const [u, v] = [0, 1, 2].filter((i) => i !== axis);
      const q: number[] = [];
      for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const sg = [0, 0, 0];
        sg[axis] = s;
        sg[u] = a;
        sg[v] = c;
        const { p, n } = corner(axis, sg);
        q.push((face[`${axis}|${sg}`] = add(p, n, uvOf(p, n))));
      }
      tri(q[0], q[1], q[2]);
      tri(q[0], q[2], q[3]);
    }
  // Arêtes : entre deux faces voisines. À l'arrière, la couleur du côté continue (pas de fil d'image).
  const at = (axis: number, sg: number[], like: number) => {
    const i = face[`${axis}|${sg}`];
    if (axis !== 2 || sg[2] > 0) return i;
    const k = face[`${like}|${sg}`];
    return add([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]], [nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]], [uv[k * 2], uv[k * 2 + 1]]);
  };
  for (let a = 0; a < 3; a++)
    for (let c = a + 1; c < 3; c++) {
      const t = 3 - a - c;
      for (const sa of [1, -1])
        for (const sc of [1, -1]) {
          const sg = (k: number) => {
            const r = [0, 0, 0];
            r[a] = sa;
            r[c] = sc;
            r[t] = k;
            return r;
          };
          const p = [at(a, sg(-1), c), at(a, sg(1), c), at(c, sg(1), a), at(c, sg(-1), a)];
          tri(p[0], p[1], p[2]);
          tri(p[0], p[2], p[3]);
        }
    }
  for (const x of [1, -1])
    for (const y of [1, -1])
      for (const z of [1, -1]) {
        const s = [x, y, z];
        tri(face[`0|${s}`], face[`1|${s}`], at(2, s, 0));
      }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** Côtés d'une boîte simple : fine bande du bord de la photo. */
function remapSides(g: THREE.BufferGeometry) {
  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i) + 0.5;
    if (Math.abs(nor.getX(i)) > 0.5) uv.setXY(i, nor.getX(i) > 0 ? 0.995 - (1 - z) * 0.03 : 0.005 + (1 - z) * 0.03, pos.getY(i) + 0.5);
    else if (Math.abs(nor.getY(i)) > 0.5) uv.setXY(i, pos.getX(i) + 0.5, nor.getY(i) > 0 ? 0.995 - (1 - z) * 0.02 : 0.005 + (1 - z) * 0.02);
  }
}

/** Objet rond : chaque point connaît sa hauteur (numéro) et son angle ; le rayon vient de la table des contours. */
function roundUnit(lod: Lod): THREE.BufferGeometry {
  const R = RINGS[lod];
  const S = SEGMENTS[lod];
  const base = lod === 0 ? 0 : lod === 1 ? RINGS[0] : RINGS[0] + RINGS[1];
  const pos: number[] = [];
  const ring: number[] = [];
  const idx: number[] = [];
  const row = (r: number, mul: number, cap: number) => {
    const first = pos.length / 3;
    for (let i = 0; i <= S; i++) {
      // Le raccord est à l'arrière.
      const a = (i / S) * Math.PI * 2 - Math.PI / 2;
      const x = Math.cos(a);
      pos.push(x, 0, Math.sin(a));
      ring.push(base + r, mul, cap, wrapU(x));
    }
    return first;
  };
  const band = (a: number, b: number) => {
    for (let i = 0; i < S; i++) idx.push(a + i, b + i, b + i + 1, a + i, b + i + 1, a + i + 1);
  };
  let prev = -1;
  for (let r = 0; r < R; r++) {
    const f = row(r, 1, 0);
    if (r) band(prev, f);
    prev = f;
  }
  const top = row(R - 1, 1, 1);
  const c = row(R - 1, 0, 1);
  for (let i = 0; i < S; i++) idx.push(top + i, c + i, top + i + 1);
  if (lod < 2) {
    const low = row(0, 1, -1);
    const d = row(0, 0, -1);
    for (let i = 0; i < S; i++) idx.push(low + i, low + i + 1, d + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aRing", new THREE.Float32BufferAttribute(ring, 4));
  g.setIndex(idx);
  return g;
}

/** Objet souple : deux faces en grille ; la table donne la place et le relief de chaque point. De loin : une carte. */
function softUnit(lod: Lod): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = lod === 2 ? 1 : GRID[lod];
  const base = lod === 1 ? GRID_POINTS(GRID[0]) : 0;
  const P = GRID_POINTS(n);
  for (const s of [1, -1])
    for (let k = 0; k < P; k++) {
      if (lod === 2) pos.push((k % 2) - 0.5, 0.5 - Math.floor(k / 2), s);
      else pos.push(base + k, 0, s);
    }
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      const [b, e, f] = [a + 1, a + n + 1, a + n + 2];
      idx.push(a, e, b, b, e, f, P + a, P + b, P + e, P + b, P + f, P + e);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

/** Étiquette de prix : un rectangle. */
function tagUnit(): THREE.BufferGeometry {
  return new THREE.PlaneGeometry(1, 1);
}

type Kind = Shape3d | "card" | "tag";

/** Programme commun aux volumes : forme lue dans la table, image prise dans la planche. */
function patch(m: THREE.Material, kind: Kind, pages: THREE.Texture[], table: THREE.Texture | null, inset: number, depth: boolean) {
  const uniforms: Record<string, { value: unknown }> = { gmTable: { value: table }, gmInset: { value: inset / PAGE } };
  pages.forEach((t, i) => (uniforms[`gmPage${i}`] = { value: t }));
  const head = `
attribute vec4 aTile;
attribute vec3 aLook;
varying vec2 vTile;
varying float vPage;
varying vec2 vLook;
uniform float gmInset;
${kind === "round" ? "attribute vec4 aRing;" : ""}
${kind === "round" || kind === "soft" ? "uniform highp sampler2D gmTable;" : ""}
vec3 gmPos; vec3 gmNor; vec2 gmUv;
void gmForm() {
  ${kind === "round" || kind === "soft" ? `int slot = int(aLook.z + 0.5); int col = slot / ${ROWS}; int line = slot - col * ${ROWS};` : ""}
  ${
    kind === "round"
      ? `vec4 p = texelFetch(gmTable, ivec2(int(aRing.x + 0.5) + col * ${RING_TEXELS}, line), 0);
  float r = p.y * aRing.y;
  gmPos = vec3(position.x * r, p.x - 0.5, position.z * r);
  gmNor = aRing.z == 0.0 ? vec3(position.x * p.z, p.w, position.z * p.z) : vec3(0.0, aRing.z, 0.0);
  gmUv = vec2(0.5 + aRing.w * r * 0.96, clamp(p.x, 0.004, 0.996));
  if (aLook.y > 1.5) gmUv = aRing.z > 0.5 ? vec2(0.5 + position.x * aRing.y * 0.488, 0.75 - position.z * aRing.y * 0.244) : vec2(gmUv.x, clamp(p.x * 0.5, 0.004, 0.49));`
      : kind === "soft"
        ? `int k = int(position.x + 0.5) * 2 + col * ${GRID_TEXELS};
  vec4 p = texelFetch(gmTable, ivec2(k, line), 0);
  vec3 n = texelFetch(gmTable, ivec2(k + 1, line), 0).xyz * 2.0 - 1.0;
  gmPos = vec3(p.x - 0.5, 0.5 - p.y, p.z * 0.5 * position.z);
  gmNor = vec3(n.xy, n.z * position.z);
  gmUv = vec2(p.x, 1.0 - p.y);`
        : kind === "card"
          ? `gmPos = vec3(position.xy, 0.0); gmNor = vec3(0.0, 0.0, position.z); gmUv = position.xy + 0.5;`
          : `gmPos = position; gmNor = normal; gmUv = uv;`
  }
  vec2 cell = ${kind === "tag" ? "vec2(aTile.z, aTile.z * 0.5)" : "vec2(aTile.z)"};
  vTile = aTile.xy + gmInset + vec2(gmUv.x, 1.0 - gmUv.y) * (cell - 2.0 * gmInset);
  vPage = aTile.w;
  vLook = vec2(aLook.x, aLook.y > 1.5 ? aLook.y - 2.0 : aLook.y);
}
`;
  const cut = kind === "soft" || kind === "card";
  const pick = pages.map((_, i) => `${i ? "else " : ""}${i < pages.length - 1 ? `if (vPage < ${i}.5) ` : ""}gmC = textureGrad(gmPage${i}, vTile, gmX, gmY);`).join("\n  ");
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>\n${head}`);
    if (depth) {
      s.vertexShader = s.vertexShader.replace("#include <begin_vertex>", "gmForm();\nvec3 transformed = gmPos;");
      return;
    }
    s.vertexShader = s.vertexShader
      .replace("#include <beginnormal_vertex>", "gmForm();\nvec3 objectNormal = gmNor;")
      .replace("#include <begin_vertex>", "vec3 transformed = gmPos;");
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>\nvarying vec2 vTile;\nvarying float vPage;\nvarying vec2 vLook;\n${pages.map((_, i) => `uniform sampler2D gmPage${i};`).join("\n")}`,
      )
      .replace("#include <map_fragment>", `vec4 gmC;\n  vec2 gmX = dFdx(vTile);\n  vec2 gmY = dFdy(vTile);\n  ${pick}\n  ${cut ? "if (gmC.a < 0.75) discard;" : ""}\n  diffuseColor.rgb *= gmC.rgb;`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = vLook.x;")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vLook.y;");
  };
  m.customProgramCacheKey = () => `gm-${kind}-${pages.length}-${depth}`;
}

/** Un volume dessiné autant de fois que nécessaire. */
class Layer {
  mesh: THREE.InstancedMesh | null = null;
  private tiles!: THREE.InstancedBufferAttribute;
  private looks!: THREE.InstancedBufferAttribute;
  private arts: Ready[] = [];
  private cap = 0;
  n = 0;

  constructor(
    private parent: THREE.Group,
    private geo: THREE.BufferGeometry,
    private mat: THREE.Material,
    private depth: THREE.Material | null,
    readonly tris = (geo.index ? geo.index.count : geo.attributes.position.count) / 3,
  ) {}

  begin(cap: number) {
    if (cap > this.cap) {
      this.drop();
      this.cap = Math.ceil(cap * 1.25) + 16;
      const g = this.geo.clone();
      this.tiles = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 4), 4);
      this.looks = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 3), 3);
      g.setAttribute("aTile", this.tiles);
      g.setAttribute("aLook", this.looks);
      const m = new THREE.InstancedMesh(g, this.mat, this.cap);
      m.frustumCulled = false;
      m.raycast = () => undefined;
      m.receiveShadow = true;
      if (this.depth) {
        m.castShadow = true;
        m.customDepthMaterial = this.depth;
      }
      this.mesh = m;
      this.parent.add(m);
    }
    this.n = 0;
    this.arts.length = 0;
  }

  add(mats: Float32Array, from: number, art: Ready) {
    (this.mesh!.instanceMatrix.array as Float32Array).set(mats.subarray(from, from + 16), this.n * 16);
    this.arts[this.n++] = art;
  }

  end(tileOf: (a: Ready) => Tile) {
    if (!this.mesh) return;
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.paint(tileOf);
  }

  /** Images et matières (après un changement de planche : photos fines des articles proches). */
  paint(tileOf: (a: Ready) => Tile) {
    if (!this.mesh) return;
    const t = this.tiles.array as Float32Array;
    const l = this.looks.array as Float32Array;
    let last: Ready | null = null;
    let tile: Tile = [0, 0, 0, 0];
    for (let i = 0; i < this.n; i++) {
      const a = this.arts[i];
      if (a !== last) tile = tileOf((last = a));
      t.set(tile, i * 4);
      const f = FINISH[a.matter];
      l[i * 3] = f.roughness;
      // Deux de plus : l'image de cet article a un dessus (lu par la carte graphique).
      l[i * 3 + 1] = f.metalness + (a.topped ? 2 : 0);
      l[i * 3 + 2] = a.slot;
    }
    this.tiles.needsUpdate = true;
    this.looks.needsUpdate = true;
  }

  private drop() {
    if (!this.mesh) return;
    this.parent.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.dispose();
    this.mesh = null;
  }

  dispose() {
    this.drop();
    this.cap = 0;
    this.geo.dispose();
    this.mat.dispose();
    this.depth?.dispose();
  }
}

// ───────────────────────────── Rayons ─────────────────────────────

const artKey = (i: ShelfItem) =>
  [i.id, i.image_id ?? 0, i.shape ?? "", i.height_cm ?? 0, i.name, i.category ?? "", i.parent_category ?? "", i.color ?? "", i.sugu_code ?? ""].join("|");

export class Shelves {
  readonly group = new THREE.Group();
  private atlas: Atlas | null = null;
  private tagAtlas: Atlas | null = null;
  private hd: Atlas | null = null;
  private rings: THREE.DataTexture | null = null;
  private grids: THREE.DataTexture | null = null;
  private layers: Record<Shape3d, Layer[]> | null = null;
  private tagLayer: Layer | null = null;
  private plankMesh: THREE.InstancedMesh | null = null;
  private slots: Record<"round" | "soft", { free: number[]; next: number; cap: number }> = { round: { free: [], next: 0, cap: 0 }, soft: { free: [], next: 0, cap: 0 } };
  private ready = new Map<string, Ready>();
  private tagTiles = new Map<string, number>();
  private placed = new Map<string, Placed>();
  private waiting: ShelfCell[] = [];
  private queue: string[] = [];
  private sources = new Map<string, ShelfItem>();
  private loaded: { key: string; img: HTMLImageElement | null }[] = [];
  private loading = 0;
  private timer = 0;
  private lastBuild = 0;
  /** Temps moyen de préparation d'un article (ms), et fin de la dernière. */
  private pace = 0;
  private lastAdmit = 0;
  /** Cases en attente de leurs photos : silhouettes pâles à la couleur des catégories. */
  private ghosts: THREE.InstancedMesh | null = null;
  private fresh = 0;
  /** Où se trouve chaque produit (milieu de ses cases). */
  private where = new Map<string, THREE.Vector3[]>();
  private eye = new THREE.Vector3(0, 2, 0);
  private lodEye = new THREE.Vector3(1e9, 0, 0);
  /** Exemplaire sorti du rayon (produit trouvé) : il n'est plus dessiné sur l'étagère. */
  private taken: { id: number; fixtureId: number; level: number; section: number } | null = null;
  private hdUsers: (Ready | null)[] = [];
  private hdJob = 0;
  private dead = false;
  private budget: Budget;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private detail: Detail,
    private hooks: ShelfHooks,
  ) {
    this.budget = BUDGET[detail];
  }

  /** Articles encore en préparation (photos à détourer). */
  get pending() {
    return this.queue.length + this.loading + this.loaded.length;
  }

  /** Nouveau contenu des rayons. Ce qui n'a pas changé est gardé tel quel. */
  set(cells: ShelfCell[], eye: THREE.Vector3) {
    this.eye.copy(eye);
    this.hdJob++;
    const need = new Map<string, ShelfItem>();
    let cartons = 0;
    this.where.clear();
    for (const c of cells) {
      const at = new THREE.Vector3(c.box.x, c.box.y, c.box.z).applyMatrix4(c.matrix);
      for (const i of c.items) {
        const k = artKey(i);
        need.set(k, i);
        const seen = this.where.get(k);
        if (seen) seen.push(at);
        else this.where.set(k, [at]);
        if (c.box.kind === "carton" || c.box.kind === "pallet") cartons++;
      }
    }
    this.prepare(need.size + cartons);
    for (const [k, a] of this.ready) if (!need.has(k)) this.forget(a);
    this.sources = need;
    this.queue = [...need.keys()].filter((k) => !this.ready.has(k));
    this.loaded = this.loaded.filter((l) => need.has(l.key) && !this.ready.has(l.key));
    const inHand = new Set(this.loaded.map((l) => l.key));
    this.queue = this.queue.filter((k) => !inHand.has(k));
    const old = this.placed;
    this.placed = new Map();
    this.waiting = [];
    for (const c of cells) {
      const key = this.cellKey(c);
      const p = old.get(key);
      const alive = (a: Ready) => {
        const r = this.ready.get(a.key);
        return r === a || (!!r && r.carton === a);
      };
      if (p && p.groups.every((g) => alive(g.art))) this.placed.set(key, p);
      else this.waiting.push(c);
    }
    this.nearestFirst();
    this.settle();
    this.build(true);
    this.schedule();
  }

  /** Les produits les plus proches de la caméra sont préparés en premier. */
  private nearestFirst() {
    if (this.queue.length < 2) return;
    const d = new Map(this.queue.map((k) => [k, Math.min(...(this.where.get(k) ?? []).map((p) => p.distanceToSquared(this.eye)))]));
    this.queue.sort((a, b) => d.get(a)! - d.get(b)!);
  }

  /** Caméra : décide des articles dessinés finement (appelé à chaque image, ne fait rien tant qu'elle bouge peu). */
  look(eye: THREE.Vector3) {
    this.eye.copy(eye);
    if (this.lodEye.distanceTo(eye) > Math.max(0.8, eye.y * 0.12) && (this.placed.size || this.queue.length)) {
      this.nearestFirst();
      this.build(false);
    }
  }

  /** Sort un exemplaire du rayon (null : le remet) et donne sa place. */
  take(id: number | null, at?: { fixtureId: number; level?: number | null; section?: number | null }): FoundArticle | null {
    const before = this.taken;
    this.taken = null;
    let found: FoundArticle | null = null;
    if (id !== null) {
      const list = [...this.placed.values()].filter((p) => p.groups.some((g) => g.id === id) || p.tags.some((t) => t.item.id === id));
      const p =
        list.find((q) => q.cell.fixtureId === at?.fixtureId && q.cell.level === at.level && q.cell.section === at.section) ??
        list.find((q) => q.cell.fixtureId === at?.fixtureId) ??
        (at ? undefined : list[0]);
      if (p) {
        const g = p.groups.find((x) => x.id === id && x.n > 0);
        const c = p.cell;
        const outward = new THREE.Vector3(0, 0, c.box.facing).transformDirection(c.matrix);
        const item = c.items.find((i) => i.id === id)!;
        const m = new THREE.Matrix4();
        if (g) {
          m.fromArray(g.mats, 0);
          const s = new THREE.Vector3().setFromMatrixScale(m);
          found = { item, matrix: m, scale: g.art === this.ready.get(artKey(item)) ? s.y / g.art.h : 1, outward, present: true };
          this.taken = { id, fixtureId: c.fixtureId, level: c.level, section: c.section };
        } else {
          const t = p.tags.find((x) => x.item.id === id);
          if (t) m.setPosition(new THREE.Vector3().setFromMatrixPosition(t.mat).add(new THREE.Vector3(0, 0.12, 0)));
          found = { item, matrix: m, scale: 1, outward, present: false };
        }
      }
    }
    if (before || this.taken) this.build(true);
    return found;
  }

  /** Vue arrêtée : les articles proches reçoivent une image plus fine. */
  sharpen(camera: THREE.PerspectiveCamera, viewHeight: number) {
    if (!this.atlas || this.detail === "simple" || this.dead) return;
    const job = ++this.hdJob;
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const scale = viewHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const v = new THREE.Vector3();
    const want = new Map<Ready, number>();
    for (const p of this.placed.values()) {
      if (p.center.distanceTo(camera.position) > 6) continue;
      for (const g of p.groups) {
        if (!g.n) continue;
        v.set(g.mats[12], g.mats[13], g.mats[14]);
        if (!frustum.containsPoint(v)) continue;
        const px = (g.art.h / Math.max(0.2, v.distanceTo(camera.position))) * scale;
        if (px > this.atlas.cw * 0.85) want.set(g.art, Math.max(px, want.get(g.art) ?? 0));
      }
    }
    const list = [...want.keys()].sort((a, b) => want.get(b)! - want.get(a)!);
    if (!list.length) return;
    if (!this.hd) {
      this.hd = new Atlas(this.renderer, HD, HD, 1, this.aniso);
      this.bindHd();
    }
    list.length = Math.min(list.length, this.hd.perPage);
    const keep = new Set(list);
    const todo = list.filter((a) => a.hd < 0);
    const next = async () => {
      let changed = false;
      for (const a of todo) {
        if (job !== this.hdJob || this.dead) break;
        const img = a.item.image_id && a.photo !== "none" ? await loadPhoto(a.item.image_id, 320) : null;
        if (job !== this.hdJob || this.dead) break;
        let slot = this.hdUsers.findIndex((u) => !u || !keep.has(u));
        if (slot < 0) slot = this.hdUsers.length;
        if (slot >= this.hd!.perPage) break;
        const old = this.hdUsers[slot];
        if (old) old.hd = -1;
        this.hdUsers[slot] = a;
        this.drawHd(a, img, slot);
        a.hd = slot;
        changed = true;
        // Un article à la fois, puis la main est rendue à l'écran.
        await new Promise((r) => window.setTimeout(r, 0));
      }
      if (!changed || this.dead) return;
      this.hd!.flush();
      this.paint();
      this.hooks.changed(false);
    };
    void next();
  }

  dispose() {
    this.dead = true;
    window.clearTimeout(this.timer);
    this.reset();
    this.hd?.dispose();
    this.hd = null;
  }

  // ───────────── Préparation ─────────────

  private get aniso() {
    return Math.min(this.detail === "realistic" ? 8 : 2, this.renderer.capabilities.getMaxAnisotropy());
  }

  /** Planches et tables assez grandes pour tous les produits du niveau. */
  private prepare(count: number) {
    const px = [128, 64, 32].find((c) => count <= this.budget.pages * Math.floor(PAGE / c) ** 2) ?? 32;
    const max = this.budget.pages * Math.floor(PAGE / px) ** 2;
    if (this.atlas && this.atlas.cw === px && this.slots.round.cap >= Math.min(count, max)) return;
    this.reset();
    const pages = Math.min(this.budget.pages, Math.max(1, Math.ceil((count * 1.15) / Math.floor(PAGE / px) ** 2)));
    this.atlas = new Atlas(this.renderer, px, px, pages, this.aniso);
    const tagW = count <= 128 ? 256 : 128;
    this.tagAtlas = new Atlas(this.renderer, tagW, tagW / 2, Math.min(this.budget.pages, Math.max(1, Math.ceil((count * 1.15) / (Math.floor(PAGE / tagW) * Math.floor(PAGE / (tagW / 2)))))), this.aniso);
    const cap = Math.min(max, Math.ceil(count * 1.15) + 8);
    for (const k of ["round", "soft"] as const) this.slots[k] = { free: [], next: 0, cap };
    const cols = Math.ceil(cap / ROWS);
    const rows = Math.min(ROWS, cap);
    this.rings = new THREE.DataTexture(new Float32Array(RING_TEXELS * cols * rows * 4), RING_TEXELS * cols, rows, THREE.RGBAFormat, THREE.FloatType);
    this.grids = new THREE.DataTexture(new Uint8Array(GRID_TEXELS * cols * rows * 4), GRID_TEXELS * cols, rows);
    this.rings.needsUpdate = this.grids.needsUpdate = true;
    this.makeLayers();
  }

  private makeLayers() {
    const pages = [...this.atlas!.pages];
    if (this.hd) pages.push(...this.hd.pages);
    const light = this.detail === "simple";
    const make = (kind: Kind, list: THREE.Texture[], table: THREE.Texture | null, side: THREE.Side = THREE.FrontSide) => {
      const m = light ? new THREE.MeshLambertMaterial({ side }) : new THREE.MeshStandardMaterial({ side });
      patch(m, kind, list, table, kind === "tag" ? 0.5 : 1.5, false);
      return m;
    };
    const depth = (kind: Kind, table: THREE.Texture | null) => {
      if (light) return null;
      const m = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
      patch(m, kind, [], table, 0, true);
      return m;
    };
    this.layers = {
      box: ([0, 1, 2] as Lod[]).map((l) => new Layer(this.group, boxUnit(l === 0 && !light), make("box", pages, null), depth("box", null))),
      round: ([0, 1, 2] as Lod[]).map((l) => new Layer(this.group, roundUnit(l), make("round", pages, this.rings), depth("round", this.rings))),
      soft: ([0, 1, 2] as Lod[]).map((l) => {
        const kind: Kind = l === 2 ? "card" : "soft";
        return new Layer(this.group, softUnit(l), make(kind, pages, this.grids), depth(kind, this.grids));
      }),
    };
    this.tagLayer = new Layer(this.group, tagUnit(), make("tag", this.tagAtlas!.pages, null), null);
  }

  /** Ajoute la planche des images fines aux matières. */
  private bindHd() {
    if (!this.layers) return;
    for (const s of SHAPES) this.layers[s].forEach((l) => l.dispose());
    this.tagLayer?.dispose();
    this.makeLayers();
    this.build(false);
  }

  private reset() {
    if (this.layers) for (const s of SHAPES) this.layers[s].forEach((l) => l.dispose());
    this.layers = null;
    this.tagLayer?.dispose();
    this.tagLayer = null;
    this.atlas?.dispose();
    this.tagAtlas?.dispose();
    this.rings?.dispose();
    this.grids?.dispose();
    this.atlas = this.tagAtlas = null;
    this.rings = this.grids = null;
    this.plankMesh = this.drop(this.plankMesh);
    this.ghosts = this.drop(this.ghosts);
    this.ready.clear();
    this.tagTiles.clear();
    this.placed.clear();
    this.hdUsers = [];
  }

  private forget(a: Ready) {
    this.ready.delete(a.key);
    for (const x of [a, a.carton]) {
      if (!x) continue;
      this.atlas?.release(x.tile);
      if (x.slot >= 0 && x.shape !== "box") this.slots[x.shape].free.push(x.slot);
    }
    const u = this.hdUsers.indexOf(a);
    if (u >= 0) this.hdUsers[u] = null;
  }

  private schedule(ms = 0) {
    if (this.timer || this.dead) return;
    this.timer = window.setTimeout(this.work, ms);
  }

  /** Une tranche de préparation : quelques millisecondes, puis la main est rendue à l'écran. */
  private work = () => {
    this.timer = 0;
    if (this.dead || !this.atlas) return;
    const moving = this.hooks.moving();
    const start = performance.now();
    // Appareil lent et vue en mouvement : un seul article de temps en temps, pour ne pas la saccader.
    const slow = moving && this.pace > 9;
    if (slow && start - this.lastAdmit < 250) return this.schedule(80);
    const end = start + (slow ? 0.1 : moving ? 5 : 14);
    while (this.queue.length && this.loading < this.budget.loads && this.loaded.length < this.budget.loads * 2) {
      const key = this.queue.shift()!;
      const item = this.sources.get(key);
      if (!item) continue;
      if (!item.image_id) {
        this.loaded.push({ key, img: null });
        continue;
      }
      this.loading++;
      void loadPhoto(item.image_id, 160).then((img) => {
        this.loading--;
        if (this.dead) return;
        if (this.sources.has(key)) this.loaded.push({ key, img });
        this.schedule();
      });
    }
    while (this.loaded.length && performance.now() < end) {
      const { key, img } = this.loaded.shift()!;
      const item = this.sources.get(key);
      if (item && !this.ready.has(key)) {
        const t = performance.now();
        this.admit(key, item, img);
        this.lastAdmit = performance.now();
        this.pace += (this.lastAdmit - t - this.pace) * 0.1;
      }
      this.fresh++;
    }
    const idle = !this.queue.length && !this.loading && !this.loaded.length;
    const wait = Math.min(1500, 250 + this.placed.size * 1.5);
    if (this.fresh && (idle || performance.now() - this.lastBuild > wait)) {
      this.fresh = 0;
      this.settle();
      this.build(true);
    }
    if (!idle && (this.loaded.length || (this.queue.length && this.loading < this.budget.loads))) this.schedule(moving ? 24 : 2);
  };

  /** Photo reçue : découpe, volume, image dans la planche. */
  private admit(key: string, item: ShelfItem, img: HTMLImageElement | null) {
    const cut = img ? cutImage(img, 160, item.image_id) : null;
    const a = makeArticle({ ...item, shape: item.shape, height_cm: item.height_cm }, cut, 128);
    const tile = this.atlas!.alloc();
    this.draw(this.atlas!, a.face, a.shape === "soft", a.loose);
    if (tile >= 0) this.atlas!.write(tile);
    const r: Ready = { key, item, id: item.id, shape: a.shape, w: a.w, h: a.h, d: a.d, matter: a.matter, loose: a.loose, lies: a.lies, topped: a.topped, photo: a.photo, tile, slot: this.contour(a), hd: -1, carton: null };
    this.ready.set(key, r);
  }

  /** Carton de réserve : le produit imprimé sur une étiquette. */
  private cartonOf(a: Ready): Ready {
    if (a.carton) return a.carton;
    const at = this.atlas!;
    const tile = at.alloc();
    if (tile >= 0) {
      const { g, cw } = at;
      g.fillStyle = "#c39a6b";
      g.fillRect(0, 0, cw, cw);
      g.fillStyle = "#b58a5a";
      g.fillRect(0, cw * 0.47, cw, cw * 0.05);
      g.fillStyle = "#fbfaf6";
      g.fillRect(cw * 0.2, cw * 0.2, cw * 0.6, cw * 0.62);
      g.fillStyle = "#1f2937";
      wrapText(g, a.item.name, cw / 2, cw * 0.51, cw * 0.54, cw * 0.54);
      at.write(tile);
    }
    a.carton = { ...a, id: a.id, shape: "box", w: 0.4, h: 0.28, d: 0.3, matter: "card", loose: false, lies: false, topped: false, tile, slot: -1, hd: -1, carton: null };
    return a.carton;
  }

  /** Dessine une découpe dans le canevas de la planche ; hors de l'article souple, l'image est marquée « vide ». */
  private draw(at: Atlas, face: Cutout, cut: boolean, loose: boolean) {
    const { g, cw, ch } = at;
    if (loose) {
      // Fruits et légumes, vus de tous les côtés : l'image est prise un peu à l'intérieur du contour.
      g.drawImage(face.image, face.w * 0.07, face.h * 0.07, face.w * 0.86, face.h * 0.86, 0, 0, cw, ch);
      return;
    }
    g.drawImage(face.image, 0, 0, cw, ch);
    if (!cut) return;
    const img = g.getImageData(0, 0, cw, ch);
    this.stamp(img.data, face, cw, ch);
    g.putImageData(img, 0, 0);
  }

  private stamp(d: Uint8ClampedArray, face: Cutout, cw: number, ch: number) {
    for (let y = 0, i = 3; y < ch; y++) {
      const row = Math.floor(((y + 0.5) * face.h) / ch) * face.w;
      for (let x = 0; x < cw; x++, i += 4) d[i] = face.mask[row + Math.floor(((x + 0.5) * face.w) / cw)] ? 255 : 128;
    }
  }

  /** Contour d'un article dans la table lue par la carte graphique ; renvoie sa ligne (-1 : boîte). */
  private contour(a: Article): number {
    if (a.shape === "box") return -1;
    const s = this.slots[a.shape];
    const slot = s.free.pop() ?? (s.next < s.cap ? s.next++ : -1);
    if (slot < 0) return 0;
    const col = Math.floor(slot / ROWS);
    const line = slot - col * ROWS;
    if (a.shape === "round") {
      const t = this.rings!;
      const data = t.image.data as unknown as Float32Array;
      let at = (line * t.image.width + col * RING_TEXELS) * 4;
      for (const R of RINGS) {
        const p = profile(a.face, 0.003, R);
        while (p.length < R) p.push(p[p.length - 1]);
        for (let i = 0; i < R; i++) {
          // Normale : moyenne des deux pentes voisines, la plus longue compte le plus.
          let nr = 0;
          let ny = 0;
          for (const [u, v] of [[i - 1, i], [i, i + 1]]) {
            if (u < 0 || v >= R) continue;
            const dy = p[v].y - p[u].y;
            const dr = p[v].r - p[u].r;
            nr += dy * a.h;
            ny -= dr * a.h;
          }
          const n = Math.hypot(nr, ny) || 1;
          data[at++] = p[i].y;
          data[at++] = p[i].r;
          data[at++] = nr || ny ? nr / n : 1;
          data[at++] = ny / n;
        }
      }
      t.needsUpdate = true;
    } else {
      const t = this.grids!;
      const data = t.image.data as unknown as Uint8Array;
      let at = (line * t.image.width + col * GRID_TEXELS) * 4;
      for (const n of GRID) {
        const p = reliefPoints(a.face, n, n, a.matter);
        const k = (i: number, j: number) => p[Math.min(n, Math.max(0, j)) * (n + 1) + Math.min(n, Math.max(0, i))];
        for (let j = 0; j <= n; j++)
          for (let i = 0; i <= n; i++) {
            const c = k(i, j);
            const [l, r, u, d] = [k(i - 1, j), k(i + 1, j), k(i, j - 1), k(i, j + 1)];
            // Pente du relief (repère unité : x vers la droite, y vers le haut, relief de 0 à 0,5).
            const dx = (r.z - l.z) / 2 / Math.max(0.02, r.x - l.x);
            const dy = (d.z - u.z) / 2 / Math.max(0.02, d.y - u.y);
            const len = Math.hypot(dx, dy, 1);
            data[at++] = Math.round(c.x * 255);
            data[at++] = Math.round(c.y * 255);
            data[at++] = Math.round(c.z * 255);
            data[at++] = 255;
            data[at++] = Math.round((-dx / len) * 127.5 + 127.5);
            data[at++] = Math.round((dy / len) * 127.5 + 127.5);
            data[at++] = Math.round(127.5 / len + 127.5);
            data[at++] = 255;
          }
      }
      t.needsUpdate = true;
    }
    return slot;
  }

  /** Image fine d'un article proche. */
  private drawHd(a: Ready, img: HTMLImageElement | null, slot: number) {
    const at = this.hd!;
    const cut = img ? cutImage(img, 160) : null;
    const art = makeArticle(a.item, cut, HD);
    const cutOut = a.shape === "soft";
    if (!cut?.ok || !img || a.loose || a.topped) {
      this.draw(at, art.face, cutOut, a.loose);
      at.write(slot);
      return;
    }
    // Couleurs prolongées de la petite découpe dessous, photo plus fine dessus, là où est l'article.
    const { g, cw } = at;
    g.drawImage(cut.image, 0, 0, cw, cw);
    const base = g.getImageData(0, 0, cw, cw);
    const [fx, fy, fw, fh] = cut.frame;
    g.drawImage(img, fx * img.naturalWidth, fy * img.naturalHeight, fw * img.naturalWidth, fh * img.naturalHeight, 0, 0, cw, cw);
    const fine = g.getImageData(0, 0, cw, cw).data;
    const { mask, w, h } = cut;
    for (let y = 0, i = 0; y < cw; y++)
      for (let x = 0; x < cw; x++, i += 4) {
        const u = Math.min(w - 1.001, Math.max(0, ((x + 0.5) * w) / cw - 0.5));
        const v = Math.min(h - 1.001, Math.max(0, ((y + 0.5) * h) / cw - 0.5));
        const x0 = Math.floor(u);
        const y0 = Math.floor(v);
        const p = y0 * w + x0;
        const du = u - x0;
        const dv = v - y0;
        const x1 = x0 < w - 1 ? 1 : 0;
        const y1 = y0 < h - 1 ? w : 0;
        const m = (mask[p] * (1 - du) + mask[p + x1] * du) * (1 - dv) + (mask[p + y1] * (1 - du) + mask[p + y1 + x1] * du) * dv;
        if (m > 0.7) {
          base.data[i] = fine[i];
          base.data[i + 1] = fine[i + 1];
          base.data[i + 2] = fine[i + 2];
        }
        base.data[i + 3] = !cutOut || m > 0.5 ? 255 : 128;
      }
    at.write(slot, base.data);
  }

  private tagOf(item: ShelfItem): number {
    const price = this.hooks.price(item);
    const key = `${item.id}|${item.name}|${price}`;
    const hit = this.tagTiles.get(key);
    if (hit !== undefined) return hit;
    const at = this.tagAtlas!;
    let i = at.alloc();
    if (i < 0) {
      // Planche pleine : les étiquettes les plus anciennes laissent leur place.
      const [old, slot] = this.tagTiles.entries().next().value as [string, number];
      this.tagTiles.delete(old);
      i = slot;
    }
    const { g, cw, ch } = at;
    g.fillStyle = "#fffef5";
    g.fillRect(0, 0, cw, ch);
    g.fillStyle = "#facc15";
    g.fillRect(0, 0, cw, ch * 0.07);
    g.fillStyle = "#334155";
    wrapText(g, item.name, cw / 2, ch * 0.27, cw * 0.94, ch * 0.34, 600);
    g.fillStyle = "#0f172a";
    wrapText(g, price.replace(/\s/g, "\u00a0"), cw / 2, ch * 0.7, cw * 0.94, ch * 0.5, 800);
    at.write(i);
    this.tagTiles.set(key, i);
    return i;
  }

  // ───────────── Pose ─────────────

  private cellKey(c: ShelfCell): string {
    const b = c.box;
    return [c.fixtureId, c.level, c.section, c.seed, b.x, b.y, b.z, b.w, b.h, b.d, b.kind, b.facing, b.tilt ?? 0, c.matrix.elements.map((v) => Math.round(v * 1000)).join(","), c.items.map((i) => `${artKey(i)}|${this.shown(i)}|${i.price}`).join(";")].join("/");
  }

  /** Quantité à montrer ici : le stock, partagé entre les emplacements du produit (le principal d'abord). */
  private shown(i: ShelfItem): number {
    if (i.stock === undefined || i.stock === null) return Infinity;
    const stock = Math.max(0, Math.ceil(i.stock - 1e-6));
    const places = this.places.get(i.id) ?? 1;
    if (places < 2) return stock;
    const other = Math.floor(stock / (places + 1));
    return i.primary ? stock - (places - 1) * other : other;
  }

  private places = new Map<number, number>();

  /** Nombre d'emplacements de chaque produit (à donner avant `set`). */
  setPlaces(places: Map<number, number>) {
    this.places = places;
  }

  /** Pose les cases dont tous les produits sont prêts. */
  private settle() {
    const rest: ShelfCell[] = [];
    for (const c of this.waiting) {
      const arts = c.items.map((i) => this.ready.get(artKey(i)));
      if (arts.some((a) => !a)) rest.push(c);
      else {
        const p = this.pose(c, arts as Ready[]);
        this.placed.set(p.key, p);
      }
    }
    this.waiting = rest;
  }

  private pose(cell: ShelfCell, arts: Ready[]): Placed {
    const { spots, planks } = layoutCell(cell.box, arts, cell.seed);
    const byId = new Map(arts.map((a, i) => [a.id, { art: a, item: cell.items[i] }]));
    const groups: Group[] = [];
    const tags: Placed["tags"] = [];
    const q = new THREE.Quaternion();
    const e = new THREE.Euler(0, 0, 0, "YXZ");
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    const s = new THREE.Vector3();
    for (const spot of spots as Spot[]) {
      const { art, item } = byId.get(spot.id)!;
      const n = Math.min(spot.poses.length, Math.ceil(this.shown(item) / spot.per));
      const list: Pose[] = spot.poses.slice(0, n);
      const drawn = list[0]?.carton ? this.cartonOf(art) : art;
      const mats = new Float32Array(list.length * 16);
      const rows = new Uint8Array(list.length);
      list.forEach((p, i) => {
        q.setFromEuler(e.set(p.pitch, p.yaw, p.roll));
        m.compose(v.set(p.x, p.y, p.z), q, s.set(drawn.w * p.s, drawn.h * p.s, drawn.d * p.s)).premultiply(cell.matrix);
        m.toArray(mats, i * 16);
        rows[i] = p.row;
      });
      groups.push({ id: spot.id, art: drawn, shape: drawn.shape, n: list.length, mats, rows });
      if (spot.tag) {
        const t = spot.tag;
        q.setFromEuler(e.set(0, t.facing === 1 ? 0 : Math.PI, 0));
        tags.push({ item, art, mat: new THREE.Matrix4().compose(v.set(t.x, t.y, t.z), q, s.set(t.w, t.w / 2, 1)).premultiply(cell.matrix) });
      }
    }
    const boards: Placed["planks"] = planks.map((p) => ({ mat: new THREE.Matrix4().compose(v.set(p.x, p.y, p.z), q.identity(), s.set(p.w, 0.006, p.d)).premultiply(cell.matrix), color: 0xf4f6f8 }));
    if (cell.box.kind === "pallet") {
      for (const it of cellItems(cell.box, 1, cell.seed))
        if (it.material === "pallet") boards.push({ mat: new THREE.Matrix4().compose(v.set(it.x, it.y, it.z), q.identity(), s.set(it.sx, it.sy, it.sz)).premultiply(cell.matrix), color: 0xc9a46a });
    }
    return { key: this.cellKey(cell), cell, center: new THREE.Vector3(cell.box.x, cell.box.y, cell.box.z).applyMatrix4(cell.matrix), groups, tags, planks: boards };
  }

  // ───────────── Dessin ─────────────

  private tileOf = (a: Ready): Tile => (a.hd >= 0 && this.hd ? this.hd.rect(a.hd, this.atlas!.pages.length) : this.atlas!.rect(Math.max(0, a.tile)));

  /** Choisit le détail de chaque case selon sa distance et le budget, puis remplit les dessins. */
  private build(shadows: boolean) {
    if (!this.layers || !this.atlas) return;
    this.lastBuild = performance.now();
    this.lodEye.copy(this.eye);
    const L = this.layers;
    const B = this.budget;
    const cells = [...this.placed.values()].map((p) => ({ p, d: p.center.distanceTo(this.eye) })).sort((a, b) => a.d - b.d);
    let fine = B.fine;
    let light = B.light;
    const picks: { g: Group; lod: Lod; rows: number; skip: number }[] = [];
    const caps: Record<Shape3d, number[]> = { box: [0, 0, 0], round: [0, 0, 0], soft: [0, 0, 0] };
    const count = (g: Group, rows: number) => {
      let n = 0;
      for (let i = 0; i < g.n; i++) if (g.rows[i] < rows) n++;
      return n;
    };
    let tagCount = 0;
    for (const { p, d } of cells) {
      const t = this.taken;
      const here = !!t && p.cell.fixtureId === t.fixtureId && p.cell.level === t.level && p.cell.section === t.section;
      if (d < B.far) tagCount += p.tags.length;
      for (const g of p.groups) {
        if (!g.n) continue;
        let lod: Lod = 2;
        let rows = 1;
        if (d < B.near && fine > 0) {
          rows = 4;
          lod = 0;
          fine -= count(g, rows) * L[g.shape][0].tris;
        } else if (d < B.far && light > 0) {
          rows = 2;
          lod = 1;
          light -= count(g, rows) * L[g.shape][1].tris;
        }
        // De loin, un tas de fruits garde son relief (une carte plate se verrait d'en haut).
        if (lod === 2 && g.art.loose) lod = 1;
        const skip = here && g.id === t!.id ? 0 : -1;
        picks.push({ g, lod, rows, skip });
        caps[g.shape][lod] += count(g, rows);
      }
    }
    for (const s of SHAPES) L[s].forEach((l, i) => l.begin(caps[s][i]));
    for (const { g, lod, rows, skip } of picks) {
      const layer = L[g.shape][lod];
      for (let i = 0; i < g.n; i++) if (g.rows[i] < rows && i !== skip) layer.add(g.mats, i * 16, g.art);
    }
    for (const s of SHAPES) L[s].forEach((l) => l.end(this.tileOf));
    // Étiquettes de prix : inutiles de très loin.
    const tl = this.tagLayer!;
    tl.begin(tagCount);
    const tiles = new Map<Ready, Tile>();
    const buf = new Float32Array(16);
    for (const { p, d } of cells) {
      if (d >= B.far) break;
      for (const t of p.tags) {
        if (!tiles.has(t.art)) tiles.set(t.art, this.tagAtlas!.rect(this.tagOf(t.item)));
        t.mat.toArray(buf);
        tl.add(buf, 0, t.art);
      }
    }
    tl.end((a) => tiles.get(a)!);
    this.planks();
    this.haunt();
    this.atlas.flush();
    this.tagAtlas!.flush();
    this.hooks.changed(shadows);
  }

  private paint() {
    if (this.layers) for (const s of SHAPES) this.layers[s].forEach((l) => l.paint(this.tileOf));
  }

  private planks() {
    const list = [...this.placed.values()].flatMap((p) => p.planks);
    const c = new THREE.Color();
    this.plankMesh = this.boxes(this.plankMesh, list.length, this.detail !== "simple", (m) => {
      list.forEach((p, i) => {
        m.setMatrixAt(i, p.mat);
        m.setColorAt(i, c.setHex(p.color));
      });
    });
  }

  /** Cases dont les photos ne sont pas encore prêtes : le rayon paraît garni dès l'ouverture. */
  private haunt() {
    const list: { mat: THREE.Matrix4; color: string }[] = [];
    const q = new THREE.Quaternion();
    for (const c of this.waiting) {
      const items = c.items.filter((i) => (i.stock ?? 1) > 0);
      if (!items.length || c.box.kind === "tag") continue;
      cellItems(c.box, Math.min(3, items.length), c.seed).forEach((it, k) => {
        if (it.material === "pallet") return;
        const color = it.material === "carton" ? "#b98b5a" : (items[k % items.length].color ?? "#94a3b8");
        list.push({ mat: new THREE.Matrix4().compose(new THREE.Vector3(it.x, it.y, it.z), q, new THREE.Vector3(it.sx, it.sy, it.sz)).premultiply(c.matrix), color });
      });
    }
    const c = new THREE.Color();
    const pale = new THREE.Color("#e8ebef");
    this.ghosts = this.boxes(this.ghosts, list.length, false, (m) => {
      list.forEach((g, i) => {
        m.setMatrixAt(i, g.mat);
        m.setColorAt(i, c.set(/^#[0-9a-f]{6}$/i.test(g.color) ? g.color : "#94a3b8").lerp(pale, 0.55));
      });
    });
  }

  /** Boîtes simples d'une couleur chacune, dans un seul dessin (agrandi au besoin). */
  private boxes(mesh: THREE.InstancedMesh | null, n: number, shadow: boolean, fill: (m: THREE.InstancedMesh) => void): THREE.InstancedMesh | null {
    if (!n) return this.drop(mesh);
    let m = mesh;
    if (!m || m.instanceMatrix.count < n) {
      this.drop(m);
      const mat = this.detail === "simple" ? new THREE.MeshLambertMaterial() : new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.03 });
      m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, Math.ceil(n * 1.3) + 8);
      m.castShadow = shadow;
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.raycast = () => undefined;
      this.group.add(m);
    }
    fill(m);
    m.count = n;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    return m;
  }

  private drop(m: THREE.InstancedMesh | null): null {
    if (m) {
      this.group.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      m.dispose();
    }
    return null;
  }
}
