-- GestiMarket : demandes d'essai gratuit (2026-12-21).
--
-- 1. Le site (gestimarket.shop/essai/ et /en/trial/) envoie la demande d'essai et le questionnaire par
--    gm_essai_envoyer, avec la clé publique seulement : la table reste fermée (RLS, aucun droit direct).
--    Anti-spam sans service tiers : champ caché, 20 secondes de saisie au moins, 5 demandes par heure et par adresse
--    IP, 3 par jour et par numéro WhatsApp, 300 par jour en tout. L'adresse IP n'est jamais gardée : seulement une
--    empreinte (avec un sel secret de la base), effacée au bout de 7 jours.
-- 2. Les versions acceptées (conditions de l'essai, conditions d'utilisation, données personnelles) sont fixées ici,
--    côté base : le navigateur ne peut pas les choisir. À mettre à jour quand un de ces textes change.
-- 3. Chaque demande crée une alerte « info » dans la Console Eden Dev ; elle se ferme quand la demande est prise en
--    charge (statut autre que « nouvelle »).
-- 4. Console : liste, fiche, suivi (cadre « Réservé à Eden Dev »), liaison avec la boutique, effacement sur demande
--    (Direction). Rôles : Direction et Assistance. Chaque changement est inscrit au journal de la console.
-- 5. Effacement automatique : 12 mois après la demande, sauf demande aboutie (abonnée et liée à une boutique).

-- ───────────────────────────── Tables ─────────────────────────────

create sequence if not exists public.gm_demandes_essai_seq;
revoke all on sequence public.gm_demandes_essai_seq from public, anon, authenticated;

-- Sel secret des empreintes d'adresse IP (créé dans la base, jamais dans le code).
create table if not exists public.gm_essai_secret (
  id  int primary key default 1 check (id = 1),
  sel text not null default encode(extensions.gen_random_bytes(32), 'hex')
);
insert into public.gm_essai_secret (id) values (1) on conflict (id) do nothing;
alter table public.gm_essai_secret enable row level security;
revoke all on table public.gm_essai_secret from public, anon, authenticated;

create table if not exists public.gm_demandes_essai (
  id              uuid primary key default gen_random_uuid(),
  numero          text not null unique,                       -- ESS-2026-0001
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  langue          text not null default 'fr' check (langue in ('fr', 'en')),
  nom             text not null,
  fonction        text not null default '',
  whatsapp        text not null,                              -- chiffres seulement, indicatif compris s'il est donné
  telephone       text not null default '',
  email           text not null default '',
  boutique        text not null,
  pays            text not null,
  ville           text not null,
  quartier        text not null default '',
  types           text[] not null default '{}',               -- types de commerce cochés (libellés français)
  formule         text not null default '',                   -- formule qui semble bonne au commerçant
  demarrage       text not null default '',                   -- seul, avec l'aide d'Eden Dev à distance, visite
  date_souhaitee  text not null default '',
  fiche           jsonb not null default '[]'::jsonb,         -- [{titre, lignes: [{q, r}]}], libellés français
  accords         jsonb not null,                             -- cases cochées, nom tapé, versions, date
  ip_hash         text,
  statut          text not null default 'nouvelle'
                  check (statut in ('nouvelle', 'contactee', 'installation', 'essai', 'abonnee', 'perdue')),
  suivi           jsonb not null default '{}'::jsonb,         -- cadre « Réservé à Eden Dev »
  suivi_par       uuid,
  suivi_par_email text not null default '',
  store_id        uuid references public.gm_stores (id) on delete set null
);
create index if not exists gm_demandes_essai_at on public.gm_demandes_essai (created_at desc);
create index if not exists gm_demandes_essai_statut on public.gm_demandes_essai (statut, created_at desc);
create index if not exists gm_demandes_essai_ip on public.gm_demandes_essai (ip_hash, created_at) where ip_hash is not null;
create index if not exists gm_demandes_essai_wa on public.gm_demandes_essai (whatsapp, created_at);
alter table public.gm_demandes_essai enable row level security;
revoke all on table public.gm_demandes_essai from public, anon, authenticated;

-- ───────────────────────────── Envoi depuis le site ─────────────────────────────

-- Texte propre : sans caractères de contrôle, espaces resserrés, longueur bornée.
create or replace function public.gm_essai_txt(p text, n int)
returns text
language sql
immutable
set search_path = public
as $$
  select left(btrim(regexp_replace(regexp_replace(coalesce(p, ''), '[\x01-\x08\x0B-\x1F\x7F]', ' ', 'g'), '[ \t]+', ' ', 'g')), n)
