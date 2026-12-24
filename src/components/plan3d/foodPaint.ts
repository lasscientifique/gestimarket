// Aliments peints par l'application : croûte, glaçage, couches, garniture. Un article « à dessus » (gâteau, tarte,
// pizza, assiette) a deux images : le côté, et le dessus vu d'en haut. Rien n'est téléchargé.
import type { Food, FoodKind } from "./foods";
import { mulberry, shade } from "./materials";
import { plain } from "./text";

interface Paint {
  g: CanvasRenderingContext2D;
  w: number;
  h: number;
  rand: () => number;
  /** Nom simplifié (minuscules, sans accents). */
  name: string;
  taste: Taste;
}

// ───────────────────────────── Goûts ─────────────────────────────

interface Taste {
  icing: string;
  cream: string;
  sponge: string;
  /** Petits décors : fruits, copeaux, éclats. */
  bits: string[];
}
const TASTES: [RegExp, Taste][] = [
  [/ foret noire/, { icing: "#fbf5ec", cream: "#fff8ee", sponge: "#4a2818", bits: ["#9f1726", "#3b1d10", "#3b1d10"] }],
  [/ red velvet/, { icing: "#fdf6ec", cream: "#fff7ec", sponge: "#9b1f22", bits: ["#9b1f22"] }],
  [/ (chocolat|choco|cacao|brownie|opera|nutella|fondant)s? /, { icing: "#4a2616", cream: "#6d4028", sponge: "#53301d", bits: ["#f1dfc2", "#2b140b", "#7c4a2d"] }],
  [/ (fraise|framboise|fruits? rouges?|cerise|fraisier|framboisier)s? /, { icing: "#fbe4e4", cream: "#fff3ec", sponge: "#f0cf8f", bits: ["#cf2030", "#e23a45", "#a8152a"] }],
  [/ (mangue|abricot|peche|passion|orange|ananas)s? /, { icing: "#fbe0a4", cream: "#fff2d8", sponge: "#f0cf8f", bits: ["#f59a1b", "#ffb93b", "#f7c74f"] }],
  [/ (fruit|fruits|exotique)s? /, { icing: "#fdf1da", cream: "#fff6e4", sponge: "#f0cf8f", bits: ["#cf2030", "#f59a1b", "#6fa83a", "#3f2a6b", "#ffd45e"] }],
  [/ (citron|lemon)s? /, { icing: "#f8e58a", cream: "#fff5c2", sponge: "#f3d891", bits: ["#fdfbf2", "#e9c93a"] }],
  [/ (cafe|moka|tiramisu|cappuccino)s? /, { icing: "#b78a5e", cream: "#f3e2c8", sponge: "#c89a63", bits: ["#5a351f", "#3a2113"] }],
  [/ (caramel|praline|noisette|amande|beurre sale|speculoos)s? /, { icing: "#cf9148", cream: "#f5dfb5", sponge: "#dcae68", bits: ["#8a5526", "#f0cf95"] }],
  [/ pistaches? /, { icing: "#c5d59b", cream: "#eef3d6", sponge: "#dfc987", bits: ["#7f9a47", "#5d7a2f"] }],
  [/ (coco|vanille|chantilly|blanc)s? /, { icing: "#fcf8f0", cream: "#fffaf0", sponge: "#f0d596", bits: ["#ffffff", "#f3e6c8"] }],
  [/ anniversaire/, { icing: "#fdeef3", cream: "#fff6f0", sponge: "#f0d093", bits: ["#ec4899", "#38bdf8", "#facc15", "#34d399"] }],
];
const PLAIN: Taste = { icing: "#fbf0dc", cream: "#fff6e6", sponge: "#efcd8c", bits: ["#cf2030", "#f1dfc2"] };

// ───────────────────────────── Pinceaux ─────────────────────────────

type G = CanvasRenderingContext2D;
const TAU = Math.PI * 2;

const down = (g: G, y0: number, y1: number, ...stops: [number, string][]) => {
  const l = g.createLinearGradient(0, y0, 0, y1);
  for (const [k, c] of stops) l.addColorStop(k, c);
  return l;
};
const dot = (g: G, x: number, y: number, rx: number, ry = rx, a = 0) => {
  g.beginPath();
  g.ellipse(x, y, Math.max(0.2, rx), Math.max(0.2, ry), a, 0, TAU);
  g.fill();
};
/** Miettes, graines, bulles : de petites taches au hasard dans un rectangle. */
function specks({ g, rand }: Paint, x: number, y: number, w: number, h: number, n: number, colors: string[], r: number, alpha = 1) {
  g.save();
  g.globalAlpha *= alpha;
  for (let i = 0; i < n; i++) {
    g.fillStyle = colors[Math.floor(rand() * colors.length)];
    const s = r * (0.4 + rand() * 0.9);
    dot(g, x + rand() * w, y + rand() * h, s, s * (0.6 + rand() * 0.4), rand() * 3);
  }
  g.restore();
}
/** Contour symétrique d'un objet rond : rayon (part de la demi-largeur) à chaque hauteur (0 : en haut). */
function lathe(p: Paint, pts: [number, number][]) {
  const { g, w, h } = p;
  g.beginPath();
  pts.forEach(([r, y], i) => g[i ? "lineTo" : "moveTo"](w * (0.5 + r / 2), y * h));
  for (const [r, y] of [...pts].reverse()) g.lineTo(w * (0.5 - r / 2), y * h);
  g.closePath();
}
/** Bandes horizontales (part de la hauteur, couleur), sur toute la largeur. */
function bands({ g, w, h }: Paint, list: [number, string][]) {
  let y = 0;
  for (const [k, c] of list) {
    g.fillStyle = down(g, y * h, k * h, [0, shade(c, 0.1)], [0.5, c], [1, shade(c, -0.14)]);
    g.fillRect(0, y * h, w, (k - y) * h + 1);
    y = k;
  }
}
function capsule(g: G, x: number, y: number, w: number, h: number, r = h / 2) {
  const k = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + k, y);
  g.arcTo(x + w, y, x + w, y + h, k);
  g.arcTo(x + w, y + h, x, y + h, k);
  g.arcTo(x, y + h, x, y, k);
  g.arcTo(x, y, x + w, y, k);
  g.closePath();
}
/** Dégradé rond d'un dessus (centre, milieu, bord). */
const disc = ({ g, w }: Paint, ...stops: [number, string][]) => {
  const l = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
  for (const [k, c] of stops) l.addColorStop(k, c);
  return l;
};
const CRUST = { light: "#efc27d", gold: "#d9974a", brown: "#b06a2a", dark: "#7d4417", crumb: "#f6e2b8" };

/** Croûte dorée : claire dessous, brune dessus, un peu de grain. */
function crust(p: Paint, strength = 1) {
  const { g, w, h } = p;
  g.fillStyle = down(g, 0, h, [0, CRUST.gold], [0.25, CRUST.brown], [0.55, CRUST.gold], [0.85, CRUST.light], [1, CRUST.brown]);
  g.fillRect(0, 0, w, h);
  specks(p, 0, 0, w, h, 70 * strength, [CRUST.dark, CRUST.brown, CRUST.light, CRUST.crumb], h * 0.022, 0.35);
}
/** Entailles du boulanger : mie claire, bord relevé. */
function scores({ g, w, h }: Paint, n: number, lean: number, len: number) {
  for (let i = 0; i < n; i++) {
    const x = w * ((i + 0.5) / n);
    g.save();
    g.translate(x, h * 0.42);
    g.rotate(lean);
    g.fillStyle = CRUST.dark;
    dot(g, 0, -h * 0.035, len, h * 0.12);
    g.fillStyle = down(g, -h * 0.1, h * 0.1, [0, "#e7bd7c"], [1, CRUST.crumb]);
    dot(g, 0, 0, len, h * 0.105);
    g.restore();
  }
}

