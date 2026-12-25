// Matériaux partagés des meubles 3D (métal, verre, bois, peinture…) et textures du sol, dessinées par le code.
import * as THREE from "three";

const cache = new Map<string, THREE.Material>();
/** Matériaux légers (qualité « Simple ») : éclairage simple, bien plus rapide sur un téléphone ou un vieil ordinateur. */
const lightCache = new Map<string, THREE.Material>();
let lightMode = false;

function std(params: THREE.MeshStandardMaterialParameters): THREE.Material {
  if (lightMode) {
    const { color, emissive, emissiveIntensity, transparent, opacity, depthWrite, map, alphaTest, side } = params;
    return new THREE.MeshLambertMaterial({ color, emissive, emissiveIntensity, transparent, opacity, depthWrite, map, alphaTest, side });
  }
  return new THREE.MeshStandardMaterial(params);
}

/** Couleur éclaircie (k > 0) ou assombrie (k < 0), k entre -1 et 1. */
export function shade(hex: string, k: number): string {
  const c = new THREE.Color(hex);
  const t = k > 0 ? new THREE.Color("#ffffff") : new THREE.Color("#000000");
  c.lerp(t, Math.abs(k));
  return `#${c.getHexString()}`;
}

const BASE: Record<string, () => THREE.Material> = {
  metal: () => std({ color: "#c7ccd3", metalness: 0.65, roughness: 0.35 }),
  metalDark: () => std({ color: "#4b5563", metalness: 0.55, roughness: 0.45 }),
  chrome: () => std({ color: "#eef0f3", metalness: 0.9, roughness: 0.15 }),
  white: () => std({ color: "#f3f4f6", roughness: 0.6 }),
  black: () => std({ color: "#1f2328", roughness: 0.5 }),
  rubber: () => std({ color: "#26282b", roughness: 0.9 }),
  glass: () => std({ color: "#cfe9ff", transparent: true, opacity: 0.2, roughness: 0.05, metalness: 0.1, depthWrite: false }),
  glassFrost: () => std({ color: "#e0f0ff", transparent: true, opacity: 0.4, roughness: 0.2, depthWrite: false }),
  wood: () => std({ color: "#a8754b", roughness: 0.75 }),
  woodLight: () => std({ color: "#d9b88f", roughness: 0.7 }),
  pallet: () => std({ color: "#c9a46a", roughness: 0.9 }),
  cardboard: () => std({ color: "#b98b5a", roughness: 0.9 }),
  light: () => std({ color: "#ffffff", emissive: "#fffbe8", emissiveIntensity: 1 }),
  coldLight: () => std({ color: "#ffffff", emissive: "#e6f4ff", emissiveIntensity: 1 }),
  freezerIn: () => std({ color: "#dbeafe", roughness: 0.4 }),
  screen: () => std({ color: "#0b1220", emissive: "#1d4ed8", emissiveIntensity: 0.6 }),
  rackBlue: () => std({ color: "#1d4ed8", metalness: 0.3, roughness: 0.5 }),
  rackOrange: () => std({ color: "#f97316", metalness: 0.3, roughness: 0.5 }),
  label: () => std({ color: "#fefce8", roughness: 0.6 }),
  wall: () => std({ color: "#ece7df", roughness: 0.85 }),
  wallTop: () => std({ color: "#9a9184", roughness: 0.8 }),
  insulated: () => std({ color: "#f8fafc", roughness: 0.5, metalness: 0.1 }),
};

let holeTexture: THREE.CanvasTexture | null = null;
/** Tôle perforée : 4 × 4 trous ronds, vus au travers ; de loin, le panneau paraît plein. */
function holeMap(): THREE.CanvasTexture {
  if (holeTexture) return holeTexture;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 128, 128);
  g.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 16; i++) {
    g.beginPath();
    g.arc(16 + 32 * (i % 4), 16 + 32 * Math.floor(i / 4), 6.5, 0, Math.PI * 2);
    g.fill();
  }
  holeTexture = new THREE.CanvasTexture(c);
  holeTexture.wrapS = holeTexture.wrapT = THREE.RepeatWrapping;
  holeTexture.colorSpace = THREE.SRGBColorSpace;
  holeTexture.anisotropy = 4;
  return holeTexture;
}

