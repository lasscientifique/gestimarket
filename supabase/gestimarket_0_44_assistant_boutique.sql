-- GestiMarket 0.44 — « Assistant boutique » : crédits, recharges, plafonds et tarif de l'aide par intelligence
-- artificielle. À exécuter après gestimarket_0_35.sql et console_eden_dev_1_4.sql.
--
--   - L'appareil serveur de la boutique appelle la fonction « gm-ai » avec son jeton d'appareil (0.27) ; « gm-ai »
--     (service_role) est seule à pouvoir utiliser les fonctions gm_ai_* ci-dessous. La clé d'Anthropic est un secret
--     de cette fonction : elle n'est ni dans la base, ni dans l'application.
--   - Une demande est débitée AVANT l'appel à l'IA et rendue si elle rate (gm_ai_end « free » ou « failed »).
--   - Crédits inclus : remis à zéro le 1er du mois. Crédits achetés : valables 12 mois, les plus anciens d'abord.
--   - Eden Dev garde le nombre de crédits, le type de demande et le coût. Jamais les questions, photos ou réponses.
--   - Tout est réglable dans la Console sans nouvelle version : tarif, crédits inclus, recharges, modèles, plafonds.
--   - Coupé au départ (ai_enabled = false).
-- Fichier rejouable ; rejouer ensuite gestimarket_assistant_pilotes.sql, qui remplace quatre de ses fonctions.

insert into public.gm_config (key, value) values
  ('ai_enabled', 'false'),
  -- Crédits par type de demande.
  ('ai_costs', '{"question":1,"photo":4,"invoice":8,"plan":8}'),
  -- Crédits inclus par mois selon la formule ; « trial » : offerts une seule fois pendant l'essai gratuit.
  ('ai_included', '{"starter":0,"pro":100,"business":400,"trial":20}'),
  -- Recharges : prix en FCFA et crédits.
  ('ai_packs', '[{"price":1000,"credits":40},{"price":2500,"credits":110},{"price":5000,"credits":240}]'),
  -- Modèle et effort par type de demande : choisis par l'essai comparé du 24/12/2026 (essais/assistant).
  ('ai_models', '{"question":{"model":"claude-haiku-5-5","effort":"medium"},"photo":{"model":"claude-haiku-5-5","effort":"medium"},"invoice":{"model":"claude-haiku-5-5","effort":"high"},"plan":{"model":"claude-haiku-5-5","effort":"medium"}}'),
  ('ai_store_hour', '60'),        -- demandes par boutique et par heure
  ('ai_store_day', '200'),        -- crédits par boutique et par jour
  ('ai_day_cap', '2000'),         -- crédits par jour, toutes les boutiques
  ('ai_month_usd', '5')           -- dépense mensuelle chez Anthropic (dollars) : au-delà, l'assistant s'arrête
on conflict (key) do nothing;

-- ───────────────────────────── Tables (aucune politique : fonctions seulement) ─────────────────────────────

-- Crédits achetés ou offerts, avec leur date de fin.
create table if not exists public.gm_ai_lots (
  id         bigint generated always as identity primary key,
  store_id   uuid not null references public.gm_stores(id) on delete cascade,
  source     text not null check (source in ('trial', 'voucher', 'payment', 'gift')),
  credits    int  not null check (credits > 0),
  remaining  int  not null check (remaining >= 0 and remaining <= credits),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists gm_ai_lots_store on public.gm_ai_lots(store_id, expires_at);
-- Les crédits d'essai ne sont donnés qu'une fois.
create unique index if not exists gm_ai_lots_trial on public.gm_ai_lots(store_id) where source = 'trial';

-- Crédits inclus déjà utilisés, par mois.
create table if not exists public.gm_ai_months (
  store_id uuid not null references public.gm_stores(id) on delete cascade,
  month    date not null,
  used     int  not null default 0 check (used >= 0),
  primary key (store_id, month)
);

-- Demandes : type, crédits, état et coût. Aucun contenu.
create table if not exists public.gm_ai_requests (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null references public.gm_stores(id) on delete cascade,
  conversation text not null default '',
  kind         text not null check (kind in ('question', 'photo', 'invoice', 'plan')),
  price        int  not null check (price >= 0),
  status       text not null default 'open' check (status in ('open', 'done', 'free', 'failed')),
  month        date not null,
  from_month   int  not null default 0,
  from_lots    jsonb not null default '[]'::jsonb,       -- [[lot, crédits], …] : rendus si la demande rate
  turns        int  not null default 0,
  model        text not null default '',
  tokens_in    bigint not null default 0,
  tokens_out   bigint not null default 0,
  cache_read   bigint not null default 0,
  cache_write  bigint not null default 0,
  cost_micro   bigint not null default 0,                -- millionièmes de dollar
  created_at   timestamptz not null default now(),
  ended_at     timestamptz
);
create index if not exists gm_ai_requests_store on public.gm_ai_requests(store_id, created_at desc);
create index if not exists gm_ai_requests_day on public.gm_ai_requests(created_at);

-- Cartes de recharge : seule l'empreinte du code est gardée (comme les cartes de bon).
create table if not exists public.gm_ai_vouchers (
  id         uuid primary key default gen_random_uuid(),
  serial     text not null unique,
  code_hash  text not null unique,
  price      int  not null check (price >= 0),
  credits    int  not null check (credits > 0),
  batch      text not null default '',
  status     text not null default 'new' check (status in ('new', 'used', 'cancelled')),
  note       text not null default '',
  created_at timestamptz not null default now(),
  used_at    timestamptz,
  store_id   uuid references public.gm_stores(id) on delete set null
);
create index if not exists gm_ai_vouchers_batch on public.gm_ai_vouchers(batch);

-- Recharges payées par Orange Money, Wave, Moov Money ou PI-SPI : validées par Eden Dev dans la Console.
create table if not exists public.gm_ai_topups (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references public.gm_stores(id) on delete cascade,
  price       int  not null check (price > 0),
  credits     int  not null check (credits > 0),
  method      text not null check (method in ('orange_money', 'moov_money', 'wave', 'pispi')),
  reference   text not null default '',
  payer_phone text not null default '',
  status      text not null default 'declared' check (status in ('declared', 'validated', 'refused')),
  note        text not null default '',
  created_at  timestamptz not null default now(),
  decided_at  timestamptz
);
create index if not exists gm_ai_topups_status on public.gm_ai_topups(status, created_at desc);

alter table public.gm_ai_lots     enable row level security;
alter table public.gm_ai_months   enable row level security;
alter table public.gm_ai_requests enable row level security;
alter table public.gm_ai_vouchers enable row level security;
alter table public.gm_ai_topups   enable row level security;
revoke all on public.gm_ai_lots, public.gm_ai_months, public.gm_ai_requests, public.gm_ai_vouchers, public.gm_ai_topups from public, anon, authenticated;

-- ───────────────────────────── Outils internes ─────────────────────────────

create or replace function public.gm_ai_conf(p_key text, p_default text default '')
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select value from public.gm_config where key = p_key), p_default)
$$;

