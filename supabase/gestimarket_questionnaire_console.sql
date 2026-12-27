-- GestiMarket : questionnaire d'essai envoyé depuis la Console (1.11), 2026-12-27.
-- À appliquer après gestimarket_essai_whatsapp.sql et gestimarket_whatsapp_modeles.sql ; peut être appliqué deux fois.
--
-- 1. Console → Demandes d'essai → « Envoyer le questionnaire » (gm_console_essai_inviter) : un numéro, un nom facultatif,
--    et la case « Il a accepté qu'Eden Dev lui écrive » (règle de WhatsApp : jamais de message à quelqu'un qui n'a pas accepté).
-- 2. Le commerçant a écrit dans les 24 heures : le robot pose la question 1 tout de suite (gratuit).
--    Sinon : modèle « gm_questionnaire_essai » (payant), boutons « Commencer » et « Non merci ». « Commencer » lance le robot
--    (gm-whatsapp-webhook) ; « Non merci » est gardé (numéro et date seulement, gm_essai_refus) : la Console ne peut plus
--    envoyer le questionnaire à ce numéro. Les envois eux-mêmes sont effacés après 90 jours, comme les autres messages.
-- 3. Limites : un modèle par numéro et par semaine, 30 par 24 heures, et le plafond du mois commun aux messages automatiques.
-- 4. Le modèle s'allume dans Réglages → Messages WhatsApp automatiques, quand Meta l'a approuvé. Prix compté au départ en
--    « marketing » (le plus cher) : si Meta le facture en « utility », la base corrige toute seule (gm_wa_notice_price).

alter table public.gm_wa_modeles drop constraint if exists gm_wa_modeles_kind_check;
alter table public.gm_wa_modeles add constraint gm_wa_modeles_kind_check check (kind in ('essai_recu', 'carte_prete', 'questionnaire'));
insert into public.gm_wa_modeles (name, kind, title, sort, body_fr, body_en, button_fr, category) values
  ('gm_questionnaire_essai', 'questionnaire', 'Questionnaire d''essai', 3,
   'Bonjour, ici Eden Dev. Vous avez accepté de recevoir le questionnaire d''essai de GestiMarket, le logiciel de caisse et de '
   || 'stock. Touchez « Commencer » pour répondre ici, une question à la fois.',
   '', 'Commencer · Non merci', 'marketing')
on conflict (name) do update
  set kind = excluded.kind, title = excluded.title, sort = excluded.sort, body_fr = excluded.body_fr, body_en = excluded.body_en,
      button_fr = excluded.button_fr;

alter table public.gm_wa_notices drop constraint if exists gm_wa_notices_kind_check;
alter table public.gm_wa_notices add constraint gm_wa_notices_kind_check
  check (kind in ('annulation', 'lien_paiement', 'telechargement', 'essai_recu', 'carte_prete', 'questionnaire'));
alter table public.gm_wa_notices add column if not exists note text not null default '';          -- questionnaire : nom du commerçant
alter table public.gm_wa_notices add column if not exists reponse text not null default '';       -- questionnaire : bouton touché
alter table public.gm_wa_notices add column if not exists repondu_at timestamptz;
alter table public.gm_wa_notices drop constraint if exists gm_wa_notices_reponse_check;
alter table public.gm_wa_notices add constraint gm_wa_notices_reponse_check check (reponse in ('', 'commence', 'refus'));
-- Refus : gardés à part, car les messages envoyés sont effacés après 90 jours. Rien d'autre que le numéro et la date.
create table if not exists public.gm_essai_refus (
  phone      text primary key check (phone ~ '^[0-9]{8,15}$'),
  refuse_at  timestamptz not null default now()
);
alter table public.gm_essai_refus enable row level security;
revoke all on table public.gm_essai_refus from public, anon, authenticated;
create index if not exists gm_wa_notices_questionnaire on public.gm_wa_notices (phone, created_at) where kind = 'questionnaire';

-- ───────────────────────────── Envoi (fonction « gm-cartes ») ─────────────────────────────

