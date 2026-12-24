// Un produit → un article en 3D : sa forme (choisie, attendue ou devinée sur la photo), sa taille, son image et
// son volume. Boîte : la photo devant, les côtés prolongés avec les couleurs du bord. Bouteille et conserve :
// la silhouette tournée autour de son axe. Souple : la silhouette gonflée. Tout est fait sur l'appareil.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { Shape3d } from "../../types";
import { mediaUrl } from "../../lib/media";
import { CutMemo, cutOut, distances, type Cutout } from "./cutout";
import type { Food } from "./foods";
import { paintFood } from "./foodPaint";
import { articleSpec, type ArticleInfo, type Matter } from "./shapes";
import { shade } from "./materials";

/** Photo : bonne, à reprendre (fond chargé, article trop petit) ou absente. */
export type PhotoState = "good" | "redo" | "none";

export interface Article {
  shape: Shape3d;
  /** Taille réelle, en mètres. */
  w: number;
  h: number;
  d: number;
  matter: Matter;
  loose: boolean;
  /** Vu d'en haut (gâteau, tarte, pizza, assiette) : le haut de l'image est le dessus, le bas est le côté. */
  topped: boolean;
  /** Posé à plat (croissant, beignet, chausson). */
  lies: boolean;
  photo: PhotoState;
  /** Image de la face et silhouette (photo détourée, ou emballage neutre dessiné). */
  face: Cutout;
}

export interface ArticleSource extends ArticleInfo {
  color?: string | null;
}

/** Reflets par matière : rugosité, métal, vernis. */
export const FINISH: Record<Matter, { roughness: number; metalness: number; coat: number }> = {
  plastic: { roughness: 0.32, metalness: 0, coat: 0.5 },
  metal: { roughness: 0.34, metalness: 0.18, coat: 0.35 },
  card: { roughness: 0.52, metalness: 0, coat: 0.15 },
  glass: { roughness: 0.14, metalness: 0.02, coat: 1 },
  soft: { roughness: 0.42, metalness: 0, coat: 0.25 },
  cloth: { roughness: 0.95, metalness: 0, coat: 0 },
  natural: { roughness: 0.55, metalness: 0, coat: 0 },
  glaze: { roughness: 0.3, metalness: 0, coat: 0.45 },
};

/** Forme devinée sur la photo seule (le nom et la catégorie passent devant). */
export function guessShape(c: CutShape): Shape3d {
  if (c.fill > 0.985) return "box";
  if (c.skew < 0.02 && c.fill > 0.55) return "round";
  return "soft";
}

/** Ce que la forme et la taille lisent d'une photo détourée. */
export type CutShape = Pick<Cutout, "ok" | "w" | "h" | "fill" | "skew">;

/** Pizza, tarte ou assiette photographiée d'en haut : un disque. */
const fromAbove = (c: CutShape) => c.ok && c.w / c.h > 0.88 && c.w / c.h < 1.14 && c.fill > 0.72 && c.fill < 0.84 && c.skew < 0.05;

/** Aliment avec une bonne photo : elle donne la forme ; son nom donne la taille (même diagonale que l'article attendu). */
function foodSize(f: Food, height: number, fixed: boolean, photo: CutShape) {
  const ratio = Math.min(6, Math.max(0.16, photo.w / photo.h));
  // Rectangle plein : l'aliment est dans sa boîte. Vu de face et symétrique : le volume tourné. Sinon : la photo gonflée.
  const shape: Shape3d = photo.fill > 0.95 ? "box" : f.shape === "round" && !f.topped && photo.skew <= 0.13 ? "round" : "soft";
  const h = fixed ? height : (height * Math.hypot(1, f.ratio)) / Math.hypot(1, ratio);
  const w = h * ratio;
  const d = shape === "round" ? w : Math.min(w, h * 1.4) * (f.shape === "soft" ? Math.max(0.3, Math.min(1, f.depth)) : 0.7);
  const matter: Matter = shape === "box" ? "card" : f.matter;
  return { shape, w, h, d, ratio, matter, loose: false, topped: false, lies: f.lies && shape === "soft", food: null as Food | null };
}

