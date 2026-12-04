import { useCallback, useEffect, useState } from "react";
import type { MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import QRCode from "qrcode";
import { CheckCircle2, Copy, Download, MessageCircle, Smartphone, Wifi } from "lucide-react";
import { api } from "../api";
import { useApp } from "../context/AppContext";
import { getNetwork, isRemote, isTauri } from "../lib/transport";
import { tl } from "../lib/i18n";
import { Badge } from "./ui";
import type { ApkWifiStatus } from "../types";

const mb = (n: number) => Math.max(1, Math.round(n / 1_048_576));

/** Message WhatsApp : l'adresse Internet de l'application (marche partout, Wi-Fi de la boutique ou non). */
export function apkShareText(url: string, shop?: string) {
  return shop?.trim()
    ? tl("Installez l'application GestiMarket de {0} sur votre téléphone Android : {1}", [shop.trim(), url])
    : tl("Installez l'application GestiMarket sur votre téléphone Android : {0}", [url]);
}

/** Ouvre WhatsApp avec un message prêt : la boutique choisit le contact. */
export function useWhatsAppShare() {
  const { toast } = useApp();
  return (text: string) => async (e: MouseEvent) => {
    if (!isTauri) return; // navigateur : le lien wa.me s'ouvre normalement
    e.preventDefault();
    try {
      await invoke("open_contact", { kind: "whatsapp_share", number: text });
    } catch (err) {
      toast.error(err);
    }
  };
}

/**
 * Paramètres → Mise à jour : installer GestiMarket sur les téléphones Android de la boutique (0.37). QR code
 * vers le Wi-Fi de la boutique quand le poste serveur a préparé l'application (aucune donnée mobile), sinon
 * vers Internet. Lien à envoyer par WhatsApp ou à copier, étapes d'installation.
 */
export function AndroidAppCard() {
  const { toast, settings } = useApp();
  const share = useWhatsAppShare();
  const [st, setSt] = useState<ApkWifiStatus | null>(null);
  const [internet, setInternet] = useState(false);
  const [qr, setQr] = useState("");
  // Poste serveur, ou poste relié à un poste serveur : l'application peut passer par le Wi-Fi de la boutique.
  const shopNetwork = isRemote() || getNetwork()?.config.mode === "server";

  const load = useCallback(() => {
    api.apkWifiStatus().then(setSt).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  // Pendant le téléchargement : état toutes les 2 secondes.
  useEffect(() => {
    if (!st?.running) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [st?.running, load]);

  const wifi = !internet && st?.lan_url ? st.lan_url : null;
  const url = wifi ?? st?.internet_url ?? "";
  useEffect(() => {
    if (url) QRCode.toDataURL(url, { margin: 1, width: 220 }).then(setQr).catch(() => setQr(""));
  }, [url]);

  const prepare = async () => {
    try {
      setSt(await api.apkWifiPrepare());
    } catch (e) {
      toast.error(e);
    }
  };
  const copy = () => {
    if (!st) return;
    navigator.clipboard?.writeText(st.internet_url).then(() => toast.info(tl("Lien copié."))).catch(() => undefined);
  };

  if (!st) return null;
  const text = apkShareText(st.internet_url, settings.shop_name);
  const pct = st.total ? Math.min(99, Math.round((st.bytes * 100) / st.total)) : null;

  return (
    <div className="card android-app">
      <h3 className="card-title"><Smartphone size={18} />  {tl("Application Android")}</h3>
      <p className="muted">
        {tl("Installez GestiMarket sur les téléphones et tablettes Android de la boutique : scannez ce QR code avec l'appareil photo du téléphone.")}</p>
      <div className="android-app-body">
        {qr && <img className="android-app-qr" src={qr} alt={tl("QR code de téléchargement de l'application Android")} />}
        <div className="android-app-info">
          <div className="kv"><span>{tl("Version")}</span><strong className="mono">{st.version}</strong></div>
          <div className="kv"><span>{tl("Taille")}</span><span>{st.size ? tl("{0} Mo", [String(mb(st.size))]) : tl("environ 60 Mo")}</span></div>
          <div className="kv">
            <span>{tl("Téléchargement")}</span>
            {wifi ? (
              <Badge tone="success"><Wifi size={13} /> {tl("Wi-Fi de la boutique, sans données mobiles")}</Badge>
            ) : (
              <Badge>{tl("par Internet")}</Badge>
            )}
          </div>
          {st.lan_url && (
            <button type="button" className="btn btn-sm" style={{ marginTop: 6 }} onClick={() => setInternet(!internet)}>
              {internet ? tl("QR code du Wi-Fi de la boutique") : tl("Téléphone hors du Wi-Fi de la boutique ? QR code Internet")}
            </button>
          )}
          <div className="row-start" style={{ marginTop: 10 }}>
            <a className="btn btn-sm" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" onClick={share(text)}>
              <MessageCircle size={14} />  {tl("Envoyer le lien par WhatsApp")}</a>
            <button type="button" className="btn btn-sm" onClick={copy}><Copy size={14} />  {tl("Copier le lien")}</button>
          </div>
        </div>
      </div>

      <ol className="android-app-steps">
        <li>{tl("Scannez le QR code avec le téléphone, puis touchez le lien : le téléchargement commence.")}</li>
        <li>{tl("Ouvrez le fichier téléchargé. Si Android le demande, autorisez « Installer des applis inconnues » pour Chrome (ou WhatsApp), puis touchez « Installer ».")}</li>
        <li>{tl("Ouvrez GestiMarket, puis scannez le QR code de la boutique (Paramètres → Réseau & mobile) pour relier le téléphone.")}</li>
      </ol>

      {shopNetwork && st.ready && (
        <p className="small text-success"><CheckCircle2 size={14} />  {tl("Prête sur le Wi-Fi de la boutique : les téléphones reliés à ce Wi-Fi l'installent sans données mobiles. Chaque nouvelle version est préparée toute seule.")}</p>
      )}
      {shopNetwork && !st.ready && (
        <div className="alert alert-info small">
          <div>
            <Wifi size={14} />  {st.prepared
              ? tl("Le poste serveur prépare la nouvelle version de l'application pour le Wi-Fi de la boutique.")
              : tl("Préparez l'application pour le Wi-Fi : le poste serveur la télécharge une fois (environ 60 Mo) et vérifie qu'elle vient bien d'Eden Dev. Les téléphones l'installent ensuite sans données mobiles.")}
          </div>
          {st.running ? (
            <div className="update-progress" style={{ marginTop: 8 }}>
              <div className="update-progress-bar" style={{ width: `${pct ?? 5}%` }} />
              <span className="small">{tl("Téléchargement… {0} %", [String(pct ?? 0)])}</span>
            </div>
          ) : (
            <button type="button" className="btn btn-sm btn-primary" style={{ marginTop: 8 }} onClick={prepare}>
              <Download size={14} />  {tl("Préparer pour le Wi-Fi")}</button>
          )}
          {st.error && !st.running && <div className="small" style={{ marginTop: 6 }}>{st.error}</div>}
        </div>
      )}
      {!shopNetwork && (
        <p className="muted small"><Wifi size={14} />  {tl("Pour installer sans données mobiles, faites de ce poste le poste serveur (Paramètres → Réseau & mobile) : il servira l'application sur le Wi-Fi de la boutique.")}</p>
      )}
      <p className="muted small">{tl("iPhone : pas d'application. Ouvrez l'adresse de la boutique dans Safari (Paramètres → Réseau & mobile).")}</p>
    </div>
  );
}