-- Comme dans gestimarket_whatsapp_modeles.sql, avec le questionnaire : « kind » pour que gm-cartes lance le robot, et la
-- valeur rendue par chaque bouton du modèle.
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
  v_quest  int;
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
  -- Devenu inutile : carte déjà partie ou annulée.
  update public.gm_wa_notices n set status = 'cancelled'
   where n.status = 'waiting' and n.kind = 'carte_prete'
     and not exists (select 1 from public.gm_card_sales s where s.id = n.sale_id and s.status = 'waiting');

  -- Le commerçant a déjà commencé le questionnaire de lui-même (mot ESSAI) : l'invitation ne sert plus.
  update public.gm_wa_notices n set status = 'cancelled', last_error = 'Le commerçant a déjà commencé le questionnaire.'
   where n.status = 'waiting' and n.kind = 'questionnaire'
     and exists (select 1 from public.gm_essai_wa w where w.phone = n.phone and w.updated_at > now() - interval '7 days');

  -- Le client a écrit dans les 24 heures : texte simple. (Carte prête : c'est la carte elle-même qui part ;
  -- questionnaire : le robot pose sa première question.)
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
    returning n.id, n.kind, n.phone, n.body
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'phone', phone, 'body', body, 'template', '')), '[]'::jsonb) into v_rows from u;

  -- Sinon : modèle, dans la limite du plafond du mois et de 100 envois par 24 heures (30 pour les demandes d'essai :
  -- la page du site est ouverte à tous ; 30 pour les questionnaires envoyés par la Console). Un appel à la fois, pour que le compte soit juste.
  if v_budget > 0 and exists (select 1 from public.gm_wa_notices where status = 'waiting' and template <> '') then
    perform pg_advisory_xact_lock(hashtext('gm_wa_auto'));
    v_spent := public.gm_wa_auto_spent();
    select count(*), count(*) filter (where kind = 'essai_recu'), count(*) filter (where kind = 'questionnaire') into v_day, v_essai, v_quest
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
      continue when r.kind = 'questionnaire' and v_quest >= 30;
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
      elsif r.kind = 'questionnaire' then
        v_quest := v_quest + 1;
      end if;
      v_models := v_models || jsonb_build_array(jsonb_build_object('id', r.id, 'kind', r.kind, 'phone', r.phone, 'body', '', 'template', r.template,
                                                                   'lang', r.lang, 'params', r.params,
                                                                   'buttons', case when r.kind = 'questionnaire' then jsonb_build_array('essai:go', 'essai:non')
                                                                                   else '[]'::jsonb end));
    end loop;
  end if;
  return v_rows || v_models;
end;
$$;