// ───────────────────────────── Pains ─────────────────────────────

const bread = (n: number, lean: number, round: number) => (p: Paint) => {
  const { g, w, h } = p;
  g.save();
  g.beginPath();
  // Bouts pointus d'une baguette, bouts ronds d'une miche.
  g.moveTo(0, h * 0.52);
  g.bezierCurveTo(w * round * 0.3, h * 0.02, w * round, 0, w * 0.5, 0);
  g.bezierCurveTo(w * (1 - round), 0, w * (1 - round * 0.3), h * 0.02, w, h * 0.52);
  g.bezierCurveTo(w * (1 - round * 0.3), h * 0.99, w * (1 - round), h, w * 0.5, h);
  g.bezierCurveTo(w * round, h, w * round * 0.3, h * 0.99, 0, h * 0.52);
  g.clip();
  crust(p);
  scores(p, n, lean, (w / n) * (n > 3 ? 0.44 : 0.3));
  specks(p, 0, 0, w, h * 0.6, 60, ["#fff8ea"], h * 0.012, 0.6);
  g.restore();
};

const croissant = (p: Paint) => {
  const { g, w, h, rand } = p;
  const N = 9;
  const at = (t: number, k: number): [number, number] => {
    const a = Math.PI * (1 - t);
    const half = h * (0.09 + 0.25 * Math.pow(Math.sin(Math.PI * t), 0.75));
    const [cx, cy] = [w / 2 + Math.cos(a) * w * 0.4, h * 0.86 - Math.sin(a) * h * 0.52];
    return [cx + Math.cos(a) * half * k * (w / h) * 0.55, cy - Math.sin(a) * half * k];
  };
  for (let s = 0; s < N; s++) {
    const t0 = s / N;
    const t1 = (s + 1) / N;
    const swell = 1 + 0.07 * Math.sin(Math.PI * ((s + 0.5) / N));
    g.beginPath();
    for (let i = 0; i <= 6; i++) g[i ? "lineTo" : "moveTo"](...at(t0 + ((t1 - t0) * i) / 6, i % 6 ? swell : 1));
    for (let i = 6; i >= 0; i--) g.lineTo(...at(t0 + ((t1 - t0) * i) / 6, -1));
    g.closePath();
    const [x0, y0] = at(t0, 0);
    const [x1, y1] = at(t1, 0);
    const l = g.createLinearGradient(x0, y0, x1, y1);
    l.addColorStop(0, CRUST.dark);
    l.addColorStop(0.18, CRUST.brown);
    l.addColorStop(0.5, "#e9ae5f");
    l.addColorStop(0.85, CRUST.gold);
    l.addColorStop(1, "#8f5220");
    g.fillStyle = l;
    g.fill();
    // Feuilletage : fines lignes dans le sens du rouleau.
    g.strokeStyle = "rgba(95,48,12,0.35)";
    g.lineWidth = Math.max(0.6, h * 0.008);
    for (let j = 0; j < 4; j++) {
      const k = -0.7 + j * 0.45 + rand() * 0.1;
      g.beginPath();
      g.moveTo(...at(t0 + 0.004, k));
      g.lineTo(...at(t1 - 0.004, k + 0.12));
      g.stroke();
    }
  }
  g.globalCompositeOperation = "source-atop";
  const shine = g.createLinearGradient(0, 0, 0, h);
  shine.addColorStop(0, "rgba(255,240,205,0.45)");
  shine.addColorStop(0.4, "rgba(255,240,205,0)");
  shine.addColorStop(1, "rgba(80,38,8,0.35)");
  g.fillStyle = shine;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = "source-over";
};

const painChocolat = (p: Paint) => {
  const { g, w, h } = p;
  g.save();
  capsule(g, 0, h * 0.04, w, h * 0.94, h * 0.34);
  g.clip();
  crust(p);
  g.strokeStyle = "rgba(100,52,14,0.55)";
  g.lineWidth = Math.max(0.8, h * 0.02);
  for (let i = 1; i < 6; i++) {
    g.beginPath();
    g.moveTo(0, h * (0.1 + i * 0.13));
    g.bezierCurveTo(w * 0.3, h * (0.02 + i * 0.14), w * 0.7, h * (0.02 + i * 0.14), w, h * (0.1 + i * 0.13));
    g.stroke();
  }
  // Les deux barres de chocolat dépassent.
  for (const x of [0.035, 0.965]) {
    g.fillStyle = "#3b1d10";
    dot(g, w * x, h * 0.44, w * 0.035, h * 0.1);
    dot(g, w * x, h * 0.72, w * 0.03, h * 0.09);
  }
  g.restore();
};

/** Pain rond à garnir. */
const bun = (p: Paint) => {
  const { g, w, h, rand } = p;
  lathe(p, [[0.28, 0], [0.64, 0.08], [0.88, 0.26], [0.98, 0.5], [1, 0.62], [0.95, 0.68], [0.96, 0.84], [0.82, 1]]);
  g.save();
  g.clip();
  g.fillStyle = down(g, 0, h, [0, "#b06a28"], [0.4, "#d99544"], [0.63, "#f0cd90"], [0.7, "#e3b06a"], [1, "#b9793a"]);
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 34; i++) {
    g.fillStyle = "#fdf1d0";
    dot(g, w * (0.14 + rand() * 0.72), h * (0.08 + rand() * 0.34), w * 0.013, h * 0.014, rand() * 3);
  }
  g.restore();
};

const raisinSide = (p: Paint) => {
  lathe(p, [[0.82, 0], [0.97, 0.25], [1, 0.6], [0.94, 1]]);
  p.g.save();
  p.g.clip();
  crust(p);
  p.g.restore();
};
const raisinTop = (p: Paint) => {
  const { g, w, rand } = p;
  g.fillStyle = disc(p, [0, "#e8b368"], [0.7, "#dd9f51"], [1, CRUST.brown]);
  g.fillRect(0, 0, w, w);
  for (const [c, lw] of [["#8f5220", 0.035], ["#fbe7b6", 0.018]] as const) {
    g.strokeStyle = c;
    g.lineWidth = w * lw;
    g.beginPath();
    for (let a = 0; a < TAU * 3.2; a += 0.12) g[a ? "lineTo" : "moveTo"](w / 2 + Math.cos(a) * a * w * 0.0215, w / 2 + Math.sin(a) * a * w * 0.0215);
    g.stroke();
  }
  for (let i = 0; i < 20; i++) {
    const a = rand() * TAU;
    const r = Math.sqrt(rand()) * w * 0.4;
    g.fillStyle = "#3a1c14";
    dot(g, w / 2 + Math.cos(a) * r, w / 2 + Math.sin(a) * r, w * 0.026, w * 0.018, a);
  }
};

