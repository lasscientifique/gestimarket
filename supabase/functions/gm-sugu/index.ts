// GestiMarket — publication des produits d'une boutique sur Sugu Eden (Eden Dev), étape S1 « Vitrine ».
//
// Appelée par le PC de la boutique (poste serveur ou poste unique) avec son jeton d'appareil (0.27) :
//   POST JSON { pc_id, device_token, action, ... }
//   - "status"   : { allowed, visible_until, shop_url, products } — formule PRO ou BUSINESS (« sugu »).
//   - "shop"     : { shop: { description, whatsapp, phone, currency, decimals, logo_key, logo? } } — fiche de la
//                  boutique ; nom, pays, ville et adresse viennent du compte Eden Dev (gm_stores).
//   - "products" : { upsert: [{ local_id, name, description, category, brand, unit, price, in_stock, stock,
//                  code, condition, audience, keywords, photos: [{ key, photo? }] }], remove: [local_id…] } —
//                  100 produits et 20 photos au plus par appel. code : sous-catégorie du classement Sugu Eden
//                  (sugu_taxonomy) ; condition : new, used, refurbished ; audience : women, men, unisex, kids.
//                  Sans « photos » (GestiMarket 0.30) : photo_key et photo? pour une seule photo.
//                  0.32 : axis (size, shoe, age, storage, volume, model), variants: [{ color, size, price, in_stock,
//                  stock, photo }] (120 au plus ; photo = clé d'une des photos du produit) et videos: [liens https
//                  TikTok, YouTube, Facebook, Instagram] (3 au plus). Absents : aucun.
//                  Décembre 2026 : compare_at_price (prix barré), promo_ends_at, sku, details [{ label, value }].
//                  Les champs sont vérifiés par la base (sugu__product_row), la même règle que pour l'app Sugu Eden.
//   - "off"      : la boutique et ses produits quittent Sugu Eden (photos effacées).
// Vitrine ouverte depuis l'app Sugu Eden (sugu_shops.source = 'app') : la première publication de l'appareil la
// reprend (sugu__takeover_pc : produits créés dans l'app effacés, leurs photos mises dans la file d'effacement).
// Photo : { mime: "image/jpeg" | "image/png" | "image/webp", data: base64 } (700 Ko au plus), déposée dans le
// bucket public « sugu ». photo_key change quand la photo change ; absente, la photo déjà publiée reste.
// Sans appareil : { action: "purge" } (pg_cron, toutes les 10 minutes) efface les fichiers de la file
// gm_storage_trash et les dépôts abandonnés de l'app ; la base ne rend que des fichiers dont plus rien ne se sert.
// Réponse : toujours HTTP 200, { status: "ok", … } ou { status: "error", message } (message en français).
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const MAX_ITEMS = 100;
const MAX_PHOTOS = 20;
const MAX_PHOTO_BYTES = 700 * 1024;
const MAX_PRODUCTS = 5000;
const MIMES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const MAX_PRODUCT_PHOTOS = 8;
// Champs d'un produit transmis à la base (sugu__product_row) ; les photos y vont sous forme { key, path }.
const PRODUCT_FIELDS = [
  "name", "description", "category", "brand", "unit", "price", "in_stock", "stock", "code", "condition", "audience",
  "keywords", "axis", "variants", "videos", "compare_at_price", "promo_ends_at", "sku", "details",
];
type Photo = { key: string; path: string };

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}
const fail = (message: string) => json({ status: "error", message });

class UserError extends Error {}

const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const longText = (v: unknown, max: number) => String(v ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);

/** Adresse de la boutique sur le site : nom en minuscules sans accents, puis le numéro du compte (gm-000123). */
export function slugOf(name: string, code: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  const num = code.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^gm0*/, "") || "0";
  return `${base || "boutique"}-${num}`;
}

function decodePhoto(p: unknown): { bytes: Uint8Array; mime: string; ext: string } {
  const o = (p ?? {}) as { mime?: unknown; data?: unknown };
  const mime = String(o.mime ?? "");
  const ext = MIMES[mime];
  if (!ext) throw new UserError("Photo refusée : JPEG, PNG ou WebP seulement.");
  const raw = String(o.data ?? "").replace(/^data:[^,]*,/, "");
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  } catch {
    throw new UserError("Photo illisible.");
  }
  if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES) throw new UserError("Photo trop lourde (700 Ko au plus).");
  return { bytes, mime, ext };
}

