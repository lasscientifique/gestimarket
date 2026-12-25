// Dessin d'un meuble construit pièce par pièce (voir compose.ts) : montants, supports, fond, côtés, panneau du haut, pied.
// Même repère que les autres meubles : origine au centre, au sol ; façade vers +Z ; les étages partent du fond (-Z).
import * as THREE from "three";
import { shade } from "./materials";
import type { Parts } from "./compose";
import type { CellBox, FixtureSpec, SignSpot } from "./models";

interface Pen {
  box(mat: string, w: number, h: number, d: number, x: number, y: number, z: number, rx?: number): void;
  cyl(mat: string, r: number, h: number, x: number, y: number, z: number, axis?: "x" | "y" | "z", seg?: number): void;
  add(mat: string, g: THREE.BufferGeometry): void;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const UP = new THREE.Vector3(0, 1, 0);
/** Fils dessinés au plus par meuble : un grand rayon de paniers reste léger sur un téléphone. */
const WIRES = 620;
const WIRES_LIGHT = 220;

type P3 = readonly [number, number, number];

/** Barre ronde ou carrée d'un point à un autre ; `at` : pièce à poser ensuite (étage penché). */
function bar(pen: Pen, mat: string, a: P3, b: P3, size: number, square = false, at?: THREE.Matrix4) {
  const from = new THREE.Vector3(...a);
  const to = new THREE.Vector3(...b);
  const n = from.distanceTo(to);
  if (n < 0.004) return;
  const g = square ? new THREE.BoxGeometry(size, n, size) : new THREE.CylinderGeometry(size / 2, size / 2, n, 3, 1, true);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, to.clone().sub(from).normalize()));
  g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  if (at) g.applyMatrix4(at);
  pen.add(mat, g);
}

/** Panneau à trous : le motif garde sa taille réelle, quelle que soit celle du panneau. */
function holes(pen: Pen, color: string, w: number, h: number, x: number, y: number, z: number) {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const nx = Math.max(1, Math.round(w / 0.14));
  const ny = Math.max(1, Math.round(h / 0.14));
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * nx, uv.getY(i) * ny);
  g.translate(x, y, z);
  pen.add(`holes:${color}`, g);
}

