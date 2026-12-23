// Détourage d'une photo de produit, sur l'appareil, sans Internet : l'article est séparé d'un fond à peu près uni.
// Le fond est ce qui touche le bord de l'image et ressemble à la couleur du bord (éclairage inégal et ombre portée
// compris). Fond chargé : la photo reste entière et l'écran « Préparer les produits » propose de la reprendre.

export interface Cutout {
  /** Photo recadrée sur l'article ; hors de l'article, les couleurs du contour sont prolongées (aucun liseré clair). */
  image: HTMLCanvasElement;
  /** 1 : article, 0 : fond. */
  mask: Uint8Array;
  w: number;
  h: number;
  /** Place de l'article dans la photo entière (0 à 1) : gauche, haut, largeur, hauteur. */
  frame: [number, number, number, number];
  /** Part du cadre remplie par l'article (≈ 1 : boîte vue de face). */
  fill: number;
  /** Écart entre la gauche et la droite (≈ 0 : bouteille, conserve). */
  skew: number;
  /** Faux : fond trop chargé, l'article n'a pas pu être séparé. */
  ok: boolean;
}

/** Découpes déjà calculées (un bit par point) : rouvrir la 3D ne refait pas le travail. */
export class CutMemo {
  private bits = new Map<string, { W: number; H: number; ok: boolean; b: Uint8Array }>();

  get(key: string, W: number, H: number): { out: Uint8Array<ArrayBuffer>; ok: boolean } | null {
    const m = this.bits.get(key);
    if (!m || m.W !== W || m.H !== H) return null;
    const out = new Uint8Array(W * H);
    for (let i = 0; i < out.length; i++) out[i] = (m.b[i >> 3] >> (i & 7)) & 1;
    return { out, ok: m.ok };
  }

  set(key: string, W: number, H: number, out: Uint8Array, ok: boolean) {
    if (this.bits.size > 4000) this.bits.clear();
    const b = new Uint8Array((W * H + 7) >> 3);
    for (let i = 0; i < out.length; i++) if (out[i]) b[i >> 3] |= 1 << (i & 7);
    this.bits.set(key, { W, H, ok, b });
  }
}

/** Moyenne 3 × 3 faite deux fois : enlève le grain de l'appareil photo. */
function smooth(d: Uint8ClampedArray, W: number, H: number): Float32Array {
  const n = W * H * 3;
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0, j = 0; i < W * H; i++, j += 3) {
    a[j] = d[i * 4];
    a[j + 1] = d[i * 4 + 1];
    a[j + 2] = d[i * 4 + 2];
  }
  const row = W * 3;
  for (let pass = 0; pass < 2; pass++) {
    // Deux moyennes de 3 (en ligne puis en colonne) valent la moyenne 3 × 3.
    for (let y = 0; y < H; y++) {
      const o = y * row;
      for (let x = 0; x < W; x++) {
        const l = o + (x > 0 ? x - 1 : x) * 3;
        const m = o + x * 3;
        const r = o + (x < W - 1 ? x + 1 : x) * 3;
        b[m] = (a[l] + a[m] + a[r]) / 3;
        b[m + 1] = (a[l + 1] + a[m + 1] + a[r + 1]) / 3;
        b[m + 2] = (a[l + 2] + a[m + 2] + a[r + 2]) / 3;
      }
    }
    for (let y = 0; y < H; y++) {
      const u = (y > 0 ? y - 1 : y) * row;
      const m = y * row;
      const v = (y < H - 1 ? y + 1 : y) * row;
      for (let i = 0; i < row; i++) a[m + i] = (b[u + i] + b[m + i] + b[v + i]) / 3;
    }
  }
  return a;
}

