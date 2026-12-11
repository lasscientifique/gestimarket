-- Sugu Eden : filtre par marque et facette « brands » dans sugu_search (migration sugu_search_marque, appliquée le
-- 11 décembre 2026). Demande de la session Sugu Eden : catalogue de marques validées (public.sugu_brands, fonction
-- public.sugu__brand_find, migration sugu_categories_arbre_et_marques côté app Sugu Eden).
-- - p_brand : slug d'une marque validée (« samsung ») ; le texte libre du produit (sugu_products.brand) est rapproché
--   de la marque par sugu__brand_find (nom normalisé ou autre écriture connue). Slug inconnu : aucun résultat.
-- - brands : marques validées présentes dans les résultats avant le filtre de marque et de couleur (comme colors),
--   avec leur nombre de produits, 20 au plus.
-- La signature à 11 paramètres est remplacée (les appels par noms ne changent pas).
drop function if exists public.sugu_search(text, text, text, text, text, integer, integer, text, text, text, boolean);

create function public.sugu_search(p_q text default null, p_country text default null, p_city text default null,
  p_category text default null, p_shop text default null, p_limit integer default 24, p_offset integer default 0,
  p_code text default null, p_audience text default null, p_color text default null, p_promo boolean default false,
  p_brand text default null)
returns jsonb language sql stable security definer set search_path to 'public' as $function$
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
    where (coalesce(p_color, '') = '' or (m.p).variants @> jsonb_build_array(jsonb_build_object('color', p_color)))
      and (coalesce(btrim(p_brand), '') = ''
           or public.sugu__brand_find((m.p).brand) = (select b.id from public.sugu_brands b
                                                      where b.slug = lower(btrim(p_brand)) and b.status = 'approved'))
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
    'items', coalesce((
      select jsonb_agg(public.sugu_product_json(f.p, f.s) order by (f.p).in_stock desc, (f.p).updated_at desc)
      from (select * from found order by (p).in_stock desc, (p).updated_at desc
            limit least(greatest(coalesce(p_limit, 24), 1), 60) offset greatest(coalesce(p_offset, 0), 0)) f
    ), '[]'::jsonb)
  )
$function$;

revoke all on function public.sugu_search(text, text, text, text, text, integer, integer, text, text, text, boolean, text) from public;
grant execute on function public.sugu_search(text, text, text, text, text, integer, integer, text, text, text, boolean, text) to anon, authenticated, service_role;