create or replace function public.gm_ai_month()
returns date
language sql
stable
set search_path = public
as $$
  select date_trunc('month', now() at time zone 'UTC')::date
$$;

-- Boutique d'un appareil qui présente son jeton (même contrôle que Sugu Eden et l'adresse Internet).
create or replace function public.gm_ai_store(p_pc_id text, p_token text)
returns public.gm_stores
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store public.gm_stores;
begin
  if p_token is null or length(p_token) < 40 then
    raise exception 'Cet appareil doit être relié de nouveau au compte boutique.';
  end if;
  select s.* into v_store
  from public.gm_store_pcs pc join public.gm_stores s on s.id = pc.store_id
  where pc.pc_id = upper(regexp_replace(coalesce(p_pc_id, ''), '[^0-9A-Za-z]', '', 'g'))
    and pc.device_token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found then
    raise exception 'Cet appareil doit être relié de nouveau au compte boutique.';
  end if;
  if v_store.status <> 'active' then
    raise exception 'Cette boutique est suspendue : contactez Eden Dev.';
  end if;
  return v_store;
end;
$$;

-- Crédits inclus par mois de la boutique (0 pendant l'essai : ses crédits offerts sont un lot).
create or replace function public.gm_ai_included(p_store_id uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case when cur.source = 'trial' then 0
                else coalesce((public.gm_ai_conf('ai_included', '{}')::jsonb ->> cur.plan_code)::int, 0) end
    from public.gm_store_current(p_store_id) cur where cur.id is not null), 0)
$$;

-- Crédits d'essai, une seule fois par boutique.
create or replace function public.gm_ai_trial(p_store_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cur public.gm_subscriptions := public.gm_store_current(p_store_id);
  v_n   int := coalesce((public.gm_ai_conf('ai_included', '{}')::jsonb ->> 'trial')::int, 0);
begin
  if v_cur.id is not null and v_cur.source = 'trial' and v_n > 0 then
    insert into public.gm_ai_lots (store_id, source, credits, remaining, expires_at)
    values (p_store_id, 'trial', v_n, v_n, v_cur.ends_at)
    on conflict do nothing;
  end if;
end;
$$;

-- Rend les crédits d'une demande (déjà verrouillée par l'appelant).
create or replace function public.gm_ai_refund(p_req public.gm_ai_requests)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lot jsonb;
begin
  if p_req.from_month > 0 then
    update public.gm_ai_months set used = greatest(0, used - p_req.from_month)
    where store_id = p_req.store_id and month = p_req.month;
  end if;
  for v_lot in select * from jsonb_array_elements(p_req.from_lots) loop
    update public.gm_ai_lots set remaining = least(credits, remaining + (v_lot ->> 1)::int) where id = (v_lot ->> 0)::bigint;
  end loop;
end;
$$;

