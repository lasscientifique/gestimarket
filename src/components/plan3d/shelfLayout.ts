// Rangement des articles dans une case : combien de front, en profondeur et en hauteur, où va l'étiquette de prix.
// La place d'un produit ne dépend pas de son stock : quand le stock baisse, le rayon se vide ; en rupture, il reste
// la place vide et son étiquette. Repère du meuble (mètres) ; rien ici ne dépend du dessin.
import type { Matter } from "./shapes";
import type { Shape3d } from "../../types";
import { mulberry } from "./materials";
import type { CellBox } from "./models";

/** Article à ranger : sa taille et sa forme. */
export interface Stored {
  id: number;
  shape: Shape3d;
  w: number;
  h: number;
  d: number;
  matter: Matter;
  loose: boolean;
  /** Posé à plat (croissant, beignet, chausson). */
  lies?: boolean;
}

/** Gâteaux, pains, plats : jamais empilés. */
const single = (a: Stored) => a.matter === "natural" || a.matter === "glaze";

/** Un exemplaire posé : position du centre, rotations (radians), échelle, rang (0 : devant), carton ou article. */
export interface Pose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  s: number;
  row: number;
  carton?: boolean;
}

/** Place d'un produit dans une case : ses exemplaires possibles, du premier garni au dernier, et son étiquette. */
export interface Spot {
  id: number;
  poses: Pose[];
  /** Exemplaires représentés par une pose (carton : 12). */
  per: number;
  tag: { x: number; y: number; z: number; facing: 1 | -1; w: number } | null;
}

export interface Plank {
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
}

/** Rangs dessinés au plus en profondeur. */
export const MAX_ROWS = 4;
const TAG_W = 0.074;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function layoutCell(cell: CellBox, list: Stored[], seed: number): { spots: Spot[]; planks: Plank[] } {
  const out = arrange(cell, list, seed);
  if (cell.tilt) lean(cell, cell.tilt, out);
  return out;
}

/** Étage penché : tout ce qui est posé tourne avec lui, autour du milieu du bas de la case. */
function lean(cell: CellBox, tilt: number, { spots, planks }: { spots: Spot[]; planks: Plank[] }) {
  const y0 = cell.y - cell.h / 2;
  const [c, s] = [Math.cos(tilt), Math.sin(tilt)];
  const turn = (p: { y: number; z: number }) => {
    const [dy, dz] = [p.y - y0, p.z - cell.z];
    p.y = y0 + dy * c - dz * s;
    p.z = cell.z + dy * s + dz * c;
  };
  for (const { poses, tag } of spots) {
    for (const p of poses) {
      turn(p);
      p.pitch += tilt * Math.cos(p.yaw);
    }
    // L'étiquette du bord de l'étage est déjà à sa place.
    if (tag && tag.y !== cell.rail?.y) turn(tag);
  }
  planks.forEach(turn);
}

function arrange(cell: CellBox, list: Stored[], seed: number): { spots: Spot[]; planks: Plank[] } {
  if (!list.length) return { spots: [], planks: [] };
  const rand = mulberry(seed);
  switch (cell.kind) {
    case "hanger":
      return { spots: hangers(cell, list, rand), planks: [] };
    case "heap": {
      if (list.every((a) => a.loose)) return { spots: heap(cell, list, rand), planks: [] };
      const h = cell.room ?? 0.32;
      return shelf({ ...cell, y: cell.y - cell.h / 2 + h / 2, h }, list, rand);
    }
    case "flat":
      return list.every((a) => a.loose) ? { spots: heap(cell, list, rand), planks: [] } : { spots: counter(cell, list, rand), planks: [] };
    case "carton":
    case "pallet":
      return { spots: storage(cell, list, rand), planks: [] };
    case "tag":
      return { spots: list.slice(0, 1).map((a) => ({ id: a.id, poses: [], per: 1, tag: tagAt(cell, cell.x, Math.max(cell.w, 0.05)) })), planks: [] };
    default:
      return shelf(cell, list, rand);
  }
}

/** Étiquette sur le bord de la tablette (rail du meuble s'il en a un), sinon juste sous la case. */
function tagAt(cell: CellBox, x: number, room: number, tier?: number): Spot["tag"] {
  const bottom = cell.y - cell.h / 2;
  const w = Math.min(TAG_W, room * 0.94);
  const front = cell.z + cell.facing * (cell.d / 2 + 0.006);
  if (cell.kind === "tag") return { x, y: cell.y, z: cell.z + cell.facing * (cell.d / 2 + 0.002), facing: cell.facing, w };
  if (tier !== undefined) return { x, y: tier - 0.004 - w / 4, z: front, facing: cell.facing, w };
  return { x, y: cell.rail?.y ?? Math.max(0.03, bottom - 0.02), z: cell.rail?.z ?? front, facing: cell.facing, w };
}