/** Forme et taille : la photo donne les proportions, et corrige une forme attendue qu'elle contredit nettement. */
export function articleSize(src: ArticleSource, photo: CutShape | null) {
  const s = articleSpec(src);
  const good = !!photo?.ok;
  if (s.food) {
    const f = s.food;
    if (good && !(f.topped && fromAbove(photo!))) return foodSize(f, s.height, !!src.height_cm, photo!);
    const w = s.height * f.ratio;
    return { shape: f.shape as Shape3d, w, h: s.height, d: f.shape === "round" ? w : w * f.depth, ratio: f.ratio, matter: f.matter, loose: false, topped: f.topped, lies: f.lies, food: f as Food | null };
  }
  let shape: Shape3d = s.shape ?? (good ? guessShape(photo!) : "box");
  if (good && !s.chosen) {
    if (shape === "round" && photo!.skew > 0.13) shape = photo!.fill > 0.95 ? "box" : "soft";
    // Bouteille attendue, mais la photo montre un rectangle plein : une brique ou un paquet.
    else if (shape === "round" && s.ratio < 0.55 && s.matter !== "metal" && photo!.fill > 0.95) shape = "box";
    // Fruit ou légume attendu, mais la photo montre un rectangle : il est emballé.
    else if (s.matter === "natural" && photo!.fill > 0.95) shape = "box";
    else if (shape === "box" && photo!.fill < 0.7) shape = photo!.skew < 0.03 ? "round" : "soft";
  }
  const ratio = Math.min(6, Math.max(0.06, good ? photo!.w / photo!.h : s.ratio));
  // Hauteur habituelle de ce genre d'article ; un paquet bien plus large que d'habitude est d'autant moins haut.
  const wide = good && !src.height_cm && shape !== "round" ? Math.min(1.25, Math.max(0.4, Math.sqrt(s.ratio / ratio))) : 1;
  const h = s.height * wide;
  const w = h * ratio;
  const d = shape === "round" ? w : Math.max(0.004, w * (s.shape === "round" ? 0.7 : s.depth));
  const matter: Matter = shape === "box" && s.matter === "natural" ? "card" : s.matter;
  return { shape, w, h, d, ratio, matter, loose: s.loose && shape === "soft", topped: false, lies: false, food: null as Food | null };
}

/** Inclinaison d'un article plat vers celui qui le regarde (radians) : une pizza ou un croissant se voit d'en haut. */
export const tiltOf = (a: Article) => (a.topped ? Math.min(0.95, 0.25 + a.w / a.h / 9) : 0);

/** Assemble l'article : forme, taille, matière, image et silhouette. */
export function makeArticle(src: ArticleSource, photo: Cutout | null, px = 160): Article {
  const { ratio, food, ...a } = articleSize(src, photo);
  const good = !!photo?.ok;
  if (food) return { ...a, photo: good ? "good" : photo ? "redo" : "none", face: { ...paintFood(food, src.name, ratio, px, good ? photo : null), frame: [0, 0, 1, 1], skew: 0, ok: false } };
  return { ...a, photo: good ? "good" : photo ? "redo" : "none", face: good ? photo! : neutralFace(src, a.shape, ratio, a.matter, photo, px) };
}

// ───────────────────────────── Sans photo (ou photo à reprendre) : emballage neutre ─────────────────────────────

