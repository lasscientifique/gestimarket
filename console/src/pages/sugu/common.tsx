// Sugu Eden dans la console : libellés et pièces jointes privées (papiers des boutiques, photos des litiges).
import { useEffect, useState } from "react";
import { ImageOff } from "lucide-react";
import { openUrl, sb } from "../../lib/sb";
import type { Tone } from "../../lib/fmt";

export const SUGU_PAYOUT_STATUS: Record<string, [string, Tone]> = {
  requested: ["À payer", "warning"],
  processing: ["Envoi en cours", "info"],
  paid: ["Payé", "success"],
  failed: ["Échoué", "danger"],
  cancelled: ["Annulé par le vendeur", "default"],
};

export const SUGU_REFUND_STATUS: Record<string, [string, Tone]> = {
  pending: ["À rembourser", "warning"],
  processing: ["Envoi en cours", "info"],
  refunded: ["Remboursé", "success"],
  failed: ["Échoué", "danger"],
};

export const SUGU_DISPUTE_STATUS: Record<string, [string, Tone]> = {
  open: ["Ouvert, attend le vendeur", "info"],
  offer: ["Offre du vendeur", "info"],
  rejected: ["Refusé par le vendeur", "warning"],
  escalated: ["À trancher par Sugu", "danger"],
  resolved: ["Clos", "success"],
  cancelled: ["Annulé", "default"],
};

export const SUGU_DISPUTE_REASON: Record<string, string> = {
  non_recu: "Colis non reçu",
  endommage: "Article endommagé",
  non_conforme: "Pas conforme à l'annonce",
  incomplet: "Commande incomplète",
  contrefacon: "Contrefaçon",
  autre: "Autre",
};

export const SUGU_DISPUTE_WISH: Record<string, string> = {
  remboursement: "Remboursement",
  remboursement_partiel: "Remboursement partiel",
  echange: "Échange",
  autre: "Autre",
};

export const SUGU_OUTCOME: Record<string, string> = {
  refund_full: "Remboursement total",
  refund_partial: "Remboursement partiel",
  replacement: "Remplacement",
  no_refund: "Pas de remboursement",
};

export const SUGU_VERIF: Record<string, [string, Tone]> = {
  none: ["Papiers non envoyés", "default"],
  pending: ["Papiers à vérifier", "warning"],
  verified: ["Vendeur vérifié", "success"],
  rejected: ["Papiers refusés", "danger"],
};

export const SUGU_ORDER_STATUS: Record<string, string> = {
  awaiting_payment: "Paiement attendu",
  pending: "À confirmer",
  accepted: "Acceptée",
  ready: "Prête",
  shipped: "En livraison",
  delivered: "Livrée",
  cancelled: "Annulée",
  refused: "Refusée",
  expired: "Expirée",
};

export const SUGU_PAY_METHOD: Record<string, string> = {
  "orange-money": "Orange Money",
  "pi-spi": "PI-SPI",
  card: "Carte Visa / Mastercard",
  cash: "Espèces à la livraison",
};

/** Photo d'un bucket privé : lien signé de 5 minutes (lecture réservée aux administrateurs en 2 étapes). */
export function PrivatePhoto({ bucket, path, label }: { bucket: string; path: string; label?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stop = false;
    sb.storage
      .from(bucket)
      .createSignedUrl(path, 300)
      .then(({ data, error }) => {
        if (stop) return;
        if (error || !data?.signedUrl) setFailed(true);
        else setUrl(data.signedUrl);
      });
    return () => {
      stop = true;
    };
  }, [bucket, path]);
  return (
    <figure className="sugu-photo">
      {url ? (
        <button type="button" className="sugu-photo-btn" title="Ouvrir en grand" onClick={() => void openUrl(url)}>
          <img src={url} alt={label ?? "Pièce jointe"} />
        </button>
      ) : (
        <div className="sugu-photo-empty">{failed ? <><ImageOff size={18} /> introuvable</> : "…"}</div>
      )}
      {label && <figcaption className="muted small">{label}</figcaption>}
    </figure>
  );
}