/** Tablette : articles debout, de front, puis empilés, puis en profondeur. */
function shelf(cell: CellBox, given: Stored[], rand: () => number): { spots: Spot[]; planks: Plank[] } {
  // Article couché : sa hauteur devient sa profondeur.
  const list = given.map((a) => (a.lies ? { ...a, h: a.d, d: a.h } : a));
  const room = cell.w * 0.985;
  const gap = (a: Stored) => (a.shape === "soft" ? 1.03 : 1.06);
  const fit = (a: Stored, h: number) => Math.min(1, (h * 0.97) / a.h, (cell.d * 1.1) / a.d, (room * 0.98) / a.w);
  const height = (t: number) => cell.h / t - (t > 1 ? 0.014 : 0);
  // Beaucoup de produits dans la même case : une à trois tablettes de plus, ou des articles un peu réduits.
  let tiers = 1;
  let shrink = 1;
  let best = -1;
  for (let t = 1; t <= clamp(Math.floor(cell.h / 0.13), 1, 4); t++) {
    const total = list.reduce((s, a) => s + a.w * fit(a, height(t)) * gap(a), 0);
    const k = clamp((t * room) / total, 0.42, 1);
    const score = (list.reduce((s, a) => s + fit(a, height(t)), 0) / list.length) * k;
    if (score > best + 0.04) {
      best = score;
      tiers = t;
      shrink = k;
    }
  }
  const spots: Spot[] = [];
  const planks: Plank[] = [];
  const h = height(tiers);
  let next = 0;
  for (let t = 0; t < tiers && next < list.length; t++) {
    const y0 = cell.y - cell.h / 2 + t * (cell.h / tiers) + (t ? 0.007 : 0);
    if (t) planks.push({ x: cell.x, y: y0 - 0.006, z: cell.z, w: cell.w, d: cell.d });
    // Produits de cette tablette, puis exemplaires de front ajoutés tant qu'il reste de la place.
    const row: { a: Stored; e: number; n: number }[] = [];
    let used = 0;
    const share = Math.ceil((list.length - next) / (tiers - t));
    while (next < list.length && row.length < Math.max(share, 1)) {
      const a = list[next];
      const e = fit(a, h) * shrink;
      if (row.length && used + a.w * e * gap(a) > room * 1.01) break;
      row.push({ a, e, n: 1 });
      used += a.w * e * gap(a);
      next++;
    }
    for (let more = true; more; ) {
      more = false;
      for (const r of row) {
        const w = r.a.w * r.e * gap(r.a);
        if (r.n < 14 && used + w <= room) {
          r.n++;
          used += w;
          more = true;
        }
      }
    }
    const spare = Math.max(0, room - used) / row.length;
    let x = -room / 2;
    for (const { a, e, n } of row) {
      const w = a.w * e;
      const hh = a.h * e;
      const d = a.d * e;
      const part = n * w * gap(a) + spare;
      const mid = x + part / 2;
      x += part;
      const step = Math.min(part / n, w * 1.2);
      const deep = clamp(Math.floor((cell.d * 1.08) / (d * 1.05)), 1, MAX_ROWS);
      const tin = !single(a) && a.shape === "round" && hh < 0.17 && w / hh > 0.6;
      const pile = (a.shape === "box" && !single(a)) || tin ? clamp(Math.floor((h * 0.985) / hh), 1, tin ? 3 : 4) : 1;
      const poses: Pose[] = [];
      for (let z = 0; z < deep; z++)
        for (let k = 0; k < pile; k++)
          for (let i = 0; i < n; i++)
            poses.push({
              x: cell.x + cell.facing * (mid + (i - (n - 1) / 2) * step),
              y: y0 + hh * (k + 0.5) - (a.shape === "soft" ? hh * 0.004 : 0),
              z: cell.z + cell.facing * (cell.d / 2 - d / 2 - z * d * 1.05) + (rand() - 0.5) * 0.006,
              yaw: (cell.facing === 1 ? 0 : Math.PI) + (rand() - 0.5) * (a.shape === "round" ? 0.22 : 0.05),
              pitch: a.lies ? -Math.PI / 2 : 0,
              roll: 0,
              s: e,
              row: z,
            });
      spots.push({ id: a.id, poses, per: 1, tag: tagAt(cell, cell.x + cell.facing * mid, part, t ? y0 : undefined) });
    }
  }
  return { spots, planks };
}