async function upload(path: string, photo: { bytes: Uint8Array; mime: string }) {
  const r = await sb.storage.from("sugu").upload(path, photo.bytes, { upsert: true, contentType: photo.mime, cacheControl: "604800" });
  if (r.error) throw r.error;
}

async function removeFiles(paths: (string | null | undefined)[]) {
  const list = [...new Set(paths.filter((p): p is string => !!p))];
  for (let i = 0; i < list.length; i += 100) {
    await sb.storage.from("sugu").remove(list.slice(i, i + 100));
  }
}

type Store = {
  store_id: string;
  code: string;
  name: string;
  country: string;
  city: string;
  address: string;
  phone: string;
  shop_type: string;
  active: boolean;
  allowed: boolean;
  visible_until: string | null;
  site_url: string | null;
};

function shopUrl(store: Store, slug: string) {
  const site = (store.site_url ?? "").trim();
  if (!site) return null;
  return `${site.replace(/\/+$/, "")}/#/b/${slug}`;
}

async function countProducts(storeId: string) {
  const { count } = await sb.from("sugu_products").select("id", { count: "exact", head: true }).eq("store_id", storeId);
  await sb.from("sugu_shops").update({ products: count ?? 0 }).eq("store_id", storeId);
  return count ?? 0;
}

type Current = { slug: string; products: number; logo_path: string | null; source: "pc" | "app" };

async function current(storeId: string) {
  const { data } = await sb.from("sugu_shops").select("slug, products, logo_path, source").eq("store_id", storeId).maybeSingle();
  return data as Current | null;
}

/** Vitrine ouverte depuis l'app Sugu Eden : l'appareil la reprend (produits créés dans l'app effacés). */
async function takeOver(storeId: string, shop: Current) {
  const { error } = await sb.rpc("sugu__takeover_pc", { p_store: storeId });
  if (error) throw error;
  return (await current(storeId)) ?? shop;
}

async function saveShop(store: Store, body: Record<string, unknown>) {
  const shop = (body.shop ?? {}) as Record<string, unknown>;
  let before = await current(store.store_id);
  if (before?.source === "app") before = await takeOver(store.store_id, before);
  const slug = before?.slug ?? slugOf(store.name, store.code);
  const decimals = Math.max(0, Math.min(3, Number(shop.decimals ?? 0) | 0));
  const row: Record<string, unknown> = {
    store_id: store.store_id,
    slug,
    name: text(store.name, 120),
    country: store.country,
    city: text(store.city, 80),
    address: text(store.address, 200),
    whatsapp: text(shop.whatsapp, 20).replace(/[^0-9+]/g, ""),
    phone: text(shop.phone || store.phone, 40),
    description: longText(shop.description, 600),
    shop_type: text(store.shop_type, 40),
    currency: text(shop.currency || "XOF", 3).toUpperCase() || "XOF",
    decimals,
    active: true,
    visible_until: store.visible_until ?? new Date().toISOString(),
    source: "pc",
    updated_at: new Date().toISOString(),
  };
  const logoKey = text(shop.logo_key, 40);
  if (shop.logo) {
    const photo = decodePhoto(shop.logo);
    const path = `s/${slug}/logo-${logoKey || "1"}.${photo.ext}`;
    await upload(path, photo);
    row.logo_path = path;
    if (before?.logo_path && before.logo_path !== path) await removeFiles([before.logo_path]);
  } else if (!logoKey) {
    row.logo_path = null;
    if (before?.logo_path) await removeFiles([before.logo_path]);
  }
  const { error } = await sb.from("sugu_shops").upsert(row, { onConflict: "store_id" });
  if (error) throw error;
  return slug;
}

