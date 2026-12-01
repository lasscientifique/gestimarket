import { useApp } from "../context/AppContext";
import { mediaUrl } from "../lib/media";

/** Logo du commerce ; sans logo, celui de GestiMarket (public/icons). */
export function BrandLogo({ size = 40, className = "" }: { size?: number; className?: string }) {
  const { settings } = useApp();
  const logo = mediaUrl(Number(settings.shop_logo_id || 0) || null, 160);
  return (
    <div className={`brand-mark ${logo ? "has-logo" : "app-logo"} ${className}`} style={{ width: size, height: size, borderRadius: size * 0.28 }}>
      {logo ? <img src={logo} alt="" /> : <img src="/icons/icon-192.png" alt="" />}
    </div>
  );
}