/** Emballage à la couleur de la catégorie, avec le nom du produit (et la photo à reprendre, si elle existe). */
function neutralFace(src: ArticleSource, shape: Shape3d, ratio: number, matter: Matter, photo: Cutout | null, px: number): Cutout {
  const H = px;
  const W = Math.max(10, Math.round(px * Math.min(3, ratio)));
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  const color = /^#[0-9a-f]{6}$/i.test(src.color ?? "") ? src.color! : "#64748b";
  const path = () => {
    g.beginPath();
    if (shape === "box") g.rect(0, 0, W, H);
    else if (shape === "round" && ratio < 0.55) {
      // Bouteille : bouchon, col, épaules, corps.
      const p: [number, number][] = [[0.34, 0], [0.34, 0.09], [0.36, 0.17], [0.42, 0.24], [0.94, 0.38], [1, 0.42], [1, 0.97], [0.93, 1]];
      g.moveTo(W * (0.5 - p[0][0] / 2), 0);
      for (const [r, y] of p) g.lineTo(W * (0.5 + r / 2), H * y);
      for (const [r, y] of [...p].reverse()) g.lineTo(W * (0.5 - r / 2), H * y);
    } else if (shape === "round") g.rect(0, 0, W, H);
    else if (matter === "natural") g.ellipse(W / 2, H / 2, W / 2, H / 2, 0, 0, Math.PI * 2);
    else {
      const r = Math.min(W, H) * 0.12;
      g.moveTo(r, 0);
      g.arcTo(W, 0, W, H, r);
      g.arcTo(W, H, 0, H, r);
      g.arcTo(0, H, 0, 0, r);
      g.arcTo(0, 0, W, 0, r);
    }
    g.closePath();
  };
  // Silhouette, puis couleurs jusqu'au bord du cadre.
  g.fillStyle = "#000";
  path();
  g.fill();
  const a = g.getImageData(0, 0, W, H).data;
  const mask = new Uint8Array(W * H);
  let area = 0;
  for (let i = 0; i < mask.length; i++) if (a[i * 4 + 3] > 127) area += mask[i] = 1;
  const base = shade(color, 0.12);
  const l = g.createLinearGradient(0, 0, 0, H);
  l.addColorStop(0, shade(base, 0.18));
  l.addColorStop(1, shade(base, -0.1));
  g.fillStyle = l;
  g.fillRect(0, 0, W, H);
  const bottle = shape === "round" && ratio < 0.55;
  if (bottle) {
    g.fillStyle = shade(color, -0.35);
    g.fillRect(0, 0, W, H * 0.1);
  }
  if (matter !== "natural") {
    // Étiquette claire : la photo à reprendre si elle existe, et le nom.
    const top = bottle ? 0.47 : photo ? 0.06 : 0.24;
    const y = H * top;
    const lh = H * (bottle ? 0.42 : photo ? 0.88 : 0.52);
    const x = shape === "round" ? 0 : W * 0.07;
    g.fillStyle = "#fdfdfb";
    g.fillRect(x, y, W - 2 * x, lh);
    let ty = y;
    let th = lh;
    if (photo) {
      const ph = lh * 0.68;
      const k = Math.max((W - 2 * x) / photo.w, ph / photo.h);
      const sw = (W - 2 * x) / k;
      const sh = ph / k;
      g.drawImage(photo.image, (photo.w - sw) / 2, (photo.h - sh) / 2, sw, sh, x, y, W - 2 * x, ph);
      ty = y + ph;
      th = lh - ph;
    }
    g.fillStyle = shade(color, -0.55);
    wrapText(g, src.name, W / 2, ty + th / 2, W - 2 * x - W * 0.06, th * 0.9);
  }
  return { image: c, mask, w: W, h: H, frame: [0, 0, 1, 1], fill: area / (W * H), skew: 0, ok: false };
}