async function saveProducts(store: Store, body: Record<string, unknown>) {
  let shop = await current(store.store_id);
  if (!shop) throw new UserError("Publiez d'abord la fiche de la boutique.");
  if (shop.source === "app") shop = await takeOver(store.store_id, shop);
  // Abonnement prolongé : la boutique reste visible jusqu'à la nouvelle fin.
  await sb.from("sugu_shops").update({ visible_until: store.visible_until, active: true, source: "pc" }).eq("store_id", store.store_id);

  const upsert = Array.isArray(body.upsert) ? body.upsert : [];
  const remove = (Array.isArray(body.remove) ? body.remove : []).map((v) => Number(v)).filter((n) => Number.isSafeInteger(n));
  if (upsert.length > MAX_ITEMS || remove.length > 1000) throw new UserError("Trop de produits en un seul envoi.");
  if (shop.products + upsert.length > MAX_PRODUCTS + remove.length) {
    throw new UserError(`${MAX_PRODUCTS} produits au plus sur Sugu Eden.`);
  }
  let photos = 0;
  const localIds = upsert.map((u) => Number((u as Record<string, unknown>).local_id));
  const { data: existing } = localIds.length
    ? await sb.from("sugu_products").select("local_id, photo_path, photo_key, photos").eq("store_id", store.store_id).in("local_id", localIds)
    : { data: [] as { local_id: number; photo_path: string | null; photo_key: string; photos: Photo[] }[] };
  type Known = { local_id: number; photo_path: string | null; photo_key: string; photos: Photo[] | null };
  const known = new Map(((existing ?? []) as Known[]).map((e) => [Number(e.local_id), e]));
  const rows: Record<string, unknown>[] = [];
  const stale: string[] = [];
  for (const raw of upsert) {
    const u = raw as Record<string, unknown>;
    const localId = Number(u.local_id);
    const name = text(u.name, 160);
    const price = Number(u.price);
    if (!Number.isSafeInteger(localId) || !name || !Number.isSafeInteger(price) || price < 0) {
      throw new UserError(`Produit invalide : ${name || localId}.`);
    }
    const before = known.get(localId);
    let photoKey = text(u.photo_key, 40);
    let photoPath: string | null = before?.photo_path ?? null;
    const previous: Photo[] =
      Array.isArray(before?.photos) && before.photos.length ? before.photos : before?.photo_path ? [{ key: before.photo_key, path: before.photo_path }] : [];
    let gallery: Photo[];
    if (Array.isArray(u.photos)) {
      // Photos du produit, dans l'ordre (la première est la principale) : nouvelles déposées, anciennes gardées.
      gallery = [];
      for (const raw of (u.photos as Record<string, unknown>[]).slice(0, MAX_PRODUCT_PHOTOS)) {
        const key = text(raw?.key, 40);
        if (!key || gallery.some((g) => g.key === key)) continue;
        if (raw.photo) {
          photos += 1;
          if (photos > MAX_PHOTOS) throw new UserError("Trop de photos en un seul envoi.");
          const photo = decodePhoto(raw.photo);
          const path = `p/${shop.slug}/${localId}-${key}.${photo.ext}`;
          await upload(path, photo);
          gallery.push({ key, path });
        } else {
          const kept = previous.find((p) => p.key === key);
          if (kept) gallery.push(kept);
        }
      }
      stale.push(...previous.filter((p) => !gallery.some((g) => g.path === p.path)).map((p) => p.path));
      photoPath = gallery[0]?.path ?? null;
      photoKey = gallery[0]?.key ?? "";
    } else {
      if (u.photo) {
        photos += 1;
        if (photos > MAX_PHOTOS) throw new UserError("Trop de photos en un seul envoi.");
        const photo = decodePhoto(u.photo);
        photoPath = `p/${shop.slug}/${localId}-${photoKey || "1"}.${photo.ext}`;
        await upload(photoPath, photo);
        if (before?.photo_path && before.photo_path !== photoPath) stale.push(before.photo_path);
      } else if (!photoKey) {
        if (before?.photo_path) stale.push(before.photo_path);
        photoPath = null;
      }
      gallery = photoPath ? [{ key: photoKey, path: photoPath }] : [];
    }
    // Le reste est vérifié par la base (mêmes limites que l'app Sugu Eden).
    const row: Record<string, unknown> = { local_id: localId, photos: gallery };
    for (const f of PRODUCT_FIELDS) if (u[f] !== undefined) row[f] = u[f];
    rows.push(row);
  }
  if (rows.length) {
    const { error } = await sb.rpc("sugu__products_put_pc", { p_store: store.store_id, p_items: rows });
    if (error) throw error.code === "P0001" ? new UserError(error.message) : error;
  }
  if (remove.length) {
    const { data: gone } = await sb.from("sugu_products").select("photo_path, photos").eq("store_id", store.store_id).in("local_id", remove);
    for (const g of gone ?? []) {
      stale.push(g.photo_path as string, ...((Array.isArray(g.photos) ? g.photos : []) as Photo[]).map((p) => p.path));
    }
    const { error } = await sb.from("sugu_products").delete().eq("store_id", store.store_id).in("local_id", remove);
    if (error) throw error;
  }
  await removeFiles(stale);
  return countProducts(store.store_id);
}

