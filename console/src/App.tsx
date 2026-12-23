import { useCallback, useEffect, useRef, useState } from "react";
import {
  BadgeCheck, Bell, CreditCard, FileKey2, FileSearch, LayoutDashboard, LogOut, Menu, ScrollText, Settings as SettingsIcon, ShieldAlert, Store, Ticket,
  Users, X, Download, Link2, Wallet, Gavel, ClipboardList, Sparkles,
} from "lucide-react";
import { APP_VERSION, deviceLabel, deviceToken, errText, isAndroid, isDesktopApp, platform, rpc, sb } from "./lib/sb";
import { autoUpdate, checkUpdate, idleMs, installUpdate, type UpdateInfo } from "./lib/update";
import { ROLE } from "./lib/fmt";
import { DeviceWait, Login, Mfa, NotAdmin } from "./Auth";
import { ErrorBox, Spinner, useToast } from "./ui";
import { Logo } from "./Logo";
import { Dashboard } from "./pages/Dashboard";
import { Stores } from "./pages/Stores";
import { Payments } from "./pages/Payments";
import { Cards } from "./pages/Cards";
import { Licences } from "./pages/Licences";
import { Team } from "./pages/Team";
import { Settings } from "./pages/Settings";
import { Journal } from "./pages/Journal";
import { Alerts } from "./pages/Alerts";
import { ShopJournal } from "./pages/ShopJournal";
import { Liens } from "./pages/Liens";
import { Essais } from "./pages/Essais";
import { Assistant } from "./pages/Assistant";
import { AlertsProvider, useAlerts } from "./lib/alerts";
import { SuguDashboard } from "./pages/sugu/SuguDashboard";
import { SuguMoney } from "./pages/sugu/SuguMoney";
import { SuguDisputes } from "./pages/sugu/SuguDisputes";
import { SuguShops } from "./pages/sugu/SuguShops";

export type Me = {
  admin: boolean;
  aal: string;
  role: "direction" | "paiements" | "assistance";
  role_label?: string;
  name: string;
  email: string;
  device?: { id: string; status: "approved" | "pending" | "revoked"; label: string };
  devices_pending?: number;
  bootstrap?: boolean;
  disabled?: boolean;
};

export type Page =
  | "dashboard" | "alerts" | "shops" | "stores" | "payments" | "cards" | "links" | "licences" | "team" | "settings" | "journal" | "trials" | "assistant"
  | "sugu-dashboard" | "sugu-money" | "sugu-disputes" | "sugu-shops";
type AppKey = "gestimarket" | "sugu";
export type Nav = (page: Page, arg?: string) => void;

type Stage =
  | { kind: "loading" }
  | { kind: "error"; error: string }
  | { kind: "login" }
  | { kind: "mfa"; enroll: boolean }
  | { kind: "not-admin"; email: string; disabled?: boolean }
  | { kind: "device"; label: string; revoked: boolean }
  | { kind: "ready"; me: Me };

const IDLE_MINUTES = 30;