/** Surface du second degré passant au mieux par les pixels du bord ; ceux qui s'en écartent trop sont ignorés. */
function background(f: Float32Array, W: number, H: number, ch: number, border: Int32Array): Float64Array {
  const k = new Float64Array(6);
  const b = new Float64Array(6);
  const at = (p: number) => {
    const u = (p % W) / W - 0.5;
    const v = ((p / W) | 0) / H - 0.5;
    b[0] = 1;
    b[1] = u;
    b[2] = v;
    b[3] = u * u;
    b[4] = v * v;
    b[5] = u * v;
  };
  const err = new Float64Array(border.length);
  let limit = Infinity;
  for (let turn = 0; turn < 3; turn++) {
    const m = Array.from({ length: 6 }, () => new Float64Array(7));
    for (let i = 0; i < border.length; i++) {
      if (err[i] >= limit) continue;
      const p = border[i];
      at(p);
      for (let r = 0; r < 6; r++) {
        for (let c = 0; c < 6; c++) m[r][c] += b[r] * b[c];
        m[r][6] += b[r] * f[p * 3 + ch];
      }
    }
    for (let i = 0; i < 6; i++) m[i][i] += 1e-6;
    for (let i = 0; i < 6; i++) {
      let q = i;
      for (let r = i + 1; r < 6; r++) if (Math.abs(m[r][i]) > Math.abs(m[q][i])) q = r;
      const t = m[i];
      m[i] = m[q];
      m[q] = t;
      for (let r = 0; r < 6; r++) {
        if (r === i) continue;
        const e = m[r][i] / m[i][i];
        for (let c = i; c < 7; c++) m[r][c] -= e * m[i][c];
      }
    }
    for (let i = 0; i < 6; i++) k[i] = m[i][6] / m[i][i];
    for (let i = 0; i < border.length; i++) {
      at(border[i]);
      err[i] = Math.abs(f[border[i] * 3 + ch] - (k[0] + k[1] * b[1] + k[2] * b[2] + k[3] * b[3] + k[4] * b[4] + k[5] * b[5]));
    }
    const sorted = Float64Array.from(err).sort();
    limit = Math.max(4, sorted[Math.floor(sorted.length * 0.6)] * 2.5);
  }
  return k;
}

/**
 * Sépare l'article de son fond. `max` : plus grand côté travaillé, en pixels (160 pour les rayons, 512 de près).
 * Une image détourée d'avance (PNG transparent) garde sa découpe.
 */
