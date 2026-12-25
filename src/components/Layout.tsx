import { Fragment, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { LanguageSwitch } from "./LanguageSwitch";
import { NavLink, useLocation } from "react-router-dom";
import {
  ClipboardList,
  LayoutDashboard,
  ShoppingCart,
  Receipt,
  Wallet,
  Package,
  Boxes,
  CalendarClock,
  Truck,
  Factory,
  Users,
  BarChart3,
  UserCog,
  ScrollText,
  Settings as SettingsIcon,
  LogOut,
  KeyRound,
  MapPin,
  ScanSearch,
  Smartphone,
  Moon,
  Sun,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  FolderTree,
  Menu,
  Network,
  BadgeCheck,
  X,
  Undo2,
  BadgePercent,
  UserRound,
  Banknote,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { api } from "../api";
import { every } from "../lib/visibility";
import { LicenceBanner, UpdateBanner } from "./LicenceBanner";
import { PhoneBanners } from "./PhoneBanners";
import { isMobileApp } from "../lib/transport";
import { ROLE_LABELS } from "../lib/format";
import { BrandLogo } from "./Brand";
import type { Role } from "../types";
import { ChangePinModal } from "./ChangePinModal";
import { Barrier } from "./assistant/Barrier";
import { ShopAssistant } from "./assistant/ShopAssistant";
import { SAVED_EVENT, showsSavedList } from "../lib/assistant";
import { ConnChip } from "../pages/Poste";
import { tl } from "../lib/i18n";

// « Où est le produit ? » (plan, scanner caméra) : chargé seulement quand on l'ouvre.
const ProductFinderModal = lazy(() => import("./ProductFinder").then((m) => ({ default: m.ProductFinderModal })));
const ProductPlaceModal = lazy(() => import("./ProductPlace").then((m) => ({ default: m.ProductPlaceModal })));

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  roles: Role[];
  /** Libellé court de la barre d'onglets mobile. */
  short?: string;
}

/** Onglets du bas sur téléphone, selon le rôle. */
const MOBILE_TABS: Record<string, string[]> = {
  cashier: ["/pos", "/my-dashboard", "/finder", "/sales"],
  manager: ["/pos", "/products", "/stock", "/finder"],
  admin: ["/dashboard", "/pos", "/products", "/reports"],
};

const M: Role[] = ["admin", "manager"];
const A: Role[] = ["admin", "manager", "cashier"];

const NAV: { title: string; items: NavItem[] }[] = [
  {
    title: tl("Ventes"),
    items: [
      { to: "/dashboard", label: tl("Tableau de bord"), short: tl("Accueil"), icon: <LayoutDashboard size={18} />, roles: ["admin"] },
      { to: "/my-dashboard", label: tl("Mon tableau de bord"), short: tl("Mes stats"), icon: <LayoutDashboard size={18} />, roles: ["cashier"] },
      { to: "/pos", label: tl("Caisse"), icon: <ShoppingCart size={18} />, roles: A },
      { to: "/finder", label: tl("Localiser un produit"), short: tl("Localiser"), icon: <ScanSearch size={18} />, roles: A },
      { to: "/sales", label: tl("Historique des ventes"), short: tl("Ventes"), icon: <Receipt size={18} />, roles: A },
      { to: "/orders", label: tl("Commandes à l'avance"), short: tl("Commandes"), icon: <CalendarClock size={18} />, roles: A },
      { to: "/cash", label: tl("Sessions de caisse"), icon: <Wallet size={18} />, roles: A },
      { to: "/returns", label: tl("Retours & avoirs"), short: tl("Retours"), icon: <Undo2 size={18} />, roles: A },
      { to: "/customers", label: tl("Clients"), icon: <Users size={18} />, roles: A },
    ],
  },
  {
    title: tl("Magasin"),
    items: [
      { to: "/products", label: tl("Produits"), icon: <Package size={18} />, roles: M },
      { to: "/categories", label: tl("Catégories"), icon: <FolderTree size={18} />, roles: M },
      { to: "/promotions", label: tl("Promotions"), icon: <BadgePercent size={18} />, roles: M },
      { to: "/locations", label: tl("Plan de la boutique"), short: tl("Plan"), icon: <LayoutGrid size={18} />, roles: M },
      { to: "/stock", label: tl("Stock & inventaire"), short: tl("Stock"), icon: <Boxes size={18} />, roles: M },
      // Affiché quand un inventaire est en cours : tout le personnel compte.
      { to: "/inventory", label: tl("Inventaire"), icon: <ClipboardList size={18} />, roles: A },
      { to: "/purchases", label: tl("Achats / réceptions"), icon: <Truck size={18} />, roles: M },
      { to: "/suppliers", label: tl("Fournisseurs"), icon: <Factory size={18} />, roles: M },
    ],
  },
  {
    title: tl("Pilotage"),
    items: [
      { to: "/expenses", label: tl("Dépenses"), icon: <Banknote size={18} />, roles: M },
      { to: "/reports", label: tl("Rapports"), icon: <BarChart3 size={18} />, roles: ["admin"] },
      { to: "/payments", label: tl("Paiements mobiles"), icon: <Smartphone size={18} />, roles: ["admin"] },
      { to: "/users", label: tl("Personnel"), icon: <UserCog size={18} />, roles: ["admin"] },
      { to: "/audit", label: tl("Journal d'activité"), icon: <ScrollText size={18} />, roles: ["admin"] },
      { to: "/poste", label: tl("Poste & réseau"), icon: <Network size={18} />, roles: ["admin", "manager", "cashier"] },
      { to: "/settings", label: tl("Paramètres"), icon: <SettingsIcon size={18} />, roles: ["admin"] },
      { to: "/licence", label: tl("Abonnement & licence"), short: tl("Licence"), icon: <BadgeCheck size={18} />, roles: ["admin"] },
      // Application installée : boutiques du compte Eden Dev à distance, abonnements, contact.
      ...(isMobileApp ? [{ to: "/proprietaire", label: tl("Espace propriétaire"), icon: <UserRound size={18} />, roles: ["admin"] as Role[] }] : []),
    ],
  },
];

export function Layout({ children }: { children: ReactNode }) {
  const { user, settings, logout, confirm, theme, toggleTheme, finderOpen, setFinderOpen, shownPlace, showPlace } = useApp();
  const [pwdOpen, setPwdOpen] = useState(false);
  // Téléphone / tablette : menu en tiroir, fermé après chaque navigation.
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  // Chaque page s'ouvre en haut (sinon, sur téléphone, elle garde le défilement de la page précédente).
  useEffect(() => {
    setMobileOpen(false);
    window.scrollTo(0, 0);
    document.querySelector(".content")?.scrollTo(0, 0);
  }, [location.pathname]);
  // Inventaire en cours : entrée du menu pour tout le personnel (serveur avant la 0.46 : rien).
  // Demandé avec les appels du démarrage (même aller-retour), toutes les 3 minutes, et en entrant ou sortant de l'inventaire.
  const [counting, setCounting] = useState(false);
  const userId = user?.id;
  const atInventory = location.pathname === "/inventory" ? `inventaire${location.search}` : "";
  useEffect(() => {
    if (!userId) return;
    let live = true;
    const check = () => api.inventoryList(true).then((l) => live && setCounting(l.length > 0)).catch(() => live && setCounting(false));
    check();
    const stop = every(3 * 60_000, check);
    return () => { live = false; stop(); };
  }, [userId, atInventory]);
  // Fiches ou réception enregistrées par l'assistant boutique : la liste affichée est relue.
  const [saved, setSaved] = useState(0);
  useEffect(() => {
    const on = () => showsSavedList(window.location.hash.slice(1).split("?")[0]) && setSaved((n) => n + 1);
    window.addEventListener(SAVED_EVENT, on);
    return () => window.removeEventListener(SAVED_EVENT, on);
  }, []);
  // Menu repliable : replié par défaut pour les caissiers (plus de place pour la caisse).
  const [collapsedPref, setCollapsed] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem("gm-drawer");
      if (v !== null) return v === "1";
    } catch {
      /* stockage indisponible */
    }
    return user?.role === "cashier";
  });
  // Sur téléphone, le tiroir est toujours affiché en entier (libellés visibles).
  const [isMobile, setIsMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 900px)");
    const on = () => setIsMobile(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  // À la caisse, le menu se replie aussi pour le patron et le gestionnaire ; ils peuvent le déplier.
  const atTill = user?.role !== "cashier" && location.pathname === "/pos";
  const [tillMenu, setTillMenu] = useState(false);
  const toggleDrawer = () => {
    if (atTill) return setTillMenu((o) => !o);
    setCollapsed((c) => {
      try {
        localStorage.setItem("gm-drawer", c ? "0" : "1");
      } catch {
        /* stockage indisponible */
      }
      return !c;
    });
  };

  // Ctrl+K (ou Ctrl+F hors champ de saisie) : recherche rapide d'un produit et de son emplacement.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setFinderOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setFinderOpen]);

  if (!user) return null;

  const initials = user.full_name
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  const collapsed = (atTill ? !tillMenu : collapsedPref) && !isMobile;
  const shown = (i: NavItem) => i.roles.includes(user.role) && (i.to !== "/inventory" || counting);
  const allowed = NAV.flatMap((g) => g.items).filter(shown);
  const tabs = (MOBILE_TABS[user.role] ?? []).map((to) => allowed.find((i) => i.to === to)).filter((i): i is NavItem => !!i);
  const current = allowed.find((i) => location.pathname.startsWith(i.to));

  return (
    <div className={`app-shell ${collapsed ? "drawer-collapsed" : ""} ${mobileOpen ? "mobile-open" : ""}`}>
      {/* Barre du haut (téléphone / tablette) */}
      <header className="mobile-topbar">
        <button className="icon-btn" onClick={() => setMobileOpen(true)} aria-label={tl("Ouvrir le menu")}><Menu size={22} /></button>
        <BrandLogo size={30} className="brand-logo" />
        <div className="mobile-title">
          <strong>{current?.label ?? settings.shop_name}</strong>
          <span>{settings.shop_name || tl("GestiMarket")}</span>
        </div>
        <NavLink to="/poste" className="conn-link mobile-conn" aria-label={tl("Poste & réseau")}><ConnChip compact /></NavLink>
        <button className="icon-btn" onClick={() => setFinderOpen(true)} aria-label={tl("Où est le produit ?")}><MapPin size={20} /></button>
        <div className={`avatar sm role-${user.role}`} onClick={() => setPwdOpen(true)}>{initials}</div>
      </header>
      <div className="mobile-overlay" onClick={() => setMobileOpen(false)} />
      <aside className="sidebar">
        <button className="icon-btn light mobile-close" onClick={() => setMobileOpen(false)} aria-label={tl("Fermer le menu")}><X size={20} /></button>
        <div className="brand">
          <BrandLogo size={collapsed ? 40 : 46} className="brand-logo" />
          {!collapsed && (
            <div className="brand-text">
              <div className="brand-name" title={settings.shop_name}>{settings.shop_name || tl("GestiMarket")}</div>
              <div className="brand-sub">{settings.shop_address || tl("GestiMarket")}</div>
            </div>
          )}
          <button className="icon-btn light drawer-toggle" onClick={toggleDrawer} title={collapsed ? tl("Déplier le menu") : tl("Replier le menu")}>
            {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </div>

        <button className="quick-find" onClick={() => setFinderOpen(true)} title={tl("Où se trouve un produit ? (Ctrl + K)")}>
          <MapPin size={16} />
          {!collapsed && <><span>{tl("Où est le produit ?")}</span><kbd className="kbd dark">{tl("Ctrl K")}</kbd></>}
        </button>

        <NavLink to="/poste" className="conn-link" title={tl("Poste & réseau : état de la liaison avec le serveur")}>
          <ConnChip compact={collapsed} />
        </NavLink>

        <nav className="nav">
          {NAV.map((group) => {
            const items = group.items.filter(shown);
            if (!items.length) return null;
            return (
              <div key={group.title} className="nav-group">
                <div className="nav-title">{collapsed ? "" : group.title}</div>
                {items.map((i) => (
                  <NavLink key={i.to} to={i.to} title={i.label} className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
                    {i.icon}
                    {!collapsed && <span>{i.label}</span>}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-user">
          <div className={`avatar role-${user.role}`} title={`${user.full_name} — ${ROLE_LABELS[user.role]}`}>{initials}</div>
          {!collapsed && (
            <div className="user-meta">
              <div className="user-name">{user.full_name}</div>
              <div className="user-role">{ROLE_LABELS[user.role]}</div>
            </div>
          )}
          <div className="user-actions">
            <LanguageSwitch compact light />
            <button className="icon-btn light" title={theme === "dark" ? tl("Thème clair") : tl("Thème sombre")} onClick={toggleTheme}>
              {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <button className="icon-btn light" title={tl("Mon code PIN")} onClick={() => setPwdOpen(true)}>
              <KeyRound size={16} />
            </button>
            <button
              className="icon-btn light"
              title={tl("Se déconnecter (changer de personne)")}
              onClick={async () => {
                if (await confirm({ title: tl("Déconnexion"), message: tl("Voulez-vous vous déconnecter ?"), confirmLabel: tl("Se déconnecter") })) await logout();
              }}
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      <main className="content">
        <PhoneBanners />
        <LicenceBanner />
        <UpdateBanner />
        <Fragment key={saved}>{children}</Fragment>
      </main>
      {tabs.length > 0 && (
        <nav className="mobile-tabs">
          {tabs.map((i) => (
            <NavLink key={i.to} to={i.to} className={({ isActive }) => `mobile-tab ${isActive ? "active" : ""}`}>
              {i.icon}
              <span>{i.short ?? i.label}</span>
            </NavLink>
          ))}
          <button className="mobile-tab" onClick={() => setMobileOpen(true)}>
            <Menu size={18} />
            <span>{tl("Menu")}</span>
          </button>
        </nav>
      )}
      <Barrier>
        <ShopAssistant />
      </Barrier>
      {pwdOpen && <ChangePinModal onClose={() => setPwdOpen(false)} />}
      {finderOpen && (
        <Suspense fallback={null}>
          <ProductFinderModal onClose={() => setFinderOpen(false)} />
        </Suspense>
      )}
      {shownPlace && (
        <Suspense fallback={null}>
          <ProductPlaceModal key={shownPlace.id} product={shownPlace} onClose={() => showPlace(null)} />
        </Suspense>
      )}
    </div>
  );
}
