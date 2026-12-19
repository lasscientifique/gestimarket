import type { MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, Globe, MessageCircle, Monitor, PlayCircle } from "lucide-react";
import { useApp } from "../context/AppContext";
import { tl } from "../lib/i18n";
import { isTauri } from "../lib/transport";
import { SITE, SITE_DOWNLOAD, YOUTUBE } from "../lib/videos";
import { useWhatsAppShare } from "./AndroidAppCard";

/** Adresses affichées (sans « https:// »). */
export const SITE_LABEL = "gestimarket.shop";
export const SITE_DOWNLOAD_LABEL = "gestimarket.shop/telecharger";
export const YOUTUBE_LABEL = "youtube.com/@Gestimarket";

/**
 * Ouvre une page du site d'Eden Dev : programme par défaut dans la fenêtre GestiMarket et l'application
 * mobile (commande « open_contact »), lien normal dans un navigateur.
 */
function useOpenSite() {
  const { toast } = useApp();
  return (kind: "site" | "windows" | "youtube") => async (e: MouseEvent) => {
    if (!isTauri) return;
    e.preventDefault();
    try {
      await invoke("open_contact", { kind });
    } catch (err) {
      toast.error(err);
    }
  };
}

/** Lien vers le site gestimarket.shop. */
export function SiteLink({ className, icon = true }: { className?: string; icon?: boolean }) {
  const open = useOpenSite();
  return (
    <a className={className} href={SITE} target="_blank" rel="noreferrer" onClick={open("site")}>
      {icon && <><Globe size={14} />  </>}{SITE_LABEL}
    </a>
  );
}

/** Lien vers la chaîne YouTube d'Eden Dev (vidéos de GestiMarket). */
export function YoutubeLink({ className }: { className?: string }) {
  const open = useOpenSite();
  return (
    <a className={className} href={YOUTUBE} target="_blank" rel="noreferrer" onClick={open("youtube")}>
      <PlayCircle size={14} />  {tl("Nos vidéos sur YouTube")}
    </a>
  );
}

/** Lien court vers la page de téléchargement de la version Windows. */
export function WindowsLink({ className }: { className?: string }) {
  const open = useOpenSite();
  return (
    <a className={className} href={SITE_DOWNLOAD} target="_blank" rel="noreferrer" onClick={open("windows")}>
      <Monitor size={14} />  {tl("Version Windows pour PC")}
    </a>
  );
}

/**
 * Application mobile : télécharger GestiMarket pour un PC Windows. La page du site s'ouvre sur le téléphone,
 * ou le lien part sur WhatsApp pour être ouvert sur le PC.
 */
export function WindowsCard() {
  const open = useOpenSite();
  const share = useWhatsAppShare();
  const text = tl("GestiMarket pour PC Windows : {0}", [SITE_DOWNLOAD]);
  return (
    <div className="card">
      <h3 className="card-title"><Monitor size={18} />  {tl("GestiMarket sur un PC Windows")}</h3>
      <p className="muted">{tl("GestiMarket existe aussi pour les ordinateurs Windows. Ouvrez la page de téléchargement, ou envoyez-vous le lien sur WhatsApp pour l'ouvrir sur le PC.")}</p>
      <div className="contact-list">
        <div className="contact-row">
          <span className="contact-icon"><Monitor size={20} /></span>
          <span className="contact-text">
            <span className="muted small">{tl("Version Windows")}</span>
            <strong className="mono">{SITE_DOWNLOAD_LABEL}</strong>
          </span>
          <a className="btn btn-primary" href={SITE_DOWNLOAD} target="_blank" rel="noreferrer" onClick={open("windows")}>
            <Download size={16} />  {tl("Télécharger")}</a>
        </div>
      </div>
      <div className="row-start">
        <a className="btn" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" onClick={share(text)}>
          <MessageCircle size={16} />  {tl("Envoyer le lien sur WhatsApp")}</a>
      </div>
    </div>
  );
}
