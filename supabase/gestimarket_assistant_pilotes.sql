-- GestiMarket — « Assistant boutique » : ouverture réservée aux boutiques pilotes, puis à toutes.
-- À exécuter après gestimarket_0_44_assistant_boutique.sql, et à rejouer chaque fois que ce fichier l'est : quatre de ses
-- fonctions sont remplacées ici (gm_ai_status, gm_ai_begin, gm_console_ai, gm_console_ai_set).
--
--   - ai_enabled : l'interrupteur général, comme avant (coupé = personne).
--   - ai_scope   : « pilots » = seulement les boutiques de la liste ; « all » = toutes. Au départ : « pilots », liste vide.
--     Mettre l'assistant en marche ne l'ouvre donc à personne tant qu'aucune boutique n'est choisie dans la Console.
--   - Pour les autres boutiques, rien ne change : l'application dit que l'assistant est en pause. Aucune mise à jour de
--     GestiMarket ni de la fonction « gm-ai » n'est nécessaire.
-- Fichier rejouable.

insert into public.gm_config (key, value) values ('ai_scope', 'pilots') on conflict (key) do nothing;

create table if not exists public.gm_ai_pilots (
  store_id uuid primary key references public.gm_stores(id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.gm_ai_pilots enable row level security;
revoke all on public.gm_ai_pilots from public, anon, authenticated;

-- L'assistant est-il ouvert à cette boutique ?
create or replace function public.gm_ai_open(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.gm_ai_conf('ai_enabled', 'false') = 'true'
     and (public.gm_ai_conf('ai_scope', 'pilots') = 'all' or exists (select 1 from public.gm_ai_pilots where store_id = p_store_id))
$$;

-- ───────────────────────────── Appareil serveur de la boutique (fonction « gm-ai ») ─────────────────────────────

-- État montré dans l'application : ouvert ou non à cette boutique, solde, tarif, recharges et moyens de paiement.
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
    'open', public.gm_ai_open(v_store.id),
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
  if not public.gm_ai_open(v_store.id) then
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

-- ───────────────────────────── Console Eden Dev ─────────────────────────────

-- Page « Assistant » : réglages, boutiques pilotes, consommation, coût, recharges à valider et dernières cartes.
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
               where key in ('ai_enabled', 'ai_scope', 'ai_costs', 'ai_included', 'ai_packs', 'ai_models', 'ai_store_hour', 'ai_store_day', 'ai_day_cap', 'ai_month_usd')),
    'pilots', (select coalesce(jsonb_agg(to_jsonb(p) order by p.added_at), '[]'::jsonb) from (
        select pi.store_id, pi.added_at, st.code, st.name, st.status, cur.plan_code as plan, coalesce(cur.source = 'trial', false) as trial,
               (public.gm_ai_balance(st.id) ->> 'left')::int as balance,
               (select count(*) from public.gm_ai_requests r where r.store_id = st.id and r.status = 'done') as requests,
               (select max(r.created_at) from public.gm_ai_requests r where r.store_id = st.id) as last_request,
               coalesce((select pc.app_version from public.gm_store_pcs pc where pc.store_id = st.id order by pc.last_seen desc nulls last limit 1), '') as version
        from public.gm_ai_pilots pi join public.gm_stores st on st.id = pi.store_id
        left join lateral public.gm_store_current(st.id) cur on true) p),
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

-- Réglage de l'assistant (Direction), vérifié. « ai_enabled » : bouton « Couper l'assistant » ; « ai_scope » : pilotes ou toutes.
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
  elsif p_key = 'ai_scope' then
    if v_value not in ('pilots', 'all') then
      raise exception 'Valeur attendue : boutiques pilotes ou toutes les boutiques.';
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

-- Ajoute ou retire une boutique pilote (Direction). Ses crédits et ses réglages ne changent pas.
create or replace function public.gm_console_ai_pilot(p_device text, p_store_code text, p_on boolean, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin  public.gm_admins := public.gm_admin_ctx(p_device, array['direction']);
  v_reason text := public.gm_admin_reason(p_reason);
  v_store  public.gm_stores;
begin
  if p_on is null then
    raise exception 'Choisissez : ajouter ou retirer.';
  end if;
  select * into v_store from public.gm_stores where code = upper(trim(coalesce(p_store_code, '')));
  if not found then
    raise exception 'Boutique inconnue : vérifiez son code (GM-000123).';
  end if;
  if p_on then
    if v_store.status <> 'active' then
      raise exception 'Cette boutique est suspendue.';
    end if;
    insert into public.gm_ai_pilots (store_id) values (v_store.id) on conflict do nothing;
    if not found then
      raise exception 'Cette boutique est déjà dans la liste.';
    end if;
  else
    delete from public.gm_ai_pilots where store_id = v_store.id;
    if not found then
      raise exception 'Cette boutique n''est pas dans la liste.';
    end if;
  end if;
  perform public.gm_admin_log(v_admin, case when p_on then 'Boutique pilote de l''assistant ajoutée' else 'Boutique pilote de l''assistant retirée' end,
    v_store.code, v_reason, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'store', v_store.name);
end;
$$;

-- ───────────────────────────── Droits ─────────────────────────────

revoke all on function public.gm_ai_open(uuid) from public, anon, authenticated;
grant execute on function public.gm_ai_open(uuid) to service_role;
revoke all on function public.gm_console_ai_pilot(text, text, boolean, text) from public, anon;
grant execute on function public.gm_console_ai_pilot(text, text, boolean, text) to authenticated;