const brioche = (p: Paint) => {
  const { g, w, h } = p;
  lathe(p, [[0.2, 0], [0.42, 0.04], [0.52, 0.14], [0.5, 0.27], [0.44, 0.33], [0.78, 0.38], [0.97, 0.48], [1, 0.58], [0.9, 0.72], [0.66, 1]]);
  g.save();
  g.clip();
  g.fillStyle = down(g, 0, h, [0, "#a75f22"], [0.2, "#d4893a"], [0.34, "#8f4f1c"], [0.44, "#c47b30"], [0.7, "#e8ae5c"], [1, "#d1903f"]);
  g.fillRect(0, 0, w, h);
  g.fillStyle = "rgba(110,58,18,0.35)";
  for (let i = 0; i < 9; i++) g.fillRect(w * (0.05 + i * 0.112), h * 0.66, w * 0.02, h * 0.34);
  specks(p, 0, 0, w, h * 0.6, 26, ["#fff3d8"], h * 0.012, 0.7);
  g.restore();
};

const painMie = (p: Paint) => {
  const { g, w, h } = p;
  g.save();
  capsule(g, 0, 0, w, h, h * 0.22);
  g.clip();
  g.fillStyle = down(g, 0, h, [0, "#a9642a"], [0.18, "#c98139"], [0.4, "#dda158"], [1, "#c98a45"]);
  g.fillRect(0, 0, w, h);
  specks(p, 0, 0, w, h, 40, [CRUST.dark, CRUST.light], h * 0.012, 0.3);
  g.restore();
};

// ───────────────────────────── Pâtisseries ─────────────────────────────

/** Gâteau entier : carton doré, glaçage qui coule sur les côtés, poches de crème sur le bord. */
const cakeSide = (p: Paint) => {
  const { g, w, h, rand, taste: t } = p;
  lathe(p, [[0.8, 0], [0.87, 0.05], [0.89, 0.12], [0.86, 0.17], [0.89, 0.22], [0.9, 0.9], [0.9, 0.93], [1, 0.94], [1, 1]]);
  g.save();
  g.clip();
  const side = t.icing === TASTES[0][1].icing ? t.icing : shade(t.cream, -0.02);
  g.fillStyle = down(g, 0, h, [0, shade(side, 0.15)], [0.2, side], [1, shade(side, -0.16)]);
  g.fillRect(0, 0, w, h);
  // Coulures du glaçage.
  g.fillStyle = down(g, 0, h * 0.6, [0, shade(t.icing, 0.12)], [1, shade(t.icing, -0.12)]);
  g.beginPath();
  g.moveTo(0, h * 0.14);
  const n = 15;
  for (let i = 0; i < n; i++) {
    const x0 = (i / n) * w;
    const x1 = ((i + 1) / n) * w;
    const y = h * (0.3 + rand() * 0.26);
    g.lineTo(x0, h * 0.25);
    g.bezierCurveTo(x0 + (x1 - x0) * 0.1, y, x0 + (x1 - x0) * 0.75, y, x0 + (x1 - x0) * 0.82, h * 0.25);
  }
  g.lineTo(w, h * 0.25);
  g.lineTo(w, h * 0.14);
  g.closePath();
  g.fill();
  // Poches de crème, perles du bas, carton.
  for (let i = 0; i < 17; i++) {
    const x = ((i + 0.5) / 17) * w;
    g.fillStyle = down(g, 0, h * 0.2, [0, "#ffffff"], [0.5, t.cream], [1, shade(t.cream, -0.22)]);
    dot(g, x, h * 0.1, w * 0.032, h * 0.095);
    g.fillStyle = shade(t.cream, -0.05);
    dot(g, x, h * 0.9, w * 0.03, h * 0.045);
  }
  specks(p, 0, h * 0.6, w, h * 0.24, 26, t.bits, h * 0.018, 0.9);
  g.fillStyle = down(g, h * 0.94, h, [0, "#f0d48a"], [1, "#b98a35"]);
  g.fillRect(0, h * 0.94, w, h * 0.06);
  g.restore();
};
const cakeTop = (p: Paint) => {
  const { g, w, rand, taste: t, name } = p;
  const c = w / 2;
  g.fillStyle = disc(p, [0, shade(t.icing, 0.14)], [0.6, t.icing], [1, shade(t.icing, -0.1)]);
  g.fillRect(0, 0, w, w);
  // Reflet du glaçage.
  g.fillStyle = "rgba(255,255,255,0.22)";
  dot(g, w * 0.4, w * 0.36, w * 0.2, w * 0.09, -0.5);
  const fruit = t.bits.length > 1 && !/ (chocolat|cafe|moka|caramel|vanille|coco|anniversaire|praline)/.test(name);
  if (/ anniversaire/.test(name)) {
    specks(p, w * 0.12, w * 0.12, w * 0.76, w * 0.76, 90, t.bits, w * 0.012);
    g.fillStyle = "#be185d";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `italic 700 ${w * 0.115}px Georgia, serif`;
    g.fillText("Joyeux", c, w * 0.43);
    g.fillText("anniversaire", c, w * 0.56, w * 0.62);
  } else {
    for (let i = 0; i < 26; i++) {
      const a = rand() * TAU;
      const r = Math.sqrt(rand()) * w * 0.25;
      berry(g, c + Math.cos(a) * r, c + Math.sin(a) * r, w * (fruit ? 0.045 : 0.02), t.bits[Math.floor(rand() * t.bits.length)]);
    }
  }
  // Couronne de crème.
  const n = 14;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const [x, y] = [c + Math.cos(a) * w * 0.4, c + Math.sin(a) * w * 0.4];
    g.fillStyle = shade(t.cream, -0.24);
    dot(g, x, y + w * 0.012, w * 0.068);
    g.fillStyle = t.cream;
    dot(g, x, y, w * 0.062);
    g.fillStyle = "#ffffff";
    dot(g, x - w * 0.012, y - w * 0.014, w * 0.03);
    if (i % 2) berry(g, x, y - w * 0.01, w * 0.026, t.bits[0]);
  }
};
function berry(g: G, x: number, y: number, r: number, color: string) {
  g.fillStyle = "rgba(60,20,10,0.28)";
  dot(g, x + r * 0.15, y + r * 0.35, r);
  g.fillStyle = color;
  dot(g, x, y, r);
  g.fillStyle = shade(color, -0.25);
  dot(g, x + r * 0.2, y + r * 0.35, r * 0.6, r * 0.45);
  g.fillStyle = "rgba(255,255,255,0.65)";
  dot(g, x - r * 0.35, y - r * 0.38, r * 0.24);
}

/** Part de gâteau, opéra, mille-feuille… : les couches se voient sur tous les côtés. */
const slice = (p: Paint) => {
  const { g, w, h, taste: t, name } = p;
  if (/ mille ?feuille/.test(name)) {
    bands(p, [[0.12, "#fdfaf2"], [0.3, "#c98439"], [0.48, "#fbe9b6"], [0.64, "#c98439"], [0.82, "#fbe9b6"], [1, "#b9732c"]]);
    g.strokeStyle = "rgba(110,58,16,0.5)";
    g.lineWidth = Math.max(0.6, h * 0.012);
    for (const y of [0.16, 0.21, 0.26, 0.52, 0.57, 0.86, 0.91, 0.96]) {
      g.beginPath();
      g.moveTo(0, h * y);
      g.lineTo(w, h * (y + 0.012));
      g.stroke();
    }
    g.fillStyle = "#4a2616";
    for (let i = 0; i < 6; i++) g.fillRect(w * (0.06 + i * 0.16), 0, w * 0.05, h * 0.05);
    return;
  }
  if (/ (brownie|fondant|moelleux)/.test(name)) {
    bands(p, [[0.16, "#6a3f28"], [1, "#3f2114"]]);
    specks(p, 0, 0, w, h, 90, ["#25100a", "#5b3422", "#8a5a3c"], h * 0.03, 0.7);
    return;
  }
  if (/ flan/.test(name)) {
    bands(p, [[0.1, "#8a4b1c"], [0.2, "#e2a549"], [0.88, "#f7d98c"], [1, "#c1803a"]]);
    specks(p, 0, 0, w, h * 0.14, 30, ["#5d2f10"], h * 0.05, 0.6);
    return;
  }
  const S = t.sponge;
  const C = t.cream;
  bands(p, [[0.13, t.icing], [0.34, S], [0.44, C], [0.64, S], [0.74, C], [0.95, S], [1, shade(S, -0.2)]]);
  for (const y of [0.15, 0.45, 0.75]) specks(p, 0, h * y, w, h * 0.19, 34, [shade(S, -0.22), shade(S, 0.2)], h * 0.016, 0.6);
};