export function composed({ spec, kit }: { spec: FixtureSpec; kit: Pen }, p: Parts): { top: number; cells: (level: number, section: number) => CellBox[]; signs: SignSpot[] } {
  const { w, d } = spec;
  const H = Math.max(0.3, spec.height || 1.8);
  const L = clamp(Math.round(spec.levels) || 1, 1, 30);
  const S = clamp(Math.round(spec.sections) || 1, 1, 30);
  const color = spec.color;
  const frame = `paint:${color}`;
  const support = p.support_color || color;
  const back = p.back_color || shade(color, 0.3);
  const e = clamp(w * 0.04, 0.022, 0.04);

  // Hauteurs : pied, premier et dernier étage, panneau du haut.
  const foot = p.base === "wheels" ? 0.085 : p.base === "plinth" ? 0.06 : 0.02;
  const first = Math.max((H * p.low) / 100, foot + 0.02);
  const head = p.header === "none" ? 0 : clamp(H * 0.14, 0.1, 0.32);
  const last = L > 1 ? clamp((H * p.high) / 100, first + 0.06 * (L - 1), Math.max(first + 0.06 * (L - 1), H - head - 0.04)) : first;
  const gap = L > 1 ? (last - first) / (L - 1) : Math.max(0.12, H - head - first);
  const ceiling = H - head;
  const topRoom = Math.max(Math.min(gap, 0.24), ceiling - last - 0.02);

  // Profondeurs : l'étage du bas a celle du meuble, les autres peuvent être moins profonds.
  const upper = (d * p.upper) / 100;
  const depthOf = (k: number) => (k === 0 ? d : upper);
  const zBack = -d / 2;
  const inset = p.frame === "legs" ? e : p.sides === "panel" ? 0.02 : 0.004;
  const inner = w - 2 * inset;
  const behind = p.frame === "none" && p.back === "none" ? 0 : p.frame === "back" ? 0.05 : 0.016;
  const bay = inner / S;
  const levels = Array.from({ length: L }, (_, k) => {
    const deep = depthOf(k) - behind;
    // L'étage du bas reste plat quand il repose sur un socle.
    const tilt = p.base === "plinth" && k === 0 && L > 1 ? 0 : (p.tilt * Math.PI) / 180;
    const y = first + gap * k;
    const z = zBack + behind + deep / 2;
    return { y, z, deep, tilt, room: k < L - 1 ? gap : topRoom, at: new THREE.Matrix4().makeRotationX(tilt).setPosition(0, y, z) };
  });

  // Fils : leur écart grandit avec la taille du meuble, pour ne pas dépasser le budget.
  const wired = p.support === "basket" || p.support === "wire";
  const length = wired ? levels.reduce((s, l) => s + (p.support === "basket" ? 2 * inner + (S + 1) * l.deep : inner), 0) : 0;
  const step = Math.max(p.support === "basket" ? 0.026 : 0.034, length / (spec.light ? WIRES_LIGHT : WIRES));

  const piece = (at: THREE.Matrix4, mat: string, bw: number, bh: number, bd: number, x: number, y: number, z: number) => {
    if (bw <= 0.001 || bh <= 0.001 || bd <= 0.001) return;
    const g = new THREE.BoxGeometry(bw, bh, bd);
    g.translate(x, y, z);
    g.applyMatrix4(at);
    kit.add(mat, g);
  };

  // Étages.
  const wire = `paint:${support}`;
  levels.forEach(({ deep, at, room }) => {
    const z1 = deep / 2;
    if (p.support === "shelf") {
      piece(at, wire, inner, 0.022, deep, 0, 0, 0);
      piece(at, wire, inner, 0.035, 0.012, 0, -0.008, z1 - 0.006);
    } else if (p.support === "glass") {
      piece(at, "glassFrost", inner, 0.01, deep, 0, 0, 0);
      piece(at, "chrome", inner, 0.012, 0.012, 0, -0.006, z1 - 0.006);
    } else if (p.support === "wire") {
      for (const z of [-z1 + 0.006, 0, z1 - 0.006]) bar(kit, wire, [-inner / 2, -0.004, z], [inner / 2, -0.004, z], 0.01, true, at);
      const n = Math.max(2, Math.round(inner / step));
      for (let i = 0; i <= n; i++) bar(kit, wire, [-inner / 2 + (inner * i) / n, 0.004, -z1], [-inner / 2 + (inner * i) / n, 0.004, z1], 0.006, false, at);
    } else if (p.support === "crate") {
      piece(at, frame, inner, 0.02, deep, 0, -0.012, 0);
      const h = clamp(room * 0.42, 0.06, 0.16);
      const slat = h / 3;
      for (let s = 0; s < S; s++) {
        const x = -inner / 2 + bay * (s + 0.5);
        const cw = bay * 0.96;
        const cd = deep * 0.96;
        piece(at, wire, cw, 0.012, cd, x, 0.006, 0);
        for (let i = 0; i < 3; i++) {
          const y = slat * (i + 0.5) + 0.004;
          for (const f of [-1, 1]) {
            piece(at, wire, cw, slat * 0.8, 0.012, x, y, (f * (cd - 0.012)) / 2);
            piece(at, wire, 0.012, slat * 0.8, cd - 0.026, x + (f * (cw - 0.012)) / 2, y, 0);
          }
        }
        for (const [fx, fz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) piece(at, `paint:${shade(support, -0.15)}`, 0.02, h, 0.02, x + fx * (cw / 2 - 0.022), h / 2, fz * (cd / 2 - 0.022));
      }
    } else {
      basket(kit, { at, wire, frame, inner, deep, room, S, step });
    }
    if (p.rail_color && p.support !== "basket") piece(at, `paint:${p.rail_color}`, inner, 0.036, 0.008, 0, -0.008, z1 + 0.003);
    if (p.dividers === "yes" && p.support !== "basket" && p.support !== "crate")
      for (let s = 1; s < S; s++) piece(at, wire, 0.014, Math.max(0.05, room - 0.03), deep - 0.01, -inner / 2 + bay * s, room / 2, 0);
  });

  // Montants.
  const topShelf = Math.min(H, last + Math.max(topRoom, 0.03));
  const posts = (n: number) => Array.from({ length: n }, (_, i) => -w / 2 + e / 2 + ((w - e) * i) / (n - 1));
  if (p.frame === "legs") {
    const z0 = zBack + e / 2;
    const z1 = zBack + upper - e / 2;
    // Avec un panneau en haut, les montants de devant s'arrêtent au dernier étage et rejoignent ceux de derrière.
    const short = head > 0 ? Math.min(last + Math.min(gap * 0.6, 0.2), ceiling - 0.05) : H;
    const arm = Math.min(ceiling + head * 0.2, short + Math.max(0.05, upper * 0.6));
    for (const x of posts(Math.max(2, Math.round(w / 1.4) + 1))) {
      bar(kit, frame, [x, foot, z0], [x, H, z0], e, true);
      bar(kit, frame, [x, foot, z1], [x, short, z1], e, true);
      if (head > 0) bar(kit, frame, [x, short, z1], [x, arm, z0], e * 0.9, true);
      else if (p.base !== "plinth") bar(kit, frame, [x, H - e / 2, z0], [x, H - e / 2, z1], e, true);
    }
    // Traverses sous chaque étage.
    for (const l of levels) {
      kit.box(frame, w - e, 0.02, 0.016, 0, l.y - 0.018, z1);
      kit.box(frame, w - e, 0.02, 0.016, 0, l.y - 0.018, z0);
    }
  } else if (p.frame === "back") {
    const z0 = zBack + 0.025;
    for (const x of posts(Math.max(2, Math.round(w / 1) + 1))) {
      bar(kit, frame, [x, foot, z0], [x, H, z0], 0.034, true);
      // Consoles sous les tablettes, pied au sol.
      levels.forEach((l, k) => {
        if (k > 0 || p.base !== "plinth") kit.box(frame, 0.014, 0.05, l.deep * 0.85, x * 0.985, l.y - 0.03 - Math.sin(l.tilt) * -l.deep * 0.04, zBack + 0.045 + l.deep * 0.42, l.tilt);
      });
      if (p.base !== "plinth") bar(kit, frame, [x, foot + 0.02, z0], [x, foot + 0.02, d / 2 - 0.02], 0.034, true);
    }
  }

  // Fond et côtés.
  const y0 = p.base === "plinth" ? foot : Math.max(foot, first - 0.03);
  const backTop = p.header === "none" ? (p.frame === "none" ? topShelf : H) : ceiling;
  const zPanel = zBack + (p.frame === "back" ? 0.046 : 0.008);
  if (p.back === "panel") kit.box(`paint:${back}`, w - 2 * inset, backTop - y0, 0.012, 0, (y0 + backTop) / 2, zPanel);
  else if (p.back === "perforated") holes(kit, back, w - 2 * inset, backTop - y0, 0, (y0 + backTop) / 2, zPanel);
  else if (p.back === "grid") grid(kit, `paint:${back}`, w - 2 * inset, y0, backTop, spec.light, (a, y) => [a, y, zPanel]);
  if (p.sides !== "none") {
    const high = p.frame === "legs" && head > 0 ? Math.min(topShelf, ceiling) : p.header === "none" ? H : ceiling + head;
    for (const s of [-1, 1]) {
      const x = s * (w / 2 - 0.01);
      if (p.sides === "panel") kit.box(frame, 0.02, high - foot, upper, x, (foot + high) / 2, zBack + upper / 2);
      else grid(kit, frame, upper - 2 * e, y0, Math.min(high, topShelf), spec.light, (a, y) => [x, y, zBack + upper / 2 + a]);
    }
  }

  // Pied.
  if (p.base === "plinth") {
    kit.box(`paint:${shade(color, -0.2)}`, w, Math.max(foot, first - 0.012), d - 0.02, 0, Math.max(foot, first - 0.012) / 2, 0);
  } else {
    const xs = posts(p.base === "wheels" ? Math.max(2, Math.round(w / 1.6) + 1) : 2);
    const zs = [zBack + e, (p.frame === "legs" ? zBack + upper : d / 2) - e];
    for (const x of xs) {
      for (const z of zs) {
        if (p.base === "wheels") {
          kit.cyl("rubber", 0.033, 0.024, x, 0.033, z, "x", 14);
          kit.cyl("chrome", 0.016, 0.03, x, 0.033, z, "x", 10);
          kit.box("chrome", 0.036, 0.03, 0.03, x, foot - 0.012, z);
        } else kit.box("rubber", e * 1.15, 0.02, e * 1.15, x, 0.01, z);
      }
    }
    // Sans montants, l'étage du bas repose sur ses pieds.
    if (p.frame === "none") for (const x of xs) for (const z of zs) kit.box(frame, e, Math.max(0.01, first - foot), e, x, (foot + first) / 2, z);
  }

  // Panneau du haut.
  const signs: SignSpot[] = [];
  if (head > 0) {
    const tone = p.header_color || color;
    const y = ceiling + head / 2;
    const z = zBack + (p.frame === "back" ? 0.05 : e / 2);
    if (p.header === "perforated") {
      holes(kit, tone, w - 0.01, head, 0, y, z);
      for (const yy of [ceiling, H - 0.008]) bar(kit, `paint:${tone}`, [-w / 2, yy, z], [w / 2, yy, z], 0.018, true);
    } else {
      kit.box(`paint:${tone}`, w, head, 0.02, 0, y, z);
      // Le nom du rayon s'écrit en blanc : pas sur un panneau clair.
      const c = new THREE.Color(tone);
      if (0.3 * c.r + 0.59 * c.g + 0.11 * c.b < 0.5) signs.push({ x: 0, y, z: z + 0.0105, w: w - 0.04, h: head - 0.02, facing: 1 });
    }
  }

  const deepBox = p.support === "basket" || p.support === "crate";
  const lift = p.support === "crate" ? 0.014 : p.support === "glass" ? 0.006 : p.support === "basket" ? 0.006 : 0.012;
  return {
    top: Math.max(H, last + 0.05),
    signs,
    cells: (l, s) => {
      const lv = levels[l - 1];
      if (!lv || s < 1 || s > S) return [];
      const h = Math.max(0.05, lv.room - lift - 0.03);
      const cd = lv.deep * (deepBox ? 0.9 : 0.86);
      const drop = Math.sin(lv.tilt) * (lv.deep / 2);
      return [{
        x: -inner / 2 + bay * (s - 0.5), y: lv.y + lift + h / 2, z: lv.z, w: bay * (deepBox ? 0.92 : 0.95), h, d: cd,
        kind: deepBox ? "heap" : "box", facing: 1,
        rail: { y: lv.y - drop - 0.008, z: lv.z + (lv.deep / 2) * Math.cos(lv.tilt) + 0.008 },
        ...(deepBox ? { room: h } : {}),
        ...(lv.tilt ? { tilt: lv.tilt } : {}),
      }];
    },
  };
}

/** Grille : fils debout et traverses entre deux hauteurs, le long d'un panneau. */
function grid(pen: Pen, mat: string, w: number, y0: number, y1: number, light: boolean | undefined, at: (along: number, y: number) => P3) {
  if (w < 0.05 || y1 - y0 < 0.05) return;
  const n = clamp(Math.round(w / 0.05), 2, light ? 14 : 60);
  const m = clamp(Math.round((y1 - y0) / 0.12), 2, light ? 8 : 24);
  for (let i = 0; i <= n; i++) bar(pen, mat, at(-w / 2 + (w * i) / n, y0), at(-w / 2 + (w * i) / n, y1), 0.006);
  for (let i = 0; i <= m; i++) bar(pen, mat, at(-w / 2, y0 + ((y1 - y0) * i) / m), at(w / 2, y0 + ((y1 - y0) * i) / m), 0.008);
}

/** Paniers en fil d'un étage : plateau, tour en fil, devant plus bas au milieu pour se servir. */
function basket(pen: Pen, o: { at: THREE.Matrix4; wire: string; frame: string; inner: number; deep: number; room: number; S: number; step: number }) {
  const { at, wire, inner, deep, S, step } = o;
  const h = clamp(o.room * 0.36, 0.05, 0.13);
  const low = h * 0.55;
  const z1 = deep / 2;
  const bay = inner / S;
  const plate = new THREE.BoxGeometry(inner, 0.01, deep);
  plate.applyMatrix4(at);
  pen.add(wire, plate);
  const line = (a: P3, b: P3, size: number) => bar(pen, wire, a, b, size, false, at);
  for (let s = 0; s < S; s++) {
    const x0 = -inner / 2 + bay * s;
    // Bord de devant : haut près des côtés, bas au milieu.
    const a = bay * 0.2;
    const b = bay * 0.28;
    const edge = (x: number) => {
      const u = Math.min(x - x0, x0 + bay - x);
      return u >= b ? low : u <= a ? h : h - ((u - a) / (b - a)) * (h - low);
    };
    const pts = [0, a, b, bay - b, bay - a, bay].map((u) => [x0 + u, edge(x0 + u), z1] as const);
    for (let i = 1; i < pts.length; i++) line(pts[i - 1], pts[i], 0.01);
    line([x0, h, -z1], [x0 + bay, h, -z1], 0.009);
    const n = Math.max(3, Math.round(bay / step));
    for (let i = 0; i <= n; i++) {
      const x = x0 + (bay * i) / n;
      line([x, 0, z1], [x, edge(x), z1], 0.006);
      line([x, 0, -z1], [x, h, -z1], 0.006);
    }
  }
  // Côtés et séparations entre deux paniers.
  const n = Math.max(2, Math.round(deep / step));
  for (let s = 0; s <= S; s++) {
    const x = -inner / 2 + bay * s;
    line([x, h, -z1], [x, h, z1], 0.009);
    for (let i = 1; i < n; i++) {
      const z = -z1 + (deep * i) / n;
      line([x, 0, z], [x, h, z], 0.006);
    }
  }
}