export default function App() {
  const [stage, setStage] = useState<Stage>({ kind: "loading" });
  // PC, mise à jour automatique : au lancement, la nouvelle version s'installe avant tout travail.
  const [startup, setStartup] = useState<{ version: string; progress: number | null } | null>(null);
  useEffect(() => {
    if (!isDesktopApp || !autoUpdate()) return;
    let stop = false;
    checkUpdate()
      .then(async (u) => {
        if (!u || stop) return;
        setStartup({ version: u.version, progress: null });
        await installUpdate((progress) => setStartup({ version: u.version, progress }));
      })
      .catch(() => setStartup(null));
    return () => {
      stop = true;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const { data } = await sb.auth.getSession();
      if (!data.session) return setStage({ kind: "login" });
      const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
      const label = await deviceLabel();
      const me = await rpc<Me>("gm_console_me", { p_label: label, p_platform: platform(), p_version: APP_VERSION });
      if (!me.admin && !me.bootstrap) return setStage({ kind: "not-admin", email: me.email, disabled: me.disabled });
      if (aal?.currentLevel !== "aal2" || me.aal !== "aal2") return setStage({ kind: "mfa", enroll: aal?.nextLevel !== "aal2" });
      if (me.device?.status !== "approved") return setStage({ kind: "device", label: me.device?.label ?? label, revoked: me.device?.status === "revoked" });
      setStage({ kind: "ready", me });
    } catch (e) {
      setStage({ kind: "error", error: errText(e) });
    }
  }, []);

  useEffect(() => {
    deviceToken();
    refresh();
    const { data } = sb.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") setStage({ kind: "login" });
    });
    return () => data.subscription.unsubscribe();
  }, [refresh]);

  const signOut = useCallback(async () => {
    await sb.auth.signOut().catch(() => undefined);
    setStage({ kind: "login" });
  }, []);

  // Déconnexion après 30 minutes sans activité.
  const last = useRef(Date.now());
  useEffect(() => {
    const touch = () => (last.current = Date.now());
    const events = ["pointerdown", "keydown", "wheel", "touchstart"];
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const timer = window.setInterval(() => {
      if (stage.kind === "ready" && Date.now() - last.current > IDLE_MINUTES * 60_000) signOut();
    }, 30_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, touch));
      window.clearInterval(timer);
    };
  }, [stage.kind, signOut]);

  if (startup) {
    return (
      <div className="auth">
        <div className="auth-card stack">
          <strong>Mise à jour de la console vers la version {startup.version}</strong>
          <div className="progress">
            <span style={{ width: `${startup.progress ?? 30}%` }} className={startup.progress === null ? "indeterminate" : undefined} />
          </div>
          <p className="muted small">
            {startup.progress === 100 ? "Installation… la console redémarre toute seule." : "Téléchargement de la version signée par Eden Dev. Ne fermez pas la console."}
          </p>
        </div>
      </div>
    );
  }

  switch (stage.kind) {
    case "loading":
      return (
        <div className="auth">
          <Spinner label="Ouverture de la console…" />
        </div>
      );
    case "error":
      return (
        <div className="auth">
          <div className="auth-card stack">
            <ErrorBox error={stage.error} retry={refresh} />
            <button className="link-btn" onClick={signOut}>
              Se déconnecter
            </button>
          </div>
        </div>
      );
    case "login":
      return <Login onDone={refresh} />;
    case "mfa":
      return <Mfa key={stage.enroll ? "enroll" : "code"} enroll={stage.enroll} onDone={refresh} onSignOut={signOut} />;
    case "not-admin":
      return <NotAdmin email={stage.email} disabled={stage.disabled} onRetry={refresh} onSignOut={signOut} />;
    case "device":
      return <DeviceWait label={stage.label} revoked={stage.revoked} onRetry={refresh} onSignOut={signOut} />;
    case "ready":
      return (
        <AlertsProvider>
          <Shell me={stage.me} onSignOut={signOut} />
        </AlertsProvider>
      );
  }
}

const APPS: [AppKey, string][] = [["gestimarket", "GestiMarket"], ["sugu", "Sugu Eden"]];
const APP_KEY = "console-eden-dev-app";

const NAV: { page: Page; label: string; icon: typeof Store; roles?: Me["role"][]; app?: AppKey }[] = [
  { page: "dashboard", label: "Tableau de bord", icon: LayoutDashboard },
  { page: "alerts", label: "Alertes", icon: Bell },
  { page: "shops", label: "Journal des boutiques", icon: FileSearch },
  { page: "stores", label: "Boutiques", icon: Store },
  { page: "trials", label: "Demandes d'essai", icon: ClipboardList, roles: ["direction", "assistance"] },
  { page: "payments", label: "Paiements", icon: CreditCard },
  { page: "cards", label: "Cartes de bon", icon: Ticket },
  { page: "assistant", label: "Assistant boutique", icon: Sparkles },
  { page: "links", label: "Téléchargements", icon: Link2, roles: ["direction", "assistance"] },
  { page: "licences", label: "Licences", icon: FileKey2 },
  { page: "team", label: "Équipe et appareils", icon: Users },
  { page: "settings", label: "Réglages", icon: SettingsIcon },
  { page: "journal", label: "Journal", icon: ScrollText },
  { page: "sugu-dashboard", label: "Tableau de bord", icon: LayoutDashboard, app: "sugu" },
  { page: "sugu-money", label: "Argent", icon: Wallet, roles: ["direction", "paiements"], app: "sugu" },
  { page: "sugu-disputes", label: "Litiges", icon: Gavel, roles: ["direction", "assistance"], app: "sugu" },
  { page: "sugu-shops", label: "Boutiques", icon: Store, app: "sugu" },
];
const appOf = (p: Page): AppKey => NAV.find((n) => n.page === p)?.app ?? "gestimarket";