const eclair = (p: Paint) => {
  const { g, w, h, taste: t } = p;
  g.save();
  capsule(g, 0, h * 0.04, w, h * 0.96, h * 0.48);
  g.clip();
  g.fillStyle = down(g, 0, h, [0, "#d39a4f"], [0.6, "#d8a158"], [1, "#a76a2b"]);
  g.fillRect(0, 0, w, h);
  specks(p, 0, h * 0.4, w, h * 0.6, 34, ["#8f5722", "#f0c989"], h * 0.02, 0.4);
  // Glaçage sur le dessus, reflet et filets.
  g.fillStyle = down(g, 0, h * 0.55, [0, shade(t.icing, 0.18)], [0.5, t.icing], [1, shade(t.icing, -0.2)]);
  g.beginPath();
  g.moveTo(w * 0.03, 0);
  g.lineTo(w * 0.97, 0);
  g.bezierCurveTo(w * 1.0, h * 0.36, w * 0.96, h * 0.56, w * 0.9, h * 0.46);
  g.bezierCurveTo(w * 0.76, h * 0.62, w * 0.64, h * 0.44, w * 0.5, h * 0.54);
  g.bezierCurveTo(w * 0.36, h * 0.62, w * 0.24, h * 0.42, w * 0.1, h * 0.5);
  g.bezierCurveTo(w * 0.04, h * 0.54, w * 0.0, h * 0.36, w * 0.03, 0);
  g.fill();
  g.strokeStyle = shade(t.cream, 0.1);
  g.lineWidth = h * 0.035;
  g.beginPath();
  for (let i = 0; i <= 18; i++) g[i ? "lineTo" : "moveTo"](w * (0.08 + i * 0.047), h * (i % 2 ? 0.12 : 0.34));
  g.stroke();
  g.fillStyle = "rgba(255,255,255,0.4)";
  dot(g, w * 0.5, h * 0.12, w * 0.36, h * 0.03);
  g.restore();
};

const chou = (p: Paint) => {
  const { g, w, h, taste: t } = p;
  lathe(p, [[0.3, 0], [0.62, 0.06], [0.84, 0.2], [0.92, 0.36], [0.9, 0.44], [1, 0.5], [0.96, 0.58], [1, 0.66], [0.94, 0.84], [0.7, 1]]);
  g.save();
  g.clip();
  g.fillStyle = down(g, 0, h, [0, "#b8742f"], [0.3, "#dda458"], [0.44, "#c78a42"]);
  g.fillRect(0, 0, w, h);
  g.fillStyle = t.cream;
  g.fillRect(0, h * 0.44, w, h * 0.17);
  g.fillStyle = down(g, h * 0.61, h, [0, "#d9a052"], [1, "#a96c2c"]);
  g.fillRect(0, h * 0.61, w, h * 0.4);
  specks(p, 0, 0, w, h * 0.4, 46, ["#ffffff"], h * 0.012, 0.85);
  g.restore();
};

const cupcake = (p: Paint) => {
  const { g, w, h, taste: t } = p;
  lathe(p, [[0.06, 0], [0.26, 0.05], [0.38, 0.12], [0.36, 0.15], [0.62, 0.21], [0.66, 0.27], [0.62, 0.3], [0.9, 0.38], [0.97, 0.46], [0.9, 0.52], [0.86, 0.54], [0.64, 1]]);
  g.save();
  g.clip();
  for (const [y0, y1] of [[0, 0.15], [0.15, 0.3], [0.3, 0.54]]) {
    g.fillStyle = down(g, y0 * h, y1 * h, [0, shade(t.icing, 0.25)], [0.6, t.icing], [1, shade(t.icing, -0.25)]);
    g.fillRect(0, y0 * h, w, (y1 - y0) * h + 1);
  }
  specks(p, 0, h * 0.05, w, h * 0.42, 40, t.bits, h * 0.014);
  g.fillStyle = down(g, h * 0.54, h, [0, shade(t.sponge, 0.1)], [1, shade(t.sponge, -0.2)]);
  g.fillRect(0, h * 0.54, w, h * 0.46);
  g.fillStyle = "rgba(70,35,15,0.25)";
  for (let i = 0; i < 16; i++) g.fillRect(w * (i / 16), h * 0.54, w * 0.022, h * 0.46);
  g.restore();
};

const muffin = (p: Paint) => {
  const { g, w, h, taste: t } = p;
  lathe(p, [[0.4, 0], [0.72, 0.07], [0.93, 0.2], [1, 0.34], [0.94, 0.45], [0.8, 0.5], [0.62, 1]]);
  g.save();
  g.clip();
  const c = t === PLAIN ? "#cf9147" : t.sponge;
  g.fillStyle = down(g, 0, h * 0.5, [0, shade(c, 0.05)], [0.6, c], [1, shade(c, -0.25)]);
  g.fillRect(0, 0, w, h);
  specks(p, 0, 0, w, h * 0.45, 34, ["#3b1d10", shade(c, 0.25), shade(c, -0.3)], h * 0.022, 0.75);
  g.fillStyle = down(g, h * 0.48, h, [0, "#f3e8d3"], [1, "#d9c6a2"]);
  g.fillRect(0, h * 0.48, w, h * 0.52);
  g.fillStyle = "rgba(120,90,50,0.3)";
  for (let i = 0; i < 16; i++) g.fillRect(w * (i / 16), h * 0.48, w * 0.02, h * 0.52);
  g.restore();
};

const macaron = (p: Paint) => {
  const { g, w, h, taste: t, rand } = p;
  const colors = ["#e9b7c6", "#c9dca4", "#c89a6b", "#f3dd97", "#b9a5d6", "#8d5a3d"];
  const c = t === PLAIN ? colors[Math.floor(rand() * colors.length)] : t.icing;
  lathe(p, [[0.5, 0], [0.82, 0.08], [0.97, 0.24], [0.96, 0.33], [1, 0.38], [0.92, 0.44], [0.92, 0.57], [1, 0.62], [0.96, 0.67], [0.97, 0.8], [0.84, 0.94], [0.6, 1]]);
  g.save();
  g.clip();
  bands(p, [[0.33, c], [0.43, shade(c, -0.12)], [0.58, t.cream], [0.67, shade(c, -0.12)], [1, c]]);
  specks(p, 0, h * 0.32, w, h * 0.1, 40, [shade(c, -0.3), shade(c, 0.3)], h * 0.03, 0.7);
  specks(p, 0, h * 0.59, w, h * 0.08, 40, [shade(c, -0.3), shade(c, 0.3)], h * 0.03, 0.7);
  g.restore();
};

