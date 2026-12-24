-- GestiMarket : messages WhatsApp automatiques, même si le client n'a pas écrit depuis 24 heures (2026-12-24).
-- À appliquer après gestimarket_essai_whatsapp.sql et console_eden_dev_1_4.sql. Fichier rejouable.
-- Les Edge Functions « gm-cartes » et « gm-whatsapp-webhook » de la même version vont avec ce fichier ; dans l'ordre :
-- ce fichier, puis les deux fonctions, puis la Console.
--
-- 1. Trois messages, chacun avec son modèle à faire approuver par Meta (catégorie « utility ») :
--      gm_demande_essai_recue  demande d'essai faite sur le site : bien enregistrée, avec son numéro ;
--      gm_carte_prete          carte de bon vendue à un client qui n'a pas écrit : un bouton pour la recevoir. Le code
--                              n'est jamais dans ce message : il part après la réponse du client, comme avant ;
--      gm_fin_abonnement       essai ou abonnement qui se termine dans 3 jours : information seulement. Meta classe en
--                              « marketing » (5 fois plus cher) tout texte qui pousse à renouveler ou à acheter.
-- 2. Tout est ÉTEINT au départ : la Direction allume chaque message dans la Console, une fois son modèle approuvé.
-- 3. Une seule file, gm_wa_notices. Le client a écrit dans les 24 heures : texte simple. Sinon : modèle payant.
-- 4. Plafond de dépense par mois (gm_config.wa_auto_budget_usd, 5 $ au départ, 0 = aucun modèle). Plafond atteint : les
--    modèles s'arrêtent, une alerte le dit dans la Console, et les messages encore utiles repartent le mois suivant.
--    Le plafond ne compte que ces modèles : ni les codes de connexion, ni le robot, ni les réponses simples.
-- 5. Meta compte un message en « marketing », suspend un modèle ou refuse le paiement : ce message s'éteint tout seul.
-- 6. STOP coupe les rappels de fin d'abonnement pour ce numéro ; RAPPELS les remet.

-- ───────────────────────────── Tables et réglages ─────────────────────────────

create table if not exists public.gm_wa_modeles (
  name         text primary key,                      -- nom du modèle chez Meta
  kind         text not null unique check (kind in ('essai_recu', 'carte_prete', 'fin_abonnement')),
  title        text not null,
  sort         smallint not null default 0,
  body_fr      text not null,                         -- texte exact du modèle, {{1}}, {{2}}… à la place des valeurs
  body_en      text not null default '',              -- vide : le modèle n'existe qu'en français
  button_fr    text not null default '',
  active       boolean not null default false,
  active_since timestamptz,
  category     text not null default 'utility' check (category in ('utility', 'marketing')),  -- celle que Meta facture
  stop_reason  text not null default '',              -- pourquoi le message s'est éteint tout seul
  updated_at   timestamptz not null default now()
);
alter table public.gm_wa_modeles enable row level security;
revoke all on table public.gm_wa_modeles from public, anon, authenticated;

insert into public.gm_wa_modeles (name, kind, title, sort, body_fr, body_en, button_fr) values
  ('gm_demande_essai_recue', 'essai_recu', 'Demande d''essai reçue', 1,
   'Bonjour, votre demande d''essai de GestiMarket est bien enregistrée sous le numéro {{1}}. Eden Dev vous contacte pour '
   || 'préparer l''installation avec vous. Une question ? Répondez à ce message. Si cette demande ne vient pas de vous, '
   || 'ne tenez pas compte de ce message.',
   'Hello, your GestiMarket trial request is registered under number {{1}}. Eden Dev will contact you to prepare the '
   || 'installation with you. Any question? Reply to this message. If you did not make this request, please ignore this message.',
   ''),
  ('gm_carte_prete', 'carte_prete', 'Carte de bon prête', 2,
   'Bonjour, votre carte de bon GestiMarket {{1}} est prête. Pour la recevoir ici, touchez le bouton « Recevoir ma carte » '
   || 'ou répondez OK à ce message. Eden Dev ne vous demandera jamais le code de votre carte.',
   '', 'Recevoir ma carte'),
  ('gm_fin_abonnement', 'fin_abonnement', 'Essai ou abonnement bientôt fini', 3,
   'Bonjour, {{1}} de la boutique {{2}} ({{3}}) se termine le {{4}}. Après cette date, GestiMarket passe en lecture seule : '
   || 'vos données sont gardées, mais les nouvelles ventes ne sont plus possibles. Une question ? Répondez à ce message. '
   || 'Pour ne plus recevoir ce rappel, répondez STOP.',
   '', '')
