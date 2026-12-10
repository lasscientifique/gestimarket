-- GestiMarket × Sugu Eden — boutiques ouvertes depuis l'app Sugu Eden (sans logiciel GestiMarket).
-- Points A, B et C convenus avec la session Sugu Eden les 2 et 3 décembre 2026, appliqués le 10 décembre 2026.
--
-- A. gm_register_store accepte p->>'source' = 'sugu' : pas d'essai PRO du logiciel ; gm_stores.source garde l'origine.
-- B. sugu_shops.source ('pc' = publiée par un appareil GestiMarket — ordinateur, tablette ou téléphone ; 'app' = app
--    Sugu Eden) et sugu_shop_publish_app : vitrine gratuite, sans date de fin, tant qu'aucun appareil n'est relié.
--    Dès qu'un appareil est relié (gm_store_pcs), la vitrine de l'app est cachée jusqu'à la première publication de
--    l'appareil ; gm-sugu efface alors les produits de l'app (sugu__takeover_pc).
-- C. Produits saisis dans l'app : sugu_product_save_app / sugu_product_delete_app. Une seule validation
--    (sugu__product_row) sert à l'app et aux appareils (gm-sugu → sugu__products_put_pc). Photos déposées par l'app
--    dans le bucket « sugu », dossier a/<store_id>/ (ajout seulement) ; les fichiers qui ne servent plus passent par
--    la file gm_storage_trash, vidée par gm-sugu (action « purge ») toutes les 10 minutes.
--    Nouveaux champs : compare_at_price (prix barré), promo_ends_at, sku (référence), details [{label, value}].

-- ───────────────────────────── A. Boutiques ouvertes depuis Sugu Eden ─────────────────────────────
alter table public.gm_stores add column if not exists source text not null default 'gestimarket';
do $$ begin
  alter table public.gm_stores add constraint gm_stores_source_check check (source in ('gestimarket', 'sugu'));
exception when duplicate_object then null; end $$;

create or replace function public.gm_register_store(p jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid    uuid := auth.uid();
  v_email  text;
  v_store  public.gm_stores;
  v_days   int  := coalesce((select value from public.gm_config where key = 'trial_days'), '0')::int;
  v_trial  text := coalesce((select value from public.gm_config where key = 'trial_plan'), 'pro');
  v_source text := case when p ->> 'source' = 'sugu' then 'sugu' else 'gestimarket' end;
  f        text;
begin
  if v_uid is null then
    raise exception 'Connectez-vous à votre compte boutique.';
  end if;
  if (select count(*) from public.gm_stores where owner_id = v_uid) >= 5 then
    raise exception '5 boutiques au maximum par compte.';
  end if;
  foreach f in array array['name', 'owner_name', 'country', 'city', 'address', 'shop_type'] loop
    if coalesce(trim(p ->> f), '') = '' then
      raise exception 'Champ obligatoire manquant : %', case f
        when 'name' then 'nom de la boutique' when 'owner_name' then 'nom complet de la propriétaire'
        when 'country' then 'pays' when 'city' then 'ville' when 'address' then 'adresse' else 'type de boutique' end;
    end if;
  end loop;
  if not exists (select 1 from public.gm_countries where code = p ->> 'country') then
    raise exception 'Pays inconnu.';
  end if;
  if not exists (select 1 from public.gm_shop_types where code = p ->> 'shop_type') then
    raise exception 'Type de boutique inconnu.';
  end if;
  select email into v_email from auth.users where id = v_uid;

  insert into public.gm_stores (owner_id, name, owner_name, email, phone, country, city, address, shop_type, source)
  values (v_uid, left(trim(p ->> 'name'), 120), left(trim(p ->> 'owner_name'), 120), coalesce(v_email, ''),
          left(trim(coalesce(p ->> 'phone', '')), 40), p ->> 'country', left(trim(p ->> 'city'), 80),
          left(trim(p ->> 'address'), 200), p ->> 'shop_type', v_source)
  returning * into v_store;

  -- Boutique ouverte depuis Sugu Eden : pas d'essai du logiciel (il n'est pas installé).
  if v_source = 'sugu' then
    v_days := 0;
  end if;
  if v_days > 0 then
    insert into public.gm_subscriptions (store_id, plan_code, status, source, starts_at, ends_at)
    values (v_store.id, v_trial, 'active', 'trial', now(), now() + make_interval(days => v_days));
  end if;
  insert into public.gm_license_events (store_id, kind, detail)
  values (v_store.id, 'store_created', jsonb_build_object('trial_days', v_days, 'trial_plan', v_trial, 'source', v_source));
  return public.gm_store_json(v_store.id);
end;
$function$;

-- ───────────────────────────── Aides communes ─────────────────────────────
-- Texte d'une ligne : espaces regroupés, coupé à p_max (comme text() de gm-sugu).
create or replace function public.sugu__txt(p text, p_max int)
 returns text language sql immutable set search_path to ''
