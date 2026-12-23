import { useEffect, useState } from "react";
import { api } from "../api";
import type { CellFill } from "../types";

/** Le contenu des rayons suit les ventes et les réceptions faites sur les autres appareils. */
const REFRESH_MS = 60_000;

/**
 * Contenu des cases d'un niveau (vue 3D) : relu quand `reload` change, au retour sur la fenêtre et chaque minute
 * tant que la 3D est affichée. La même liste est rendue si rien n'a changé (la 3D ne se reconstruit pas).
 */
export function useFloorFill(floorId: number | null, on: boolean, reload?: unknown): CellFill[] {
  const [fill, setFill] = useState<CellFill[]>([]);
  useEffect(() => {
    if (!floorId || !on) return;
    let stale = false;
    let last = "";
    const load = (first: boolean) =>
      api
        .planFloorFill(floorId)
        .then((list) => {
          const text = JSON.stringify(list);
          if (stale || text === last) return;
          last = text;
          setFill(list);
        })
        .catch(() => {
          // Appareil serveur injoignable un instant : les rayons restent tels quels.
          if (first && !stale) setFill([]);
        });
    void load(true);
    const refresh = () => {
      if (!document.hidden) void load(false);
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stale = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [floorId, on, reload]);
  return fill;
}