-- Solde : inclus restants ce mois, achetés ou offerts restants, prochaine fin de crédits achetés.
create or replace function public.gm_ai_balance(p_store_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with inc as (
    select public.gm_ai_included(p_store_id) as total,
           coalesce((select used from public.gm_ai_months where store_id = p_store_id and month = public.gm_ai_month()), 0) as used
  ), lots as (
    select coalesce(sum(remaining), 0)::int as n, min(expires_at) filter (where remaining > 0) as next_end
    from public.gm_ai_lots where store_id = p_store_id and expires_at > now()
  )
  select jsonb_build_object(
    'included', inc.total, 'included_left', greatest(0, inc.total - inc.used),
    'bought_left', lots.n, 'left', greatest(0, inc.total - inc.used) + lots.n,
    'bought_until', lots.next_end,
    'renews_at', (public.gm_ai_month() + interval '1 month')::date)
  from inc, lots
$$;

-- ───────────────────────────── Appareil serveur de la boutique (fonction « gm-ai ») ─────────────────────────────

-- État montré dans l'application : ouvert ou non, solde, tarif, recharges et moyens de paiement.
create or replace function public.gm_ai_status(p_pc_id text, p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store public.gm_stores := public.gm_ai_store(p_pc_id, p_token);
  v_cur   public.gm_subscriptions := public.gm_store_current(v_store.id);
begin
  if v_cur.id is not null then
    perform public.gm_ai_trial(v_store.id);
  end if;
  return public.gm_ai_balance(v_store.id) || jsonb_build_object(
    'open', public.gm_ai_conf('ai_enabled', 'false') = 'true',
    'active', v_cur.id is not null, 'plan', coalesce(v_cur.plan_code, 'free'), 'trial', coalesce(v_cur.source = 'trial', false),
    'costs', public.gm_ai_conf('ai_costs', '{}')::jsonb,
    'packs', public.gm_ai_conf('ai_packs', '[]')::jsonb,
    'payment', public.gm_public_options(v_store.code) -> 'payment',
    'topups', (select coalesce(jsonb_agg(jsonb_build_object('created_at', t.created_at, 'price', t.price, 'credits', t.credits,
                                                            'method', t.method, 'status', t.status, 'note', t.note)
                                         order by t.created_at desc), '[]'::jsonb)
               from (select * from public.gm_ai_topups where store_id = v_store.id order by created_at desc limit 5) t));
end;
$$;

-- Début d'une demande : contrôles, plafonds, débit. Refus rendu (et non levé) : { ok: false, code, message }.
create or replace function public.gm_ai_begin(p_pc_id text, p_token text, p_kind text, p_conversation text, p_images int default 0)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store public.gm_stores := public.gm_ai_store(p_pc_id, p_token);
  v_cur   public.gm_subscriptions;
  v_conv  text := left(coalesce(p_conversation, ''), 60);
  v_day   timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  v_price int;
  v_left  int;
  v_inc   int;
  v_used  int;
  v_take  int;
  v_need  int;
  v_lots  jsonb := '[]'::jsonb;
  v_lot   record;
  v_req   public.gm_ai_requests;
  v_model jsonb;
begin
  if public.gm_ai_conf('ai_enabled', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'code', 'off', 'message', 'L''assistant est en pause chez Eden Dev. L''aide gratuite reste disponible.');
  end if;
  if p_kind is null or p_kind not in ('question', 'photo', 'invoice', 'plan') then
    return jsonb_build_object('ok', false, 'code', 'kind', 'message', 'Type de demande inconnu.');
  end if;
  v_cur := public.gm_store_current(v_store.id);
  if v_cur.id is null then
    return jsonb_build_object('ok', false, 'code', 'plan', 'message', 'L''abonnement de la boutique n''est pas en cours : renouvelez-le pour utiliser l''assistant.');
  end if;

  -- Une boutique à la fois : deux caisses ne dépensent pas deux fois le même crédit.
  perform pg_advisory_xact_lock(hashtext('gm_ai|' || v_store.id));
  perform public.gm_ai_trial(v_store.id);

  -- Demandes restées ouvertes (coupure d'Internet) : crédits rendus après 10 minutes.
  for v_req in select * from public.gm_ai_requests
               where store_id = v_store.id and status = 'open' and created_at < now() - interval '10 minutes' for update loop
    perform public.gm_ai_refund(v_req);
    update public.gm_ai_requests set status = 'failed', ended_at = now() where id = v_req.id;
  end loop;

  if (select count(*) from public.gm_ai_requests where store_id = v_store.id and status = 'open') >= 4 then
    return jsonb_build_object('ok', false, 'code', 'busy', 'message', 'Plusieurs demandes sont déjà en cours dans la boutique : attendez une réponse.');
  end if;
  if (select count(*) from public.gm_ai_requests where store_id = v_store.id and created_at > now() - interval '1 hour')
     >= public.gm_ai_conf('ai_store_hour', '60')::int then
    return jsonb_build_object('ok', false, 'code', 'hour', 'message', 'Beaucoup de demandes en une heure : réessayez un peu plus tard.');
  end if;

  v_price := coalesce((public.gm_ai_conf('ai_costs', '{}')::jsonb ->> p_kind)::int, 1);
  -- Correction par texte d'une photo, d'une facture ou d'un plan de la même conversation (moins d'une heure) :
  -- prix d'une question.
  if p_kind <> 'question' and coalesce(p_images, 0) = 0 and v_conv <> '' and exists (
       select 1 from public.gm_ai_requests
       where store_id = v_store.id and conversation = v_conv and kind = p_kind and status = 'done' and created_at > now() - interval '1 hour') then
    v_price := least(v_price, coalesce((public.gm_ai_conf('ai_costs', '{}')::jsonb ->> 'question')::int, 1));
  end if;

  if (select coalesce(sum(price), 0) from public.gm_ai_requests where store_id = v_store.id and status in ('open', 'done') and created_at >= v_day) + v_price
     > public.gm_ai_conf('ai_store_day', '200')::int then
    return jsonb_build_object('ok', false, 'code', 'day', 'message', 'Le maximum de crédits par jour de la boutique est atteint. L''assistant reprend demain.');
  end if;
  if (select coalesce(sum(price), 0) from public.gm_ai_requests where status in ('open', 'done') and created_at >= v_day) + v_price
     > public.gm_ai_conf('ai_day_cap', '2000')::int
     or (select coalesce(sum(cost_micro), 0) from public.gm_ai_requests where month = public.gm_ai_month())
     >= public.gm_ai_conf('ai_month_usd', '5')::numeric * 1000000 then
    return jsonb_build_object('ok', false, 'code', 'cap', 'message', 'L''assistant est très demandé et fait une pause. L''aide gratuite reste disponible.');
  end if;

  v_inc := public.gm_ai_included(v_store.id);
  insert into public.gm_ai_months (store_id, month) values (v_store.id, public.gm_ai_month()) on conflict do nothing;
  select used into v_used from public.gm_ai_months where store_id = v_store.id and month = public.gm_ai_month() for update;
  v_left := (public.gm_ai_balance(v_store.id) ->> 'left')::int;
  if v_left < v_price then
    return jsonb_build_object('ok', false, 'code', 'credits', 'price', v_price, 'left', v_left,
      'message', case when v_left = 0 then 'Il ne reste plus de crédits d''assistant.'
                      else 'Cette demande coûte ' || v_price || ' crédits, il en reste ' || v_left || '.' end);
  end if;

  -- Crédits inclus d'abord, puis les achetés qui finissent le plus tôt.
  v_take := least(v_price, greatest(0, v_inc - v_used));
  v_need := v_price - v_take;
  if v_take > 0 then
    update public.gm_ai_months set used = used + v_take where store_id = v_store.id and month = public.gm_ai_month();
  end if;
  for v_lot in select id, remaining from public.gm_ai_lots
               where store_id = v_store.id and remaining > 0 and expires_at > now() order by expires_at, id for update loop
    exit when v_need = 0;
    update public.gm_ai_lots set remaining = remaining - least(v_need, v_lot.remaining) where id = v_lot.id;
    v_lots := v_lots || jsonb_build_array(jsonb_build_array(v_lot.id, least(v_need, v_lot.remaining)));
    v_need := v_need - least(v_need, v_lot.remaining);
  end loop;

  v_model := public.gm_ai_conf('ai_models', '{}')::jsonb -> p_kind;
  insert into public.gm_ai_requests (store_id, conversation, kind, price, month, from_month, from_lots, model)
  values (v_store.id, v_conv, p_kind, v_price, public.gm_ai_month(), v_take, v_lots, coalesce(v_model ->> 'model', 'claude-haiku-5-5'))
  returning * into v_req;
  return jsonb_build_object('ok', true, 'request', v_req.id, 'price', v_price, 'left', v_left - v_price,
                            'model', v_req.model, 'effort', coalesce(v_model ->> 'effort', 'medium'));
end;
$$;

-- Tour suivant d'une demande ouverte (l'IA a consulté la boutique) : 8 appels à l'IA au plus par demande.
create or replace function public.gm_ai_turn(p_pc_id text, p_token text, p_request uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store public.gm_stores := public.gm_ai_store(p_pc_id, p_token);
  v_req   public.gm_ai_requests;
begin
  update public.gm_ai_requests set turns = turns + 1
  where id = p_request and store_id = v_store.id and status = 'open' and turns < 8 and created_at > now() - interval '10 minutes'
  returning * into v_req;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'closed', 'message', 'Cette demande est terminée : posez-la de nouveau.');
  end if;
  return jsonb_build_object('ok', true, 'kind', v_req.kind, 'price', v_req.price, 'model', v_req.model,
    'effort', coalesce(public.gm_ai_conf('ai_models', '{}')::jsonb -> v_req.kind ->> 'effort', 'medium'), 'turns', v_req.turns);
end;
$$;

-- Coût d'un appel à l'IA, et fin de la demande : « done » (payée), « free » (l'IA ne sait pas) ou « failed » (panne) :
-- crédits rendus. Sans état : la demande continue.
create or replace function public.gm_ai_end(p_request uuid, p_status text, p_usage jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req public.gm_ai_requests;
begin
  select * into v_req from public.gm_ai_requests where id = p_request for update;
  if not found then
    return jsonb_build_object('ok', false);
  end if;
  update public.gm_ai_requests set
    model       = coalesce(nullif(p_usage ->> 'model', ''), model),
    tokens_in   = tokens_in   + coalesce((p_usage ->> 'in')::bigint, 0),
    tokens_out  = tokens_out  + coalesce((p_usage ->> 'out')::bigint, 0),
    cache_read  = cache_read  + coalesce((p_usage ->> 'cache_read')::bigint, 0),
    cache_write = cache_write + coalesce((p_usage ->> 'cache_write')::bigint, 0),
    cost_micro  = cost_micro  + coalesce((p_usage ->> 'cost_micro')::bigint, 0)
  where id = p_request;
  if v_req.status = 'open' and p_status in ('done', 'free', 'failed') then
    if p_status <> 'done' then
      perform public.gm_ai_refund(v_req);
    end if;
    update public.gm_ai_requests set status = p_status, ended_at = now() where id = p_request;
  end if;
  return public.gm_ai_balance(v_req.store_id) || jsonb_build_object('ok', true, 'charged', case when p_status = 'done' then v_req.price else 0 end);
end;
$$;

-- L'IA refuse nos appels (clé, solde, plafond, modèle) : toutes les boutiques sont touchées, Eden Dev est prévenu une fois
-- par jour.
create or replace function public.gm_ai_down(p_status int)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.gm_alertes (level, rule, title, detail, dedup)
  values ('critique', 'assistant_en_pause', 'Assistant boutique à l''arrêt : ' || coalesce('{
            "401": "la clé Claude est refusée (secret ANTHROPIC_API_KEY de Supabase)",
            "403": "le compte Claude n''a pas ce droit (platform.claude.com)",
            "404": "un modèle choisi dans les réglages n''existe pas"}'::jsonb ->> p_status::text,
            'solde ou plafond de dépense Claude atteint (platform.claude.com, Spending)'),
          jsonb_build_object('status', p_status), 'ai_down:' || p_status || ':' || current_date)
  on conflict (dedup) do nothing;
$$;

-- ───────────────────────────── Recharges ─────────────────────────────

create or replace function public.gm_ai_voucher_hash(p_code text)
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select encode(extensions.digest('gestimarket-credits|' || public.gm_voucher_normalize(p_code), 'sha256'), 'hex')
$$;

-- Carte de recharge : crédits tout de suite. Erreurs rendues pour compter les essais ratés (5 par heure).
create or replace function public.gm_ai_redeem(p_pc_id text, p_token text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store public.gm_stores := public.gm_ai_store(p_pc_id, p_token);
  v_code  text := public.gm_voucher_normalize(p_code);
  v_v     public.gm_ai_vouchers;
  v_fail  int;
begin
  select count(*) into v_fail from public.gm_license_events
  where store_id = v_store.id and kind = 'ai_voucher_failed' and created_at > now() - interval '1 hour';
  if v_fail >= 5 then
    return jsonb_build_object('ok', false, 'message', 'Trop de codes erronés : réessayez dans une heure.');
  end if;
  if length(v_code) <> 16 then
    return jsonb_build_object('ok', false, 'message', 'Le code de la carte comporte 16 caractères (ex. 7K2M-QX9P-4TRD-H8WN).');
  end if;
  if exists (select 1 from public.gm_vouchers where code_hash = public.gm_voucher_hash(v_code)) then
    return jsonb_build_object('ok', false, 'message', 'C''est une carte d''abonnement : utilisez-la dans « Abonnement & licence ».');
  end if;
  select * into v_v from public.gm_ai_vouchers where code_hash = public.gm_ai_voucher_hash(v_code) for update;
  if not found or v_v.status <> 'new' then
    if v_v.status = 'used' and v_v.store_id = v_store.id then
      return jsonb_build_object('ok', false, 'message', 'Cette carte a déjà été utilisée pour votre boutique le ' || to_char(v_v.used_at, 'DD/MM/YYYY') || '.');
    end if;
    insert into public.gm_license_events (store_id, kind, detail) values (v_store.id, 'ai_voucher_failed', jsonb_build_object('serial', v_v.serial));
    return jsonb_build_object('ok', false, 'message',
      case v_v.status when 'used' then 'Cette carte a déjà été utilisée.' when 'cancelled' then 'Cette carte a été annulée par Eden Dev.'
                      else 'Code de carte invalide : vérifiez les 16 caractères.' end
      || ' Essais restants avant blocage d''une heure : ' || greatest(0, 4 - v_fail) || '.');
  end if;
  update public.gm_ai_vouchers set status = 'used', used_at = now(), store_id = v_store.id where id = v_v.id;
  insert into public.gm_ai_lots (store_id, source, credits, remaining, expires_at)
  values (v_store.id, 'voucher', v_v.credits, v_v.credits, now() + interval '12 months');
  insert into public.gm_license_events (store_id, kind, detail)
  values (v_store.id, 'ai_voucher_used', jsonb_build_object('serial', v_v.serial, 'credits', v_v.credits, 'price', v_v.price));
  return public.gm_ai_balance(v_store.id) || jsonb_build_object('ok', true, 'credits', v_v.credits);
end;
$$;

-- « J'ai payé » : recharge à valider par Eden Dev.
create or replace function public.gm_ai_topup(p_pc_id text, p_token text, p_price int, p_method text, p_reference text, p_payer_phone text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store   public.gm_stores := public.gm_ai_store(p_pc_id, p_token);
  v_credits int;
  v_ref     text := upper(left(regexp_replace(trim(coalesce(p_reference, '')), '\s+', '', 'g'), 80));
  v_phone   text := left(trim(coalesce(p_payer_phone, '')), 40);
  v_id      uuid;
begin
  select (x ->> 'credits')::int into v_credits from jsonb_array_elements(public.gm_ai_conf('ai_packs', '[]')::jsonb) x
  where (x ->> 'price')::int = p_price limit 1;
  if v_credits is null then
    raise exception 'Cette recharge n''existe plus : choisissez-en une autre.';
  end if;
  if p_method is null or p_method not in ('orange_money', 'moov_money', 'wave', 'pispi') then
    raise exception 'Moyen de paiement inconnu.';
  end if;
  if v_ref <> '' and length(v_ref) < 4 then
    raise exception 'ID de transaction trop court : recopiez-le du SMS, ou laissez la case vide.';
  end if;
  if v_ref = '' and length(regexp_replace(v_phone, '\D', '', 'g')) < 8 then
    raise exception 'Saisissez le numéro qui a payé : Eden Dev retrouve votre paiement grâce à ce numéro.';
  end if;
  if (select count(*) from public.gm_ai_topups where store_id = v_store.id and status = 'declared') >= 3 then
    raise exception 'Trois recharges attendent déjà la validation d''Eden Dev : patientez.';
  end if;
  if v_ref <> '' and (exists (select 1 from public.gm_ai_topups where upper(reference) = v_ref and method = p_method and status <> 'refused')
                      or exists (select 1 from public.gm_payments where upper(reference) = v_ref and method = p_method and status <> 'refused')) then
    raise exception 'Cet ID de transaction a déjà été déclaré.';
  end if;
  insert into public.gm_ai_topups (store_id, price, credits, method, reference, payer_phone)
  values (v_store.id, p_price, v_credits, p_method, v_ref, v_phone)
  returning id into v_id;
  insert into public.gm_alertes (level, rule, title, detail, store_id, dedup)
  values ('attention', 'recharge_assistant', 'Recharge d''assistant à valider : ' || p_price || ' F, ' || v_store.code || ' (' || left(v_store.name, 60) || ')',
          jsonb_build_object('topup_id', v_id, 'price', p_price, 'credits', v_credits, 'method', p_method), v_store.id, 'ai_topup:' || v_id)
  on conflict (dedup) do nothing;
  insert into public.gm_license_events (store_id, kind, detail)
  values (v_store.id, 'ai_topup_declared', jsonb_build_object('price', p_price, 'credits', v_credits, 'method', p_method));
  return jsonb_build_object('ok', true, 'credits', v_credits);
end;
$$;

-- ───────────────────────────── Console Eden Dev ─────────────────────────────

-- Page « Assistant » : réglages, consommation, coût, recharges à valider et dernières cartes.
create or replace function public.gm_console_ai(p_device text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device);
  v_month date := public.gm_ai_month();
begin
  return jsonb_build_object(
    'config', (select jsonb_object_agg(key, value) from public.gm_config
               where key in ('ai_enabled', 'ai_costs', 'ai_included', 'ai_packs', 'ai_models', 'ai_store_hour', 'ai_store_day', 'ai_day_cap', 'ai_month_usd')),
    'month', (select jsonb_build_object(
        'requests', count(*) filter (where status = 'done'), 'free', count(*) filter (where status = 'free'),
        'failed', count(*) filter (where status = 'failed'),
        'credits', coalesce(sum(price) filter (where status = 'done'), 0),
        'credits_bought', coalesce(sum(price - from_month) filter (where status = 'done'), 0),
        'cost_micro', coalesce(sum(cost_micro), 0), 'stores', count(distinct store_id))
      from public.gm_ai_requests where month = v_month),
    'today', (select jsonb_build_object('credits', coalesce(sum(price) filter (where status in ('open', 'done')), 0), 'cost_micro', coalesce(sum(cost_micro), 0))
      from public.gm_ai_requests where created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'),
    'kinds', (select coalesce(jsonb_agg(to_jsonb(k) order by k.kind, k.model), '[]'::jsonb) from (
        select kind, model, count(*) filter (where status = 'done') as done, count(*) filter (where status = 'free') as free,
               count(*) filter (where status = 'failed') as failed, coalesce(sum(price) filter (where status = 'done'), 0) as credits,
               coalesce(sum(cost_micro), 0) as cost_micro
        from public.gm_ai_requests where month = v_month group by kind, model) k),
    'stores', (select coalesce(jsonb_agg(to_jsonb(s) order by s.credits desc), '[]'::jsonb) from (
        select r.store_id, st.code, st.name, count(*) as requests, sum(r.price) as credits, sum(r.cost_micro) as cost_micro,
               (public.gm_ai_balance(r.store_id) ->> 'left')::int as balance
        from public.gm_ai_requests r join public.gm_stores st on st.id = r.store_id
        where r.month = v_month and r.status = 'done' group by r.store_id, st.code, st.name order by sum(r.price) desc limit 20) s),
    'sales', jsonb_build_object(
        'topups', (select coalesce(sum(price), 0) from public.gm_ai_topups where status = 'validated' and decided_at >= v_month),
        'cards', (select coalesce(sum(price), 0) from public.gm_ai_vouchers where status = 'used' and used_at >= v_month)),
    'topups', (select coalesce(jsonb_agg(to_jsonb(t) order by (t.status = 'declared') desc, t.created_at desc), '[]'::jsonb) from (
        select p.id, p.created_at, p.price, p.credits, p.method, p.reference, p.payer_phone, p.status, p.note, p.store_id, st.code as store_code, st.name as store_name
        from public.gm_ai_topups p join public.gm_stores st on st.id = p.store_id
        order by (p.status = 'declared') desc, p.created_at desc limit 40) t),
    'batches', (select coalesce(jsonb_agg(to_jsonb(b) order by b.created_at desc), '[]'::jsonb) from (
        select batch, min(created_at) as created_at, min(price) as price, min(credits) as credits, count(*) as total,
               count(*) filter (where status = 'used') as used, count(*) filter (where status = 'cancelled') as cancelled
        from public.gm_ai_vouchers group by batch order by min(created_at) desc limit 20) b));
end;
$$;

-- Réglage de l'assistant (Direction), vérifié. « ai_enabled » : bouton « Couper l'assistant ».
create or replace function public.gm_console_ai_set(p_device text, p_key text, p_value text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin  public.gm_admins := public.gm_admin_ctx(p_device, array['direction']);
  v_reason text := public.gm_admin_reason(p_reason);
  v_value  text := trim(coalesce(p_value, ''));
  v_json   jsonb;
  v_old    text;
begin
  if p_key = 'ai_enabled' then
    if v_value not in ('true', 'false') then
      raise exception 'Valeur attendue : oui ou non.';
    end if;
  elsif p_key in ('ai_store_hour', 'ai_store_day', 'ai_day_cap', 'ai_month_usd') then
    if v_value !~ '^[0-9]{1,6}$' then
      raise exception 'Nombre entier attendu.';
    end if;
  elsif p_key in ('ai_costs', 'ai_included') then
    begin
      v_json := v_value::jsonb;
    exception when others then
      raise exception 'Réglage illisible.';
    end;
    if jsonb_typeof(v_json) <> 'object' or exists (select 1 from jsonb_each_text(v_json) e where e.value !~ '^[0-9]{1,5}$')
       or not (v_json ?& case when p_key = 'ai_costs' then array['question', 'photo', 'invoice', 'plan'] else array['starter', 'pro', 'business', 'trial'] end) then
      raise exception 'Un nombre entier est attendu pour chaque ligne.';
    end if;
  elsif p_key = 'ai_packs' then
    begin
      v_json := v_value::jsonb;
    exception when others then
      raise exception 'Réglage illisible.';
    end;
    if jsonb_typeof(v_json) <> 'array' or jsonb_array_length(v_json) not between 1 and 6
       or exists (select 1 from jsonb_array_elements(v_json) e where coalesce(e ->> 'price', '') !~ '^[1-9][0-9]{0,6}$' or coalesce(e ->> 'credits', '') !~ '^[1-9][0-9]{0,5}$')
       or (select count(distinct e ->> 'price') from jsonb_array_elements(v_json) e) <> jsonb_array_length(v_json) then
      raise exception 'Recharges : de 1 à 6, avec un prix (différent pour chacune) et un nombre de crédits.';
    end if;
  elsif p_key = 'ai_models' then
    begin
      v_json := v_value::jsonb;
    exception when others then
      raise exception 'Réglage illisible.';
    end;
    if jsonb_typeof(v_json) <> 'object' or not (v_json ?& array['question', 'photo', 'invoice', 'plan'])
       or exists (select 1 from jsonb_each(v_json) e
                  where coalesce(e.value ->> 'model', '') not in ('claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5')
                     or coalesce(e.value ->> 'effort', '') not in ('low', 'medium', 'high')) then
      raise exception 'Modèle ou effort inconnu.';
    end if;
  else
    raise exception 'Réglage inconnu.';
  end if;
  select value into v_old from public.gm_config where key = p_key;
  insert into public.gm_config (key, value) values (p_key, v_value) on conflict (key) do update set value = excluded.value;
  perform public.gm_admin_log(v_admin, 'Assistant boutique : réglage modifié', p_key, v_reason,
    jsonb_build_object('before', left(coalesce(v_old, ''), 400), 'after', left(v_value, 400)));
  return jsonb_build_object('ok', true);
end;
$$;

-- Recharge payée : validée (crédits tout de suite) ou refusée (motif vu par la boutique).
create or replace function public.gm_console_ai_topup(p_device text, p_id uuid, p_decision text, p_reason text, p_reference text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin public.gm_admins := public.gm_admin_ctx(p_device, array['paiements']);
  v_t     public.gm_ai_topups;
  v_ref   text := upper(left(regexp_replace(trim(coalesce(p_reference, '')), '\s+', '', 'g'), 80));
  v_note  text := '';
begin
  select * into v_t from public.gm_ai_topups where id = p_id for update;
  if not found or v_t.status <> 'declared' then
    raise exception 'Cette recharge a déjà été traitée.';
  end if;
  if p_decision = 'validate' then
    v_ref := coalesce(nullif(v_ref, ''), v_t.reference);
    if v_ref <> '' and (exists (select 1 from public.gm_ai_topups where id <> p_id and upper(reference) = v_ref and method = v_t.method and status = 'validated')
                        or exists (select 1 from public.gm_payments where upper(reference) = v_ref and method = v_t.method and status = 'validated')) then
      raise exception 'Cet ID de transaction a déjà servi pour un autre paiement.';
    end if;
    update public.gm_ai_topups set status = 'validated', decided_at = now(), reference = v_ref where id = p_id;
    insert into public.gm_ai_lots (store_id, source, credits, remaining, expires_at)
    values (v_t.store_id, 'payment', v_t.credits, v_t.credits, now() + interval '12 months');
  elsif p_decision = 'refuse' then
    v_note := public.gm_admin_reason(p_reason);
    update public.gm_ai_topups set status = 'refused', decided_at = now(), note = v_note where id = p_id;
  else
    raise exception 'Décision inconnue.';
  end if;
  update public.gm_alertes set resolved_at = now() where dedup = 'ai_topup:' || p_id and resolved_at is null;
  insert into public.gm_license_events (store_id, kind, detail)
  values (v_t.store_id, 'ai_topup_' || p_decision, jsonb_build_object('price', v_t.price, 'credits', v_t.credits));
  perform public.gm_admin_log(v_admin, case p_decision when 'validate' then 'Recharge d''assistant validée' else 'Recharge d''assistant refusée' end,
    (select code from public.gm_stores where id = v_t.store_id), v_note, jsonb_build_object('price', v_t.price, 'credits', v_t.credits, 'reference', v_ref));
  return jsonb_build_object('ok', true);
end;
$$;

-- Crédits offerts à une boutique (geste commercial, essai prolongé).
create or replace function public.gm_console_ai_gift(p_device text, p_store_code text, p_credits int, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin  public.gm_admins := public.gm_admin_ctx(p_device, array['assistance']);
  v_reason text := public.gm_admin_reason(p_reason);
  v_store  public.gm_stores;
begin
  if p_credits is null or p_credits not between 1 and 500 then
    raise exception 'De 1 à 500 crédits.';
  end if;
  select * into v_store from public.gm_stores where code = upper(trim(coalesce(p_store_code, '')));
  if not found then
    raise exception 'Boutique inconnue : vérifiez son code (GM-000123).';
  end if;
  insert into public.gm_ai_lots (store_id, source, credits, remaining, expires_at)
  values (v_store.id, 'gift', p_credits, p_credits, now() + interval '12 months');
  insert into public.gm_license_events (store_id, kind, detail) values (v_store.id, 'ai_gift', jsonb_build_object('credits', p_credits));
  perform public.gm_admin_log(v_admin, 'Crédits d''assistant offerts', v_store.code, v_reason, jsonb_build_object('credits', p_credits));
  return public.gm_ai_balance(v_store.id) || jsonb_build_object('ok', true, 'store', v_store.name);
end;
$$;

-- Lot de cartes de recharge : les codes ne sont visibles qu'ici, une seule fois.
create or replace function public.gm_console_ai_cards(p_device text, p_price int, p_count int, p_note text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin   public.gm_admins := public.gm_admin_ctx(p_device, array['direction']);
  v_reason  text := public.gm_admin_reason(p_reason);
  v_credits int;
  v_alpha   text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  v_batch   text := 'C' || to_char(now(), 'YYMMDD');
  v_first   int;
  v_bytes   bytea;
  v_code    text;
  v_serial  text;
  v_out     jsonb := '[]'::jsonb;
begin
  select (x ->> 'credits')::int into v_credits from jsonb_array_elements(public.gm_ai_conf('ai_packs', '[]')::jsonb) x
  where (x ->> 'price')::int = p_price limit 1;
  if v_credits is null then
    raise exception 'Recharge inconnue.';
  end if;
  if p_count is null or p_count not between 1 and 200 then
    raise exception 'Nombre de cartes : de 1 à 200.';
  end if;
  perform pg_advisory_xact_lock(hashtext('gm_ai_cards'));
  select v_batch || '-' || (count(distinct batch) + 1) into v_batch from public.gm_ai_vouchers where batch like v_batch || '-%';
  v_first := 0;
  for i in 1..p_count loop
    v_bytes := extensions.gen_random_bytes(16);
    v_code := '';
    for j in 0..15 loop
      v_code := v_code || substr(v_alpha, get_byte(v_bytes, j) % 32 + 1, 1);
    end loop;
    v_serial := v_batch || '-' || lpad((v_first + i)::text, 3, '0');
    insert into public.gm_ai_vouchers (serial, code_hash, price, credits, batch, note)
    values (v_serial, public.gm_ai_voucher_hash(v_code), p_price, v_credits, v_batch, left(trim(coalesce(p_note, '')), 120));
    v_out := v_out || jsonb_build_array(jsonb_build_object('serial', v_serial,
      'code', substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4) || '-' || substr(v_code, 9, 4) || '-' || substr(v_code, 13, 4)));
  end loop;
  perform public.gm_admin_log(v_admin, 'Cartes de recharge créées', v_batch, v_reason, jsonb_build_object('count', p_count, 'price', p_price, 'credits', v_credits));
  return jsonb_build_object('batch', v_batch, 'price', p_price, 'credits', v_credits, 'cards', v_out);
end;
$$;

-- Lot perdu ou volé : les cartes non utilisées ne valent plus rien.
create or replace function public.gm_console_ai_cards_cancel(p_device text, p_batch text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin  public.gm_admins := public.gm_admin_ctx(p_device, array['direction']);
  v_reason text := public.gm_admin_reason(p_reason);
  v_n      int;
begin
  update public.gm_ai_vouchers set status = 'cancelled' where batch = p_batch and status = 'new';
  get diagnostics v_n = row_count;
  perform public.gm_admin_log(v_admin, 'Cartes de recharge annulées', p_batch, v_reason, jsonb_build_object('count', v_n));
  return jsonb_build_object('ok', true, 'count', v_n);
end;
$$;

-- ───────────────────────────── Effacement automatique ─────────────────────────────

-- Le compte des demandes est gardé 12 mois (conditions, « Données personnelles », points 4 et 9). Les recharges payées
-- sont des pièces comptables : gardées.
create or replace function public.gm_ai_purge()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.gm_ai_requests where created_at < now() - interval '12 months';
  delete from public.gm_ai_months where month < (now() - interval '12 months')::date;
$$;
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('gm-ai-purge', '53 3 * * *', 'select public.gm_ai_purge()');
  end if;
end;
$$;

-- ───────────────────────────── Droits ─────────────────────────────

do $$
declare
  f text;
begin
  -- Fonctions internes et de « gm-ai » : service_role seulement.
  foreach f in array array[
    'gm_ai_conf(text, text)', 'gm_ai_month()', 'gm_ai_store(text, text)', 'gm_ai_included(uuid)', 'gm_ai_trial(uuid)',
    'gm_ai_refund(public.gm_ai_requests)', 'gm_ai_balance(uuid)', 'gm_ai_status(text, text)', 'gm_ai_begin(text, text, text, text, int)',
    'gm_ai_turn(text, text, uuid)', 'gm_ai_end(uuid, text, jsonb)', 'gm_ai_voucher_hash(text)', 'gm_ai_redeem(text, text, text)',
    'gm_ai_topup(text, text, int, text, text, text)', 'gm_ai_down(int)', 'gm_ai_purge()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
  -- Console : compte administrateur, 2 étapes, appareil autorisé et rôle vérifiés par gm_admin_ctx.
  foreach f in array array[
    'gm_console_ai(text)', 'gm_console_ai_set(text, text, text, text)', 'gm_console_ai_topup(text, uuid, text, text, text)',
    'gm_console_ai_gift(text, text, int, text)', 'gm_console_ai_cards(text, int, int, text, text)', 'gm_console_ai_cards_cancel(text, text, text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end;
$$;