/** Texte centré, sur trois lignes au plus, à la plus grande taille qui tient. */
export function wrapText(g: CanvasRenderingContext2D, text: string, cx: number, cy: number, maxW: number, maxH: number, weight = 700) {
  const words = text.trim().split(/\s+/).slice(0, 9);
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (let size = Math.min(maxH, maxW * 0.5); size > 3; size *= 0.88) {
    g.font = `${weight} ${size}px "Inter Variable", "Segoe UI", Arial, sans-serif`;
    const lines: string[] = [];
    let line = "";
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (line && g.measureText(next).width > maxW) {
        lines.push(line);
        line = w;
      } else line = next;
    }
    if (line) lines.push(line);
    if (size > 5 && (lines.length > 3 || lines.length * size * 1.12 > maxH || lines.some((s) => g.measureText(s).width > maxW))) continue;
    const y0 = cy - ((Math.min(3, lines.length) - 1) * size * 1.12) / 2;
    lines.slice(0, 3).forEach((s, i) => g.fillText(s, cx, y0 + i * size * 1.12, maxW));
    return;
  }
}

// ───────────────────────────── Volumes ─────────────────────────────

/** Boîte aux arêtes adoucies ; les côtés reprennent une fine bande du bord de la photo (couleurs continues). */
export function boxGeometry(w: number, h: number, d: number, segments: number): THREE.BufferGeometry {
  const g = segments ? new RoundedBoxGeometry(w, h, d, segments, Math.min(w, h, d) * 0.035) : new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const pos = g.attributes.position as THREE.BufferAttribute;
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const n = new THREE.Vector3();
  const e = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    v.forEach((p, k) => p.fromBufferAttribute(pos, i + k));
    n.copy(v[1]).sub(v[0]).cross(e.copy(v[2]).sub(v[0])).normalize();
    v.forEach((p, k) => {
      let a = p.x / w + 0.5;
      let b = p.y / h + 0.5;
      const z = p.z / d + 0.5;
      if (Math.abs(n.x) > 0.8) a = n.x > 0 ? 0.995 - (1 - z) * 0.03 : 0.005 + (1 - z) * 0.03;
      else if (Math.abs(n.y) > 0.8) b = n.y > 0 ? 0.995 - (1 - z) * 0.02 : 0.005 + (1 - z) * 0.02;
      else if (n.z < 0) a = 1 - a;
      uv.setXY(i + k, Math.min(0.997, Math.max(0.003, a)), Math.min(0.997, Math.max(0.003, b)));
    });
  }
  return g;
}

/** Rayon de la silhouette (part de la largeur, 0 à 0,5) du haut vers le bas, en N + 1 hauteurs. */
function radii(c: Cutout, N: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= N; i++) {
    const y = Math.min(c.h - 1, Math.round((i / N) * (c.h - 1)));
    let a = -1;
    let b = -1;
    for (let x = 0; x < c.w; x++)
      if (c.mask[y * c.w + x]) {
        if (a < 0) a = x;
        b = x;
      }
    out.push(a < 0 ? 0 : (b - a + 1) / 2 / c.w);
  }
  if (!out[0]) out[0] = out[1];
  if (!out[N]) out[N] = out[N - 1];
  return out;
}

/** Profil simplifié : seulement les hauteurs où la silhouette change ; `max` points au plus, de bas en haut. */
export function profile(c: Cutout, tolerance: number, max = Infinity): { y: number; r: number }[] {
  const N = 56;
  const R = radii(c, N);
  const keep = new Set([0, N]);
  // Point le plus éloigné du profil simplifié, ajouté un par un : les détails les plus visibles d'abord.
  while (keep.size < max) {
    const list = [...keep].sort((a, b) => a - b);
    let worst = tolerance;
    let at = -1;
    for (let k = 1; k < list.length; k++) {
      const a = list[k - 1];
      const b = list[k];
      for (let i = a + 1; i < b; i++) {
        const e = Math.abs(R[i] - (R[a] + ((R[b] - R[a]) * (i - a)) / (b - a)));
        if (e > worst) {
          worst = e;
          at = i;
        }
      }
    }
    if (at < 0) break;
    keep.add(at);
  }
  return [...keep].sort((a, b) => b - a).map((i) => ({ y: 1 - i / N, r: R[i] }));
}