/** Portant : vêtements de trois quarts, le long de la barre. */
function hangers(cell: CellBox, list: Stored[], rand: () => number): Spot[] {
  const part = cell.w / list.length;
  const spots: Spot[] = [];
  list.forEach((a, k) => {
    const e = Math.min(1, cell.h / a.h, (cell.d * 1.25) / a.w);
    const n = clamp(Math.floor((part * 0.9) / 0.045), 1, 9);
    const x0 = -cell.w / 2 + part * (k + 0.5);
    const poses: Pose[] = [];
    // Le premier à garnir est celui du milieu : un seul article reste bien visible.
    const order = Array.from({ length: n }, (_, i) => i).sort((p, q) => Math.abs(p - (n - 1) / 2) - Math.abs(q - (n - 1) / 2));
    for (const i of order)
      poses.push({
        x: cell.x + x0 + (n > 1 ? (i / (n - 1) - 0.5) * part * 0.72 : 0),
        y: cell.y + cell.h / 2 - (a.h * e) / 2,
        z: cell.z,
        yaw: Math.PI / 2 - 0.42 + rand() * 0.1,
        pitch: 0,
        roll: 0,
        s: e,
        row: 0,
      });
    spots.push({ id: a.id, poses, per: 1, tag: null });
  });
  return spots;
}

/** Panier ou caisse : couches serrées, bombées au milieu, qui ne dépassent pas des bords. */
function pile(cell: CellBox, a: Stored, x0: number, part: number, rand: () => number): Pose[] {
  const e = Math.min(1, (part * 0.7) / a.w, (cell.d * 0.7) / a.d, (cell.h * 0.9) / a.h);
  const [w, h, d] = [a.w * e, a.h * e, a.d * e];
  const poses: Pose[] = [];
  let nx = clamp(Math.floor(part / (w * 0.92)), 1, 9);
  let nz = clamp(Math.floor(cell.d / (d * 0.92)), 1, 6);
  for (let l = 0; l < 4 && nx > 0 && nz > 0 && h * (1 + l * 0.7) <= cell.h * 1.02; l++, nx -= l > 1 ? 2 : 1, nz--) {
    const layer: Pose[] = [];
    const [sx, sz] = [Math.min(part / nx, w * 1.15), Math.min(cell.d / nz, d * 1.15)];
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < nz; j++)
        layer.push({
          x: cell.x + x0 + (i - (nx - 1) / 2) * sx + (rand() - 0.5) * w * 0.16,
          y: cell.y - cell.h / 2 + h * (0.5 + l * 0.7) + (rand() - 0.5) * h * 0.1,
          z: cell.z + (j - (nz - 1) / 2) * sz + (rand() - 0.5) * d * 0.16,
          yaw: rand() * 6.28,
          pitch: (rand() - 0.5) * 1.2,
          roll: (rand() - 0.5) * 0.7,
          s: e,
          row: 0,
        });
    // Du milieu vers les bords : un panier presque vide garde ses derniers fruits au centre.
    const far = (p: Pose) => Math.abs(p.x - cell.x - x0) / part + Math.abs(p.z - cell.z) / cell.d;
    poses.push(...layer.sort((p, q) => far(p) - far(q)));
  }
  return poses;
}

/** Bac : fruits et légumes en tas, sur trois couches. */
function heap(cell: CellBox, list: Stored[], rand: () => number): Spot[] {
  const part = cell.w / list.length;
  const bottom = cell.y - cell.h / 2;
  return list.map((a, k) => {
    const e = Math.min(1, (part * 0.7) / a.w, (cell.d * 0.7) / a.w);
    const w = a.w * e;
    const h = a.h * e;
    const x0 = -cell.w / 2 + part * (k + 0.5);
    if (cell.room) return { id: a.id, poses: pile(cell, a, x0, part, rand), per: 1, tag: tagAt(cell, cell.x + x0, part) };
    const floor = clamp(Math.floor(((part * cell.d) / (w * w)) * 0.95), 1, 20);
    const layers = [floor, Math.round(floor * 0.62), Math.round(floor * 0.3)];
    const poses: Pose[] = [];
    layers.forEach((n, l) => {
      const k2 = 1 - l * 0.26;
      for (let i = 0; i < n; i++)
        poses.push({
          x: cell.x + x0 + (rand() - 0.5) * Math.max(0, part * 1.02 - w) * k2,
          y: bottom - 0.02 + h * (0.42 + l * 0.6),
          z: cell.z + (rand() - 0.5) * Math.max(0, cell.d * 1.1 - w * 0.6) * k2,
          yaw: rand() * 6.28,
          pitch: (rand() - 0.5) * 1.2,
          roll: (rand() - 0.5) * 0.7,
          s: e,
          row: 0,
        });
    });
    return { id: a.id, poses, per: 1, tag: tagAt(cell, cell.x + x0, part) };
  });
}