async function off(store: Store) {
  const shop = await current(store.store_id);
  if (!shop) return;
  const { data: all } = await sb.from("sugu_products").select("photo_path, photos").eq("store_id", store.store_id);
  const files = (all ?? []).flatMap((p) => [p.photo_path as string, ...((Array.isArray(p.photos) ? p.photos : []) as Photo[]).map((x) => x.path)]);
  await removeFiles([...files, shop.logo_path]);
  const { error } = await sb.from("sugu_shops").delete().eq("store_id", store.store_id);
  if (error) throw error;
}

/** File d'effacement : la base ne rend que des fichiers du bucket « sugu » dont plus rien ne se sert. */
async function purge() {
  let removed = 0;
  for (let round = 0; round < 5; round++) {
    const { data, error } = await sb.rpc("gm_storage_trash_claim", { p_limit: 100 });
    if (error) throw error;
    const paths = ((data ?? []) as string[]).filter((p) => /^(a|s|p)\/[^/]+\/[^/]+$/.test(p) && !p.includes(".."));
    if (!paths.length) break;
    const r = await sb.storage.from("sugu").remove(paths);
    if (r.error) throw r.error;
    const done = await sb.rpc("gm_storage_trash_done", { p_paths: paths });
    if (done.error) throw done.error;
    removed += paths.length;
    if (paths.length < 100) break;
  }
  return removed;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return fail("Méthode POST attendue.");
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return fail("Demande illisible.");
  }
  if (body.action === "purge") {
    try {
      return json({ status: "ok", removed: await purge() });
    } catch (e) {
      console.error(e);
      return fail("Effacement impossible pour l'instant.");
    }
  }
  try {
    const { data, error } = await sb.rpc("sugu_pc_store", { p_pc_id: String(body.pc_id ?? ""), p_token: String(body.device_token ?? "") });
    if (error) throw new UserError(error.message);
    const store = data as Store;
    const action = String(body.action ?? "status");
    if (action === "off") {
      await off(store);
      return json({ status: "ok", published: false, products: 0 });
    }
    if (!store.allowed) {
      return json({
        status: "not_allowed",
        message: "Sugu Eden est inclus dans les formules PRO et BUSINESS : activez l'une d'elles (Abonnement & licence).",
      });
    }
    if (action === "status") {
      // Vitrine de l'app Sugu Eden : pas encore publiée par cet appareil.
      const found = await current(store.store_id);
      const shop = found?.source === "pc" ? found : null;
      return json({
        status: "ok", allowed: true, visible_until: store.visible_until, published: !!shop,
        products: shop?.products ?? 0, shop_url: shop ? shopUrl(store, shop.slug) : null,
      });
    }
    if (action === "shop") {
      const slug = await saveShop(store, body);
      return json({ status: "ok", shop_url: shopUrl(store, slug), visible_until: store.visible_until });
    }
    if (action === "products") {
      const products = await saveProducts(store, body);
      return json({ status: "ok", products });
    }
    return fail("Action inconnue.");
  } catch (e) {
    if (e instanceof UserError) return fail(e.message);
    console.error(e);
    return fail("Sugu Eden est momentanément indisponible : réessayez plus tard.");
  }
});