export function cutOut(src: CanvasImageSource, sw: number, sh: number, max = 512, memo?: CutMemo, key = ""): Cutout {
  const k = Math.min(1, max / Math.max(sw, sh));
  const W = Math.max(8, Math.round(sw * k));
  const H = Math.max(8, Math.round(sh * k));
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(src, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  const N = W * H;
  const known = memo?.get(key, W, H);
  if (known) return crop(d, known.out, W, H, known.ok);
  let clear = 0;
  for (let i = 3; i < N * 4; i += 4) if (d[i] < 128) clear++;
  // 1 = fond.
  let out: Uint8Array<ArrayBuffer>;
  let ok: boolean;
  if (clear > N * 0.02) {
    out = new Uint8Array(N);
    for (let i = 0; i < N; i++) out[i] = d[i * 4 + 3] < 128 ? 1 : 0;
    ok = biggest(out, W, H) > N * 0.02;
  } else {
    const r = separate(d, W, H);
    out = r.out;
    ok = r.ok;
  }
  if (!ok) out = new Uint8Array(N);
  memo?.set(key, W, H, out, ok);
  return crop(d, out, W, H, ok);
}

function separate(d: Uint8ClampedArray, W: number, H: number): { out: Uint8Array<ArrayBuffer>; ok: boolean } {
  const N = W * H;
  const border = new Int32Array(2 * W + 2 * H);
  let nb = 0;
  for (let x = 0; x < W; x++) {
    border[nb++] = x;
    border[nb++] = (H - 1) * W + x;
  }
  for (let y = 0; y < H; y++) {
    border[nb++] = y * W;
    border[nb++] = y * W + W - 1;
  }
  const f = smooth(d, W, H);
  const K = [0, 1, 2].map((ch) => background(f, W, H, ch, border));
  // Couleur du fond attendue en chaque pixel (surface douce).
  const bg = new Float32Array(N * 3);
  for (let y = 0, j = 0; y < H; y++) {
    const v = y / H - 0.5;
    for (let x = 0; x < W; x++) {
      const u = x / W - 0.5;
      for (let ch = 0; ch < 3; ch++) {
        const q = K[ch];
        bg[j++] = q[0] + q[1] * u + q[2] * v + q[3] * u * u + q[4] * v * v + q[5] * u * v;
      }
    }
  }
  const far = (p: number) => {
    const i = p * 3;
    const a = f[i] - bg[i];
    const b = f[i + 1] - bg[i + 1];
    const c = f[i + 2] - bg[i + 2];
    return Math.sqrt(a * a + b * b + c * c);
  };
  const raw = Float32Array.from(border, far).sort();
  const noise = raw[Math.floor(raw.length * 0.85)];
  const limit = Math.min(26, Math.max(7, noise * 2.2));
  const lum = (q: number) => f[q * 3] + f[q * 3 + 1] + f[q * 3 + 2];
  // Pente mesurée de part et d'autre : un contour, même pâle, est plus raide qu'un éclairage qui varie.
  const step = Math.max(1, Math.round((3 * Math.max(W, H)) / 512));
  const slope = (x: number, y: number) => {
    const xa = Math.max(0, x - step);
    const xb = Math.min(W - 1, x + step);
    const ya = Math.max(0, y - step);
    const yb = Math.min(H - 1, y + step);
    return Math.max(Math.abs(lum(y * W + xb) - lum(y * W + xa)), Math.abs(lum(yb * W + x) - lum(ya * W + x))) / 3;
  };
  const stack = new Int32Array(N * 4 + border.length);
  const from = new Int32Array(N * 4 + border.length);
  const flood = (soft: boolean) => {
    const o = new Uint8Array(N);
    let n = 0;
    const push = (p: number, q: number) => {
      if (o[p]) return;
      stack[n] = p;
      from[n++] = q;
    };
    for (let i = 0; i < border.length; i++) push(border[i], border[i]);
    while (n) {
      const p = stack[--n];
      if (o[p]) continue;
      const x = p % W;
      const y = (p / W) | 0;
      if (far(p) > limit) {
        if (!soft) continue;
        // Ombre portée : même teinte que le fond, plus sombre, sans cassure avec le pixel voisin.
        const i = p * 3;
        const j = from[n] * 3;
        const R = f[i];
        const G = f[i + 1];
        const B = f[i + 2];
        const s = (R + G + B) / (bg[i] + bg[i + 1] + bg[i + 2]);
        const hue = Math.hypot(R - bg[i] * s, G - bg[i + 1] * s, B - bg[i + 2] * s);
        if (hue > 7) continue;
        const jump = Math.hypot(R - f[j], G - f[j + 1], B - f[j + 2]);
        const mild = s > 0.6 && s < 1.4 && slope(x, y) < 5;
        const shadow = s <= 1 && s > 0.45 && jump <= 5 && y > H * 0.55;
        if (!mild && !shadow) continue;
      }
      o[p] = 1;
      if (x > 0) push(p - 1, p);
      if (x < W - 1) push(p + 1, p);
      if (y > 0) push(p - W, p);
      if (y < H - 1) push(p + W, p);
    }
    return o;
  };
  // Découpe stricte si son contour suit de vrais bords ; sinon l'éclairage a trompé la règle : version souple.
  let out = flood(false);
  const edge: number[] = [];
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const p = y * W + x;
      if (!out[p] && (out[p - 1] || out[p + 1] || out[p - W] || out[p + W])) edge.push(slope(x, y));
    }
  edge.sort((m, n) => m - n);
  if (!edge.length || edge[Math.floor(edge.length * 0.25)] < 3) out = flood(true);
  out = peelShadow(out, f, bg, W, H, Math.min(9, Math.max(4, noise * 1.5)));
  const area = biggest(out, W, H);
  if (noise >= 24 || area < N * 0.03) return { out, ok: false };
  // Le lissage pousse le contour de deux points vers le fond : on le ramène, pour ne garder aucun liseré clair.
  for (let t = 0; t < 2; t++) out = shrink(out, W, H);
  return { out, ok: true };
}

/** Part de l'écart de clarté franchie en deux points : au-dessus, le bord est net (article) ; en dessous, flou (ombre). */
const SHARP = 0.5;
/** Contact avec le fond, rapporté à la racine de la surface : une ombre en a beaucoup, une fuite dans l'article peu. */
const TOUCH = 1.1;

