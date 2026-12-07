import { isPhoneLike } from "../../lib/visibility";

// Disponibilité de la 3D (sans charger three.js : la caisse reste légère).

let cached: boolean | null = null;

/** L'appareil sait-il afficher la 3D (WebGL) ? */
export function webglAvailable(): boolean {
  if (cached !== null) return cached;
  try {
    const c = document.createElement("canvas");
    cached = !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    cached = false;
  }
  return cached;
}

export type PlanView = "plan" | "3d" | "walk";

/** La 3D, même en « Simple », a été trop lente sur cet appareil : le plan vu de dessus devient la vue par défaut. */
const SLOW = "gm-plan3d-slow";

export function slow3d(): boolean {
  try {
    return localStorage.getItem(SLOW) === "1";
  } catch {
    return false;
  }
}

export function markSlow3d() {
  try {
    localStorage.setItem(SLOW, "1");
  } catch {
    // Préférence non mémorisée : sans conséquence.
  }
}

/** Vue du plan choisie sur ce poste (dessus, 3D ou visite). */
export function savedView(key: string, fallback: PlanView): PlanView {
  try {
    const v = localStorage.getItem(key);
    if (v === "plan" || ((v === "3d" || v === "walk") && webglAvailable())) return v;
  } catch {
    // Stockage indisponible : vue par défaut.
  }
  // Téléphone et tablette : plan vu de dessus par défaut (la 3D reste à un bouton) ; la 3D chargée
  // d'office figeait les iPhone et les petits Android.
  if (fallback !== "plan" && (isPhoneLike() || slow3d())) return "plan";
  return fallback === "plan" || webglAvailable() ? fallback : "plan";
}

export function saveView(key: string, v: PlanView) {
  try {
    localStorage.setItem(key, v);
  } catch {
    // Préférence non mémorisée : sans conséquence.
  }
}
