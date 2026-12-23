import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { isMobileApp, isTauri } from "./transport";

/** L'appareil cache ses barres (fenêtre, onglets) quand il sait le faire ; sinon la page couvre déjà la fenêtre. */
async function screenMode(on: boolean) {
  try {
    if (isTauri && !isMobileApp) {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().setFullscreen(on);
    } else if (on && document.fullscreenEnabled) {
      await document.documentElement.requestFullscreen();
    } else if (!on && document.fullscreenElement) {
      await document.exitFullscreen();
    }
  } catch {
    // Refusé par l'appareil (iPhone, réglage) : la page couvre quand même toute la fenêtre.
  }
}

/**
 * Plein écran d'une partie de la page (plan, produit localisé). Échap revient à la page, sauf si une fenêtre
 * est ouverte par-dessus : c'est elle qui se ferme. `hold` : Échap sert d'abord à autre chose (annuler une pose).
 */
export function useFullScreen(ref: RefObject<HTMLElement | null>, hold = false): [boolean, (on: boolean) => void] {
  const [full, setState] = useState(false);
  const now = useRef(false);
  const held = useRef(hold);
  held.current = hold;
  const setFull = useCallback((on: boolean) => {
    if (now.current === on) return;
    now.current = on;
    setState(on);
    void screenMode(on);
  }, []);

  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || held.current) return;
      const above = Array.from(document.querySelectorAll(".modal-backdrop, .help-backdrop, .palette.open")).some((m) => !m.contains(ref.current));
      if (above) return;
      e.stopImmediatePropagation();
      setFull(false);
    };
    // Navigateur : Échap (ou le geste du téléphone) a déjà quitté le plein écran de l'appareil.
    const onChange = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("fullscreenchange", onChange);
    };
  }, [full, ref, setFull]);

  // Page quittée en plein écran : la fenêtre reprend sa taille.
  useEffect(
    () => () => {
      if (now.current) void screenMode(false);
      now.current = false;
    },
    [],
  );
  return [full, setFull];
}