const donut = (p: Paint) => {
  const { g, w, h, taste: t } = p;
  const ring = (r: number, hole: number) => {
    g.beginPath();
    g.ellipse(w / 2, h / 2, w * r, h * r, 0, 0, TAU);
    g.ellipse(w / 2, h / 2, w * hole, h * hole, 0, 0, TAU, true);
  };
  ring(0.5, 0.14);
  const l = g.createRadialGradient(w / 2, h / 2, w * 0.12, w / 2, h / 2, w * 0.5);
  l.addColorStop(0, "#a4632a");
  l.addColorStop(0.5, "#e2a759");
  l.addColorStop(1, "#a9682c");
  g.fillStyle = l;
  g.fill();
  if (/ sucre/.test(p.name)) {
    g.globalCompositeOperation = "source-atop";
    specks(p, 0, 0, w, h, 160, ["#ffffff"], w * 0.011, 0.9);
  } else {
    ring(0.45, 0.17);
    const s = g.createRadialGradient(w * 0.42, h * 0.38, w * 0.05, w / 2, h / 2, w * 0.5);
    const icing = t === PLAIN ? "#f0a3bd" : t.icing;
    s.addColorStop(0, shade(icing, 0.3));
    s.addColorStop(0.6, icing);
    s.addColorStop(1, shade(icing, -0.2));
    g.fillStyle = s;
    g.fill();
    g.globalCompositeOperation = "source-atop";
    for (let i = 0; i < 38; i++) {
      const a = p.rand() * TAU;
      const r = w * (0.21 + p.rand() * 0.2);
      g.fillStyle = ["#38bdf8", "#facc15", "#ffffff", "#f43f5e", "#34d399"][i % 5];
      dot(g, w / 2 + Math.cos(a) * r, h / 2 + Math.sin(a) * r, w * 0.021, w * 0.008, p.rand() * 3);
    }
  }
  g.globalCompositeOperation = "source-over";
};

/** Beignet rond, boulette, galette frite (gâteau de haricot, farimassa…). */
const fritter = (p: Paint) => {
  const { g, w, h } = p;
  g.save();
  g.beginPath();
  for (let a = 0; a < TAU; a += 0.2) {
    const k = 0.95 + 0.05 * Math.sin(a * 5 + 1) * Math.cos(a * 3);
    g[a ? "lineTo" : "moveTo"](w / 2 + Math.cos(a) * (w / 2) * k, h / 2 + Math.sin(a) * (h / 2) * k);
  }
  g.closePath();
  g.clip();
  const l = g.createRadialGradient(w * 0.42, h * 0.32, w * 0.04, w / 2, h / 2, w * 0.56);
  l.addColorStop(0, "#efb866");
  l.addColorStop(0.55, "#c77f34");
  l.addColorStop(1, "#7d4417");
  g.fillStyle = l;
  g.fillRect(0, 0, w, h);
  specks(p, 0, 0, w, h, 80, ["#7a4014", "#f3c986", "#a7621f"], h * 0.03, 0.45);
  if (/ sucre/.test(p.name)) specks(p, 0, 0, w, h, 90, ["#ffffff"], h * 0.012, 0.9);
  g.restore();
};

const loaf = (p: Paint) => {
  const { g, w, h, taste: t } = p;
  g.save();
  g.beginPath();
  g.moveTo(w * 0.04, h);
  g.lineTo(0, h * 0.42);
  g.bezierCurveTo(w * 0.02, h * 0.12, w * 0.2, 0, w * 0.5, 0);
  g.bezierCurveTo(w * 0.8, 0, w * 0.98, h * 0.12, w, h * 0.42);
  g.lineTo(w * 0.96, h);
  g.closePath();
  g.clip();
  const c = t === PLAIN ? "#d59a4c" : t.sponge;
  g.fillStyle = down(g, 0, h, [0, shade(c, -0.18)], [0.3, shade(c, -0.05)], [0.6, c], [1, shade(c, -0.3)]);
  g.fillRect(0, 0, w, h);
  g.fillStyle = shade(c, 0.35);
  g.beginPath();
  g.moveTo(w * 0.14, h * 0.17);
  g.bezierCurveTo(w * 0.35, h * 0.02, w * 0.6, h * 0.16, w * 0.87, h * 0.13);
  g.bezierCurveTo(w * 0.62, h * 0.3, w * 0.36, h * 0.18, w * 0.14, h * 0.17);
  g.fill();
  specks(p, 0, 0, w, h, 80, [shade(c, -0.35), shade(c, 0.3), ...t.bits], h * 0.018, 0.5);
  g.restore();
};

// ───────────────────────────── Tartes, pizzas, galettes ─────────────────────────────

