-- Console Eden Dev 1.3 — récupération par e-mail de la vérification à 2 étapes (téléphone perdu).
--   Sur l'écran du code à 6 chiffres : « Je n'ai plus mon téléphone ». Conditions :
--     - session ouverte avec le mot de passe (étape 1 faite) ;
--     - appareil déjà autorisé par la Direction (jeton d'appareil de la console) ;
--     - code reçu par e-mail : Supabase Auth l'envoie (« Reauthentication », GET /auth/v1/reauthenticate) à l'adresse du
--       compte, par le même SMTP que les autres e-mails (Resend). Supabase garde seulement son empreinte :
--       SHA-224(e-mail + code) dans auth.users.reauthentication_token (et auth.one_time_tokens).
--   Code juste (15 minutes au plus, 5 essais par heure) : les codes à 2 étapes du compte sont retirés, les autres
--   sessions fermées ; la console fait aussitôt créer un nouveau code (QR). Journal d'Eden Dev + alerte critique.
-- Fichier rejouable.

create table if not exists public.gm_admin_recovery_tries (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  at timestamptz not null default now(),
  ok boolean not null default false
);
alter table public.gm_admin_recovery_tries enable row level security;
revoke all on table public.gm_admin_recovery_tries from anon, authenticated;
create index if not exists gm_admin_recovery_tries_user on public.gm_admin_recovery_tries (user_id, at);

-- Administrateur actif, sur un appareil autorisé, connecté avec son mot de passe (sans exiger la 2ᵉ étape).
create or replace function public.gm_admin_recovery_ctx(p_device text)
returns public.gm_admins
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins;
  v_dev   public.gm_admin_devices;
begin
  if auth.uid() is null then
    raise exception 'Connectez-vous à la console.';
  end if;
  select * into v_admin from public.gm_admins where user_id = auth.uid() and active;
  if not found then
    raise exception 'Ce compte n''est pas administrateur Eden Dev.';
  end if;
  select * into v_dev from public.gm_admin_devices
  where token_hash = public.gm_admin_token_hash(p_device) and user_id = v_admin.user_id;
  if not found or v_dev.status <> 'approved' or length(coalesce(p_device, '')) < 32 then
    raise exception 'La récupération par e-mail ne marche que sur un appareil déjà autorisé de la console.';
  end if;
  if not exists (select 1 from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) e where e ->> 'method' = 'password') then
    raise exception 'Reconnectez-vous avec votre mot de passe, puis redemandez le code.';
  end if;
  if (select count(*) from public.gm_admin_recovery_tries
       where user_id = v_admin.user_id and not ok and at > now() - interval '1 hour') >= 5 then
    raise exception 'Trop de codes faux : réessayez dans une heure.';
  end if;
  return v_admin;
end;
$$;

-- Avant l'envoi du code : la récupération est-elle permise ici ? Rend l'adresse (masquée) où le code partira.
create or replace function public.gm_console_recovery_check(p_device text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_recovery_ctx(p_device);
  v_email text := lower(coalesce((select email from auth.users where id = v_admin.user_id), ''));
begin
  if v_email = '' then
    raise exception 'Ce compte n''a pas d''adresse e-mail : demandez à un autre membre de la Direction.';
  end if;
  return jsonb_build_object('ok', true,
    'email', left(split_part(v_email, '@', 1), 2) || '…@' || split_part(v_email, '@', 2));
end;
$$;

-- Code reçu par e-mail : s'il est juste, les codes à 2 étapes du compte sont retirés.
-- Un code faux ne lève pas d'erreur (l'essai doit rester compté) : { ok: false, message }.
create or replace function public.gm_console_recovery_finish(p_device text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_recovery_ctx(p_device);
  v_code  text := regexp_replace(coalesce(p_code, ''), '\D', '', 'g');
  v_user  auth.users;
  v_hash  text;
  v_ok    boolean;
  v_n     int;
  v_sess  uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_dev   text;
begin
  if length(v_code) < 6 or length(v_code) > 10 then
    return jsonb_build_object('ok', false, 'message', 'Tapez le code reçu par e-mail.');
  end if;
  select * into v_user from auth.users where id = v_admin.user_id;
  v_hash := encode(extensions.digest(lower(coalesce(v_user.email, '')) || v_code, 'sha224'), 'hex');
  v_ok := (coalesce(v_user.reauthentication_token, '') = v_hash and v_user.reauthentication_sent_at > now() - interval '15 minutes')
       or exists (select 1 from auth.one_time_tokens t
                  where t.user_id = v_user.id and t.token_type = 'reauthentication_token' and t.token_hash = v_hash
                    and t.created_at > (now() at time zone 'utc') - interval '15 minutes');
  insert into public.gm_admin_recovery_tries (user_id, ok) values (v_user.id, v_ok);
  if not v_ok then
    return jsonb_build_object('ok', false, 'message', 'Code faux ou trop ancien (15 minutes) : vérifiez l''e-mail, ou redemandez un code.');
  end if;

  -- Code utilisé une seule fois.
  update auth.users set reauthentication_token = '', reauthentication_sent_at = null where id = v_user.id;
  delete from auth.one_time_tokens where user_id = v_user.id and token_type = 'reauthentication_token';
  -- Codes à 2 étapes retirés (journal des comptes : « par » = e-mail), autres sessions fermées.
  perform set_config('gm.mfa_reset_by', 'récupération par e-mail', true);
  delete from auth.mfa_factors where user_id = v_user.id;
  get diagnostics v_n = row_count;
  delete from auth.sessions where user_id = v_user.id and id is distinct from v_sess;
  select coalesce(nullif(label, ''), platform) into v_dev from public.gm_admin_devices
  where token_hash = public.gm_admin_token_hash(p_device) and user_id = v_user.id;

  perform public.gm_admin_log(v_admin, 'Vérification à 2 étapes retirée par e-mail', v_admin.email,
    'Téléphone perdu : code reçu par e-mail', jsonb_build_object('codes_retires', v_n, 'appareil', v_dev));
  insert into public.gm_alertes (level, rule, title, detail, user_id, login, dedup)
  values ('critique', 'console_recuperation_email',
          'Console : vérification à 2 étapes retirée par e-mail (' || v_admin.email || ')',
          jsonb_build_object('codes_retires', v_n, 'appareil', v_dev, 'conseil', 'Si ce n''est pas vous : changez le mot de passe de la console et de la boîte e-mail, puis retirez l''appareil dans Équipe et appareils.'),
          v_user.id, v_admin.email, 'rc:' || gen_random_uuid())
  on conflict (dedup) do nothing;
  return jsonb_build_object('ok', true, 'codes_retires', v_n);
end;
$$;

revoke all on function public.gm_admin_recovery_ctx(text) from public, anon, authenticated;
revoke all on function public.gm_console_recovery_check(text) from public, anon;
grant execute on function public.gm_console_recovery_check(text) to authenticated;
revoke all on function public.gm_console_recovery_finish(text, text) from public, anon;
grant execute on function public.gm_console_recovery_finish(text, text) to authenticated;

notify pgrst, 'reload schema';