function Shell({ me, onSignOut }: { me: Me; onSignOut: () => void }) {
  const [page, setPage] = useState<Page>(() => {
    try {
      return localStorage.getItem(APP_KEY) === "sugu" ? "sugu-dashboard" : "dashboard";
    } catch {
      return "dashboard";
    }
  });
  const app = appOf(page);
  const [arg, setArg] = useState<string | undefined>();
  const [menu, setMenu] = useState(false);
  const alerts = useAlerts();
  const critical = alerts.open.filter((a) => a.level === "critique");
  const warnings = alerts.open.filter((a) => a.level !== "info").length;
  const nav: Nav = useCallback((p, a) => {
    try {
      localStorage.setItem(APP_KEY, appOf(p));
    } catch {
      /* stockage indisponible */
    }
    setPage(p);
    setArg(a);
    setMenu(false);
    window.scrollTo(0, 0);
  }, []);

  return (
    <div className="shell">
      <aside className={`side${menu ? " open" : ""}`}>
        <div className="side-brand">
          <Logo size={34} />
          <div>
            <strong>Console Eden Dev</strong>
            <span>{APPS.find(([k]) => k === app)?.[1]}</span>
          </div>
          <button className="icon-btn side-close" aria-label="Fermer le menu" onClick={() => setMenu(false)}>
            <X size={20} />
          </button>
        </div>
        <div className="app-switch" role="tablist" aria-label="Application">
          {APPS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={app === k} className={app === k ? "active" : ""}
              onClick={() => app !== k && nav(k === "sugu" ? "sugu-dashboard" : "dashboard")}>
              {label}
            </button>
          ))}
        </div>
        <nav>
          {NAV.filter((n) => (n.app ?? "gestimarket") === app && (!n.roles || n.roles.includes(me.role))).map(({ page: p, label, icon: Icon }) => (
            <button key={p} className={page === p ? "active" : ""} onClick={() => nav(p)}>
              <Icon size={18} />
              <span>{label}</span>
              {p === "team" && me.role === "direction" && (me.devices_pending ?? 0) > 0 && <em className="dot">{me.devices_pending}</em>}
              {p === "alerts" && alerts.open.length > 0 && (
                <em className={`dot${critical.length ? " dot-danger" : warnings ? " dot-warning" : " dot-info"}`}>{alerts.open.length}</em>
              )}
            </button>
          ))}
        </nav>
        <div className="side-me">
          <BadgeCheck size={16} />
          <div>
            <strong>{me.email}</strong>
            <span>
              {ROLE[me.role] ?? me.role} · {me.device?.label}
            </span>
          </div>
        </div>
        <button className="side-out" onClick={onSignOut}>
          <LogOut size={16} /> Se déconnecter
        </button>
        <div className="side-version">Version {APP_VERSION}</div>
      </aside>
      {menu && <div className="side-back" onClick={() => setMenu(false)} />}
      <main className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" aria-label="Menu" onClick={() => setMenu(true)}>
            <Menu size={22} />
          </button>
          <strong>{NAV.find((n) => n.page === page)?.label}</strong>
          {alerts.open.length > 0 && (
            <button className={`icon-btn topbar-bell${critical.length ? " danger" : ""}`} aria-label="Alertes" onClick={() => nav("alerts")}>
              <Bell size={20} />
              <em className="dot">{alerts.open.length}</em>
            </button>
          )}
        </header>
        {critical.length > 0 && (
          <div className="critical-banner" role="alert">
            <ShieldAlert size={18} />
            <span>
              <strong>{critical.length > 1 ? `${critical.length} alertes critiques` : "Alerte critique"}</strong> : {critical[0].title}
            </span>
            <button className="btn btn-sm" onClick={() => nav("alerts")}>
              Voir
            </button>
          </div>
        )}
        <UpdateBanner nav={nav} />
        <div className="content">
          {page === "dashboard" && <Dashboard me={me} nav={nav} />}
          {page === "alerts" && <Alerts me={me} nav={nav} />}
          {page === "shops" && <ShopJournal me={me} nav={nav} query={arg} />}
          {page === "stores" && <Stores me={me} nav={nav} storeId={arg} />}
          {page === "payments" && <Payments me={me} nav={nav} />}
          {page === "cards" && <Cards me={me} nav={nav} tab={arg} />}
          {page === "links" && <Liens me={me} nav={nav} arg={arg} />}
          {page === "trials" && <Essais me={me} nav={nav} id={arg} />}
          {page === "assistant" && <Assistant me={me} nav={nav} tab={arg} />}
          {page === "licences" && <Licences me={me} nav={nav} />}
          {page === "team" && <Team me={me} />}
          {page === "settings" && <Settings me={me} tab={arg} />}
          {page === "journal" && <Journal me={me} />}
          {page === "sugu-dashboard" && <SuguDashboard me={me} nav={nav} />}
          {page === "sugu-money" && <SuguMoney me={me} nav={nav} tab={arg} />}
          {page === "sugu-disputes" && <SuguDisputes me={me} nav={nav} id={arg} />}
          {page === "sugu-shops" && <SuguShops me={me} nav={nav} arg={arg} />}
        </div>
      </main>
    </div>
  );
}