$$;

-- Les erreurs sont des codes (essai:…) : la page les traduit en français ou en anglais.
create or replace function public.gm_essai_envoyer(p_demande jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  d          jsonb := coalesce(p_demande, '{}'::jsonb);
  v_ip       inet := public.gm_request_ip();
  v_hash     text;
  v_nom      text := public.gm_essai_txt(d ->> 'nom', 80);
  v_boutique text := public.gm_essai_txt(d ->> 'boutique', 80);
  v_pays     text := public.gm_essai_txt(d ->> 'pays', 60);
  v_ville    text := public.gm_essai_txt(d ->> 'ville', 60);
  v_wa       text := regexp_replace(coalesce(d ->> 'whatsapp', ''), '\D', '', 'g');
  v_tel      text := public.gm_essai_txt(d ->> 'telephone', 30);
  v_email    text := lower(public.gm_essai_txt(d ->> 'email', 120));
  v_sig      text := public.gm_essai_txt(d -> 'accords' ->> 'signature', 80);
  v_duree    numeric := case when coalesce(d ->> 'duree', '') ~ '^\d{1,7}(\.\d+)?$' then (d ->> 'duree')::numeric else 0 end;
  v_types    text[];
  v_fiche    jsonb := case when jsonb_typeof(d -> 'fiche') = 'array' then d -> 'fiche' else '[]'::jsonb end;
  v_num      text;
  v_id       uuid;
begin
  if octet_length(d::text) > 30000 or jsonb_array_length(v_fiche) > 40 then
    raise exception 'essai:longue';
  end if;
  if coalesce(d ->> 'hp', '') <> '' then
    raise exception 'essai:refusee';
  end if;
  if v_duree < 20 then
    raise exception 'essai:rapide';
  end if;

  select coalesce(array_agg(t), '{}') into v_types from (
    select public.gm_essai_txt(x, 60) as t
    from jsonb_array_elements_text(case when jsonb_typeof(d -> 'types') = 'array' then d -> 'types' else '[]'::jsonb end) x
    where btrim(x) <> '' limit 8) s;

  if length(v_nom) < 2 or length(v_boutique) < 2 or length(v_pays) < 2 or length(v_ville) < 2 or cardinality(v_types) = 0 then
    raise exception 'essai:champs';
  end if;
  if length(v_wa) < 8 or length(v_wa) > 15 then
    raise exception 'essai:telephone';
  end if;
  if v_email <> '' and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'essai:email';
  end if;
  if coalesce(d -> 'accords' ->> 'essai', '') <> 'true' or coalesce(d -> 'accords' ->> 'conditions', '') <> 'true'
     or coalesce(d -> 'accords' ->> 'contact', '') <> 'true' or length(v_sig) < 2 then
    raise exception 'essai:accords';
  end if;

  if v_ip is not null then
    v_hash := encode(extensions.digest(host(v_ip) || '|' || (select sel from public.gm_essai_secret where id = 1), 'sha256'), 'hex');
    if (select count(*) from public.gm_demandes_essai where ip_hash = v_hash and created_at > now() - interval '1 hour') >= 5 then
      raise exception 'essai:limite';
    end if;
  end if;
  if (select count(*) from public.gm_demandes_essai where whatsapp = v_wa and created_at > now() - interval '24 hours') >= 3 then
    raise exception 'essai:limite';
  end if;
  if (select count(*) from public.gm_demandes_essai where created_at > now() - interval '24 hours') >= 300 then
    raise exception 'essai:plein';
  end if;

  v_num := 'ESS-' || to_char(now() at time zone 'UTC', 'YYYY') || '-' || lpad(nextval('public.gm_demandes_essai_seq')::text, 4, '0');
  insert into public.gm_demandes_essai (numero, langue, nom, fonction, whatsapp, telephone, email, boutique, pays, ville, quartier,
                                        types, formule, demarrage, date_souhaitee, fiche, accords, ip_hash)
  values (v_num, case when d ->> 'langue' = 'en' then 'en' else 'fr' end, v_nom, public.gm_essai_txt(d ->> 'fonction', 80), v_wa, v_tel,
          v_email, v_boutique, v_pays, v_ville, public.gm_essai_txt(d ->> 'quartier', 120), v_types,
          public.gm_essai_txt(d ->> 'formule', 40), public.gm_essai_txt(d ->> 'demarrage', 120),
          public.gm_essai_txt(d ->> 'date_souhaitee', 60), v_fiche,
          jsonb_build_object('essai', true, 'conditions', true, 'contact', true, 'signature', v_sig, 'at', now(),
                             'versions', jsonb_build_object('essai', '2026-12-21', 'conditions', '2026-12-16', 'donnees', '2026-12-21')),
          v_hash)
  returning id into v_id;

  insert into public.gm_alertes (level, rule, title, detail, dedup)
  values ('info', 'essai_demande', 'Nouvelle demande d''essai : ' || left(v_boutique, 60) || ' (' || left(v_ville, 40) || ')',
          jsonb_build_object('essai_id', v_id, 'numero', v_num, 'types', to_jsonb(v_types)), 'essai:' || v_id)
  on conflict (dedup) do nothing;

  return jsonb_build_object('numero', v_num);
end;
$$;
revoke all on function public.gm_essai_envoyer(jsonb) from public;
grant execute on function public.gm_essai_envoyer(jsonb) to anon, authenticated;
revoke all on function public.gm_essai_txt(text, int) from public, anon, authenticated;

-- ───────────────────────────── Console Eden Dev ─────────────────────────────

create or replace function public.gm_console_essais(p_device text, p_filtre text default 'a_traiter', p_search text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  v_q     text := lower(btrim(coalesce(p_search, '')));
  v_qd    text := regexp_replace(coalesce(p_search, ''), '\D', '', 'g');
begin
  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) from (
      select e.id, e.numero, e.created_at, e.statut, e.nom, e.boutique, e.ville, e.pays, e.types, e.whatsapp, e.email, e.formule,
             e.demarrage, e.langue, e.suivi_par_email, e.suivi ->> 'debut' as debut, e.suivi ->> 'fin' as fin, s.code as store_code
      from public.gm_demandes_essai e left join public.gm_stores s on s.id = e.store_id
      where case coalesce(p_filtre, 'a_traiter')
              when 'a_traiter' then e.statut = 'nouvelle'
              when 'en_cours' then e.statut in ('contactee', 'installation', 'essai')
              when 'abonnees' then e.statut = 'abonnee'
              when 'perdues' then e.statut = 'perdue'
              else true end
        and (v_q = '' or lower(e.numero || ' ' || e.nom || ' ' || e.boutique || ' ' || e.ville || ' ' || e.pays || ' ' || e.email
                                || ' ' || coalesce(s.code, '')) like '%' || v_q || '%'
             or (length(v_qd) >= 6 and e.whatsapp like '%' || v_qd || '%'))
      order by e.created_at desc limit 300) x),
    'counts', (select jsonb_build_object(
      'a_traiter', count(*) filter (where statut = 'nouvelle'),
      'en_cours', count(*) filter (where statut in ('contactee', 'installation', 'essai')),
      'abonnees', count(*) filter (where statut = 'abonnee'),
      'perdues', count(*) filter (where statut = 'perdue'),
      'toutes', count(*)) from public.gm_demandes_essai));