on conflict (name) do update
  set kind = excluded.kind, title = excluded.title, sort = excluded.sort, body_fr = excluded.body_fr, body_en = excluded.body_en,
      button_fr = excluded.button_fr;

-- Numéros qui ne veulent plus des rappels de fin d'abonnement.
create table if not exists public.gm_wa_stop (
  phone text primary key check (phone ~ '^[0-9]{8,15}$'),
  at    timestamptz not null default now()
);
alter table public.gm_wa_stop enable row level security;
revoke all on table public.gm_wa_stop from public, anon, authenticated;

-- Prix de Meta par message remis, zone « Rest of Africa », en vigueur depuis le 1er octobre 2026 (à revoir si Meta les change).
insert into public.gm_config (key, value) values
  ('wa_auto_budget_usd', '5'), ('wa_auto_rate_utility', '0.004'), ('wa_auto_rate_marketing', '0.0225')
on conflict (key) do nothing;

alter table public.gm_wa_notices drop constraint if exists gm_wa_notices_kind_check;
alter table public.gm_wa_notices add constraint gm_wa_notices_kind_check
  check (kind in ('annulation', 'lien_paiement', 'telechargement', 'essai_recu', 'carte_prete', 'fin_abonnement'));
alter table public.gm_wa_notices add column if not exists template text not null default '';      -- modèle permis hors des 24 heures
alter table public.gm_wa_notices add column if not exists lang text not null default 'fr';
alter table public.gm_wa_notices add column if not exists params jsonb not null default '[]'::jsonb;
alter table public.gm_wa_notices add column if not exists dedup text;                             -- un seul message par événement
alter table public.gm_wa_notices add column if not exists expires_at timestamptz;                 -- inutile après cette date
alter table public.gm_wa_notices add column if not exists via text not null default '';           -- dernier envoi : 'texte' ou 'modele'
alter table public.gm_wa_notices add column if not exists cost_usd numeric(10, 5) not null default 0;
alter table public.gm_wa_notices add column if not exists category text not null default '';      -- catégorie facturée par Meta
create unique index if not exists gm_wa_notices_dedup on public.gm_wa_notices (dedup) where dedup is not null;
create index if not exists gm_wa_notices_modele on public.gm_wa_notices (sending_at) where via = 'modele';

-- ───────────────────────────── Outils ─────────────────────────────

create or replace function public.gm_wa_auto_num(p_key text, p_default numeric)
returns numeric
language sql
stable
set search_path = public
as $$
  select coalesce((select value::numeric from public.gm_config where key = p_key and value ~ '^[0-9]{1,6}(\.[0-9]{1,6})?$'), p_default)
$$;

create or replace function public.gm_wa_auto_rate(p_category text)
returns numeric
language sql
stable
set search_path = public
as $$
  select case when p_category = 'marketing' then public.gm_wa_auto_num('wa_auto_rate_marketing', 0.0225)
              else public.gm_wa_auto_num('wa_auto_rate_utility', 0.004) end
$$;

-- Dépense des modèles depuis le début du mois (envois en cours compris ; un message non remis ne coûte rien).
create or replace function public.gm_wa_auto_spent()
returns numeric
language sql
stable
set search_path = public
as $$
  select coalesce(sum(cost_usd), 0) from public.gm_wa_notices
  where via = 'modele' and sending_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
$$;

-- Numéro international d'après ce que le client a tapé et son pays (code ou nom). Numéro local d'un pays inconnu : rien,
-- pour ne jamais écrire à une autre personne.
create or replace function public.gm_wa_auto_phone(p_phone text, p_country text)
returns text
language sql
immutable
set search_path = public
as $$
  with n as (
    select regexp_replace(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '^00', '') as d,
           translate(lower(btrim(coalesce(p_country, ''))), 'éèêôç’', 'eeeoc''') as c
  ), l as (
    select n.d, x.cc, x.len
    from n left join (values ('ml', 'mali', '223', 8), ('sn', 'senegal', '221', 9), ('ci', 'cote d''ivoire', '225', 10),
                             ('bf', 'burkina faso', '226', 8), ('ne', 'niger', '227', 8), ('tg', 'togo', '228', 8),
                             ('bj', 'benin', '229', 10)) x(code, label, cc, len) on n.c in (x.code, x.label)
  )
  select case when cc is not null and length(d) = len then cc || d
              when length(d) between 11 and 15 and d !~ '^0' then d
              else null end
  from l limit 1