/**
 * Nouvelle version de la console : vérifiée toutes les 6 heures. PC avec la mise à jour automatique : installée dès
 * que la console n'a pas servi depuis 10 minutes ; sinon, ce bandeau propose de l'installer (Réglages → Mise à jour).
 */
function UpdateBanner({ nav }: { nav: Nav }) {
  const toast = useToast();
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [progress, setProgress] = useState<number | null | undefined>(undefined);
  const installing = useRef(false);

  const install = useCallback(async () => {
    if (installing.current) return;
    installing.current = true;
    setProgress(null);
    try {
      await installUpdate(setProgress);
    } catch (e) {
      toast.fail(e);
      setProgress(undefined);
      installing.current = false;
    }
  }, [toast]);

  useEffect(() => {
    if (!isDesktopApp && !isAndroid) return;
    let stop = false;
    const run = () =>
      checkUpdate()
        .then((u) => !stop && setInfo(u))
        .catch(() => undefined);
    const first = window.setTimeout(run, 20_000);
    const every = window.setInterval(run, 6 * 3600_000);
    return () => {
      stop = true;
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);

  // Mise à jour automatique : attendre 10 minutes sans activité (jamais au milieu d'une action).
  useEffect(() => {
    if (!info || !isDesktopApp) return;
    const t = window.setInterval(() => {
      if (autoUpdate() && idleMs() >= 10 * 60_000) void install();
    }, 60_000);
    return () => window.clearInterval(t);
  }, [info, install]);

  if (!info) return null;
  return (
    <div className="update-banner">
      <Download size={18} />
      <span>
        Nouvelle version de la console : {info.version}.
        {progress !== undefined && ` ${progress === 100 ? "Installation…" : `Téléchargement${progress === null ? "…" : ` ${progress} %`}`}`}
      </span>
      <button className="btn btn-sm" onClick={() => nav("settings", "maj")}>
        Nouveautés
      </button>
      {isDesktopApp && (
        <button className="btn btn-sm btn-primary" onClick={() => void install()} disabled={progress !== undefined}>
          {progress !== undefined ? "Installation…" : "Installer et redémarrer"}
        </button>
      )}
    </div>
  );
}