const pieSide = (p: Paint) => {
  lathe(p, [[0.93, 0], [0.98, 0.14], [1, 0.3], [0.97, 0.45], [0.88, 1]]);
  const { g, w, h } = p;
  g.save();
  g.clip();
  crust(p, 1.4);
  g.fillStyle = "rgba(100,52,14,0.35)";
  for (let i = 0; i < 34; i++) g.fillRect(w * (i / 34), h * 0.4, w * 0.011, h * 0.6);
  g.restore();
};
const pieTop = (p: Paint) => {
  const { g, w, rand, name, taste: t } = p;
  const c = w / 2;
  const savoury = / (quiche|legume|poireau|thon|poulet|fromage|epinard)/.test(name);
  g.fillStyle = disc(p, [0, "#e9b062"], [0.86, "#dfa04f"], [1, CRUST.brown]);
  g.fillRect(0, 0, w, w);
  const fill = savoury ? "#f3cf72" : / citron/.test(name) ? "#f7dc55" : / (chocolat|choco)/.test(name) ? "#432213" : / pommes?/.test(name) ? "#f0c566" : t.cream;
  g.fillStyle = shade(fill, -0.25);
  dot(g, c, c, w * 0.43);
  g.fillStyle = fill;
  dot(g, c, c * 1.005, w * 0.42);
  if (savoury) {
    specks(p, w * 0.12, w * 0.12, w * 0.76, w * 0.76, 60, ["#c0702c", "#a85d20", "#6d8f3a", "#f9e6ae"], w * 0.028, 0.75);
  } else if (/ pommes?/.test(name)) {
    for (let r = 0.36; r > 0.05; r -= 0.1)
      for (let a = 0; a < TAU; a += 0.09 / r) {
        const [x, y] = [c + Math.cos(a) * r * w, c + Math.sin(a) * r * w];
        g.fillStyle = "#a8682a";
        dot(g, x, y, w * 0.062, w * 0.03, a + 1.2);
        g.fillStyle = "#f6d684";
        dot(g, x, y - w * 0.006, w * 0.056, w * 0.024, a + 1.2);
      }
  } else if (/ (citron|chocolat|choco)/.test(name)) {
    g.fillStyle = "rgba(255,255,255,0.25)";
    dot(g, w * 0.4, w * 0.36, w * 0.18, w * 0.07, -0.5);
    if (/ meringue/.test(name)) for (let i = 0; i < 26; i++) berry(g, c + (rand() - 0.5) * w * 0.6, c + (rand() - 0.5) * w * 0.6, w * 0.055, "#fdf3dc");
  } else {
    // Fruits rangés en cercles.
    const colors = t.bits.filter((b) => b !== "#f1dfc2");
    let k = 0;
    for (let r = 0.36; r >= 0; r -= 0.088, k++) {
      const n = Math.max(1, Math.round((TAU * r) / 0.092));
      for (let i = 0; i < n; i++) berry(g, c + Math.cos((i / n) * TAU + k) * r * w, c + Math.sin((i / n) * TAU + k) * r * w, w * 0.046, colors[(colors.length > 3 ? k : i) % colors.length]);
    }
  }
};
const pizzaSide = (p: Paint) => {
  lathe(p, [[0.94, 0], [1, 0.35], [0.98, 0.75], [0.9, 1]]);
  p.g.save();
  p.g.clip();
  crust(p, 1.5);
  p.g.restore();
};
const pizzaTop = (p: Paint) => {
  const { g, w, rand, name } = p;
  const c = w / 2;
  g.fillStyle = disc(p, [0, "#e2ab5e"], [0.84, "#e0a452"], [0.93, "#c98239"], [1, "#9c5a20"]);
  g.fillRect(0, 0, w, w);
  specks(p, 0, 0, w, w, 60, ["#6f3a11", "#f2cd8c"], w * 0.014, 0.5);
  g.fillStyle = "#b8321c";
  dot(g, c, c, w * 0.41);
  g.fillStyle = "#f4cf6b";
  dot(g, c, c, w * 0.392);
  const spread = (n: number, f: (x: number, y: number, a: number) => void) => {
    for (let i = 0; i < n; i++) {
      // Garniture répartie en spirale : ni tas, ni trou.
      const a = i * 2.39996 + rand() * 0.3;
      const r = Math.sqrt((i + 0.5) / n) * w * 0.35;
      f(c + Math.cos(a) * r, c + Math.sin(a) * r, rand() * 3);
    }
  };
  specks(p, w * 0.14, w * 0.14, w * 0.72, w * 0.72, 70, ["#fff3c8", "#e79c3c", "#d2521f"], w * 0.032, 0.5);
  if (/ (margherita|margarita|fromage)/.test(name)) {
    spread(9, (x, y) => berry(g, x, y, w * 0.05, "#fdf6e0"));
    spread(8, (x, y, a) => ((g.fillStyle = "#3f7a2c"), dot(g, x + w * 0.03, y, w * 0.04, w * 0.02, a)));
  } else if (/ (vegetarienne|legume)/.test(name)) {
    spread(16, (x, y, a) => ((g.fillStyle = a > 1.5 ? "#4d8a33" : "#d43a2a"), dot(g, x, y, w * 0.045, w * 0.018, a)));
  } else {
    spread(13, (x, y) => {
      g.fillStyle = "rgba(90,20,8,0.4)";
      dot(g, x, y + w * 0.008, w * 0.052);
      g.fillStyle = / (viande|boeuf|merguez)/.test(name) ? "#6f3a1e" : / (poulet|thon)/.test(name) ? "#b97a40" : "#b5281f";
      dot(g, x, y, w * 0.049);
      g.fillStyle = "rgba(255,200,160,0.35)";
      dot(g, x - w * 0.012, y - w * 0.012, w * 0.022);
    });
  }
  spread(9, (x, y) => {
    g.fillStyle = "#1f1a14";
    dot(g, x - w * 0.05, y + w * 0.02, w * 0.019);
    g.fillStyle = "#e9b85a";
    dot(g, x - w * 0.05, y + w * 0.02, w * 0.008);
  });
};
const flatTop = (chips: boolean) => (p: Paint) => {
  const { g, w } = p;
  g.fillStyle = disc(p, [0, "#eab665"], [0.75, "#d9994a"], [1, "#a9662a"]);
  g.fillRect(0, 0, w, w);
  specks(p, 0, 0, w, w, 90, ["#8f5722", "#f5d598", "#b9762f"], w * 0.022, 0.5);
  if (chips) for (let i = 0; i < 16; i++) berry(g, w * (0.16 + p.rand() * 0.68), w * (0.16 + p.rand() * 0.68), w * 0.04, "#3b1d10");
};

// ───────────────────────────── Snacks ─────────────────────────────

const burger = (p: Paint) => {
  const { g, w, h, rand } = p;
  lathe(p, [[0.28, 0], [0.62, 0.05], [0.83, 0.15], [0.92, 0.28], [0.9, 0.36], [1, 0.4], [1, 0.45], [0.93, 0.47], [0.93, 0.52], [0.98, 0.54], [0.97, 0.72], [0.91, 0.74], [0.92, 0.88], [0.8, 1]]);
  g.save();
  g.clip();
  g.fillStyle = down(g, 0, h * 0.37, [0, "#b8702a"], [0.35, "#dc9b47"], [1, "#e7b266"]);
  g.fillRect(0, 0, w, h * 0.37);
  g.fillStyle = "#6fa034";
  g.fillRect(0, h * 0.36, w, h * 0.1);
  g.fillStyle = "#92c04d";
  for (let i = 0; i < 16; i++) dot(g, w * ((i + 0.5) / 16), h * (0.4 + (i % 2) * 0.03), w * 0.035, h * 0.028);
  g.fillStyle = "#cf3324";
  g.fillRect(0, h * 0.455, w, h * 0.06);
  g.fillStyle = down(g, h * 0.52, h * 0.74, [0, "#6f3d22"], [1, "#3f2012"]);
  g.fillRect(0, h * 0.51, w, h * 0.23);
  specks(p, 0, h * 0.54, w, h * 0.2, 70, ["#2a140b", "#8a5233"], h * 0.018, 0.7);
  // Fromage qui fond en pointes.
  g.fillStyle = "#f6b42c";
  g.beginPath();
  g.moveTo(0, h * 0.505);
  for (let i = 0; i < 7; i++) {
    g.lineTo(w * ((i + 0.5) / 7), h * (0.58 + rand() * 0.06));
    g.lineTo(w * ((i + 1) / 7), h * 0.53);
  }
  g.lineTo(w, h * 0.505);
  g.closePath();
  g.fill();
  g.fillStyle = down(g, h * 0.73, h, [0, "#f0c987"], [0.4, "#dda052"], [1, "#b77434"]);
  g.fillRect(0, h * 0.735, w, h * 0.27);
  for (let i = 0; i < 34; i++) {
    g.fillStyle = "#fdf1d0";
    dot(g, w * (0.14 + rand() * 0.72), h * (0.04 + rand() * 0.2), w * 0.013, h * 0.008, rand() * 3);
  }
  g.restore();
};

const sandwich = (p: Paint) => {
  const { g, w, h, rand } = p;
  g.save();
  capsule(g, 0, 0, w, h, h * 0.42);
  g.clip();
  crust(p);
  scores(p, 4, -0.35, w * 0.07);
  const band = (y: number, d: number, c: string, wave: number) => {
    g.fillStyle = down(g, y * h, (y + d) * h, [0, shade(c, 0.15)], [1, shade(c, -0.2)]);
    g.beginPath();
    g.moveTo(0, y * h);
    for (let i = 0; i <= 22; i++) g.lineTo((i / 22) * w, h * (y + (i % 2 ? wave : 0)));
    for (let i = 22; i >= 0; i--) g.lineTo((i / 22) * w, h * (y + d + (i % 2 ? 0 : wave) + rand() * 0.02));
    g.closePath();
    g.fill();
  };
  band(0.46, 0.12, "#f7e8c4", 0);
  band(0.5, 0.12, "#7fb23e", 0.05);
  band(0.58, 0.09, "#d23a28", 0.02);
  band(0.64, 0.11, / (poulet|dinde|thon)/.test(p.name) ? "#e3b98a" : / (oeuf|omelette)/.test(p.name) ? "#f6cf58" : "#8a4a2c", 0.03);
  g.restore();
};