/**
 * Retire l'ombre portée restée collée à l'article : même teinte que le fond, plus sombre, et un bord flou, alors que
 * l'article a un bord net. On avance depuis le fond, sans jamais franchir un bord net.
 */
function peelShadow(out: Uint8Array<ArrayBuffer>, f: Float32Array, bg: Float32Array, W: number, H: number, least: number): Uint8Array<ArrayBuffer> {
  const N = W * H;
  const lum = new Float32Array(N);
  for (let p = 0; p < N; p++) lum[p] = (f[p * 3] + f[p * 3 + 1] + f[p * 3 + 2]) / 3;
  const like = (p: number) => {
    const i = p * 3;
    const s = (f[i] + f[i + 1] + f[i + 2]) / (bg[i] + bg[i + 1] + bg[i + 2]);
    // Aussi clair que le fond : c'est l'article (le fond clair est déjà parti).
    if (s > 1 || s < 0.3) return false;
    return Math.hypot(f[i] - bg[i] * s, f[i + 1] - bg[i + 1] * s, f[i + 2] - bg[i + 2] * s) < 5 + 12 * (1 - s);
  };
  // Bord net : presque tout l'écart de clarté autour du point tient en deux ou trois points.
  const R = 5;
  const sharp = (p: number, x: number, len: number, by: number) => {
    let lo = 1e9;
    let hi = -1e9;
    let jump = 0;
    for (let k = -R; k <= R; k++) {
      if (x + k < 0 || x + k >= len) continue;
      const v = lum[p + k * by];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      if (k >= -1 && k <= 1 && x + k + 1 < len && x + k > 0) jump = Math.max(jump, Math.abs(lum[p + (k + 1) * by] - lum[p + (k - 1) * by]));
    }
    return hi - lo > least && jump > SHARP * (hi - lo);
  };
  const o = out.slice();
  // Morceau par morceau : une ombre touche le fond sur une grande longueur, une fuite dans l'article passe par un trou.
  const queue = new Int32Array(N);
  let left = 0;
  let gone = 0;
  let was = outline(out, W, H);
  for (let p = 0; p < N; p++) if (!out[p]) left++;
  for (let p = 0; p < N; p++) {
    if (!out[p]) continue;
    const x = p % W;
    for (const e of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W]) {
      if (e < 0 || e >= N || o[e] || !like(e) || sharp(e, e % W, W, 1) || sharp(e, (e / W) | 0, H, W)) continue;
      let n = 0;
      let read = 0;
      let touch = 0;
      queue[n++] = e;
      o[e] = 2;
      while (read < n) {
        const a = queue[read++];
        const ax = a % W;
        let near = false;
        for (const q of [ax > 0 ? a - 1 : -1, ax < W - 1 ? a + 1 : -1, a - W, a + W]) {
          if (q < 0 || q >= N) continue;
          if (out[q]) near = true;
          if (o[q] || !like(q) || sharp(q, q % W, W, 1) || sharp(q, (q / W) | 0, H, W)) continue;
          o[q] = 2;
          queue[n++] = q;
        }
        if (near) touch++;
      }
      let shadow = touch > TOUCH * Math.sqrt(n);
      if (shadow) {
        for (let k = 0; k < n; k++) o[queue[k]] = 1;
        // Une ombre n'est pas au-dessus de l'article, et il est à peu près aussi régulier sans elle : sinon, c'est lui
        // qu'on entame (couvercle gris, bas blanc d'une boîte).
        const now = outline(o, W, H);
        if (now.skew > was.skew + 0.042 || now.top > was.top + H * 0.02) shadow = false;
        else {
          was = now;
          gone += n;
        }
      }
      // 3 : partie de l'article, déjà vue (redevient « article » à la fin).
      if (!shadow) for (let k = 0; k < n; k++) o[queue[k]] = 3;
    }
  }
  // Presque tout est parti : l'article a la teinte du fond, ce n'était pas une ombre.
  if (gone > left * 0.55) return out;
  for (let p = 0; p < N; p++) if (o[p] === 3) o[p] = 0;
  return o;
}
/**
 * Contour de l'article (1 : fond ; tout le reste : article) : écart moyen entre sa gauche et sa droite, rapporté à sa
 * largeur, et sa première ligne. Les poussières (moins de 4 points de suite) ne comptent pas.
 */
