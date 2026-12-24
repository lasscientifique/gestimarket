-- GestiMarket : demande d'essai par WhatsApp (robot de questions), 2026-12-22.
--
-- 1. Le commerçant écrit ESSAI (ou TRIAL) au numéro d'Eden Dev. Le webhook gm-whatsapp-webhook fait parler le robot
--    (supabase/functions/gm-whatsapp-webhook/essai_bot.ts) et garde la conversation en cours dans gm_essai_wa : le
--    numéro, la question atteinte et les réponses, rien d'autre. Le texte des autres messages n'est jamais gardé.
-- 2. « J'accepte » crée la demande dans gm_demandes_essai avec la source « whatsapp » (même table, même alerte, même
--    page de la Console que les demandes du site), puis efface la conversation.
-- 3. Quand Eden Dev répond au client depuis l'application WhatsApp Business, Meta envoie une copie (champ
--    « smb_message_echoes ») : le robot se tait 24 heures pour ce numéro. Le mot ESSAI le réveille.
-- 4. Une conversation sans nouvelles depuis 7 jours est effacée (gm_essai_purge, chaque nuit).
-- 5. Console : conversations en cours, arrêter ou rendre le robot, effacer ; source et filtre dans la liste.
-- Fonctions du webhook : service_role seulement (clé de la fonction, jamais dans une app).

alter table public.gm_demandes_essai add column if not exists source text not null default 'site';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'gm_demandes_essai_source_check') then
    alter table public.gm_demandes_essai add constraint gm_demandes_essai_source_check check (source in ('site', 'whatsapp', 'papier'));
  end if;
end;
$$;