/** Samoussa : triangle doré. */
const samoussa = (p: Paint) => {
  const { g, w, h } = p;
  g.save();
  g.beginPath();
  g.moveTo(w * 0.5, 0);
  g.quadraticCurveTo(w * 0.8, h * 0.42, w, h * 0.92);
  g.quadraticCurveTo(w * 0.98, h, w * 0.9, h);
  g.lineTo(w * 0.1, h);
  g.quadraticCurveTo(w * 0.02, h, 0, h * 0.92);
  g.quadraticCurveTo(w * 0.2, h * 0.42, w * 0.5, 0);
  g.closePath();
  g.clip();
  crust(p, 1.4);
  g.strokeStyle = "rgba(110,58,16,0.5)";
  g.lineWidth = h * 0.02;
  g.beginPath();
  g.moveTo(w * 0.5, 0);
  g.lineTo(w * 0.7, h);
  g.stroke();
  g.restore();
};
/** Pastel, fataya, chausson, rissole : demi-lune au bord pincé. */
const turnover = (p: Paint) => {
  const { g, w, h } = p;
  g.save();
  g.beginPath();
  g.moveTo(0, h * 0.82);
  g.bezierCurveTo(w * 0.02, h * 0.25, w * 0.26, 0, w * 0.5, 0);
  g.bezierCurveTo(w * 0.74, 0, w * 0.98, h * 0.25, w, h * 0.82);
  g.quadraticCurveTo(w * 0.5, h * 1.12, 0, h * 0.82);
  g.closePath();
  g.clip();
  crust(p, 1.4);
  g.strokeStyle = "rgba(95,48,12,0.6)";
  g.lineWidth = h * 0.025;
  for (let i = 1; i < 18; i++) {
    const a = Math.PI * (1 - i / 18);
    const [x, y] = [w / 2 + Math.cos(a) * w * 0.49, h * 0.82 - Math.sin(a) * h * 0.8];
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (w / 2 - x) * 0.13, y + (h * 0.82 - y) * 0.13 + h * 0.02);
    g.stroke();
  }
  g.restore();
};
/** Nem, rouleau, chawarma, tacos : rouleau doré. */
const roll = (p: Paint) => {
  const { g, w, h, name } = p;
  g.save();
  capsule(g, 0, 0, w, h, h * 0.4);
  g.clip();
  if (/ (nem|rouleau|saucisse)/.test(name)) crust(p, 1.4);
  else {
    g.fillStyle = down(g, 0, h, [0, "#f4deb0"], [0.5, "#edcf97"], [1, "#c69a5b"]);
    g.fillRect(0, 0, w, h);
    specks(p, 0, 0, w, h, 46, ["#9c6227", "#7a4517"], h * 0.045, 0.5);
    g.fillStyle = "#6fa034";
    dot(g, w * 0.99, h * 0.35, w * 0.035, h * 0.16);
    g.fillStyle = "#cf3a26";
    dot(g, w * 0.99, h * 0.62, w * 0.035, h * 0.16);
  }
  g.restore();
};
const brochette = (p: Paint) => {
  const { g, w, h, rand } = p;
  g.fillStyle = "#d9b77e";
  g.fillRect(0, h * 0.44, w, h * 0.12);
  const n = 7;
  for (let i = 0; i < n; i++) {
    const x = w * (0.13 + (i * 0.8) / n);
    const veg = i % 3 === 1;
    const c = veg ? (i % 2 ? "#5b9334" : "#c93325") : "#7a4023";
    g.fillStyle = down(g, 0, h, [0, shade(c, 0.25)], [0.5, c], [1, shade(c, -0.35)]);
    capsule(g, x, h * (veg ? 0.12 : 0.02 + rand() * 0.05), w * (veg ? 0.05 : 0.105), h * (veg ? 0.76 : 0.94), h * 0.22);
    g.fill();
    g.fillStyle = "rgba(35,14,6,0.4)";
    if (!veg) for (let k = 0; k < 3; k++) g.fillRect(x + w * (0.018 + k * 0.03), h * 0.12, w * 0.009, h * 0.74);
  }
};

// ───────────────────────────── Plats et tasses ─────────────────────────────

interface Dish {
  base: string[];
  meat?: string;
  sauce?: string;
  green?: boolean;
}
const DISHES: [RegExp, Dish][] = [
  [/ (tieb|thieb|thiep|ceebu|riz (au )?gras|jollof|wolof)/, { base: ["#d9682a", "#c9551f", "#ef8f45", "#e27a35"], meat: "#8c4b26", green: true }],
  [/ yassa/, { base: ["#fbf5e6", "#fffdf6", "#eee3c8"], meat: "#a3622c", sauce: "#d8a641" }],
  [/ (mafe|tigadegue|arachide|tiguadegue)/, { base: ["#fbf5e6", "#fffdf6", "#eee3c8"], meat: "#7c4323", sauce: "#b5622a" }],
  [/ (attieke|garba|foutou|fufu|to |couscous|fonio|semoule)/, { base: ["#f6dc8e", "#fbe8ad", "#e6c264"], meat: "#96562b", sauce: "#b2431f", green: true }],
  [/ (brais|grill|roti|frit )/, { base: ["#d98a26", "#eda63d", "#c9771d"], meat: "#7a3f1c", green: true }],
  [/ (aloco|alloco)/, { base: ["#d98a26", "#b9651a", "#eda63d"], sauce: "#b2431f" }],
  [/ frites/, { base: ["#f3c04f", "#e5a838", "#fad67d"], meat: "#7a4023" }],
  [/ (spaghetti|pates|macaroni|lasagne)/, { base: ["#f5dc94", "#fae9b6", "#e3c06a"], meat: "#8c4326", sauce: "#b8321c" }],
  [/ salades?/, { base: ["#7fb23e", "#5e9330", "#a5cf62", "#d23a28", "#f5e6a5"] }],
  [/ omelette/, { base: ["#f6cf58", "#f1bb3a", "#fbe08c"], green: true }],
  [/ (soupe|sauce|pepe soupe|kedjenou)/, { base: ["#b5521f", "#c8662c", "#9c4117"], meat: "#7c4323", green: true }],
];
const RICE: Dish = { base: ["#fbf5e6", "#fffdf6", "#eee3c8"], meat: "#96562b", sauce: "#b2431f", green: true };
const dishOf = (name: string) => DISHES.find(([re]) => re.test(name))?.[1] ?? RICE;