/** Comptoir, étal ou vitrine : articles souples et plats couchés face au client, les autres debout. */
function counter(cell: CellBox, list: Stored[], rand: () => number): Spot[] {
  const part = cell.w / list.length;
  const spots: Spot[] = [];
  list.forEach((a, k) => {
    const x0 = cell.x + cell.facing * (-cell.w / 2 + part * (k + 0.5));
    const sub: CellBox = { ...cell, x: x0, w: part };
    const lying = !a.loose && !single(a) && (a.matter === "cloth" || a.h > cell.h * 0.98 || (a.shape !== "round" && a.d < a.h * 0.2));
    if (a.loose) spots.push(...heap(sub, [a], rand));
    else if (!lying) spots.push(...shelf(sub, [a], rand).spots);
    else {
      const e = Math.min(1, (part * 0.96) / a.w, (cell.d * 0.98) / a.h);
      const w = a.w * e;
      const h = a.h * e;
      const d = a.d * e;
      const nx = clamp(Math.floor((part * 0.98) / (w * 1.05)), 1, 8);
      const nz = clamp(Math.floor((cell.d * 1.02) / (h * 1.04)), 1, 6);
      const pile = a.shape === "round" ? 1 : clamp(Math.floor((cell.h * 0.9) / Math.max(d, 0.008)), 1, a.matter === "cloth" ? 5 : 2);
      const poses: Pose[] = [];
      for (let y = 0; y < pile; y++)
        for (let z = 0; z < nz; z++)
          for (let i = 0; i < nx; i++)
            poses.push({
              x: x0 + (i - (nx - 1) / 2) * (part / nx) * cell.facing,
              y: cell.y - cell.h / 2 + d * (y + 0.5),
              z: cell.z - cell.facing * (z - (nz - 1) / 2) * (cell.d / nz) * -1,
              yaw: (cell.facing === 1 ? 0 : Math.PI) + (rand() - 0.5) * 0.04,
              pitch: -Math.PI / 2,
              roll: 0,
              s: e,
              row: 0,
            });
      spots.push({ id: a.id, poses, per: 1, tag: tagAt(cell, x0, part) });
    }
  });
  return spots;
}

/** Réserve : gros articles (sacs) empilés à plat, les autres en cartons de 12 portant leur image. */
function storage(cell: CellBox, list: Stored[], rand: () => number): Spot[] {
  const base = cell.y - cell.h / 2 + (cell.kind === "pallet" ? 0.145 : 0);
  const top = cell.y + cell.h / 2;
  const shown = list.slice(0, Math.max(1, Math.floor(cell.w / 0.26)));
  const part = cell.w / shown.length;
  return shown.map((a, k) => {
    const x0 = -cell.w / 2 + part * (k + 0.5);
    const big = a.h > (a.shape === "soft" ? 0.3 : 0.42);
    // Sac couché : sa hauteur devient sa longueur.
    const size = big ? { w: a.w, d: a.h, h: a.d * 0.86 } : { w: 0.4, d: 0.3, h: 0.28 };
    const e = Math.min(1, (part * 0.97) / size.w, (cell.d * 1.02) / size.d, (top - base) / size.h);
    const nx = clamp(Math.floor((part * 0.99) / (size.w * e)), 1, 5);
    const nz = clamp(Math.floor((cell.d * 1.03) / (size.d * e)), 1, 4);
    const ny = clamp(Math.floor((top - base) / (size.h * e)), 1, 7);
    const poses: Pose[] = [];
    for (let y = 0; y < ny; y++)
      for (let z = 0; z < nz; z++)
        for (let i = 0; i < nx; i++)
          poses.push({
            x: cell.x + cell.facing * (x0 + (i - (nx - 1) / 2) * (part / nx)),
            y: base + size.h * e * (y + 0.5),
            z: cell.z + cell.facing * (cell.d / 2 - (cell.d / nz) * (z + 0.5)),
            yaw: (cell.facing === 1 ? 0 : Math.PI) + (rand() - 0.5) * 0.05,
            pitch: big ? -Math.PI / 2 : 0,
            roll: 0,
            s: e,
            row: z,
            carton: !big,
          });
    return { id: a.id, poses, per: big ? 1 : 12, tag: cell.kind === "pallet" ? null : tagAt(cell, cell.x + cell.facing * x0, part) };
  });
}