/**
 * Matériau par clé : « metal », « glass »… ou « paint:#3b82f6 » (peinture de la couleur du meuble),
 * « sign:#3b82f6 » (enseigne lumineuse), « zone:#dbeafe » (sol d'une pièce), « holes:#1c1e21 » (tôle perforée).
 */
export function material(key: string, light = false): THREE.Material {
  const store = light ? lightCache : cache;
  let m = store.get(key);
  if (m) return m;
  lightMode = light;
  const [kind, color] = key.split(":");
  if (kind === "paint") m = std({ color, roughness: 0.55, metalness: 0.1 });
  else if (kind === "sign") m = std({ color, emissive: color, emissiveIntensity: 0.55, roughness: 0.4 });
  else if (kind === "zone") m = std({ color, transparent: true, opacity: 0.45, roughness: 0.9, depthWrite: false });
  else if (kind === "holes") m = std({ color, roughness: 0.5, metalness: 0.1, map: holeMap(), alphaTest: 0.5, side: THREE.DoubleSide });
  else if (kind === "solid") m = std({ color, roughness: 0.7 });
  else m = (BASE[kind] ?? BASE.white)();
  lightMode = false;
  store.set(key, m);
  return m;
}

/** Matériau de surface (sol, produits) : standard, ou léger en qualité « Simple ». */
export function surface(params: THREE.MeshStandardMaterialParameters, light: boolean): THREE.Material {
  lightMode = light;
  const m = std(params);
  lightMode = false;
  return m;
}

export const isTransparent = (key: string) => key.startsWith("glass") || key.startsWith("zone:");

// ───────────────────────────── Sols ─────────────────────────────

const floorCache = new Map<string, THREE.CanvasTexture>();

/** Couleur moyenne de chaque sol (reflets de la pièce). */
export const FLOOR_COLOR: Record<string, string> = { tiles: "#e9e6e0", wood: "#b78a5c", concrete: "#aeaca7", lino: "#ddd6c9" };