function outline(o: Uint8Array, W: number, H: number): { skew: number; top: number } {
  const a: number[] = [];
  const b: number[] = [];
  let top = H;
  for (let y = 0; y < H; y++) {
    let first = -1;
    let last = 0;
    let run = 0;
    for (let x = 0, p = y * W; x < W; x++, p++) {
      run = o[p] === 1 ? 0 : run + 1;
      if (run < 4) continue;
      if (first < 0) first = x - 3;
      last = x;
    }
    if (first < 0) continue;
    if (!a.length) top = y;
    a.push(first);
    b.push(last);
  }
  const n = a.length;
  if (!n) return { skew: 0, top };
  const x0 = [...a].sort((u, v) => u - v)[Math.floor(n * 0.05)];
  const x1 = [...b].sort((u, v) => v - u)[Math.floor(n * 0.05)];
  let sum = 0;
  for (let k = 0; k < n; k++) sum += Math.abs(a[k] - x0 - (x1 - b[k]));
  return { skew: sum / n / Math.max(1, x1 - x0 + 1), top };
}

/** Garde seulement le plus grand morceau (poussières et taches rejoignent le fond) ; renvoie sa surface. */
function biggest(out: Uint8Array, W: number, H: number): number {
  const N = W * H;
  const piece = new Int32Array(N);
  const queue = new Int32Array(N);
  let best = 0;
  let area = 0;
  for (let i = 0, num = 0; i < N; i++) {
    if (out[i] || piece[i]) continue;
    num++;
    let n = 0;
    let read = 0;
    queue[n++] = i;
    piece[i] = num;
    while (read < n) {
      const p = queue[read++];
      const x = p % W;
      if (x > 0 && !out[p - 1] && !piece[p - 1]) piece[(queue[n++] = p - 1)] = num;
      if (x < W - 1 && !out[p + 1] && !piece[p + 1]) piece[(queue[n++] = p + 1)] = num;
      if (p >= W && !out[p - W] && !piece[p - W]) piece[(queue[n++] = p - W)] = num;
      if (p < N - W && !out[p + W] && !piece[p + W]) piece[(queue[n++] = p + W)] = num;
    }
    if (n > area) {
      area = n;
      best = num;
    }
  }
  for (let i = 0; i < N; i++) out[i] = piece[i] === best && best ? 0 : 1;
  return area;
}

function shrink(o: Uint8Array<ArrayBuffer>, W: number, H: number): Uint8Array<ArrayBuffer> {
  const r = o.slice();
  for (let i = 0; i < W * H; i++) {
    if (o[i]) continue;
    const x = i % W;
    if ((x > 0 && o[i - 1]) || (x < W - 1 && o[i + 1]) || (i >= W && o[i - W]) || (i < W * (H - 1) && o[i + W])) r[i] = 1;
  }
  return r;
}