end;
$$;

create or replace function public.gm_console_essai(p_device text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  e       public.gm_demandes_essai;
  v_wa8   text;
begin
  select * into e from public.gm_demandes_essai where id = p_id;
  if not found then
    raise exception 'Demande introuvable (peut-être effacée).';
  end if;
  v_wa8 := right(e.whatsapp, 8);
  return jsonb_build_object(
    'demande', to_jsonb(e) - 'ip_hash',
    'store', (select jsonb_build_object('id', s.id, 'code', s.code, 'name', s.name, 'city', s.city, 'status', s.status)
              from public.gm_stores s where s.id = e.store_id),
    'suggestions', (select coalesce(jsonb_agg(jsonb_build_object('code', s.code, 'name', s.name, 'city', s.city, 'created_at', s.created_at)
                                              order by s.created_at desc), '[]'::jsonb)
                    from public.gm_stores s
                    where e.store_id is null and s.created_at > e.created_at - interval '30 days'
                      and ((e.email <> '' and lower(s.email) = e.email)
                        or (length(v_wa8) = 8 and right(regexp_replace(coalesce(s.phone, ''), '\D', '', 'g'), 8) = v_wa8))),
    'historique', (select coalesce(jsonb_agg(jsonb_build_object('at', j.at, 'email', j.email, 'action', j.action, 'detail', j.detail)
                                             order by j.at desc), '[]'::jsonb)
                   from (select * from public.gm_admin_journal where target like e.numero || '%' order by at desc limit 50) j),
    'can_delete', v_admin.role = 'direction');
end;
$$;

-- Suivi : statut, cadre « Réservé à Eden Dev » (clés connues seulement), boutique liée (code GM-…, vide = retirer).
create or replace function public.gm_console_essai_suivi(p_device text, p_id uuid, p_statut text, p_suivi jsonb, p_store_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin  public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  e        public.gm_demandes_essai;
  v_suivi  jsonb := '{}'::jsonb;
  v_key    text;
  v_debut  date;
  v_store  uuid;
  v_code   text := upper(btrim(coalesce(p_store_code, '')));
begin
  if p_statut not in ('nouvelle', 'contactee', 'installation', 'essai', 'abonnee', 'perdue') then
    raise exception 'Statut inconnu.';
  end if;
  select * into e from public.gm_demandes_essai where id = p_id for update;
  if not found then
    raise exception 'Demande introuvable (peut-être effacée).';
  end if;

  foreach v_key in array array['serveur', 'appareils', 'produits', 'formule_conseillee', 'debut', 'appel_j3', 'rappel', 'resultat', 'notes'] loop
    if coalesce(p_suivi ->> v_key, '') <> '' then
      v_suivi := v_suivi || jsonb_build_object(v_key, public.gm_essai_txt(p_suivi ->> v_key, case when v_key = 'notes' then 4000 else 200 end));
    end if;
  end loop;
  if v_suivi ? 'debut' then
    begin
      v_debut := (v_suivi ->> 'debut')::date;
      v_suivi := v_suivi || jsonb_build_object('debut', v_debut::text, 'fin', (v_debut + 14)::text);
    exception when others then
      raise exception 'Date de début de l''essai invalide (AAAA-MM-JJ).';
    end;
  end if;

  v_store := e.store_id;
  if p_store_code is not null then
    if v_code = '' then
      v_store := null;
    else
      select id into v_store from public.gm_stores where upper(code) = v_code;
      if not found then
        raise exception 'Boutique % introuvable.', v_code;
      end if;
    end if;
  end if;

  update public.gm_demandes_essai
     set statut = p_statut, suivi = v_suivi, store_id = v_store, updated_at = now(),
         suivi_par = coalesce(suivi_par, v_admin.user_id),
         suivi_par_email = case when suivi_par is null then v_admin.email else suivi_par_email end
   where id = p_id;

  if p_statut <> 'nouvelle' then
    update public.gm_alertes set resolved_at = now() where dedup = 'essai:' || p_id and resolved_at is null;
  end if;

  perform public.gm_admin_log(v_admin, 'Demande d''essai suivie', e.numero || ' · ' || e.boutique, '',
    jsonb_build_object('statut', case when e.statut = p_statut then p_statut else e.statut || ' → ' || p_statut end,
                       'boutique', case when v_store is distinct from e.store_id then coalesce(nullif(v_code, ''), 'retirée') end));
  return jsonb_build_object('ok', true);
end;
$$;

-- Effacement à la demande du commerçant (droit à l'effacement) : Direction seulement, motif obligatoire.
create or replace function public.gm_console_essai_effacer(p_device text, p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin  public.gm_admins := public.gm_admin_ctx(p_device, array['direction']);
  v_reason text := public.gm_admin_reason(p_reason);
  e        public.gm_demandes_essai;
begin
  delete from public.gm_demandes_essai where id = p_id returning * into e;
  if not found then
    raise exception 'Demande introuvable (peut-être déjà effacée).';
  end if;
  delete from public.gm_alertes where dedup = 'essai:' || p_id;
  perform public.gm_admin_log(v_admin, 'Demande d''essai effacée', e.numero || ' · ' || e.boutique, v_reason, '{}'::jsonb);
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.gm_console_essais(text, text, text) from public, anon;
revoke all on function public.gm_console_essai(text, uuid) from public, anon;
revoke all on function public.gm_console_essai_suivi(text, uuid, text, jsonb, text) from public, anon;
revoke all on function public.gm_console_essai_effacer(text, uuid, text) from public, anon;
grant execute on function public.gm_console_essais(text, text, text) to authenticated;
grant execute on function public.gm_console_essai(text, uuid) to authenticated;
grant execute on function public.gm_console_essai_suivi(text, uuid, text, jsonb, text) to authenticated;
grant execute on function public.gm_console_essai_effacer(text, uuid, text) to authenticated;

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
end;
$$;
revoke all on function public.gm_essai_purge() from public, anon, authenticated;

select cron.schedule('gm-essai-purge', '41 3 * * *', 'select public.gm_essai_purge()');