-- Accusés de WhatsApp : comme avant, avec le code de Meta dans la raison (la Console l'explique en français).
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
         last_error = case when p_status = 'failed' then left(coalesce(nullif(p_error, ''), 'Message non remis par WhatsApp')
                                                               || case when coalesce(p_code, 0) <> 0 then ' (' || p_code || ')' else '' end, 300) else last_error end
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

-- ───────────────────────────── Réponse du commerçant (gm-whatsapp-webhook) ─────────────────────────────

-- « Commencer » ou « Non merci » (bouton, ou mot tapé). Rend vrai si une invitation attendait cette réponse.
-- Un refus arrête aussi la conversation en cours et empêche tout nouvel envoi depuis la Console.
create or replace function public.gm_essai_wa_reponse(p_phone text, p_reponse text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if p_reponse not in ('commence', 'refus') then
    return false;
  end if;
  select id into v_id from public.gm_wa_notices
   where kind = 'questionnaire' and phone = p_phone and via = 'modele' and created_at > now() - interval '30 days'
     and (reponse = '' or (p_reponse = 'refus' and reponse = 'commence'))
   order by created_at desc limit 1 for update;
  if not found then
    return false;
  end if;
  update public.gm_wa_notices set reponse = p_reponse, repondu_at = now() where id = v_id;
  if p_reponse = 'refus' then
    delete from public.gm_essai_wa where phone = p_phone;
    insert into public.gm_essai_refus (phone) values (p_phone) on conflict (phone) do nothing;
  end if;
  return true;
end;
$$;

-- ───────────────────────────── Console Eden Dev ─────────────────────────────

-- Envoyer le questionnaire à un commerçant qui l'a accepté. Rend le numéro complet et le chemin choisi : « direct » (question 1,
-- gratuit) ou « modele » (message payant avec « Commencer »). La Console appelle ensuite gm-cartes pour l'envoi immédiat.
create or replace function public.gm_console_essai_inviter(p_device text, p_phone text, p_nom text, p_accord boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  v_phone text := public.gm_wa_auto_phone(p_phone, 'Mali');
  v_nom   text := public.gm_essai_txt(p_nom, 80);
  v_open  boolean;
  v_at    timestamptz;
  v_id    uuid;
  m       public.gm_wa_modeles;
  w       public.gm_essai_wa;
begin
  if p_accord is distinct from true then
    raise exception 'Cochez la case : le commerçant doit avoir accepté qu''Eden Dev lui écrive sur WhatsApp.';
  end if;
  if v_phone is null then
    raise exception 'Numéro WhatsApp incomplet : 8 chiffres pour le Mali, sinon le numéro avec l''indicatif du pays (+225…).';
  end if;
  if v_phone = (select regexp_replace(value, '\D', '', 'g') from public.gm_config where key = 'whatsapp_number') then
    raise exception 'C''est le numéro d''Eden Dev : tapez celui du commerçant.';
  end if;
  perform pg_advisory_xact_lock(hashtext('gm_essai_inviter:' || v_phone)); -- deux clics : un seul envoi

  select refuse_at into v_at from public.gm_essai_refus where phone = v_phone;
  if found then
    raise exception 'Ce commerçant a répondu « Non merci » le % : ne lui renvoyez pas le questionnaire. S''il change d''avis, il écrit ESSAI.',
      to_char(v_at at time zone 'UTC', 'DD/MM/YYYY');
  end if;

  -- Conversation en cours : on ne perd jamais des réponses. Rien de répondu encore : elle repart de zéro.
  select * into w from public.gm_essai_wa where phone = v_phone and updated_at > now() - interval '7 days' for update;
  if found and coalesce(w.state -> 'answers', '{}'::jsonb) <> '{}'::jsonb then
    raise exception 'Ce commerçant a déjà commencé le questionnaire (question % sur %) : voyez « Conversations WhatsApp en cours ».',
      coalesce(w.state ->> 'pos', '?'), coalesce(w.state ->> 'total', '?');
  end if;

  select max(created_at) into v_at from public.gm_wa_notices
   where kind = 'questionnaire' and phone = v_phone and status in ('waiting', 'sending');
  if v_at > now() - interval '24 hours' then
    raise exception 'Un questionnaire est déjà en cours d''envoi à ce numéro.';
  end if;

  select * into m from public.gm_wa_modeles where kind = 'questionnaire';
  v_open := public.gm_whatsapp_window_open(v_phone);
  if not v_open then
    select max(created_at) into v_at from public.gm_wa_notices
     where kind = 'questionnaire' and phone = v_phone and via = 'modele' and status in ('sent', 'delivered', 'read')
       and created_at > now() - interval '7 days';
    if v_at is not null then
      raise exception 'Questionnaire déjà envoyé à ce numéro le % : attendez 7 jours avant de le renvoyer.', to_char(v_at at time zone 'UTC', 'DD/MM/YYYY');
    end if;
    if not public.gm_wa_auto_zone(v_phone) then
      raise exception 'L''envoi direct n''est pas ouvert pour ce pays. Envoyez-lui le lien gratuit depuis votre WhatsApp.';
    end if;
    if not m.active then
      raise exception 'Ce commerçant n''a pas écrit depuis 24 heures, et le message « % » est éteint (Réglages → Messages WhatsApp automatiques). Envoyez-lui le lien gratuit depuis votre WhatsApp.',
        m.title;
    end if;
    if public.gm_wa_auto_spent() + public.gm_wa_auto_rate(m.category) > public.gm_wa_auto_num('wa_auto_budget_usd', 0) then
      raise exception 'Le plafond du mois est atteint (Réglages → Messages WhatsApp automatiques). Envoyez-lui le lien gratuit depuis votre WhatsApp.';
    end if;
    if (select count(*) from public.gm_wa_notices where kind = 'questionnaire' and via = 'modele' and sending_at > now() - interval '24 hours') >= 30
       or (select count(*) from public.gm_wa_notices where via = 'modele' and sending_at > now() - interval '24 hours') >= 100 then
      raise exception 'Limite du jour atteinte : réessayez demain, ou envoyez-lui le lien gratuit depuis votre WhatsApp.';
    end if;
  end if;

  delete from public.gm_essai_wa where phone = v_phone;
  insert into public.gm_wa_notices (kind, phone, body, template, params, note, created_by_email, expires_at)
  values ('questionnaire', v_phone, m.body_fr, m.name, '[]'::jsonb, v_nom, v_admin.email, now() + interval '24 hours')
  returning id into v_id;
  perform public.gm_admin_log(v_admin, 'Questionnaire d''essai envoyé par WhatsApp', '+' || left(v_phone, 5) || '…' || right(v_phone, 2), '',
    jsonb_build_object('notice_id', v_id, 'accord', true, 'chemin', case when v_open then 'direct' else 'modele' end));
  return jsonb_build_object('id', v_id, 'phone', v_phone, 'mode', case when v_open then 'direct' else 'modele' end);
end;
$$;

-- Questionnaires envoyés depuis 30 jours, avec ce que le commerçant a fait, et l'état du message payant.
create or replace function public.gm_console_essai_invitations(p_device text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
begin
  return jsonb_build_object(
    'actif', (select active from public.gm_wa_modeles where kind = 'questionnaire'),
    'prix', (select public.gm_wa_auto_rate(category) from public.gm_wa_modeles where kind = 'questionnaire'),
    'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (
      select n.id, n.phone, n.note as nom, n.created_at, n.created_by_email as par, n.status, n.via, n.last_error as erreur, n.reponse, n.repondu_at,
             (select (w.state ->> 'pos')::int from public.gm_essai_wa w where w.phone = n.phone and w.created_at >= n.created_at) as pos,
             (select (w.state ->> 'total')::int from public.gm_essai_wa w where w.phone = n.phone and w.created_at >= n.created_at) as total,
             d.id as demande_id, d.numero as demande
      from public.gm_wa_notices n
      left join lateral (select e.id, e.numero from public.gm_demandes_essai e
                         where e.whatsapp = n.phone and e.source = 'whatsapp' and e.created_at >= n.created_at order by e.created_at limit 1) d on true
      where n.kind = 'questionnaire' and n.created_at > now() - interval '30 days'
      order by n.created_at desc limit 100) x));
end;
$$;

-- ───────────────────────────── Droits ─────────────────────────────

do $$
declare
  f text;
begin
  foreach f in array array['gm_wa_notices_claim(text)', 'gm_card_sale_wa_status(text, text, integer, text)', 'gm_essai_wa_reponse(text, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array['gm_console_essai_inviter(text, text, text, boolean)', 'gm_console_essai_invitations(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end;
$$;