/** Recadre sur l'article et prolonge ses couleurs jusqu'au bord du cadre. */
function crop(d: Uint8ClampedArray, out: Uint8Array, W: number, H: number, ok: boolean): Cutout {
  let x0 = W;
  let x1 = -1;
  let y0 = H;
  let y1 = -1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (!out[y * W + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  const w = Math.max(1, x1 - x0 + 1);
  const h = Math.max(1, y1 - y0 + 1);
  const mask = new Uint8Array(w * h);
  let area = 0;
  let skew = 0;
  for (let y = 0; y < h; y++) {
    let a = -1;
    let b = -1;
    const row = (y + y0) * W + x0;
    for (let x = 0; x < w; x++)
      if (!out[row + x]) {
        mask[y * w + x] = 1;
        if (a < 0) a = x;
        b = x;
        area++;
      }
    if (a >= 0) skew += Math.abs(a - (w - 1 - b));
  }
  const image = document.createElement("canvas");
  image.width = w;
  image.height = h;
  // Canevas gardé en mémoire ordinaire : il est aussitôt relu (carte graphique : aller-retour lent).
  const g = image.getContext("2d", { willReadFrequently: true })!;
  const img = g.createImageData(w, h);
  for (let y = 0, q = 0; y < h; y++)
    for (let x = 0; x < w; x++, q += 4) {
      const p = ((y + y0) * W + x + x0) * 4;
      img.data[q] = d[p];
      img.data[q + 1] = d[p + 1];
      img.data[q + 2] = d[p + 2];
      img.data[q + 3] = 255;
    }
  if (area < w * h) spread(img.data, mask, w, h, ok);
  g.putImageData(img, 0, 0);
  return { image, mask, w, h, frame: [x0 / W, y0 / H, w / W, h / H], fill: area / (w * h), skew: skew / h / w, ok };
}

/**
 * Prolonge les couleurs de l'article hors de son contour. Les tout derniers points du contour sont mélangés au fond
 * de la photo (liseré clair) : ils prennent la couleur de l'intérieur.
 */
function spread(d: Uint8ClampedArray, mask: Uint8Array, w: number, h: number, ok: boolean) {
  const done = mask.slice();
  const rim = Math.max(w, h) > 40 && ok ? Math.max(1, Math.round((1.4 * Math.max(w, h)) / 160)) : 0;
  const ring: number[] = [];
  for (let t = 0; t < rim; t++) {
    ring.length = 0;
    for (let i = 0; i < w * h; i++) {
      if (!done[i]) continue;
      const x = i % w;
      if ((x > 0 && !done[i - 1]) || (x < w - 1 && !done[i + 1]) || (i >= w && !done[i - w]) || (i < w * (h - 1) && !done[i + w])) ring.push(i);
    }
    // Un article très fin (tige, anse) garde ses propres couleurs.
    if (ring.length * 2.2 > done.reduce((s, v) => s + v, 0)) break;
    for (const i of ring) done[i] = 0;
  }
  // De proche en proche sur quelques points, puis la couleur la plus proche de la ligne.
  for (let t = 0; t < rim + 3; t++) {
    ring.length = 0;
    for (let i = 0; i < w * h; i++) {
      if (done[i]) continue;
      const x = i % w;
      let n = 0;
      let r = 0;
      let v = 0;
      let b = 0;
      for (const p of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (p < 0 || p >= w * h || !done[p]) continue;
        r += d[p * 4];
        v += d[p * 4 + 1];
        b += d[p * 4 + 2];
        n++;
      }
      if (!n) continue;
      d[i * 4] = r / n;
      d[i * 4 + 1] = v / n;
      d[i * 4 + 2] = b / n;
      ring.push(i);
    }
    for (const i of ring) done[i] = 1;
  }
  const copy = (to: number, from: number) => {
    d[to * 4] = d[from * 4];
    d[to * 4 + 1] = d[from * 4 + 1];
    d[to * 4 + 2] = d[from * 4 + 2];
  };
  let last = -1;
  const empty: number[] = [];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let l = -1;
    let any = false;
    for (let x = 0; x < w; x++) if (done[row + x]) any = true;
    if (!any) {
      if (last < 0) empty.push(y);
      else for (let x = 0; x < w; x++) copy(row + x, last * w + x);
      continue;
    }
    for (let x = 0; x < w; x++) {
      if (done[row + x]) {
        l = x;
        continue;
      }
      let r = x + 1;
      while (r < w && !done[row + r]) r++;
      const from = l < 0 || (r < w && r - x < x - l) ? r : l;
      copy(row + x, row + from);
    }
    for (const e of empty) for (let x = 0; x < w; x++) copy(e * w + x, row + x);
    empty.length = 0;
    last = y;
  }
}

/** Distance de chaque point de l'article à son contour, en pixels (deux passes). */
export function distances(mask: Uint8Array, W: number, H: number): { dist: Float32Array; max: number } {
  const dist = new Float32Array(W * H);
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : dist[y * W + x]);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (mask[y * W + x]) dist[y * W + x] = Math.min(at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + 1.414, at(x + 1, y - 1) + 1.414);
  let max = 1;
  for (let y = H - 1; y >= 0; y--)
    for (let x = W - 1; x >= 0; x--)
      if (mask[y * W + x]) {
        const v = Math.min(dist[y * W + x], at(x + 1, y) + 1, at(x, y + 1) + 1, at(x + 1, y + 1) + 1.414, at(x - 1, y + 1) + 1.414);
        dist[y * W + x] = v;
        if (v > max) max = v;
      }
  return { dist, max };
}