create table if not exists public.gm_essai_wa (
  phone        text primary key check (phone ~ '^[0-9]{8,15}$'),  -- numéro WhatsApp (chiffres, indicatif compris)
  state        jsonb not null default '{}'::jsonb,                 -- langue, question en cours, réponses (essai_bot.ts)
  v            int not null default 0,                             -- version : deux messages en même temps ne se mélangent pas
  last_msg_id  text,                                               -- dernier message traité (Meta renvoie parfois deux fois)
  paused_until timestamptz,                                        -- robot muet (Eden Dev a repris la main)
  hour_start   timestamptz not null default now(),
  hour_count   int not null default 0,                             -- messages dans l'heure (anti-boucle)
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table public.gm_essai_wa enable row level security;
revoke all on table public.gm_essai_wa from public, anon, authenticated;

-- ───────────────────────────── Webhook (service_role) ─────────────────────────────

-- Message reçu : état de la conversation, ou skip (message déjà traité, trop de messages dans l'heure).
create or replace function public.gm_essai_wa_begin(p_phone text, p_msg_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.gm_essai_wa;
begin
  select * into r from public.gm_essai_wa where phone = p_phone for update;
  if not found then
    return jsonb_build_object('state', null, 'v', 0, 'paused', false);
  end if;
  if r.updated_at < now() - interval '7 days' then
    delete from public.gm_essai_wa where phone = p_phone;
    return jsonb_build_object('state', null, 'v', 0, 'paused', false);
  end if;
  if r.last_msg_id is not distinct from p_msg_id then
    return jsonb_build_object('skip', 'doublon');
  end if;
  if r.hour_start < now() - interval '1 hour' then
    r.hour_start := now();
    r.hour_count := 0;
  end if;
  update public.gm_essai_wa
     set last_msg_id = p_msg_id, hour_start = r.hour_start, hour_count = r.hour_count + 1
   where phone = p_phone;
  if r.hour_count + 1 > 60 then
    return jsonb_build_object('skip', 'trop');
  end if;
  return jsonb_build_object('state', r.state, 'v', r.v, 'paused', coalesce(r.paused_until > now(), false));
end;
$$;

-- Nouvel état (null = effacer) ; avec p_demande : enregistre la demande d'essai et efface la conversation.
-- p_v = version lue par gm_essai_wa_begin : si la conversation a changé entre-temps, rien n'est fait (stale).
create or replace function public.gm_essai_wa_save(p_phone text, p_v int, p_state jsonb, p_msg_id text, p_demande jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r          public.gm_essai_wa;
  d          jsonb := p_demande;
  v_types    text[];
  v_fiche    jsonb;
  v_nom      text;
  v_boutique text;
  v_ville    text;
  v_email    text;
  v_num      text;
  v_id       uuid;
begin
  if p_phone !~ '^[0-9]{8,15}$' then
    raise exception 'Numéro invalide.';
  end if;
  perform pg_advisory_xact_lock(hashtext('gm_essai_wa:' || p_phone)); -- deux messages du même numéro : l'un après l'autre
  select * into r from public.gm_essai_wa where phone = p_phone for update;
  if (found and r.v <> p_v) or (not found and p_v <> 0) then
    return jsonb_build_object('stale', true);
  end if;

  if d is not null then
    v_nom := public.gm_essai_txt(d ->> 'nom', 80);
    v_boutique := public.gm_essai_txt(d ->> 'boutique', 80);
    v_ville := public.gm_essai_txt(d ->> 'ville', 60);
    v_email := lower(public.gm_essai_txt(d ->> 'email', 120));
    if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      v_email := '';
    end if;
    select coalesce(array_agg(t), '{}') into v_types from (
      select public.gm_essai_txt(x, 60) as t
      from jsonb_array_elements_text(case when jsonb_typeof(d -> 'types') = 'array' then d -> 'types' else '[]'::jsonb end) x
      where btrim(x) <> '' limit 8) s;
    v_fiche := case when jsonb_typeof(d -> 'fiche') = 'array' and jsonb_array_length(d -> 'fiche') <= 40 then d -> 'fiche' else '[]'::jsonb end;
    if length(v_nom) < 2 or length(v_boutique) < 2 or length(v_ville) < 2 or cardinality(v_types) = 0
       or octet_length(d::text) > 30000 then
      return jsonb_build_object('error', 'champs');
    end if;
    if (select count(*) from public.gm_demandes_essai where whatsapp = p_phone and created_at > now() - interval '24 hours') >= 3 then
      return jsonb_build_object('error', 'limite');
    end if;
    if (select count(*) from public.gm_demandes_essai where created_at > now() - interval '24 hours') >= 300 then
      return jsonb_build_object('error', 'plein');
    end if;

    v_num := 'ESS-' || to_char(now() at time zone 'UTC', 'YYYY') || '-' || lpad(nextval('public.gm_demandes_essai_seq')::text, 4, '0');
    insert into public.gm_demandes_essai (numero, langue, nom, whatsapp, email, boutique, pays, ville, quartier, types, demarrage,
                                          fiche, accords, source)
    values (v_num, case when d ->> 'langue' = 'en' then 'en' else 'fr' end, v_nom, p_phone, v_email, v_boutique,
            coalesce(nullif(public.gm_essai_txt(d ->> 'pays', 60), ''), 'Mali'), v_ville, public.gm_essai_txt(d ->> 'quartier', 120),
            v_types, public.gm_essai_txt(d ->> 'demarrage', 120), v_fiche,
            jsonb_build_object('essai', true, 'conditions', true, 'contact', true, 'signature', v_nom, 'at', now(),
                               'canal', 'whatsapp', 'message_id', left(coalesce(p_msg_id, ''), 200),
                               'versions', jsonb_build_object('essai', '2026-12-21', 'conditions', '2026-12-16', 'donnees', '2026-12-22')),
            'whatsapp')
    returning id into v_id;

    insert into public.gm_alertes (level, rule, title, detail, dedup)
    values ('info', 'essai_demande', 'Nouvelle demande d''essai par WhatsApp : ' || left(v_boutique, 60) || ' (' || left(v_ville, 40) || ')',
            jsonb_build_object('essai_id', v_id, 'numero', v_num, 'types', to_jsonb(v_types), 'source', 'whatsapp'), 'essai:' || v_id)
    on conflict (dedup) do nothing;

    delete from public.gm_essai_wa where phone = p_phone;
    return jsonb_build_object('numero', v_num);
  end if;

  if p_state is null then
    delete from public.gm_essai_wa where phone = p_phone;
    return jsonb_build_object('ok', true);
  end if;
  if octet_length(p_state::text) > 20000 then
    raise exception 'Conversation trop longue.';
  end if;
  insert into public.gm_essai_wa (phone, state, v, last_msg_id, hour_count)
  values (p_phone, p_state, 1, p_msg_id, 1)
  on conflict (phone) do update
    set state = excluded.state, v = public.gm_essai_wa.v + 1, updated_at = now(), paused_until = null,
        last_msg_id = coalesce(excluded.last_msg_id, public.gm_essai_wa.last_msg_id);
  return jsonb_build_object('ok', true);
end;
$$;

-- Eden Dev a écrit au client depuis l'application WhatsApp Business : le robot se tait 24 heures (conversation en cours
-- seulement ; aucune ligne n'est créée pour les autres numéros).
create or replace function public.gm_essai_wa_echo(p_phone text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.gm_essai_wa set paused_until = now() + interval '24 hours' where phone = p_phone;
$$;

revoke all on function public.gm_essai_wa_begin(text, text) from public, anon, authenticated;
revoke all on function public.gm_essai_wa_save(text, int, jsonb, text, jsonb) from public, anon, authenticated;
revoke all on function public.gm_essai_wa_echo(text) from public, anon, authenticated;
grant execute on function public.gm_essai_wa_begin(text, text) to service_role;
grant execute on function public.gm_essai_wa_save(text, int, jsonb, text, jsonb) to service_role;
grant execute on function public.gm_essai_wa_echo(text) to service_role;

-- ───────────────────────────── Console Eden Dev ─────────────────────────────

-- Liste des demandes : la source en plus, et un filtre par source (la Console 1.6 l'appelle sans p_source).
drop function if exists public.gm_console_essais(text, text, text);
create or replace function public.gm_console_essais(p_device text, p_filtre text default 'a_traiter', p_search text default '',
                                                    p_source text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  v_q     text := lower(btrim(coalesce(p_search, '')));
  v_qd    text := regexp_replace(coalesce(p_search, ''), '\D', '', 'g');
  v_src   text := coalesce(p_source, '');
begin
  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) from (
      select e.id, e.numero, e.created_at, e.statut, e.nom, e.boutique, e.ville, e.pays, e.types, e.whatsapp, e.email, e.formule,
             e.demarrage, e.langue, e.source, e.suivi_par_email, e.suivi ->> 'debut' as debut, e.suivi ->> 'fin' as fin,
             s.code as store_code
      from public.gm_demandes_essai e left join public.gm_stores s on s.id = e.store_id
      where case coalesce(p_filtre, 'a_traiter')
              when 'a_traiter' then e.statut = 'nouvelle'
              when 'en_cours' then e.statut in ('contactee', 'installation', 'essai')
              when 'abonnees' then e.statut = 'abonnee'
              when 'perdues' then e.statut = 'perdue'
              else true end
        and (v_src = '' or e.source = v_src)
        and (v_q = '' or lower(e.numero || ' ' || e.nom || ' ' || e.boutique || ' ' || e.ville || ' ' || e.pays || ' ' || e.email
                                || ' ' || coalesce(s.code, '')) like '%' || v_q || '%'
             or (length(v_qd) >= 6 and e.whatsapp like '%' || v_qd || '%'))
      order by e.created_at desc limit 300) x),
    'counts', (select jsonb_build_object(
      'a_traiter', count(*) filter (where statut = 'nouvelle'),
      'en_cours', count(*) filter (where statut in ('contactee', 'installation', 'essai')),
      'abonnees', count(*) filter (where statut = 'abonnee'),
      'perdues', count(*) filter (where statut = 'perdue'),
      'toutes', count(*)) from public.gm_demandes_essai where v_src = '' or source = v_src));
end;
$$;

-- Conversations WhatsApp en cours (pas encore de demande) : numéro, nom et boutique s'ils sont déjà donnés, question.
create or replace function public.gm_console_essais_wa(p_device text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
begin
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'phone', w.phone, 'nom', w.state -> 'answers' ->> 'nom', 'boutique', w.state -> 'answers' ->> 'boutique',
      'ville', w.state -> 'answers' ->> 'ville', 'langue', w.state ->> 'lang', 'step', w.state ->> 'step',
      'pos', (w.state ->> 'pos')::int, 'total', (w.state ->> 'total')::int,
      'created_at', w.created_at, 'updated_at', w.updated_at,
      'paused_until', case when w.paused_until > now() then w.paused_until end) order by w.updated_at desc), '[]'::jsonb)
    from public.gm_essai_wa w
    where w.updated_at > now() - interval '7 days');
end;
$$;

-- pause : robot muet 24 h pour ce numéro ; reprendre : le robot répond de nouveau (au prochain message du client) ;
-- effacer : la conversation et ses réponses sont effacées.
create or replace function public.gm_console_essai_wa_action(p_device text, p_phone text, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  r       public.gm_essai_wa;
begin
  select * into r from public.gm_essai_wa where phone = p_phone for update;
  if not found then
    raise exception 'Cette conversation est déjà terminée ou effacée.';
  end if;
  if p_action = 'pause' then
    update public.gm_essai_wa set paused_until = now() + interval '24 hours', v = v + 1 where phone = p_phone;
  elsif p_action = 'reprendre' then
    update public.gm_essai_wa set paused_until = null, v = v + 1 where phone = p_phone;
  elsif p_action = 'effacer' then
    delete from public.gm_essai_wa where phone = p_phone;
  else
    raise exception 'Action inconnue.';
  end if;
  perform public.gm_admin_log(v_admin,
    case p_action when 'pause' then 'Robot WhatsApp arrêté (24 h)' when 'reprendre' then 'Robot WhatsApp rendu'
                  else 'Conversation WhatsApp d''essai effacée' end,
    '+' || left(p_phone, 5) || '…' || right(p_phone, 2), '', jsonb_build_object('question', r.state ->> 'step'));
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.gm_console_essais(text, text, text, text) from public, anon;
revoke all on function public.gm_console_essais_wa(text) from public, anon;
revoke all on function public.gm_console_essai_wa_action(text, text, text) from public, anon;
grant execute on function public.gm_console_essais(text, text, text, text) to authenticated;
grant execute on function public.gm_console_essais_wa(text) to authenticated;
grant execute on function public.gm_console_essai_wa_action(text, text, text) to authenticated;

-- ───────────────────────────── Effacement automatique ─────────────────────────────

create or replace function public.gm_essai_purge()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.gm_demandes_essai set ip_hash = null where ip_hash is not null and created_at < now() - interval '7 days';
  with d as (
    delete from public.gm_demandes_essai
    where created_at < now() - interval '12 months' and not (statut = 'abonnee' and store_id is not null)
    returning id)
  delete from public.gm_alertes a using d where a.dedup = 'essai:' || d.id;
  delete from public.gm_essai_wa where updated_at < now() - interval '7 days';
end;
$$;
revoke all on function public.gm_essai_purge() from public, anon, authenticated;