const plateSide = (p: Paint) => {
  const { g, w, h } = p;
  const d = dishOf(p.name);
  lathe(p, [[0.6, 0], [0.69, 0.14], [0.74, 0.34], [0.76, 0.5], [0.98, 0.53], [1, 0.58], [0.96, 0.64], [0.62, 0.88], [0.5, 1]]);
  g.save();
  g.clip();
  // Le plat, puis l'assiette blanche à liseré bleu.
  g.fillStyle = down(g, h * 0.5, h, [0, "#ffffff"], [0.3, "#f1f1ee"], [1, "#b9bbb9"]);
  g.fillRect(0, h * 0.5, w, h * 0.5);
  g.fillStyle = "#2f6f9f";
  g.fillRect(0, h * 0.525, w, h * 0.014);
  g.fillStyle = down(g, 0, h * 0.5, [0, shade(d.base[0], 0.05)], [1, shade(d.base[0], -0.2)]);
  g.fillRect(0, 0, w, h * 0.495);
  specks(p, 0, 0, w, h * 0.47, 150, d.base, h * 0.035);
  g.restore();
};
const plateTop = (p: Paint) => {
  const { g, w, rand } = p;
  const d = dishOf(p.name);
  // Un peu d'ombre entre les grains, pour que le riz blanc ne se confonde pas avec l'assiette.
  g.fillStyle = shade(d.base[2], -0.12);
  g.fillRect(0, 0, w, w);
  specks(p, 0, 0, w, w, 620, d.base, w * 0.02);
  if (d.sauce) {
    g.fillStyle = d.sauce;
    dot(g, w * 0.49, w * 0.52, w * 0.36, w * 0.27, 0.4);
    g.fillStyle = shade(d.sauce, 0.18);
    dot(g, w * 0.4, w * 0.42, w * 0.17, w * 0.08, 0.4);
  }
  if (d.meat)
    for (const [x, y, a] of [[0.36, 0.52, 0.3], [0.62, 0.38, -0.5], [0.6, 0.67, 1.1]]) {
      g.fillStyle = "rgba(40,16,6,0.35)";
      dot(g, w * x, w * (y + 0.02), w * 0.17, w * 0.1, a);
      g.fillStyle = d.meat;
      dot(g, w * x, w * y, w * 0.165, w * 0.095, a);
      g.fillStyle = "rgba(236,170,104,0.55)";
      dot(g, w * (x - 0.02), w * (y - 0.02), w * 0.09, w * 0.035, a);
    }
  if (d.green)
    for (let i = 0; i < 16; i++) {
      g.fillStyle = i % 3 ? "#5e9330" : "#d23a28";
      dot(g, w * (0.16 + rand() * 0.68), w * (0.16 + rand() * 0.68), w * 0.036, w * 0.018, rand() * 3);
    }
};

const cupSide = (p: Paint) => {
  const { g, w, h } = p;
  lathe(p, [[0.56, 0], [0.57, 0.04], [0.54, 0.35], [0.42, 0.7], [0.3, 0.8], [0.34, 0.83], [0.96, 0.85], [1, 0.88], [0.9, 0.94], [0.5, 1]]);
  g.save();
  g.clip();
  g.fillStyle = down(g, 0, h, [0, "#ffffff"], [0.6, "#eeeeec"], [0.8, "#bfc0be"], [0.86, "#ffffff"], [1, "#c8c9c7"]);
  g.fillRect(0, 0, w, h);
  g.restore();
};
const cupTop = (p: Paint) => {
  const { g, w, name } = p;
  g.fillStyle = "#f7f7f5";
  g.fillRect(0, 0, w, w);
  const c = / the /.test(name) ? "#a85a14" : / chocolat/.test(name) ? "#4f2b1a" : / (lait|creme|cappuccino|latte)/.test(name) ? "#c99a68" : "#3a2013";
  g.fillStyle = shade(c, -0.25);
  dot(g, w / 2, w / 2, w * 0.45);
  g.fillStyle = c;
  dot(g, w / 2, w / 2, w * 0.42);
  g.fillStyle = shade(c, 0.35);
  if (/ (lait|creme|cappuccino|latte)/.test(name)) {
    // Cœur en mousse de lait.
    dot(g, w * 0.42, w * 0.45, w * 0.11);
    dot(g, w * 0.58, w * 0.45, w * 0.11);
    g.beginPath();
    g.moveTo(w * 0.325, w * 0.5);
    g.lineTo(w * 0.5, w * 0.72);
    g.lineTo(w * 0.675, w * 0.5);
    g.fill();
  } else dot(g, w * 0.4, w * 0.38, w * 0.16, w * 0.05, -0.5);
};

// ───────────────────────────── Un dessin par genre d'aliment ─────────────────────────────

const PAINT: Record<FoodKind, { side: (p: Paint) => void; top?: (p: Paint) => void }> = {
  slice: { side: slice },
  eclair: { side: eclair },
  chou: { side: chou },
  cupcake: { side: cupcake },
  muffin: { side: muffin },
  macaron: { side: macaron },
  donut: { side: donut },
  cookie: { side: pizzaSide, top: flatTop(true) },
  croissant: { side: croissant },
  painChocolat: { side: painChocolat },
  raisin: { side: raisinSide, top: raisinTop },
  brioche: { side: brioche },
  baguette: { side: bread(6, -0.45, 0.16) },
  bread: { side: bread(3, -0.5, 0.2) },
  toast: { side: painMie },
  bun: { side: bun },
  sandwich: { side: sandwich },
  burger: { side: burger },
  tart: { side: pieSide, top: pieTop },
  pizza: { side: pizzaSide, top: pizzaTop },
  crepe: { side: pizzaSide, top: flatTop(false) },
  loaf: { side: loaf },
  cake: { side: cakeSide, top: cakeTop },
  samoussa: { side: samoussa },
  turnover: { side: turnover },
  roll: { side: roll },
  skewer: { side: brochette },
  fritter: { side: fritter },
  cup: { side: cupSide, top: cupTop },
  plate: { side: plateSide, top: plateTop },
};

// ───────────────────────────── Images ─────────────────────────────

export interface FoodImage {
  image: HTMLCanvasElement;
  /** Silhouette du côté (celle qui donne le volume). */
  mask: Uint8Array;
  w: number;
  h: number;
  /** Part du cadre remplie par l'aliment. */
  fill: number;
}

const canvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return { c, g: c.getContext("2d", { willReadFrequently: true })! };
};

/**
 * Peint l'aliment. Article « à dessus » : l'image est carrée, le dessus en haut, le côté en bas ; `photo` : une photo
 * prise d'en haut (pizza, tarte, assiette) remplace le dessus peint.
 */
export function paintFood(f: Food, title: string, ratio: number, px: number, photo: { image: HTMLCanvasElement; w: number; h: number } | null = null): FoodImage {
  const name = plain(title);
  const h = px;
  const w = Math.max(16, Math.round(px * Math.min(4, ratio)));
  const taste = TASTES.find(([re]) => re.test(name))?.[1] ?? PLAIN;
  let seed = 7;
  for (let i = 0; i < name.length; i++) seed = (Math.imul(seed, 31) + name.charCodeAt(i)) | 0;
  const side = canvas(w, h);
  const draw = PAINT[f.kind];
  draw.side({ g: side.g, w, h, rand: mulberry(seed), name, taste });
  const d = side.g.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  let area = 0;
  let sum = [0, 0, 0];
  for (let i = 0; i < mask.length; i++)
    if (d[i * 4 + 3] > 127) {
      area += mask[i] = 1;
      sum = [sum[0] + d[i * 4], sum[1] + d[i * 4 + 1], sum[2] + d[i * 4 + 2]];
    }
  // Couleur moyenne derrière la silhouette : aucun liseré clair sur les bords.
  side.g.globalCompositeOperation = "destination-over";
  side.g.fillStyle = `rgb(${sum.map((v) => Math.round((v / Math.max(1, area)) * 0.8)).join(",")})`;
  side.g.fillRect(0, 0, w, h);
  const fill = area / (w * h);
  if (!draw.top) return { image: side.c, mask, w, h, fill };
  const s = Math.max(64, px);
  const top = canvas(s, s);
  if (photo) top.g.drawImage(photo.image, 0, 0, s, s);
  else draw.top({ g: top.g, w: s, h: s, rand: mulberry(seed + 1), name, taste });
  const all = canvas(s, s);
  all.g.imageSmoothingQuality = "high";
  all.g.drawImage(top.c, 0, 0, s, s / 2);
  all.g.drawImage(side.c, 0, s / 2, s, s / 2);
  return { image: all.c, mask, w, h, fill };
}
