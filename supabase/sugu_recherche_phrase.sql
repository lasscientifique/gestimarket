-- Sugu Eden : sugu_search pour la recherche « par phrase » (demande de la session Sugu Eden, qui construit
-- sugu_search_parse et sugu_search_phrase par-dessus). Migration sugu_search_phrase_filtres, appliquée le 11 décembre
-- 2026 avec l'accord de l'utilisateur. Changements, tous compatibles avec les appels actuels :
-- 1. p_q en plusieurs mots : le texte normalisé est coupé sur les espaces et la ponctuation ; chaque mot de 2 caractères
--    ou plus doit se trouver dans search_text (ET). Pluriel simple : s ou x final retiré d'un mot de plus de 3 lettres
--    (« robes » cherche « robe »). Sans aucun mot de 2 caractères, l'ancienne recherche du texte entier.
--    « robe rouge » trouve donc « Robe longue rouge ». % et _ sont de la ponctuation : ils coupent les mots au lieu
--    d'être des jokers (sauf texte sans aucun mot, cherché tel quel comme avant).
--    Testée le 11 décembre 2026 sur une copie temporaire avec 4 produits d'essai (annulée) : mots d'un seul tenant
--    identiques à l'ancienne version ; « robe rouge », « rouge robe longue », « robe   rouge ! » → Robe longue rouge ;
--    « robes » → les 2 robes ; prix, état, 3 tris, page (offset) et couleurs limitées au budget vérifiés.
-- 2. Nouveaux paramètres en fin de signature : p_price_min, p_price_max (sur price), p_sort (null ou 'recent' : ordre
--    actuel ; 'price_asc', 'price_desc' : prix puis plus récent), p_condition ('new', 'used', 'refurbished').
-- 3. colors et brands restent calculées avant les filtres de couleur et de marque ; prix et état sont des filtres de
--    base (les puces suivent le budget).
-- 4. Une seule signature ; EXECUTE pour anon, authenticated, service_role ; rien pour PUBLIC.
drop function if exists public.sugu_search(text, text, text, text, text, integer, integer, text, text, text, boolean, text);

create function public.sugu_search(p_q text default null, p_country text default null, p_city text default null,
  p_category text default null, p_shop text default null, p_limit integer default 24, p_offset integer default 0,
  p_code text default null, p_audience text default null, p_color text default null, p_promo boolean default false,
  p_brand text default null, p_price_min bigint default null, p_price_max bigint default null,
  p_sort text default null, p_condition text default null)
returns jsonb language sql stable security definer set search_path to 'public' as $function$
  with mots as (
    select array_agg(case when length(w) > 3 and right(w, 1) in ('s', 'x') then left(w, -1) else w end) m
    from regexp_split_to_table(public.sugu_norm(btrim(coalesce(p_q, ''))), '[[:space:][:punct:]]+') w
    where length(w) >= 2
  ), matching as (
    select p, s
    from public.sugu_products p
    join public.sugu_shops s on s.store_id = p.store_id
    cross join mots
    where s.active and s.visible_until > now()
      and (coalesce(btrim(p_q), '') = ''
           or (mots.m is null and p.search_text like '%' || public.sugu_norm(btrim(p_q)) || '%')
           or (mots.m is not null
               and not exists (select 1 from unnest(mots.m) w where p.search_text not like '%' || w || '%')))
      and (coalesce(p_country, '') = '' or s.country = upper(p_country))
      and (coalesce(p_city, '') = '' or public.sugu_norm(s.city) = public.sugu_norm(p_city))
      and (coalesce(p_category, '') = '' or public.sugu_norm(p.category) = public.sugu_norm(p_category))
      and (coalesce(p_shop, '') = '' or s.slug = lower(p_shop))
      and (coalesce(p_code, '') = '' or p.code = p_code or p.code like p_code || '/%')
      and (coalesce(p_audience, '') = '' or p.audience = p_audience or p.audience = 'unisex')
      and (not coalesce(p_promo, false)
           or (p.compare_at_price > p.price and (p.promo_ends_at is null or p.promo_ends_at > now())))
      and (p_price_min is null or p.price >= p_price_min)
      and (p_price_max is null or p.price <= p_price_max)
      and (coalesce(btrim(p_condition), '') = '' or p.condition = lower(btrim(p_condition)))
  ), found as (
    select * from matching m
    where (coalesce(p_color, '') = '' or (m.p).variants @> jsonb_build_array(jsonb_build_object('color', p_color)))
      and (coalesce(btrim(p_brand), '') = ''
           or public.sugu__brand_find((m.p).brand) = (select b.id from public.sugu_brands b
                                                      where b.slug = lower(btrim(p_brand)) and b.status = 'approved'))
  ), tri as (
    select f.p, f.s, row_number() over (order by
        case when lower(coalesce(p_sort, '')) = 'price_asc' then (f.p).price end asc,
        case when lower(coalesce(p_sort, '')) = 'price_desc' then (f.p).price end desc,
        case when lower(coalesce(p_sort, '')) not in ('price_asc', 'price_desc') then (f.p).in_stock end desc,
        (f.p).updated_at desc, (f.p).id) rn
    from found f
  )
  select jsonb_build_object(
    'total', (select count(*) from found),
    'colors', coalesce((select jsonb_agg(c.color order by c.n desc)
                        from (select v ->> 'color' color, count(distinct (m.p).id) n
                              from matching m, jsonb_array_elements((m.p).variants) v
                              where v ->> 'color' is not null group by 1) c), '[]'::jsonb),
    'brands', coalesce((select jsonb_agg(jsonb_build_object('slug', t.slug, 'name', t.name, 'logo_path', t.logo_path, 'products', t.n)
                                         order by t.n desc, t.name)
                        from (select b.slug, b.name, b.logo_path, x.n
                              from (select public.sugu__brand_find((m.p).brand) id, count(*) n
                                    from matching m where coalesce(btrim((m.p).brand), '') <> '' group by 1) x
                              join public.sugu_brands b on b.id = x.id and b.status = 'approved'
                              order by x.n desc, b.name
                              limit 20) t), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(public.sugu_product_json(t.p, t.s) order by t.rn)
                       from tri t
                       where t.rn > greatest(coalesce(p_offset, 0), 0)
                         and t.rn <= greatest(coalesce(p_offset, 0), 0) + least(greatest(coalesce(p_limit, 24), 1), 60)),
                      '[]'::jsonb)
  )
$function$;

revoke all on function public.sugu_search(text, text, text, text, text, integer, integer, text, text, text, boolean, text,
  bigint, bigint, text, text) from public;
grant execute on function public.sugu_search(text, text, text, text, text, integer, integer, text, text, text, boolean, text,
  bigint, bigint, text, text) to anon, authenticated, service_role;