/** Place de la photo sur un objet rond : un peu moins étirée sur les flancs qu'une projection droite. */
export const wrapU = (s: number) => Math.sign(s) * (0.72 * Math.abs(s) + 0.28 * (Math.asin(Math.min(1, Math.abs(s))) / (Math.PI / 2)));

/** Dessus d'un article rond : place du point dans la moitié haute de l'image ; `x`, `z` : de -1 à 1, le client en bas. */
export const topUv = (x: number, z: number): [number, number] => [0.5 + x * 0.488, 0.75 - z * 0.244];

function roundGeometry(c: Cutout, w: number, h: number, segments: number, topped: boolean): THREE.BufferGeometry {
  const pts = [new THREE.Vector2(0, -h / 2)];
  for (const p of profile(c, 0.0008)) pts.push(new THREE.Vector2(p.r * w, (p.y - 0.5) * h));
  const rim = pts[pts.length - 1];
  // Le bord compte deux fois : une fois pour le côté, une fois pour le dessus.
  if (topped) pts.push(rim.clone());
  pts.push(new THREE.Vector2(0, h / 2));
  const g = new THREE.LatheGeometry(pts, segments);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getZ(i));
    if (topped) {
      if (i % pts.length >= pts.length - 2) uv.setXY(i, ...topUv(pos.getX(i) / rim.x, pos.getZ(i) / rim.x));
      else uv.setXY(i, 0.5 + (wrapU(r > 1e-6 ? pos.getX(i) / r : 0) * r * 0.96) / w, Math.min(0.49, Math.max(0.005, (pos.getY(i) / h + 0.5) / 2)));
      continue;
    }
    uv.setXY(i, 0.5 + (wrapU(r > 1e-6 ? pos.getX(i) / r : 0) * r * 0.96) / w, Math.min(0.995, Math.max(0.005, pos.getY(i) / h + 0.5)));
  }
  g.computeVertexNormals();
  return topped ? g : backwards(g);
}

/** Dos d'un objet symétrique : l'image y est retournée, pour que le texte se lise à l'endroit. */
function backwards(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const f = g.toNonIndexed();
  g.dispose();
  const pos = f.attributes.position;
  const uv = f.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 3)
    if (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2) < 0) for (let k = i; k < i + 3; k++) uv.setX(k, 1 - uv.getX(k));
  return f;
}

/** Points d'une silhouette gonflée sur une grille (nx + 1) × (ny + 1) ; hors de l'article, ils glissent sur le contour. */
export function reliefPoints(c: Cutout, nx: number, ny: number, matter: Matter): { x: number; y: number; z: number; near: boolean }[] {
  const { mask, w: W, h: H } = c;
  const { dist, max } = distances(mask, W, H);
  const R = matter === "cloth" ? max * 0.35 : max;
  const rx = Math.ceil(W / nx) + 1;
  const ry = Math.ceil(H / ny) + 1;
  const pts: { x: number; y: number; z: number; near: boolean }[] = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      const cx = Math.round((i / nx) * (W - 1));
      const cy = Math.round((j / ny) * (H - 1));
      if (mask[cy * W + cx]) {
        const k = Math.min(1, dist[cy * W + cx] / R);
        pts.push({ x: i / nx, y: j / ny, z: Math.sqrt(1 - (1 - k) * (1 - k)), near: true });
        continue;
      }
      let best = Infinity;
      let px = i / nx;
      let py = j / ny;
      for (let y = Math.max(0, cy - ry); y <= Math.min(H - 1, cy + ry); y++)
        for (let x = Math.max(0, cx - rx); x <= Math.min(W - 1, cx + rx); x++)
          if (mask[y * W + x]) {
            const q = (x - cx) ** 2 + (y - cy) ** 2;
            if (q < best) {
              best = q;
              px = x / (W - 1);
              py = y / (H - 1);
            }
          }
      pts.push({ x: px, y: py, z: 0, near: best < Infinity });
    }
  return pts;
}

