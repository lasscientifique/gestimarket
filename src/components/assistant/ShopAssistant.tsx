import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useLocation } from "react-router-dom";
import { MessageCircleQuestion } from "lucide-react";
import { api } from "../../api";
import { useApp } from "../../context/AppContext";
import { assistantHidden, buttonPlace, openSlot, saveButtonPlace, type AiMode, type AiStatus } from "../../lib/assistant";
import { tl } from "../../lib/i18n";
import { Barrier } from "./Barrier";

const AssistantPanel = lazy(() => import("./AssistantPanel").then((m) => ({ default: m.AssistantPanel })));

const SIZE = 54;
const GAP = 14;

/** Zone interdite au bouton : ticket et encaissement de la caisse, barres du téléphone. */
function forbidden(): { right: number; bottom: number } {
  const shown = (s: string) => {
    const el = document.querySelector<HTMLElement>(s);
    return el && getComputedStyle(el).display !== "none" ? el.getBoundingClientRect() : null;
  };
  const mobile = window.matchMedia("(max-width: 900px)").matches;
  const ticket = mobile ? null : shown(".pos .pos-ticket");
  const bars = [shown(".mobile-tabs"), shown(".pos-mobile-bar")].reduce((h, r) => h + (r?.height ?? 0), 0);
  return { right: ticket ? window.innerWidth - ticket.left : 0, bottom: bars };
}

/**
 * Assistant boutique (0.44) : bouton rond qui se déplace et ouvre la carte d'aide. Il ne couvre jamais le total ni
 * l'encaissement. Visible pour les rôles choisis par le propriétaire ; le propriétaire le voit aussi avant de l'activer.
 */
export function ShopAssistant() {
  const { user, toast } = useApp();
  const { pathname } = useLocation();
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [hidden, setHidden] = useState(assistantHidden);
  const [open, setOpen] = useState(false);
  // La carte reste en mémoire une fois ouverte : la conversation continue d'un écran à l'autre.
  const [mounted, setMounted] = useState(false);
  const [prefill, setPrefill] = useState<{ text?: string; mode?: AiMode }>({});
  const [place, setPlace] = useState(buttonPlace);
  const [limit, setLimit] = useState({ right: 0, bottom: 0 });
  const drag = useRef<{ x: number; y: number; right: number; bottom: number; moved: boolean } | null>(null);

  const load = useCallback((refresh: boolean) => api.aiStatus(refresh).then(setStatus).catch(() => undefined), []);
  // Un appareil serveur plus ancien ne connaît pas l'assistant : pas de bouton.
  useEffect(() => {
    void load(false);
  }, [load, user?.id]);
  useEffect(() => {
    const on = () => {
      setHidden(assistantHidden());
      void load(false);
    };
    window.addEventListener("gm-assistant", on);
    return () => window.removeEventListener("gm-assistant", on);
  }, [load]);
  useEffect(
    () =>
      openSlot.listen((wanted) => {
        setPrefill(wanted);
        setMounted(true);
        setOpen(true);
      }),
    [],
  );

  const measure = useCallback(() => setLimit(forbidden()), []);
  useLayoutEffect(() => {
    measure();
    // La page (chargée à part) arrive un peu après le changement d'adresse.
    const timers = [120, 600, 1500].map((ms) => setTimeout(measure, ms));
    window.addEventListener("resize", measure);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener("resize", measure);
    };
  }, [measure, pathname]);

  const broken = () => {
    setOpen(false);
    setMounted(false);
    toast.error(tl("L'assistant ne s'ouvre pas : rechargez la page. Le reste du logiciel continue."));
  };

  if (!user || !status) return null;
  const visible = status.allowed && (status.enabled || user.role === "admin");
  if (!visible) return null;

  const clamp = (p: { right: number; bottom: number }) => ({
    right: Math.round(Math.max(limit.right + GAP, Math.min(p.right, window.innerWidth - SIZE - GAP))),
    bottom: Math.round(Math.max(limit.bottom + GAP, Math.min(p.bottom, window.innerHeight - SIZE - GAP))),
  });
  const at = clamp(place);

  const down = (e: ReactPointerEvent<HTMLButtonElement>) => {
    drag.current = { x: e.clientX, y: e.clientY, right: at.right, bottom: at.bottom, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 7) return;
    d.moved = true;
    setPlace({ right: d.right - dx, bottom: d.bottom - dy });
  };
  const up = () => {
    if (drag.current?.moved) {
      setPlace(at);
      saveButtonPlace(at);
    }
  };
  const click = () => {
    // Fin d'un déplacement : la carte ne s'ouvre pas.
    if (drag.current?.moved) return void (drag.current = null);
    drag.current = null;
    setMounted(true);
    setOpen(true);
  };

  return (
    <>
      {!open && !hidden && (
        <button
          type="button"
          className="ai-fab"
          style={{ right: at.right, bottom: at.bottom }}
          aria-label={tl("Assistant boutique")}
          title={tl("Assistant boutique (faites-le glisser pour le déplacer)")}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => (drag.current = null)}
          onClick={click}
        >
          <MessageCircleQuestion size={26} />
        </button>
      )}
      {mounted && (
        <Barrier onError={broken}>
          <Suspense fallback={null}>
            <AssistantPanel key={user.id} open={open} right={limit.right} status={status} prefill={prefill} onStatus={setStatus} onClose={() => setOpen(false)} />
          </Suspense>
        </Barrier>
      )}
    </>
  );
}
