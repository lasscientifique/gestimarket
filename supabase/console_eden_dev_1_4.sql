-- Console Eden Dev 1.4 + GestiMarket 0.37 : liens de téléchargement personnels.
--
-- Eden Dev (rôles Direction et Assistance) prépare un lien pour une boutique (GM-…) ou un futur client :
--   https://gestimarket.shop/t/?c=K7P29XQM — page « Préparé par Eden Dev pour <boutique> » avec Windows et/ou
--   Android, valable 30 jours (1 à 90), annulable. Les fichiers restent ceux, signés, des versions publiées sur
--   GitHub ; la base ne garde que le lien, son suivi (ouvert, téléchargements) et le journal.
-- Envoi : WhatsApp depuis le numéro d'Eden Dev (file gm_wa_notices, envoyée par « gm-cartes » dès que le
-- destinataire a écrit dans les 24 heures), e-mail par « gm-liens » (Resend), ou message copié.
-- Page publique (anon) : gm_link_open / gm_link_download, qui ne montrent que le nom choisi et les fichiers.

create extension if not exists pgcrypto with schema extensions;

insert into public.gm_config (key, value) values ('site_url', 'https://gestimarket.shop')
on conflict (key) do nothing;

create table if not exists public.gm_download_links (
  id               uuid primary key default gen_random_uuid(),
  code             text not null unique check (code ~ '^[A-HJ-NP-Z2-9]{8}$'),
  store_id         uuid references public.gm_stores(id) on delete set null,
  name             text not null check (length(name) between 2 and 80),
  phone            text not null default '' check (phone = '' or phone ~ '^[0-9]{8,15}$'),
  email            text not null default '' check (email = '' or email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  kinds            text[] not null check (kinds <@ array['windows', 'android']::text[] and cardinality(kinds) between 1 and 2),
  created_at       timestamptz not null default now(),
  created_by       uuid,
  created_by_email text not null default '',
  expires_at       timestamptz not null,
  revoked_at       timestamptz,
  revoke_reason    text not null default '',
  opened_count     integer not null default 0,
  first_opened_at  timestamptz,
  last_opened_at   timestamptz,
  windows_count    integer not null default 0,
  android_count    integer not null default 0,
  last_download_at timestamptz,
  email_status     text not null default '' check (email_status in ('', 'sent', 'failed')),
  email_sent_at    timestamptz,
  email_error      text not null default ''
);
create index if not exists gm_download_links_store on public.gm_download_links (store_id);
create index if not exists gm_download_links_created on public.gm_download_links (created_at desc);
alter table public.gm_download_links enable row level security;
revoke all on table public.gm_download_links from public, anon, authenticated;

-- Messages WhatsApp : le lien de téléchargement rejoint la file des messages aux clients.
alter table public.gm_wa_notices drop constraint if exists gm_wa_notices_kind_check;
alter table public.gm_wa_notices add constraint gm_wa_notices_kind_check
  check (kind in ('annulation', 'lien_paiement', 'telechargement'));
alter table public.gm_wa_notices add column if not exists link_id uuid references public.gm_download_links(id) on delete set null;
create index if not exists gm_wa_notices_link on public.gm_wa_notices (link_id);

-- Code de 8 caractères sans lettres ambiguës (ni I, O, 0, 1).
create or replace function public.gm_link_new_code()
returns text
language plpgsql
volatile
set search_path = public, extensions
as $$
declare
  v_alpha constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea;
  v_code  text;
begin
  loop
    v_bytes := extensions.gen_random_bytes(8);
    v_code := '';
    for i in 0..7 loop
      v_code := v_code || substr(v_alpha, (get_byte(v_bytes, i) % 32) + 1, 1);
    end loop;
    exit when not exists (select 1 from public.gm_download_links where code = v_code);
  end loop;
  return v_code;
end;
$$;

create or replace function public.gm_link_url(p_code text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select rtrim(coalesce(nullif((select value from public.gm_config where key = 'site_url'), ''), 'https://gestimarket.shop'), '/')
         || '/t/?c=' || p_code
$$;

-- Message envoyé (WhatsApp, e-mail) ou copié par la console.
create or replace function public.gm_link_message(p_link public.gm_download_links)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select E'GestiMarket · Eden Dev\n\n'
      || 'Bonjour ' || p_link.name || E', voici votre lien pour installer GestiMarket, préparé par Eden Dev :\n'
      || public.gm_link_url(p_link.code) || E'\n\n'
      || case when 'windows' = any (p_link.kinds) then E'• Windows : le logiciel pour le PC de la boutique.\n' else '' end
      || case when 'android' = any (p_link.kinds) then E'• Android : l''application pour les téléphones et tablettes.\n' else '' end
      || 'Lien valable jusqu''au ' || to_char(p_link.expires_at at time zone 'UTC', 'DD/MM/YYYY') || E'.\n\n'
      || 'Une question ? Répondez simplement à ce message.'
$$;

create or replace function public.gm_link_json(p_link public.gm_download_links)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_link.id, 'code', p_link.code, 'url', public.gm_link_url(p_link.code), 'name', p_link.name,
    'store_id', p_link.store_id, 'store_code', (select code from public.gm_stores where id = p_link.store_id),
    'phone', p_link.phone, 'email', p_link.email, 'kinds', to_jsonb(p_link.kinds),
    'created_at', p_link.created_at, 'created_by_email', p_link.created_by_email, 'expires_at', p_link.expires_at,
    'revoked_at', p_link.revoked_at, 'revoke_reason', p_link.revoke_reason,
    'status', case when p_link.revoked_at is not null then 'revoked' when p_link.expires_at <= now() then 'expired' else 'active' end,
    'opened_count', p_link.opened_count, 'first_opened_at', p_link.first_opened_at, 'last_opened_at', p_link.last_opened_at,
    'windows_count', p_link.windows_count, 'android_count', p_link.android_count, 'last_download_at', p_link.last_download_at,
    'email_status', p_link.email_status, 'email_sent_at', p_link.email_sent_at, 'email_error', p_link.email_error,
    'whatsapp', (select jsonb_build_object('status', n.status, 'sent_at', n.sent_at, 'error', n.last_error, 'created_at', n.created_at)
                   from public.gm_wa_notices n where n.link_id = p_link.id order by n.created_at desc limit 1),
    'message', public.gm_link_message(p_link))
$$;

-- ───────────────────────────── Console (Direction, Assistance) ─────────────────────────────

create or replace function public.gm_console_links(p_device text, p_search text default '', p_store_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  v_q     text := '%' || lower(trim(coalesce(p_search, ''))) || '%';
begin
  return coalesce((
    select jsonb_agg(public.gm_link_json(l) order by l.created_at desc)
    from public.gm_download_links l
    where l.id in (select k.id from public.gm_download_links k
                   left join public.gm_stores s on s.id = k.store_id
                   where (p_store_id is null or k.store_id = p_store_id)
                     and (v_q = '%%' or lower(k.name) like v_q or k.phone like v_q or lower(k.email) like v_q
                          or lower(k.code) like v_q or lower(coalesce(s.code, '')) like v_q)
                   order by k.created_at desc limit 200)), '[]'::jsonb);
end;
$$;

-- Nouveau lien. Boutique choisie : nom, téléphone et e-mail repris de la boutique s'ils ne sont pas donnés.
-- p_whatsapp : message mis dans la file WhatsApp (parti tout de suite si le destinataire a écrit dans les 24 h).
create or replace function public.gm_console_link_create(p_device text, p_store_id uuid, p_name text, p_phone text, p_email text,
                                                         p_kinds text[], p_days int default 30, p_whatsapp boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  v_store public.gm_stores;
  v_name  text := trim(coalesce(p_name, ''));
  v_phone text := public.gm_phone_digits(p_phone);
  v_email text := lower(trim(coalesce(p_email, '')));
  v_kinds text[] := array(select distinct k from unnest(coalesce(p_kinds, array[]::text[])) k order by k desc);
  v_link  public.gm_download_links;
begin
  if p_store_id is not null then
    select * into v_store from public.gm_stores where id = p_store_id;
    if not found then
      raise exception 'Boutique inconnue.';
    end if;
    if v_name = '' then v_name := coalesce(nullif(trim(v_store.name), ''), v_store.code); end if;
    if v_phone = '' then
      v_phone := public.gm_phone_digits(coalesce(nullif(v_store.phone, ''), (select phone from auth.users where id = v_store.owner_id), ''));
    end if;
    if v_email = '' then
      v_email := lower(trim(coalesce(nullif(v_store.email, ''), (select email from auth.users where id = v_store.owner_id), '')));
    end if;
  end if;
  if length(v_name) < 2 or length(v_name) > 80 then
    raise exception 'Nom de la boutique ou du client : de 2 à 80 caractères.';
  end if;
  if v_phone <> '' and v_phone !~ '^[0-9]{8,15}$' then
    raise exception 'Numéro WhatsApp invalide (8 chiffres au Mali, ou avec l''indicatif).';
  end if;
  if v_email <> '' and v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Adresse e-mail invalide.';
  end if;
  if cardinality(v_kinds) = 0 or not (v_kinds <@ array['windows', 'android']::text[]) then
    raise exception 'Choisissez Windows, Android, ou les deux.';
  end if;
  if coalesce(p_days, 0) < 1 or p_days > 90 then
    raise exception 'Validité du lien : de 1 à 90 jours.';
  end if;
  if p_whatsapp and v_phone = '' then
    raise exception 'Numéro WhatsApp manquant pour l''envoi.';
  end if;
  insert into public.gm_download_links (code, store_id, name, phone, email, kinds, created_by, created_by_email, expires_at)
  values (public.gm_link_new_code(), p_store_id, v_name, v_phone, v_email, v_kinds, v_admin.user_id, v_admin.email,
          now() + make_interval(days => p_days))
  returning * into v_link;
  if p_whatsapp then
    insert into public.gm_wa_notices (kind, phone, body, store_id, link_id, created_by_email)
    values ('telechargement', v_phone, public.gm_link_message(v_link), p_store_id, v_link.id, v_admin.email);
  end if;
  perform public.gm_admin_log(v_admin, 'Lien de téléchargement créé', coalesce(v_store.code, v_name), '',
    jsonb_build_object('code', v_link.code, 'kinds', to_jsonb(v_kinds), 'days', p_days, 'whatsapp', p_whatsapp,
                       'email', v_email <> ''));
  return public.gm_link_json(v_link)
      || jsonb_build_object('window_open', v_phone <> '' and public.gm_whatsapp_window_open(v_phone));
end;
$$;

-- Envoyer (ou renvoyer) le lien par WhatsApp.
create or replace function public.gm_console_link_whatsapp(p_device text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  v_link  public.gm_download_links;
begin
  select * into v_link from public.gm_download_links where id = p_id;
  if not found then
    raise exception 'Lien inconnu.';
  end if;
  if v_link.revoked_at is not null or v_link.expires_at <= now() then
    raise exception 'Ce lien est annulé ou expiré : créez-en un nouveau.';
  end if;
  if v_link.phone = '' then
    raise exception 'Pas de numéro WhatsApp pour ce lien.';
  end if;
  update public.gm_wa_notices set status = 'cancelled' where link_id = v_link.id and status = 'waiting';
  insert into public.gm_wa_notices (kind, phone, body, store_id, link_id, created_by_email)
  values ('telechargement', v_link.phone, public.gm_link_message(v_link), v_link.store_id, v_link.id, v_admin.email);
  perform public.gm_admin_log(v_admin, 'Lien de téléchargement envoyé par WhatsApp', v_link.code, '', '{}'::jsonb);
  return public.gm_link_json(v_link) || jsonb_build_object('window_open', public.gm_whatsapp_window_open(v_link.phone));
end;
$$;

create or replace function public.gm_console_link_revoke(p_device text, p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin  public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  v_reason text := public.gm_admin_reason(p_reason);
  v_link   public.gm_download_links;
begin
  update public.gm_download_links set revoked_at = now(), revoke_reason = v_reason
   where id = p_id and revoked_at is null
  returning * into v_link;
  if not found then
    raise exception 'Lien inconnu ou déjà annulé.';
  end if;
  update public.gm_wa_notices set status = 'cancelled' where link_id = v_link.id and status = 'waiting';
  perform public.gm_admin_log(v_admin, 'Lien de téléchargement annulé', v_link.code, v_reason, '{}'::jsonb);
  return public.gm_link_json(v_link);
end;
$$;

-- E-mail (fonction « gm-liens », au nom de l'administrateur connecté) : ce qu'il faut envoyer.
create or replace function public.gm_console_link_email(p_device text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  v_link  public.gm_download_links;
begin
  select * into v_link from public.gm_download_links where id = p_id;
  if not found then
    raise exception 'Lien inconnu.';
  end if;
  if v_link.revoked_at is not null or v_link.expires_at <= now() then
    raise exception 'Ce lien est annulé ou expiré : créez-en un nouveau.';
  end if;
  if v_link.email = '' then
    raise exception 'Pas d''adresse e-mail pour ce lien.';
  end if;
  perform public.gm_admin_log(v_admin, 'Lien de téléchargement envoyé par e-mail', v_link.code, '', '{}'::jsonb);
  return jsonb_build_object('id', v_link.id, 'email', v_link.email, 'name', v_link.name, 'url', public.gm_link_url(v_link.code),
                            'kinds', to_jsonb(v_link.kinds), 'expires_at', v_link.expires_at, 'message', public.gm_link_message(v_link),
                            'store_code', (select code from public.gm_stores where id = v_link.store_id));
end;
$$;

-- Résultat de l'envoi de l'e-mail (fonction « gm-liens » seulement).
create or replace function public.gm_link_email_result(p_id uuid, p_ok boolean, p_error text default '')
returns void
language sql
security definer
set search_path = public
as $$
  update public.gm_download_links
     set email_status = case when p_ok then 'sent' else 'failed' end,
         email_sent_at = case when p_ok then now() else email_sent_at end,
         email_error = case when p_ok then '' else left(coalesce(p_error, ''), 300) end
   where id = p_id;
$$;

-- ───────────────────────────── Page publique du lien (sans compte) ─────────────────────────────

create or replace function public.gm_link_open(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_link public.gm_download_links;
begin
  select * into v_link from public.gm_download_links where code = upper(trim(coalesce(p_code, '')));
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'unknown');
  end if;
  if v_link.revoked_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'revoked');
  end if;
  if v_link.expires_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'expired', 'name', v_link.name);
  end if;
  update public.gm_download_links
     set opened_count = opened_count + 1, first_opened_at = coalesce(first_opened_at, now()), last_opened_at = now()
   where id = v_link.id;
  return jsonb_build_object('ok', true, 'name', v_link.name, 'store_code', (select code from public.gm_stores where id = v_link.store_id),
                            'kinds', to_jsonb(v_link.kinds), 'expires_at', v_link.expires_at);
end;
$$;

create or replace function public.gm_link_download(p_code text, p_kind text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_kind not in ('windows', 'android') then
    return jsonb_build_object('ok', false);
  end if;
  update public.gm_download_links
     set windows_count = windows_count + case when p_kind = 'windows' then 1 else 0 end,
         android_count = android_count + case when p_kind = 'android' then 1 else 0 end,
         last_download_at = now()
   where code = upper(trim(coalesce(p_code, ''))) and revoked_at is null and expires_at > now() and p_kind = any (kinds);
  return jsonb_build_object('ok', found);
end;
$$;

-- Droits : rien par défaut ; console pour les comptes connectés (contrôle dans gm_admin_ctx) ; page publique
-- pour tous ; résultat de l'e-mail pour la fonction serveur seulement.
revoke all on function public.gm_link_new_code() from public, anon, authenticated;
revoke all on function public.gm_link_url(text) from public, anon, authenticated;
revoke all on function public.gm_link_message(public.gm_download_links) from public, anon, authenticated;
revoke all on function public.gm_link_json(public.gm_download_links) from public, anon, authenticated;
revoke all on function public.gm_console_links(text, text, uuid) from public, anon;
revoke all on function public.gm_console_link_create(text, uuid, text, text, text, text[], int, boolean) from public, anon;
revoke all on function public.gm_console_link_whatsapp(text, uuid) from public, anon;
revoke all on function public.gm_console_link_revoke(text, uuid, text) from public, anon;
revoke all on function public.gm_console_link_email(text, uuid) from public, anon;
revoke all on function public.gm_link_email_result(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.gm_console_links(text, text, uuid) to authenticated;
grant execute on function public.gm_console_link_create(text, uuid, text, text, text, text[], int, boolean) to authenticated;
grant execute on function public.gm_console_link_whatsapp(text, uuid) to authenticated;
grant execute on function public.gm_console_link_revoke(text, uuid, text) to authenticated;
grant execute on function public.gm_console_link_email(text, uuid) to authenticated;
grant execute on function public.gm_link_email_result(uuid, boolean, text) to service_role;
revoke all on function public.gm_link_open(text) from public;
revoke all on function public.gm_link_download(text, text) from public;
grant execute on function public.gm_link_open(text) to anon, authenticated;
grant execute on function public.gm_link_download(text, text) to anon, authenticated;