function softGeometry(c: Cutout, w: number, h: number, d: number, matter: Matter, nx: number): THREE.BufferGeometry {
  const ny = Math.min(140, Math.max(12, Math.round((nx * c.h) / c.w)));
  const pts = reliefPoints(c, nx, ny, matter);
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (const s of [1, -1])
    for (const p of pts) {
      pos.push((p.x - 0.5) * w, (0.5 - p.y) * h, s * p.z * (d / 2));
      uv.push(p.x, 1 - p.y);
    }
  const n = pts.length;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      const quad = [a, a + 1, a + nx + 1, a + nx + 2];
      const inside = c.mask[Math.round(((j + 0.5) / ny) * (c.h - 1)) * c.w + Math.round(((i + 0.5) / nx) * (c.w - 1))];
      if (!quad.every((k) => pts[k].near) || !(inside || quad.some((k) => pts[k].z > 0))) continue;
      const [q, b, e, f] = quad;
      idx.push(q, e, b, b, e, f, n + q, n + b, n + e, n + b, n + f, n + e);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return c.skew < 0.05 && matter !== "natural" ? backwards(g) : g;
}

/** Article vu de près (produit trouvé, aperçu de la fiche) : volume fin et matière avec vernis. */
export function articleMesh(a: Article, light = false): THREE.Mesh {
  const geometry =
    a.shape === "box"
      ? boxGeometry(a.w, a.h, a.d, 2)
      : a.shape === "round"
        ? roundGeometry(a.face, a.w, a.h, light ? 24 : 40, a.topped)
        : softGeometry(a.face, a.w, a.h, a.d, a.matter, a.matter === "natural" ? 40 : light ? 40 : 72);
  const map = new THREE.CanvasTexture(a.face.image);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const f = FINISH[a.matter];
  const side = a.shape === "soft" ? THREE.DoubleSide : THREE.FrontSide;
  const material = light
    ? new THREE.MeshLambertMaterial({ map, side })
    : f.coat
      ? new THREE.MeshPhysicalMaterial({ map, side, roughness: f.roughness, metalness: f.metalness, clearcoat: f.coat, clearcoatRoughness: 0.25 })
      : new THREE.MeshStandardMaterial({ map, side, roughness: f.roughness, metalness: f.metalness });
  const m = new THREE.Mesh(geometry, material);
  m.castShadow = !light;
  return m;
}

export function disposeMesh(m: THREE.Mesh) {
  m.geometry.dispose();
  const mat = m.material as THREE.MeshStandardMaterial;
  mat.map?.dispose();
  mat.dispose();
}

// ───────────────────────────── Photos ─────────────────────────────

/** Charge une photo de la boutique ; null si elle ne s'ouvre pas. */
export function loadPhoto(id: number, size?: number): Promise<HTMLImageElement | null> {
  const url = mediaUrl(id, size);
  if (!url) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img.naturalWidth > 0 ? img : null);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/** Photo détourée ; null si elle ne s'ouvre pas. */
export async function photoCutout(id: number, max = 512): Promise<Cutout | null> {
  const img = await loadPhoto(id, max > 320 ? undefined : max > 160 ? 320 : 160);
  return img ? cutImage(img, max) : null;
}

const memo = new CutMemo();

/** `id` : numéro de la photo, pour retrouver une découpe déjà faite (une photo ne change jamais de contenu). */
export function cutImage(img: HTMLImageElement, max: number, id?: number): Cutout | null {
  try {
    return cutOut(img, img.naturalWidth, img.naturalHeight, max, id ? memo : undefined, id ? `${mediaUrl(id)}|${max}|${img.naturalWidth}` : "");
  } catch {
    // Image refusée par le navigateur (autre origine) : emballage neutre.
    return null;
  }
}