/** Texture du sol (carrelage, béton, parquet, lino) ; un motif couvre `size` mètres. `fine` : dessin quatre fois plus net. */
export function floorTexture(style: string, fine = false): { texture: THREE.CanvasTexture; size: number } {
  const size = style === "wood" ? 2.4 : style === "tiles" ? 1.2 : 2;
  const key = `${style}|${fine}`;
  let tex = floorCache.get(key);
  if (!tex) {
    const c = document.createElement("canvas");
    const k = fine ? 4 : 1;
    c.width = c.height = 256 * k;
    const g = c.getContext("2d")!;
    g.scale(k, k);
    const rand = mulberry(7);
    // Grain : points quatre fois plus fins et plus nombreux sur le dessin net.
    const dot = 2 / k;
    const many = fine ? 5 : 1;
    if (style === "tiles") {
      // 2 × 2 carreaux de 60 cm, joints gris clair, légère nuance d'un carreau à l'autre.
      for (let i = 0; i < 2; i++) {
        for (let j = 0; j < 2; j++) {
          const v = 234 + Math.floor(rand() * 10);
          const l = g.createLinearGradient(i * 128, j * 128, i * 128 + 128, j * 128 + 128);
          l.addColorStop(0, `rgb(${v + 2},${v},${v - 4})`);
          l.addColorStop(1, `rgb(${v - 3},${v - 5},${v - 9})`);
          g.fillStyle = l;
          g.fillRect(i * 128, j * 128, 128, 128);
          for (let n = 0; n < 160 * many; n++) {
            const s = 218 + Math.floor(rand() * 32);
            g.fillStyle = `rgba(${s},${s},${s - 4},0.45)`;
            g.fillRect(i * 128 + rand() * 128, j * 128 + rand() * 128, dot, dot);
          }
        }
      }
      g.strokeStyle = "#c3beb5";
      g.lineWidth = fine ? 1.1 : 3;
      for (let n = 0; n <= 2; n++) {
        g.beginPath();
        g.moveTo(n * 128, 0);
        g.lineTo(n * 128, 256);
        g.moveTo(0, n * 128);
        g.lineTo(256, n * 128);
        g.stroke();
      }
    } else if (style === "wood") {
      // Lames de parquet décalées.
      const plank = 256 / 8;
      for (let r = 0; r < 8; r++) {
        let x = -rand() * 200;
        while (x < 256) {
          const len = 120 + rand() * 120;
          const t = 150 + Math.floor(rand() * 40);
          g.fillStyle = `rgb(${t + 40},${t},${t - 50})`;
          g.fillRect(x, r * plank, len, plank);
          g.lineWidth = fine ? 0.6 : 1;
          g.strokeStyle = "rgba(60,35,15,0.4)";
          g.strokeRect(x, r * plank, len, plank);
          for (let n = 0; n < 6 * many; n++) {
            g.lineWidth = fine ? 0.25 + rand() * 0.5 : 1;
            g.strokeStyle = `rgba(90,55,25,${0.06 + rand() * 0.12})`;
            g.beginPath();
            const yy = r * plank + rand() * plank;
            g.moveTo(x, yy);
            g.bezierCurveTo(x + len * 0.3, yy + (rand() - 0.5) * 3, x + len * 0.7, yy + (rand() - 0.5) * 3, x + len, yy + (rand() - 0.5) * 3);
            g.stroke();
          }
          x += len;
        }
      }
    } else if (style === "concrete") {
      g.fillStyle = "#b2b0ab";
      g.fillRect(0, 0, 256, 256);
      // Grandes taches pâles, puis grain.
      for (let n = 0; n < 26; n++) {
        const [x, y, r] = [rand() * 256, rand() * 256, 18 + rand() * 40];
        const v = rand() > 0.5 ? 255 : 90;
        for (const ox of [-256, 0, 256])
          for (const oy of [-256, 0, 256]) {
            const l = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
            l.addColorStop(0, `rgba(${v},${v},${v},0.07)`);
            l.addColorStop(1, `rgba(${v},${v},${v},0)`);
            g.fillStyle = l;
            g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
          }
      }
      for (let n = 0; n < 4000 * many; n++) {
        const s = 150 + Math.floor(rand() * 70);
        g.fillStyle = `rgba(${s},${s},${s - 3},0.3)`;
        g.fillRect(rand() * 256, rand() * 256, (1 + rand() * 2) / k, (1 + rand() * 2) / k);
      }
    } else {
      // Lino clair moucheté.
      g.fillStyle = "#e4ddd1";
      g.fillRect(0, 0, 256, 256);
      for (let n = 0; n < 1800 * many; n++) {
        const s = 185 + Math.floor(rand() * 55);
        g.fillStyle = `rgba(${s},${s - 6},${s - 14},0.5)`;
        g.fillRect(rand() * 256, rand() * 256, dot, dot);
      }
    }
    tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = fine ? 8 : 4;
    floorCache.set(key, tex);
  }
  return { texture: tex, size };
}

/** Générateur pseudo-aléatoire reproductible (mêmes dessins à chaque affichage). */
export function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Étiquette (texte sur fond) dessinée sur un canevas, pour un panneau ou un repère au sol. */
export function textTexture(text: string, opts: { color?: string; background?: string; bold?: boolean; height?: number } = {}): {
  texture: THREE.CanvasTexture;
  aspect: number;
} {
  const h = opts.height ?? 64;
  const c = document.createElement("canvas");
  const g = c.getContext("2d")!;
  const font = `${opts.bold === false ? 500 : 700} ${Math.round(h * 0.62)}px "Inter Variable", "Segoe UI", Arial, sans-serif`;
  g.font = font;
  const w = Math.min(1024, Math.ceil(g.measureText(text).width + h * 0.6));
  c.width = w;
  c.height = h;
  if (opts.background) {
    g.fillStyle = opts.background;
    const r = h * 0.22;
    g.beginPath();
    g.moveTo(r, 0);
    g.arcTo(w, 0, w, h, r);
    g.arcTo(w, h, 0, h, r);
    g.arcTo(0, h, 0, 0, r);
    g.arcTo(0, 0, w, 0, r);
    g.fill();
  }
  g.font = font;
  g.fillStyle = opts.color ?? "#111827";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, w / 2, h / 2 + 1, w - h * 0.3);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, aspect: w / h };
}