$$;

-- Numéro complet d'un pays au prix « Rest of Africa » ? Ailleurs (Guinée, Europe…), le prix est différent : pas de modèle,
-- le message attend que le client écrive.
create or replace function public.gm_wa_auto_zone(p_phone text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_phone, '') ~ ('^((222|223|226|227|228|235)[0-9]{8}|(221|233|237|242|245)[0-9]{9}|225[0-9]{10}'
                                  || '|229([0-9]{8}|[0-9]{10})|241[0-9]{8})$')
$$;

-- Valeur mise dans un modèle : ni lien, ni mise en forme, ni retour à la ligne (nom de boutique tapé par n'importe qui).
create or replace function public.gm_wa_auto_clean(p text, n int)
returns text
language sql
immutable
set search_path = public
as $$
  select coalesce(nullif(btrim(left(btrim(regexp_replace(regexp_replace(coalesce(p, ''), '[\x01-\x1F\x7F/\\:.@{}\[\]()<>*_~`|"#+=]', ' ', 'g'), '\s+', ' ', 'g')), n)), ''), '-')
$$;

create or replace function public.gm_wa_auto_render(p_body text, p_params jsonb)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v text := p_body;
  i int;
begin
  for i in 1..jsonb_array_length(p_params) loop
    v := replace(v, '{{' || i || '}}', p_params ->> (i - 1));
  end loop;
  return v;
end;
$$;

-- Fin réelle de l'accès payant ou de l'essai : toutes les périodes qui se suivent, quelle que soit la formule.
create or replace function public.gm_wa_auto_end(p_store_id uuid)
returns timestamptz
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_end  timestamptz := now();
  v_next timestamptz;
begin
  loop
    select max(ends_at) into v_next from public.gm_subscriptions
    where store_id = p_store_id and status = 'active' and plan_code <> 'free' and starts_at <= v_end and ends_at > v_end;
    exit when v_next is null;
    v_end := v_next;
  end loop;
  return case when v_end > now() then v_end end;
end;
$$;

-- Rappels entre 8 h et 18 h seulement (Bamako est à l'heure UTC).
create or replace function public.gm_wa_auto_day()
returns boolean
language sql
stable
set search_path = public
as $$
  select extract(hour from now() at time zone 'UTC') between 8 and 17
$$;

-- ───────────────────────────── Messages à préparer ─────────────────────────────

create or replace function public.gm_wa_auto_prepare(p_phone text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.gm_wa_modeles;
begin
  -- 1. Demande d'essai faite sur le site : une réponse par numéro et par semaine, dans les 24 heures.
  select * into m from public.gm_wa_modeles where kind = 'essai_recu' and active;
  if found then
    insert into public.gm_wa_notices (kind, phone, body, template, lang, params, dedup, expires_at)
    select 'essai_recu', x.phone, public.gm_wa_auto_render(case when x.lang = 'en' then m.body_en else m.body_fr end, x.params),
           m.name, x.lang, x.params, 'essai:' || x.id, x.created_at + interval '24 hours'
    from (
      select distinct on (t.phone) t.phone, d.id, d.created_at, case when d.langue = 'en' and m.body_en <> '' then 'en' else 'fr' end as lang,
             jsonb_build_array(d.numero) as params
      from public.gm_demandes_essai d
      cross join lateral (select public.gm_wa_auto_phone(d.whatsapp, d.pays) as phone) t
      where d.source = 'site' and d.statut = 'nouvelle' and d.created_at >= m.active_since and d.created_at > now() - interval '24 hours'
        and t.phone is not null and (p_phone is null or t.phone = p_phone)
        and not exists (select 1 from public.gm_wa_notices n
                        where n.kind = 'essai_recu' and n.phone = t.phone and n.created_at > now() - interval '7 days')
      order by t.phone, d.created_at desc) x
    on conflict (dedup) where dedup is not null do nothing;
  end if;

  -- 2. Carte vendue à un client qui n'a pas écrit : l'inviter, une fois par vente.
  select * into m from public.gm_wa_modeles where kind = 'carte_prete' and active;
  if found then
    insert into public.gm_wa_notices (kind, phone, body, template, params, sale_id, store_id, dedup, expires_at)
    select 'carte_prete', x.phone, public.gm_wa_auto_render(m.body_fr, x.params), m.name, x.params, x.id, x.store_id, 'carte:' || x.id,
           x.created_at + interval '7 days'
    from (
      select s.id, s.phone, s.store_id, s.created_at,
             jsonb_build_array(public.gm_wa_auto_clean(p.label, 30) || ' ' || public.gm_months_label(s.months)) as params
      from public.gm_card_sales s join public.gm_plans p on p.code = s.plan_code
      where s.status = 'waiting' and s.created_at >= m.active_since and s.created_at > now() - interval '7 days'
        and (p_phone is null or s.phone = p_phone) and not public.gm_whatsapp_window_open(s.phone)) x
    on conflict (dedup) where dedup is not null do nothing;
  end if;

  -- 3. Essai ou abonnement qui se termine dans 3 jours : un rappel par date de fin, entre 8 h et 18 h (Bamako).
  --    Rien si un paiement attend la validation d'Eden Dev, ou si la période a été donnée aujourd'hui.
  select * into m from public.gm_wa_modeles where kind = 'fin_abonnement' and active;
  if found and public.gm_wa_auto_day() then
    insert into public.gm_wa_notices (kind, phone, body, template, params, store_id, dedup, expires_at)
    select 'fin_abonnement', x.phone, public.gm_wa_auto_render(m.body_fr, x.params), m.name, x.params, x.id,
           'fin:' || x.id || ':' || to_char(x.fin at time zone 'UTC', 'YYYYMMDD'), x.fin
    from (
      select s.id, t.phone, e.fin,
             jsonb_build_array(
               case when c.source = 'trial' then 'l''essai ' else 'l''abonnement ' end || public.gm_wa_auto_clean(p.label, 30),
               public.gm_wa_auto_clean(s.name, 40), s.code, to_char(e.fin at time zone 'UTC', 'DD/MM/YYYY')) as params
      from public.gm_stores s
      cross join lateral (select public.gm_wa_auto_end(s.id) as fin) e
      cross join lateral (select * from public.gm_subscriptions b
                          where b.store_id = s.id and b.status = 'active' and b.plan_code <> 'free' and b.ends_at = e.fin
                          order by b.starts_at desc limit 1) c
      join public.gm_plans p on p.code = c.plan_code
      cross join lateral (select public.gm_wa_auto_phone(
                            coalesce(nullif(s.phone, ''), (select u.phone from auth.users u where u.id = s.owner_id)), s.country) as phone) t
      where s.status = 'active' and e.fin <= now() + interval '3 days' and c.created_at < now() - interval '1 day'
        and t.phone is not null and (p_phone is null or t.phone = p_phone)
        and not exists (select 1 from public.gm_payments y where y.store_id = s.id and y.status = 'declared')
        and not exists (select 1 from public.gm_wa_stop z where z.phone = t.phone)) x
    on conflict (dedup) where dedup is not null do nothing;
  end if;
end;
$$;

-- ───────────────────────────── Envoi (fonction « gm-cartes ») ─────────────────────────────

-- Messages à envoyer maintenant. « template » vide : texte simple (le client a écrit dans les 24 heures) ; sinon modèle.
create or replace function public.gm_wa_notices_claim(p_phone text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows   jsonb;
  v_models jsonb := '[]'::jsonb;
  v_budget numeric := public.gm_wa_auto_num('wa_auto_budget_usd', 0);
  v_spent  numeric;
  v_rate   numeric;
  v_day    int;
  v_essai  int;
  r        record;
begin
  -- Un défaut des messages automatiques ne doit jamais bloquer les cartes, les liens et les annulations.
  begin
    perform public.gm_wa_auto_prepare(p_phone);
  exception when others then
    raise warning 'Messages automatiques non préparés : %', sqlerrm;
  end;

  update public.gm_wa_notices set status = 'expired', last_error = 'Trop tard pour ce message.'
   where status = 'waiting' and expires_at is not null and expires_at <= now();
  update public.gm_wa_notices set status = 'expired', last_error = 'Le destinataire n''a pas écrit en 7 jours.'
   where status = 'waiting' and created_at < now() - interval '7 days';
  update public.gm_wa_notices set status = case when attempts >= 3 then 'failed' else 'waiting' end,
         last_error = 'Envoi non confirmé'
   where status = 'sending' and sending_at < now() - interval '10 minutes';
  -- Devenus inutiles : carte déjà partie ou annulée ; abonnement prolongé, payé, ou rappels refusés (STOP).
  update public.gm_wa_notices n set status = 'cancelled'
   where n.status = 'waiting' and n.kind = 'carte_prete'
     and not exists (select 1 from public.gm_card_sales s where s.id = n.sale_id and s.status = 'waiting');
  update public.gm_wa_notices n set status = 'cancelled'
   where n.status = 'waiting' and n.kind = 'fin_abonnement'
     and (public.gm_wa_auto_end(n.store_id) is distinct from n.expires_at
          or exists (select 1 from public.gm_payments y where y.store_id = n.store_id and y.status = 'declared')
          or exists (select 1 from public.gm_wa_stop z where z.phone = n.phone));

  -- Le client a écrit dans les 24 heures : texte simple. (Carte prête : c'est la carte elle-même qui part.)
  with c as (
    select n.id from public.gm_wa_notices n
    where n.status = 'waiting' and n.kind <> 'carte_prete' and (p_phone is null or n.phone = p_phone)
      and public.gm_whatsapp_window_open(n.phone)
    order by n.created_at
    limit 20
    for update skip locked
  ), u as (
    update public.gm_wa_notices n set status = 'sending', sending_at = now(), attempts = n.attempts + 1, via = 'texte'
    from c where n.id = c.id
    returning n.id, n.phone, n.body
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'phone', phone, 'body', body, 'template', '')), '[]'::jsonb) into v_rows from u;

  -- Sinon : modèle, dans la limite du plafond du mois et de 100 envois par 24 heures (30 pour les demandes d'essai :
  -- la page du site est ouverte à tous). Un appel à la fois, pour que le compte soit juste.
  if v_budget > 0 and exists (select 1 from public.gm_wa_notices where status = 'waiting' and template <> '') then
    perform pg_advisory_xact_lock(hashtext('gm_wa_auto'));
    v_spent := public.gm_wa_auto_spent();
    select count(*), count(*) filter (where kind = 'essai_recu') into v_day, v_essai
      from public.gm_wa_notices where via = 'modele' and sending_at > now() - interval '24 hours';
    for r in
      select n.id, n.phone, n.kind, n.template, n.lang, n.params, m.category
      from public.gm_wa_notices n join public.gm_wa_modeles m on m.name = n.template and m.active
      where n.status = 'waiting' and n.attempts < 3 and (p_phone is null or n.phone = p_phone)
        and public.gm_wa_auto_zone(n.phone) and not public.gm_whatsapp_window_open(n.phone)
      order by n.created_at
      limit 20
      for update of n skip locked
    loop
      exit when v_day >= 100;
      continue when r.kind = 'essai_recu' and v_essai >= 30;
      v_rate := public.gm_wa_auto_rate(r.category);
      if v_spent + v_rate > v_budget then
        insert into public.gm_alertes (level, rule, title, detail, dedup)
        values ('attention', 'whatsapp_plafond', 'Messages WhatsApp automatiques arrêtés : plafond du mois atteint ('
                  || replace(trim_scale(v_budget)::text, '.', ',') || ' $)',
                jsonb_build_object('plafond', v_budget, 'depense', v_spent),
                'wa_plafond:' || to_char(now() at time zone 'UTC', 'YYYY-MM') || ':' || trim_scale(v_budget)::text)
        on conflict (dedup) do nothing;
        exit;
      end if;
      -- Le prix est compté avant l'envoi, à chaque essai : une réponse perdue ne fait jamais dépasser le plafond.
      update public.gm_wa_notices set status = 'sending', sending_at = now(), attempts = attempts + 1, via = 'modele',
             cost_usd = cost_usd + v_rate
       where id = r.id;
      v_spent := v_spent + v_rate;
      v_day := v_day + 1;
      if r.kind = 'essai_recu' then
        v_essai := v_essai + 1;
      end if;
      v_models := v_models || jsonb_build_array(jsonb_build_object('id', r.id, 'phone', r.phone, 'body', '', 'template', r.template,
                                                                   'lang', r.lang, 'params', r.params));
    end loop;
  end if;
  return v_rows || v_models;
end;
$$;

-- Erreurs qui touchent tous les envois d'un modèle (absent, refusé, suspendu, mal rempli) ou de tous (paiement refusé,
-- trop d'abus signalés) : le message s'éteint, une alerte le dit. Rend vrai si l'erreur est de cette sorte.
create or replace function public.gm_wa_auto_error(p_template text, p_code int, p_error text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.gm_wa_modeles;
begin
  if coalesce(p_template, '') = '' or coalesce(p_code, 0) not in (131042, 131064, 132000, 132001, 132005, 132007, 132012, 132015, 132016) then
    return false;
  end if;
  for m in update public.gm_wa_modeles
              set active = false, updated_at = now(), stop_reason = left(coalesce(p_error, '') || ' (' || p_code || ')', 300)
            where active and (name = p_template or p_code in (131042, 131064))
            returning * loop
    insert into public.gm_alertes (level, rule, title, detail, dedup)
    values ('attention', 'whatsapp_modele', 'Message WhatsApp automatique éteint : ' || m.title || ' — ' || left(m.stop_reason, 120),
            jsonb_build_object('modele', m.name, 'code', p_code, 'error', p_error),
            'wa_modele:' || m.name || ':' || extract(epoch from now())::bigint)
    on conflict (dedup) do nothing;
  end loop;
  return true;
end;
$$;

create or replace function public.gm_wa_notice_failed(p_id uuid, p_code int, p_error text, p_retry boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  n      public.gm_wa_notices;
  v_stop boolean := false;
begin
  select * into n from public.gm_wa_notices where id = p_id and status = 'sending' for update;
  if not found then
    return;
  end if;
  if n.via = 'modele' then
    v_stop := public.gm_wa_auto_error(n.template, p_code, p_error);
  end if;
  update public.gm_wa_notices
     set status = case when v_stop or (p_retry and attempts < 3) then 'waiting' else 'failed' end,
         -- Meta a répondu non : cet essai ne coûte rien. Sans réponse (code 0), il reste compté par prudence.
         cost_usd = case when via = 'modele' and coalesce(p_code, 0) <> 0
                         then greatest(cost_usd - public.gm_wa_auto_rate((select category from public.gm_wa_modeles where name = template)), 0)
                         else cost_usd end,
         last_error = left(coalesce(p_error, '') || case when p_code is not null and p_code <> 0 then ' (' || p_code || ')' else '' end, 300)
   where id = p_id;
end;
$$;

-- Accusés de WhatsApp (gm-whatsapp-webhook) : messages aux clients, puis cartes de bon.
create or replace function public.gm_card_sale_wa_status(p_message_id text, p_status text, p_code int default null, p_error text default '')
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sale public.gm_card_sales;
  n      public.gm_wa_notices;
begin
  update public.gm_wa_notices
     set status = case
                    when p_status = 'delivered' and status = 'sent' then 'delivered'
                    when p_status = 'read' and status in ('sent', 'delivered') then 'read'
                    when p_status = 'failed' and status in ('sent', 'delivered') then case when p_code = 131047 then 'waiting' else 'failed' end
                    else status end,
         wa_message_id = case when p_status = 'failed' and p_code = 131047 then null else wa_message_id end,
         cost_usd = case when p_status = 'failed' and status = 'sent' then 0 else cost_usd end,   -- non remis : Meta ne facture pas
         last_error = case when p_status = 'failed' then left(coalesce(nullif(p_error, ''), 'Message non remis par WhatsApp'), 300) else last_error end
   where wa_message_id = p_message_id
  returning * into n;
  if found then
    if p_status = 'failed' and n.via = 'modele' then
      perform public.gm_wa_auto_error(n.template, p_code, p_error);
    end if;
    return;
  end if;
  select * into v_sale from public.gm_card_sales where wa_message_id = p_message_id for update;
  if not found then
    return;
  end if;
  if p_status = 'delivered' then
    update public.gm_card_sales set delivered_at = coalesce(delivered_at, now()),
           status = case when status = 'sent' then 'delivered' else status end
     where id = v_sale.id;
  elsif p_status = 'read' then
    update public.gm_card_sales set read_at = coalesce(read_at, now()), delivered_at = coalesce(delivered_at, now()),
           status = case when status in ('sent', 'delivered') then 'read' else status end
     where id = v_sale.id;
  elsif p_status = 'failed' and v_sale.status in ('sent', 'delivered') then
    perform public.gm_card_sale_failed(v_sale.id, p_code, coalesce(nullif(p_error, ''), 'Message non remis par WhatsApp'), p_code = 131047);
  end if;
end;
$$;

-- Catégorie facturée par Meta (accusé « remis » ou « lu »). Meta compte le message en « marketing » alors qu'il était prévu
-- en « utility » : il s'éteint et une alerte le dit. La Direction peut le rallumer à ce prix.
create or replace function public.gm_wa_notice_price(p_message_id text, p_category text, p_type text default '')
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  n public.gm_wa_notices;
  m public.gm_wa_modeles;
begin
  if p_category not in ('utility', 'marketing') then
    return;
  end if;
  update public.gm_wa_notices
     set category = p_category,
         -- Un envoi compté plusieurs fois (réponse perdue) garde le compte le plus haut.
         cost_usd = case when p_type like 'free%' then 0 else greatest(case when attempts > 1 then cost_usd else 0 end, public.gm_wa_auto_rate(p_category)) end
   where wa_message_id = p_message_id and via = 'modele' and category = ''
  returning * into n;
  if not found then
    return;
  end if;
  select * into m from public.gm_wa_modeles where name = n.template for update;
  if not found or m.category = p_category then
    return;
  end if;
  if p_category = 'marketing' then
    update public.gm_wa_modeles
       set category = 'marketing', active = false, updated_at = now(),
           stop_reason = 'Meta compte ce message en « marketing » : ' || replace(trim_scale(public.gm_wa_auto_rate('marketing'))::text, '.', ',') || ' $ chacun'
     where name = m.name;
    insert into public.gm_alertes (level, rule, title, detail, dedup)
    values ('attention', 'whatsapp_modele', 'Message WhatsApp automatique éteint : ' || m.title || ' — compté en « marketing » par Meta',
            jsonb_build_object('modele', m.name, 'categorie', p_category), 'wa_categorie:' || m.name || ':' || extract(epoch from now())::bigint)
    on conflict (dedup) do nothing;
  else
    update public.gm_wa_modeles set category = 'utility', updated_at = now() where name = m.name;
  end if;
end;
$$;

-- STOP (p_stop) coupe les rappels de fin d'abonnement pour ce numéro, RAPPELS les remet.
create or replace function public.gm_wa_auto_stop(p_phone text, p_stop boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_stop then
    insert into public.gm_wa_stop (phone) values (p_phone) on conflict (phone) do nothing;
  else
    delete from public.gm_wa_stop where phone = p_phone;
  end if;
end;
$$;

-- Toutes les 5 minutes : préparer, puis réveiller « gm-cartes » s'il y a quelque chose à envoyer.
create or replace function public.gm_wa_auto_tick()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.gm_wa_modeles where active) then
    return;
  end if;
  perform public.gm_wa_auto_prepare(null);
  if exists (
    select 1 from public.gm_wa_notices n join public.gm_wa_modeles m on m.name = n.template and m.active
    where n.status = 'waiting' and n.attempts < 3
      and ((n.kind <> 'carte_prete' and public.gm_whatsapp_window_open(n.phone))
           or (public.gm_wa_auto_zone(n.phone)
               and public.gm_wa_auto_spent() + public.gm_wa_auto_rate(m.category) <= public.gm_wa_auto_num('wa_auto_budget_usd', 0)))) then
    perform public.gm_cartes_ping();
  end if;
end;
$$;

-- ───────────────────────────── Console Eden Dev ─────────────────────────────

create or replace function public.gm_console_wa_auto(p_device text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device);
  v_from  timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
begin
  return jsonb_build_object(
    'budget', public.gm_wa_auto_num('wa_auto_budget_usd', 0),
    'spent', public.gm_wa_auto_spent(),
    'rate_utility', public.gm_wa_auto_rate('utility'),
    'rate_marketing', public.gm_wa_auto_rate('marketing'),
    'stops', (select count(*) from public.gm_wa_stop),
    'models', (
      select jsonb_agg(jsonb_build_object(
               'name', m.name, 'kind', m.kind, 'title', m.title, 'body_fr', m.body_fr, 'body_en', m.body_en, 'button', m.button_fr,
               'active', m.active, 'active_since', m.active_since, 'category', m.category, 'stop_reason', m.stop_reason,
               'sent', q.sent, 'delivered', q.delivered, 'failed', q.failed, 'waiting', q.waiting) order by m.sort)
      from public.gm_wa_modeles m
      cross join lateral (
        select count(*) filter (where n.sending_at >= v_from and n.via = 'modele' and n.status in ('sent', 'delivered', 'read')) as sent,
               count(*) filter (where n.sending_at >= v_from and n.via = 'modele' and n.status in ('delivered', 'read')) as delivered,
               count(*) filter (where n.sending_at >= v_from and n.via = 'modele' and n.status = 'failed') as failed,
               count(*) filter (where n.status = 'waiting') as waiting
        from public.gm_wa_notices n where n.template = m.name) q));
end;
$$;

-- p_what : « budget » (dollars par mois, 0 à 50) ou le nom d'un modèle (« true » / « false »). Direction seulement.
create or replace function public.gm_console_wa_auto_set(p_device text, p_what text, p_value text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin  public.gm_admins := public.gm_admin_ctx(p_device, array['direction']);
  v_reason text := public.gm_admin_reason(p_reason);
  v_value  text := replace(btrim(coalesce(p_value, '')), ',', '.');
  v_old    text;
  m        public.gm_wa_modeles;
begin
  if p_what = 'budget' then
    if v_value !~ '^[0-9]{1,2}(\.[0-9]{1,2})?$' or v_value::numeric > 50 then
      raise exception 'Plafond par mois : de 0 à 50 dollars.';
    end if;
    v_old := (select value from public.gm_config where key = 'wa_auto_budget_usd');
    insert into public.gm_config (key, value) values ('wa_auto_budget_usd', v_value)
    on conflict (key) do update set value = excluded.value;
    perform public.gm_admin_log(v_admin, 'Réglage modifié', 'wa_auto_budget_usd', v_reason, jsonb_build_object('before', v_old, 'after', v_value));
    return jsonb_build_object('ok', true);
  end if;
  if v_value not in ('true', 'false') then
    raise exception 'Valeur attendue : oui ou non.';
  end if;
  select * into m from public.gm_wa_modeles where name = p_what for update;
  if not found then
    raise exception 'Message automatique inconnu.';
  end if;
  update public.gm_wa_modeles
     set active = v_value::boolean, updated_at = now(), stop_reason = '',
         active_since = case when v_value::boolean and not active then now() else active_since end
   where name = m.name;
  if v_value = 'false' then
    update public.gm_wa_notices set status = 'cancelled' where status = 'waiting' and template = m.name;
  end if;
  perform public.gm_admin_log(v_admin, 'Réglage modifié', m.name, v_reason, jsonb_build_object('before', m.active, 'after', v_value::boolean));
  return jsonb_build_object('ok', true);
end;
$$;

-- ───────────────────────────── Tâche et droits ─────────────────────────────

select cron.unschedule(jobid) from cron.job where jobname = 'gm-wa-auto';
select cron.schedule('gm-wa-auto', '*/5 * * * *', 'select public.gm_wa_auto_tick()');

do $$
declare
  f text;
begin
  foreach f in array array[
    'gm_wa_auto_num(text, numeric)', 'gm_wa_auto_rate(text)', 'gm_wa_auto_spent()', 'gm_wa_auto_phone(text, text)', 'gm_wa_auto_zone(text)',
    'gm_wa_auto_clean(text, integer)', 'gm_wa_auto_render(text, jsonb)', 'gm_wa_auto_end(uuid)', 'gm_wa_auto_day()', 'gm_wa_auto_prepare(text)',
    'gm_wa_auto_error(text, integer, text)', 'gm_wa_auto_tick()',
    'gm_wa_notices_claim(text)', 'gm_wa_notice_failed(uuid, integer, text, boolean)', 'gm_card_sale_wa_status(text, text, integer, text)',
    'gm_wa_notice_price(text, text, text)', 'gm_wa_auto_stop(text, boolean)']
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  foreach f in array array[
    'gm_wa_notices_claim(text)', 'gm_wa_notice_failed(uuid, integer, text, boolean)', 'gm_card_sale_wa_status(text, text, integer, text)',
    'gm_wa_notice_price(text, text, text)', 'gm_wa_auto_stop(text, boolean)']
  loop
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array['gm_console_wa_auto(text)', 'gm_console_wa_auto_set(text, text, text, text)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end;
$$;