as $$ select left(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')), p_max) $$;

-- Texte long : retours à la ligne gardés (comme longText() de gm-sugu).
create or replace function public.sugu__longtxt(p text, p_max int)
 returns text language sql immutable set search_path to ''
as $$ select left(regexp_replace(replace(coalesce(p, ''), E'\r\n', E'\n'), '^\s+|\s+$', '', 'g'), p_max) $$;

-- Quantité affichée : vide → null, sinon un nombre positif ou nul.
create or replace function public.sugu__qty(p text)
 returns numeric language sql immutable set search_path to ''
as $$ select case when btrim(coalesce(p, '')) ~ '^-?\d{1,15}(\.\d{1,12})?$' then greatest(0, btrim(p)::numeric) end $$;

-- Adresse de la boutique sur Sugu Eden, comme slugOf() de gm-sugu : « Épicerie Awa », GM-000123 → epicerie-awa-123.
create or replace function public.sugu__slug(p_name text, p_code text)
 returns text language sql immutable set search_path to ''
as $$
  select coalesce(nullif(regexp_replace(left(btrim(regexp_replace(
           lower(regexp_replace(normalize(coalesce(p_name, ''), NFD), '[̀-ͯ]', '', 'g')),
           '[^a-z0-9]+', '-', 'g'), '-'), 40), '-+$', ''), ''), 'boutique')
      || '-' || coalesce(nullif(regexp_replace(regexp_replace(lower(coalesce(p_code, '')), '[^a-z0-9]', '', 'g'), '^gm0*', ''), ''), '0')
$$;

-- Boutique modifiable depuis l'app : connectée, propriétaire, active, aucun appareil GestiMarket relié
-- (ordinateur, tablette ou téléphone). Sinon une erreur claire.
create or replace function public.sugu__app_store(p_store uuid)
 returns public.gm_stores language plpgsql stable security definer set search_path to ''
as $$
declare v public.gm_stores;
begin
  if auth.uid() is null then
    raise exception 'Connectez-vous à votre compte boutique.';
  end if;
  select * into v from public.gm_stores s where s.id = p_store and s.owner_id = auth.uid();
  if not found then
    raise exception 'Boutique introuvable.';
  end if;
  if v.status <> 'active' then
    raise exception 'Cette boutique est suspendue : contactez Eden Dev.';
  end if;
  if exists (select 1 from public.gm_store_pcs pc where pc.store_id = p_store) then
    raise exception 'Cette boutique est gérée par le logiciel GestiMarket : modifiez sa vitrine et ses produits sur l''appareil relié.';
  end if;
  return v;
end $$;

-- Fichier déposé par l'app : bucket « sugu », a/<store_id>/<nom>, et présent dans le stockage.
create or replace function public.sugu__app_path_ok(p_store uuid, p_path text)
 returns boolean language plpgsql stable security definer set search_path to ''
as $$
begin
  if p_path is null or p_path !~ ('^a/' || p_store::text || '/[A-Za-z0-9._-]{1,120}$') or p_path ~ '\.\.' then
    return false;
  end if;
  return exists (select 1 from storage.objects o where o.bucket_id = 'sugu' and o.name = p_path);
end $$;

-- Politique d'ajout du stockage : a/<store_id>/<nom> seulement, pour la propriétaire, sans appareil relié.
create or replace function public.sugu__app_upload_ok(p_name text)
 returns boolean language plpgsql stable security definer set search_path to ''
as $$
declare v_store uuid;
begin
  if auth.uid() is null or p_name is null or p_name ~ '\.\.'
     or p_name !~ '^a/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9._-]{1,120}$' then
    return false;
  end if;
  v_store := split_part(p_name, '/', 2)::uuid;
  return exists (select 1 from public.gm_stores s where s.id = v_store and s.owner_id = auth.uid() and s.status = 'active')
     and not exists (select 1 from public.gm_store_pcs pc where pc.store_id = v_store);
end $$;

-- ───────────────────────────── File des fichiers à effacer ─────────────────────────────
create table if not exists public.gm_storage_trash (
  bucket    text not null,
  path      text not null,
  queued_at timestamptz not null default now(),
  primary key (bucket, path)
);
alter table public.gm_storage_trash enable row level security;
revoke all on public.gm_storage_trash from anon, authenticated;

create or replace function public.sugu__trash(p_paths text[])
 returns void language sql security definer set search_path to ''
as $$
  insert into public.gm_storage_trash (bucket, path)
  select distinct 'sugu', x from unnest(p_paths) x where coalesce(x, '') <> ''
  on conflict do nothing
$$;

-- Le fichier sert-il encore (logo d'une vitrine, photo d'un produit) ? photo_path est toujours la 1re de photos.
create index if not exists sugu_shops_logo_idx on public.sugu_shops (logo_path) where logo_path is not null;
create or replace function public.sugu__path_used(p_path text)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (select 1 from public.sugu_shops s where s.logo_path = p_path)
      or exists (select 1 from public.sugu_products p where p.photos @> jsonb_build_array(jsonb_build_object('path', p_path)))
$$;

-- Fichiers à effacer maintenant (pour gm-sugu « purge ») : la file, sans les fichiers qui servent de nouveau, et les
-- dépôts abandonnés de l'app (a/…, déposés il y a plus de 24 heures et moins de 7 jours, jamais utilisés).
create or replace function public.gm_storage_trash_claim(p_limit int default 100)
 returns jsonb language plpgsql security definer set search_path to ''
as $$
declare v_paths text[];
begin
  delete from public.gm_storage_trash t
  where t.bucket <> 'sugu' or t.path !~ '^(a|s|p)/' or t.path ~ '\.\.' or public.sugu__path_used(t.path);
  select array_agg(x.path) into v_paths from (
    (select t.path from public.gm_storage_trash t where t.bucket = 'sugu' order by t.queued_at)
    union
    (select o.name from storage.objects o
     where o.bucket_id = 'sugu' and o.name like 'a/%'
       and o.created_at < now() - interval '24 hours' and o.created_at > now() - interval '7 days'
       and not public.sugu__path_used(o.name))
    limit greatest(1, least(coalesce(p_limit, 100), 500))
  ) x;
  return to_jsonb(coalesce(v_paths, '{}'::text[]));
end $$;

create or replace function public.gm_storage_trash_done(p_paths text[])
 returns integer language sql security definer set search_path to ''
as $$
  with d as (delete from public.gm_storage_trash where bucket = 'sugu' and path = any(p_paths) returning 1)
  select count(*)::int from d
$$;

-- Réveil de gm-sugu « purge » seulement s'il y a quelque chose à effacer (tâche pg_cron toutes les 10 minutes).
create or replace function public.gm_storage_purge_ping()
 returns void language plpgsql security definer set search_path to ''
as $$
begin
  if exists (select 1 from public.gm_storage_trash)
     or exists (select 1 from storage.objects o
                where o.bucket_id = 'sugu' and o.name like 'a/%'
                  and o.created_at < now() - interval '24 hours' and o.created_at > now() - interval '7 days'
                  and not public.sugu__path_used(o.name)) then
    perform net.http_post(
      url := 'https://wpuchfnyuyujdflbmqpn.supabase.co/functions/v1/gm-sugu',
      body := jsonb_build_object('action', 'purge'),
      headers := jsonb_build_object('Content-Type', 'application/json'),
      timeout_milliseconds := 30000);
  end if;
exception when others then
  null;
end $$;

-- ───────────────────────────── B. Vitrine des boutiques de l'app ─────────────────────────────
alter table public.sugu_shops add column if not exists source text not null default 'pc';
do $$ begin
  alter table public.sugu_shops add constraint sugu_shops_source_check check (source in ('pc', 'app'));
exception when duplicate_object then null; end $$;

-- p : { description, whatsapp, phone, logo_path } ; logo_path absent = logo gardé, null ou "" = pas de logo.
-- Nom, pays, ville, adresse et type viennent de gm_stores. Visible sans date de fin.
create or replace function public.sugu_shop_publish_app(p_store uuid, p jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $$
declare
  v_store  public.gm_stores := public.sugu__app_store(p_store);
  v_before public.sugu_shops;
  v_row    public.sugu_shops;
  v_logo   text;
begin
  p := coalesce(p, '{}'::jsonb);
  select * into v_before from public.sugu_shops where store_id = p_store;
  if p ? 'logo_path' then
    v_logo := nullif(btrim(coalesce(p ->> 'logo_path', '')), '');
    if v_logo is not null and v_logo is distinct from v_before.logo_path and not public.sugu__app_path_ok(p_store, v_logo) then
      raise exception 'Logo introuvable : déposez-le d''abord dans le dossier de la boutique (a/%/…).', p_store;
    end if;
  else
    v_logo := v_before.logo_path;
  end if;

  insert into public.sugu_shops as s (store_id, slug, name, country, city, address, whatsapp, phone, description,
                                      shop_type, logo_path, currency, decimals, active, visible_until, source, updated_at)
  values (p_store, coalesce(v_before.slug, public.sugu__slug(v_store.name, v_store.code)),
          public.sugu__txt(v_store.name, 120), v_store.country, public.sugu__txt(v_store.city, 80),
          public.sugu__txt(v_store.address, 200),
          regexp_replace(public.sugu__txt(p ->> 'whatsapp', 20), '[^0-9+]', '', 'g'),
          public.sugu__txt(coalesce(nullif(p ->> 'phone', ''), v_store.phone), 40),
          public.sugu__longtxt(p ->> 'description', 600),
          public.sugu__txt(v_store.shop_type, 40), v_logo,
          coalesce((select c.currency from public.gm_countries c where c.code = v_store.country), 'XOF'), 0,
          true, 'infinity', 'app', now())
  on conflict (store_id) do update set
    name = excluded.name, country = excluded.country, city = excluded.city, address = excluded.address,
    whatsapp = excluded.whatsapp, phone = excluded.phone, description = excluded.description,
    shop_type = excluded.shop_type, logo_path = excluded.logo_path, currency = excluded.currency,
    decimals = excluded.decimals, active = true, visible_until = 'infinity', source = 'app', updated_at = now()
  returning * into v_row;

  if v_before.logo_path is not null and v_before.logo_path is distinct from v_row.logo_path then
    perform public.sugu__trash(array[v_before.logo_path]);
  end if;
  return jsonb_build_object(
    'store_id', v_row.store_id, 'slug', v_row.slug, 'name', v_row.name, 'country', v_row.country, 'city', v_row.city,
    'address', v_row.address, 'description', v_row.description, 'whatsapp', v_row.whatsapp, 'phone', v_row.phone,
    'logo_path', v_row.logo_path, 'currency', v_row.currency, 'decimals', v_row.decimals,
    'source', v_row.source, 'visible', true, 'products', v_row.products);
end $$;

-- Un appareil GestiMarket est relié à la boutique : la vitrine de l'app est cachée jusqu'à sa première publication.
create or replace function public.sugu__hide_app_shop()
 returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  update public.sugu_shops set visible_until = least(visible_until, now()), updated_at = now()
  where store_id = new.store_id and source = 'app';
  return null;
end $$;
drop trigger if exists sugu_hide_app_shop on public.gm_store_pcs;
create trigger sugu_hide_app_shop after insert or update of store_id on public.gm_store_pcs
  for each row execute function public.sugu__hide_app_shop();

-- ───────────────────────────── C. Produits ─────────────────────────────
alter table public.sugu_products alter column local_id drop not null;
alter table public.sugu_products add column if not exists source text not null default 'pc';
alter table public.sugu_products add column if not exists compare_at_price bigint;
alter table public.sugu_products add column if not exists promo_ends_at timestamptz;
alter table public.sugu_products add column if not exists sku text not null default '';
alter table public.sugu_products add column if not exists details jsonb not null default '[]'::jsonb;
do $$ begin
  alter table public.sugu_products add constraint sugu_products_source_check check (source in ('pc', 'app'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.sugu_products add constraint sugu_products_compare_check check (compare_at_price is null or compare_at_price > price);
exception when duplicate_object then null; end $$;
create index if not exists sugu_products_photos_idx on public.sugu_products using gin (photos jsonb_path_ops);
create index if not exists sugu_products_promo_idx on public.sugu_products (store_id) where compare_at_price is not null;

-- Validation commune d'un produit (app : p_source 'app' ; appareil GestiMarket via gm-sugu : 'pc').
-- Mêmes champs et limites que gm-sugu : nom 160, description 1 500, 8 photos [{key, path}], 120 couleurs/tailles,
-- 3 vidéos (YouTube, TikTok, Facebook, Instagram), code du classement sugu_taxonomy, condition, public.
create or replace function public.sugu__product_row(p_store uuid, p jsonb, p_source text)
 returns public.sugu_products language plpgsql stable security definer set search_path to ''
as $$
declare
  r          public.sugu_products;
  v          text;
  e          jsonb;
  v_key      text;
  v_path     text;
  v_host     text;
  v_color    text;
  v_size     text;
  v_keys     text[] := '{}';
  v_gallery  jsonb := '[]';
  v_variants jsonb := '[]';
  v_videos   jsonb := '[]';
  v_details  jsonb := '[]';
  v_app      boolean := p_source = 'app';
begin
  if p_source is null or p_source not in ('pc', 'app') then
    raise exception 'Source inconnue.';
  end if;
  p := coalesce(p, '{}'::jsonb);
  if jsonb_typeof(p) <> 'object' then
    raise exception 'Produit invalide.';
  end if;
  r.store_id := p_store;
  r.source := p_source;
  r.name := public.sugu__txt(p ->> 'name', 160);
  v := btrim(coalesce(p ->> 'price', ''));
  if v_app then
    if r.name = '' then raise exception 'Donnez un nom au produit.'; end if;
    if v !~ '^\d{1,15}(\.0+)?$' then raise exception 'Prix invalide : un nombre entier, sans virgule.'; end if;
  else
    if coalesce(p ->> 'local_id', '') !~ '^-?\d{1,15}$' or r.name = '' or v !~ '^\d{1,15}(\.0+)?$' then
      raise exception 'Produit invalide : %.', coalesce(nullif(r.name, ''), p ->> 'local_id', '?');
    end if;
    r.local_id := (p ->> 'local_id')::bigint;
  end if;
  r.price := v::numeric::bigint;
  r.description := public.sugu__longtxt(p ->> 'description', 1500);
  r.category := public.sugu__txt(p ->> 'category', 120);
  r.brand := public.sugu__txt(p ->> 'brand', 80);
  r.unit := public.sugu__txt(p ->> 'unit', 20);
  r.keywords := public.sugu__txt(p ->> 'keywords', 200);
  r.in_stock := coalesce(p -> 'in_stock' <> 'false'::jsonb, true);
  r.stock_shown := public.sugu__qty(p ->> 'stock');
  v := public.sugu__txt(p ->> 'code', 200);
  r.code := (select t.code from public.sugu_taxonomy t where t.code = v);
  v := public.sugu__txt(p ->> 'condition', 20);
  r.condition := case when v in ('new', 'used', 'refurbished') then v else 'new' end;
  v := public.sugu__txt(p ->> 'audience', 20);
  r.audience := case when v in ('women', 'men', 'unisex', 'kids') then v end;

  -- Photos, dans l'ordre (la première est la principale).
  if jsonb_typeof(p -> 'photos') = 'array' then
    for e in select x from jsonb_array_elements(p -> 'photos') x loop
      exit when jsonb_array_length(v_gallery) >= 8;
      v_key := public.sugu__txt(e ->> 'key', 40);
      v_path := btrim(coalesce(e ->> 'path', ''));
      -- Clé vide : seulement l'ancienne photo unique d'un appareil (GestiMarket 0.30).
      continue when (v_key = '' and (v_app or jsonb_array_length(v_gallery) > 0)) or (v_key <> '' and v_key = any (v_keys));
      if v_app then
        -- Photo déposée par l'app, ou déjà sur un produit de la boutique (produit publié avant par un appareil).
        if not (public.sugu__app_path_ok(p_store, v_path)
                or exists (select 1 from public.sugu_products x
                           where x.store_id = p_store and x.photos @> jsonb_build_array(jsonb_build_object('path', v_path)))) then
          raise exception 'Photo introuvable : déposez-la d''abord dans le dossier de la boutique (a/%/…).', p_store;
        end if;
      elsif v_path ~ '\.\.' or v_path !~ ('^(p/[^/]+|a/' || p_store::text || ')/[^/]+$') then
        raise exception 'Photo invalide : %.', v_path;
      end if;
      v_keys := v_keys || v_key;
      v_gallery := v_gallery || jsonb_build_array(jsonb_build_object('key', v_key, 'path', v_path));
    end loop;
  end if;
  r.photos := v_gallery;
  r.photo_path := v_gallery -> 0 ->> 'path';
  r.photo_key := coalesce(v_gallery -> 0 ->> 'key', '');

  -- Couleurs et tailles : codes de couleur, tailles courtes, prix entiers ; la photo (clé) devient son chemin.
  if jsonb_typeof(p -> 'variants') = 'array' then
    for e in select t.x from jsonb_array_elements(p -> 'variants') with ordinality t(x, i) where t.i <= 120 loop
      v_color := lower(public.sugu__txt(e ->> 'color', 30));
      v_size := public.sugu__txt(e ->> 'size', 40);
      continue when v_color <> '' and v_color !~ '^[a-z][a-z-]{1,29}$';
      continue when v_color = '' and v_size = '';
      v := btrim(coalesce(e ->> 'price', ''));
      v_key := public.sugu__txt(e ->> 'photo', 40);
      v_variants := v_variants || jsonb_build_array(jsonb_build_object(
        'color', nullif(v_color, ''), 'size', nullif(v_size, ''),
        'price', case when v ~ '^\d{1,15}(\.0+)?$' and v::numeric > 0 then v::numeric::bigint end,
        'in_stock', coalesce(e -> 'in_stock' <> 'false'::jsonb, true),
        'stock', public.sugu__qty(e ->> 'stock'),
        'photo', (select g ->> 'path' from jsonb_array_elements(v_gallery) g where g ->> 'key' = v_key limit 1)));
    end loop;
  end if;
  r.variants := v_variants;
  v := public.sugu__txt(p ->> 'axis', 20);
  r.axis := case when jsonb_array_length(v_variants) > 0 and v in ('size', 'shoe', 'age', 'storage', 'volume', 'model') then v end;

  -- Vidéos : liens https de YouTube, TikTok, Facebook ou Instagram, 3 au plus.
  if jsonb_typeof(p -> 'videos') = 'array' then
    for e in select x from jsonb_array_elements(p -> 'videos') x loop
      exit when jsonb_array_length(v_videos) >= 3;
      v := btrim(coalesce(e #>> '{}', ''));
      continue when v = '' or length(v) > 300 or v ~ '[\s"<>]';
      v_host := lower(substring(v from '^[Hh][Tt][Tt][Pp][Ss]://([^/?#:@]+)(?:[:/?#]|$)'));
      continue when v_host is null;
      continue when not exists (select 1 from unnest(array['youtube.com', 'youtu.be', 'tiktok.com', 'facebook.com', 'fb.watch', 'instagram.com']) h
                                where v_host = h or v_host like '%.' || h);
      continue when v_videos @> jsonb_build_array(v);
      v_videos := v_videos || jsonb_build_array(v);
    end loop;
  end if;
  r.videos := v_videos;

  -- Prix barré (plus grand que le prix) et fin de la promotion.
  v := btrim(coalesce(p ->> 'compare_at_price', ''));
  if v <> '' then
    if v ~ '^\d{1,15}(\.0+)?$' and v::numeric > r.price then
      r.compare_at_price := v::numeric::bigint;
    elsif v_app then
      raise exception 'Le prix barré doit être un nombre entier plus grand que le prix de vente.';
    end if;
  end if;
  v := nullif(btrim(coalesce(p ->> 'promo_ends_at', '')), '');
  if v is not null and r.compare_at_price is not null then
    begin
      r.promo_ends_at := v::timestamptz;
    exception when others then
      if v_app then raise exception 'Date de fin de promotion invalide.'; end if;
    end;
  end if;

  r.sku := public.sugu__txt(p ->> 'sku', 40);
  if jsonb_typeof(p -> 'details') = 'array' then
    for e in select x from jsonb_array_elements(p -> 'details') x loop
      exit when jsonb_array_length(v_details) >= 10;
      v_key := public.sugu__txt(e ->> 'label', 40);
      v := public.sugu__txt(e ->> 'value', 200);
      continue when v_key = '' or v = '';
      v_details := v_details || jsonb_build_array(jsonb_build_object('label', v_key, 'value', v));
    end loop;
  end if;
  r.details := v_details;
  return r;
end $$;

-- Appareil GestiMarket (gm-sugu, service role) : produits validés puis remplacés par (store_id, local_id).
create or replace function public.sugu__products_put_pc(p_store uuid, p_items jsonb)
 returns integer language plpgsql security definer set search_path to ''
as $$
declare
  e jsonb;
  r public.sugu_products;
  n int := 0;
begin
  for e in select x from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) x loop
    r := public.sugu__product_row(p_store, e, 'pc');
    insert into public.sugu_products as t (store_id, local_id, name, description, category, brand, unit, price, in_stock,
      stock_shown, photo_path, photo_key, photos, code, condition, audience, keywords, variants, axis, videos,
      compare_at_price, promo_ends_at, sku, details, source)
    values (r.store_id, r.local_id, r.name, r.description, r.category, r.brand, r.unit, r.price, r.in_stock,
      r.stock_shown, r.photo_path, r.photo_key, r.photos, r.code, r.condition, r.audience, r.keywords, r.variants, r.axis,
      r.videos, r.compare_at_price, r.promo_ends_at, r.sku, r.details, 'pc')
    on conflict (store_id, local_id) do update set
      name = excluded.name, description = excluded.description, category = excluded.category, brand = excluded.brand,
      unit = excluded.unit, price = excluded.price, in_stock = excluded.in_stock, stock_shown = excluded.stock_shown,
      photo_path = excluded.photo_path, photo_key = excluded.photo_key, photos = excluded.photos, code = excluded.code,
      condition = excluded.condition, audience = excluded.audience, keywords = excluded.keywords,
      variants = excluded.variants, axis = excluded.axis, videos = excluded.videos,
      compare_at_price = excluded.compare_at_price, promo_ends_at = excluded.promo_ends_at, sku = excluded.sku,
      details = excluded.details, source = 'pc';
    n := n + 1;
  end loop;
  return n;
end $$;

-- Première publication d'un appareil sur une vitrine de l'app : les produits créés dans l'app (sans local_id ; leurs
-- favoris et rayons suivent par ON DELETE CASCADE) sont effacés et leurs photos partent dans la file. Les produits
-- venus d'un appareil plus tôt et retouchés dans l'app restent : l'appareil les remplace quand il les renvoie.
-- Le logo reste jusqu'à ce que l'appareil envoie le sien.
create or replace function public.sugu__takeover_pc(p_store uuid)
 returns integer language plpgsql security definer set search_path to ''
as $$
declare n int;
begin
  perform public.sugu__trash(array(
    select e ->> 'path' from public.sugu_products p, jsonb_array_elements(p.photos) e
    where p.store_id = p_store and p.local_id is null));
  with d as (delete from public.sugu_products where store_id = p_store and local_id is null returning 1)
  select count(*) into n from d;
  update public.sugu_products set source = 'pc' where store_id = p_store and source = 'app';
  update public.sugu_shops set source = 'pc',
         products = (select count(*) from public.sugu_products where store_id = p_store), updated_at = now()
  where store_id = p_store;
  return n;
end $$;

-- p : mêmes champs que l'appareil (name, price, description, category, brand, unit, in_stock, stock, code,
-- condition, audience, keywords, photos [{key, path}], axis, variants, videos) + compare_at_price, promo_ends_at,
-- sku, details. p_id vide = nouveau produit. Renvoie le format sugu_product_json, avec les champs à modifier.
create or replace function public.sugu_product_save_app(p_store uuid, p jsonb, p_id uuid default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $$
declare
  v_store public.gm_stores := public.sugu__app_store(p_store);
  v_shop  public.sugu_shops;
  r       public.sugu_products;
  v_old   public.sugu_products;
  v_out   public.sugu_products;
begin
  select * into v_shop from public.sugu_shops where store_id = p_store;
  if not found then
    raise exception 'Publiez d''abord la vitrine de la boutique.';
  end if;
  r := public.sugu__product_row(p_store, p, 'app');
  if p_id is null then
    if (select count(*) from public.sugu_products where store_id = p_store) >= 5000 then
      raise exception '5 000 produits au plus sur Sugu Eden.';
    end if;
    insert into public.sugu_products (store_id, local_id, name, description, category, brand, unit, price, in_stock,
      stock_shown, photo_path, photo_key, photos, code, condition, audience, keywords, variants, axis, videos,
      compare_at_price, promo_ends_at, sku, details, source)
    values (p_store, null, r.name, r.description, r.category, r.brand, r.unit, r.price, r.in_stock,
      r.stock_shown, r.photo_path, r.photo_key, r.photos, r.code, r.condition, r.audience, r.keywords, r.variants, r.axis,
      r.videos, r.compare_at_price, r.promo_ends_at, r.sku, r.details, 'app')
    returning * into v_out;
  else
    select * into v_old from public.sugu_products where id = p_id and store_id = p_store for update;
    if not found then
      raise exception 'Produit introuvable.';
    end if;
    update public.sugu_products set
      name = r.name, description = r.description, category = r.category, brand = r.brand, unit = r.unit,
      price = r.price, in_stock = r.in_stock, stock_shown = r.stock_shown, photo_path = r.photo_path,
      photo_key = r.photo_key, photos = r.photos, code = r.code, condition = r.condition, audience = r.audience,
      keywords = r.keywords, variants = r.variants, axis = r.axis, videos = r.videos,
      compare_at_price = r.compare_at_price, promo_ends_at = r.promo_ends_at, sku = r.sku, details = r.details,
      source = 'app'
    where id = p_id
    returning * into v_out;
    -- Anciennes photos : effacées plus tard si plus rien ne s'en sert (gm_storage_trash_claim le vérifie).
    perform public.sugu__trash(array(select e ->> 'path' from jsonb_array_elements(v_old.photos) e) || v_old.photo_path);
  end if;
  update public.sugu_shops set products = (select count(*) from public.sugu_products where store_id = p_store),
                               updated_at = now()
  where store_id = p_store
  returning * into v_shop;
  return public.sugu_product_json(v_out, v_shop) || jsonb_build_object(
    'description', v_out.description, 'keywords', v_out.keywords, 'axis', v_out.axis, 'variants', v_out.variants,
    'videos', v_out.videos, 'details', v_out.details, 'gallery', v_out.photos, 'source', v_out.source);
end $$;

create or replace function public.sugu_product_delete_app(p_id uuid)
 returns boolean language plpgsql security definer set search_path to ''
as $$
declare v_old public.sugu_products;
begin
  if auth.uid() is null then
    raise exception 'Connectez-vous à votre compte boutique.';
  end if;
  select * into v_old from public.sugu_products where id = p_id;
  if not found then
    return false;
  end if;
  perform public.sugu__app_store(v_old.store_id);
  delete from public.sugu_products where id = p_id;
  perform public.sugu__trash(array(select e ->> 'path' from jsonb_array_elements(v_old.photos) e) || v_old.photo_path);
  update public.sugu_shops set products = (select count(*) from public.sugu_products where store_id = v_old.store_id),
                               updated_at = now()
  where store_id = v_old.store_id;
  return true;
end $$;

-- Lecture : prix barré, fin de promotion, remise en % (si la promotion est en cours) et référence.
create or replace function public.sugu_product_json(p sugu_products, s sugu_shops)
 returns jsonb
 language sql
 stable
 set search_path to 'public'
as $function$
  select jsonb_build_object(
    'id', p.id, 'name', p.name, 'price', p.price, 'unit', p.unit, 'brand', p.brand, 'category', p.category,
    'code', p.code, 'condition', p.condition, 'audience', p.audience,
    'in_stock', p.in_stock, 'stock', p.stock_shown, 'photo', p.photo_path,
    'photos', coalesce((select jsonb_agg(e ->> 'path') from jsonb_array_elements(p.photos) e where e ->> 'path' is not null), '[]'::jsonb),
    'colors', coalesce((select jsonb_agg(distinct v ->> 'color') from jsonb_array_elements(p.variants) v where v ->> 'color' is not null), '[]'::jsonb),
    'variants_count', jsonb_array_length(p.variants),
    'currency', s.currency, 'decimals', s.decimals,
    'shop', jsonb_build_object('slug', s.slug, 'name', s.name, 'city', s.city, 'country', s.country),
    'compare_at_price', p.compare_at_price, 'promo_ends_at', p.promo_ends_at, 'sku', p.sku,
    'promo', coalesce(p.compare_at_price > p.price and (p.promo_ends_at is null or p.promo_ends_at > now()), false),
    'discount_percent', case when p.compare_at_price > p.price and (p.promo_ends_at is null or p.promo_ends_at > now())
                             then round(100.0 * (p.compare_at_price - p.price) / p.compare_at_price)::int end
  )
$function$;

create or replace function public.sugu_product(p_id uuid)
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select jsonb_build_object(
    'found', true,
    'product', public.sugu_product_json(p, s)
               || jsonb_build_object('description', p.description, 'axis', p.axis, 'variants', p.variants, 'videos', p.videos,
                                     'details', p.details),
    'shop', jsonb_build_object('slug', s.slug, 'name', s.name, 'city', s.city, 'country', s.country, 'address', s.address,
                               'whatsapp', s.whatsapp, 'phone', s.phone, 'logo', s.logo_path),
    'more', coalesce((select jsonb_agg(public.sugu_product_json(o, s))
                      from (select * from public.sugu_products o
                            where o.store_id = p.store_id and o.id <> p.id
                            order by o.in_stock desc, o.updated_at desc limit 8) o), '[]'::jsonb)
  )
  from public.sugu_products p join public.sugu_shops s on s.store_id = p.store_id
  where p.id = p_id and s.active and s.visible_until > now()
  union all
  select jsonb_build_object('found', false)
  where not exists (select 1 from public.sugu_products p join public.sugu_shops s on s.store_id = p.store_id
                    where p.id = p_id and s.active and s.visible_until > now())
$function$;

-- La référence (sku) compte aussi dans la recherche.
create or replace function public.sugu_products_search()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
declare
  v_path text := '';
begin
  if new.code is not null then
    select string_agg(t.name || ' ' || t.synonyms, ' ') into v_path
    from public.sugu_taxonomy t
    where new.code = t.code or new.code like t.code || '/%';
  end if;
  new.search_text := public.sugu_norm(concat_ws(' ', new.name, new.brand, new.category, new.description, new.keywords, new.sku, v_path));
  new.updated_at := now();
  return new;
end;
$function$;

-- Recherche : nouveau filtre « Promos » (p_promo, en dernier ; les appels par noms d'arguments ne changent pas).
drop function if exists public.sugu_search(text, text, text, text, text, integer, integer, text, text, text);
create function public.sugu_search(p_q text default null, p_country text default null, p_city text default null,
  p_category text default null, p_shop text default null, p_limit integer default 24, p_offset integer default 0,
  p_code text default null, p_audience text default null, p_color text default null, p_promo boolean default false)
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with matching as (
    select p, s
    from public.sugu_products p
    join public.sugu_shops s on s.store_id = p.store_id
    where s.active and s.visible_until > now()
      and (coalesce(p_q, '') = '' or p.search_text like '%' || public.sugu_norm(trim(p_q)) || '%')
      and (coalesce(p_country, '') = '' or s.country = upper(p_country))
      and (coalesce(p_city, '') = '' or public.sugu_norm(s.city) = public.sugu_norm(p_city))
      and (coalesce(p_category, '') = '' or public.sugu_norm(p.category) = public.sugu_norm(p_category))
      and (coalesce(p_shop, '') = '' or s.slug = lower(p_shop))
      and (coalesce(p_code, '') = '' or p.code = p_code or p.code like p_code || '/%')
      and (coalesce(p_audience, '') = '' or p.audience = p_audience or p.audience = 'unisex')
      and (not coalesce(p_promo, false)
           or (p.compare_at_price > p.price and (p.promo_ends_at is null or p.promo_ends_at > now())))
  ), found as (
    select * from matching m
    where coalesce(p_color, '') = '' or (m.p).variants @> jsonb_build_array(jsonb_build_object('color', p_color))
  )
  select jsonb_build_object(
    'total', (select count(*) from found),
    'colors', coalesce((select jsonb_agg(c.color order by c.n desc)
                        from (select v ->> 'color' color, count(distinct (m.p).id) n
                              from matching m, jsonb_array_elements((m.p).variants) v
                              where v ->> 'color' is not null group by 1) c), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(public.sugu_product_json(f.p, f.s) order by (f.p).in_stock desc, (f.p).updated_at desc)
      from (select * from found order by (p).in_stock desc, (p).updated_at desc
            limit least(greatest(coalesce(p_limit, 24), 1), 60) offset greatest(coalesce(p_offset, 0), 0)) f
    ), '[]'::jsonb)
  )
$function$;

-- ───────────────────────────── Stockage : ajout par l'app dans a/<store_id>/ ─────────────────────────────
drop policy if exists sugu_app_insert on storage.objects;
create policy sugu_app_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'sugu' and public.sugu__app_upload_ok(name));

-- ───────────────────────────── Droits ─────────────────────────────
revoke all on function public.sugu__txt(text, int), public.sugu__longtxt(text, int), public.sugu__qty(text),
  public.sugu__slug(text, text), public.sugu__app_store(uuid), public.sugu__app_path_ok(uuid, text),
  public.sugu__app_upload_ok(text), public.sugu__trash(text[]), public.sugu__path_used(text),
  public.gm_storage_trash_claim(int), public.gm_storage_trash_done(text[]), public.gm_storage_purge_ping(),
  public.sugu_shop_publish_app(uuid, jsonb), public.sugu__hide_app_shop(), public.sugu__product_row(uuid, jsonb, text),
  public.sugu__products_put_pc(uuid, jsonb), public.sugu__takeover_pc(uuid),
  public.sugu_product_save_app(uuid, jsonb, uuid), public.sugu_product_delete_app(uuid),
  public.sugu_search(text, text, text, text, text, integer, integer, text, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.sugu__txt(text, int), public.sugu__longtxt(text, int), public.sugu__qty(text),
  public.sugu__slug(text, text), public.sugu__app_store(uuid), public.sugu__app_path_ok(uuid, text),
  public.sugu__app_upload_ok(text), public.sugu__trash(text[]), public.sugu__path_used(text),
  public.gm_storage_trash_claim(int), public.gm_storage_trash_done(text[]), public.gm_storage_purge_ping(),
  public.sugu_shop_publish_app(uuid, jsonb), public.sugu__product_row(uuid, jsonb, text),
  public.sugu__products_put_pc(uuid, jsonb), public.sugu__takeover_pc(uuid),
  public.sugu_product_save_app(uuid, jsonb, uuid), public.sugu_product_delete_app(uuid),
  public.sugu_search(text, text, text, text, text, integer, integer, text, text, text, boolean)
  to service_role;
-- L'app (session de la propriétaire) : vitrine, produits, et la vérification de la politique d'ajout du stockage.
grant execute on function public.sugu_shop_publish_app(uuid, jsonb), public.sugu_product_save_app(uuid, jsonb, uuid),
  public.sugu_product_delete_app(uuid), public.sugu__app_upload_ok(text) to authenticated;
-- La recherche reste publique.
grant execute on function public.sugu_search(text, text, text, text, text, integer, integer, text, text, text, boolean)
  to anon, authenticated;

-- ───────────────────────────── Tâche : vider la file toutes les 10 minutes ─────────────────────────────
select cron.unschedule(jobid) from cron.job where jobname = 'gm-storage-purge';
select cron.schedule('gm-storage-purge', '*/10 * * * *', 'select public.gm_storage_purge_ping()');

-- ───────────────────────────── Ajout du 10 décembre 2026 (migration gm_store_json_id) ─────────────────────────────
-- Identifiant de la boutique dans la réponse (gm_register_store, gm_my_stores, gm_update_store, gm_register_pc),
-- pour l'app Sugu Eden (sugu_shop_publish_app). Appels réservés à la propriétaire connectée.
create or replace function public.gm_store_json(p_store_id uuid)
 returns jsonb
 language sql
 stable
 set search_path to 'public'
as $function$
  select jsonb_build_object(
    'id', s.id,
    'code', s.code, 'name', s.name, 'owner_name', s.owner_name, 'email', s.email, 'phone', s.phone,
    'country', s.country, 'city', s.city, 'address', s.address, 'shop_type', s.shop_type, 'status', s.status,
    'currency', (select c.currency from public.gm_countries c where c.code = s.country),
    'plan', cur.plan_code, 'plan_label', p.label, 'ends_at', cur.ends_at, 'trial', cur.source = 'trial',
    'pcs', (select count(*) from public.gm_store_pcs pc where pc.store_id = s.id)
  )
  from public.gm_stores s
  left join lateral (
    select * from public.gm_subscriptions x
    where x.store_id = s.id and x.status = 'active' and x.starts_at <= now() and x.ends_at > now()
    order by x.starts_at desc limit 1
  ) cur on true
  left join public.gm_plans p on p.code = cur.plan_code
  where s.id = p_store_id
$function$;
