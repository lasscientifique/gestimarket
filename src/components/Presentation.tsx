import type { MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, Film, MessageCircle } from "lucide-react";
import { useApp } from "../context/AppContext";
import { getLang, tl } from "../lib/i18n";
import { isTauri } from "../lib/transport";
import { helpUrl, PRESENTATION, PRESENTATION_VERTICAL, SITE } from "../lib/videos";
import { useWhatsAppShare } from "./AndroidAppCard";

/**
 * Paramètres → Aide : la vidéo de présentation de GestiMarket (0.37), à regarder et à partager : lien sur
 * WhatsApp, ou la version verticale à mettre en statut. Téléchargée avec l'aide hors ligne, le poste serveur
 * la sert aussi aux téléphones de la boutique.
 */
export function PresentationCard() {
  const { toast } = useApp();
  const share = useWhatsAppShare();
  const text = tl("Découvrez GestiMarket, la caisse et la gestion de boutique sur PC, tablette et téléphone : {0}", [SITE]);
  // Version verticale : celle du poste si l'aide hors ligne est téléchargée, sinon en ligne (navigateur).
  const vertical = async (e: MouseEvent) => {
    if (!isTauri) return;
    e.preventDefault();
    try {
      await invoke("open_help", { name: PRESENTATION_VERTICAL });
    } catch (err) {
      toast.error(err);
    }
  };
  return (
    <div className="card">
      <h3 className="card-title"><Film size={18} />  {tl("Présentation de GestiMarket")}</h3>
      <p className="muted">
        {tl("La vidéo de présentation de GestiMarket : montrez-la à vos clients et aux autres commerçants, ou partagez-la sur WhatsApp.")}
        {getLang() !== "fr" ? ` ${tl("(en français)")}` : ""}
      </p>
      <video className="presentation-video" src={helpUrl(PRESENTATION)} controls preload="metadata" playsInline />
      <div className="row-start">
        <a className="btn btn-primary" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" onClick={share(text)}>
          <MessageCircle size={16} />  {tl("Partager sur WhatsApp")}</a>
        <a className="btn" href={helpUrl(PRESENTATION_VERTICAL)} target="_blank" rel="noreferrer" download onClick={vertical}>
          <Download size={16} />  {tl("Vidéo pour les statuts WhatsApp")}</a>
      </div>
    </div>
  );
}
