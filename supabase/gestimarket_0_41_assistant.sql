-- GestiMarket 0.41 : assistant IA (connecteur MCP « GestiMarket » pour Claude, ChatGPT…).
--
-- La passerelle « gm-mcp » (https://mcp.gestimarket.shop/mcp) relaie chaque question vers le poste serveur
-- de la boutique, par son adresse Internet (gm_tunnels). Elle ne garde aucune donnée de boutique : seulement
-- l'heure des questions, pour limiter le débit (gm_mcp_calls, une heure au plus).
-- Comptes de démonstration pour les vérificateurs de Claude et ChatGPT : gm_mcp_demo (données d'exemple fixes).

create table if not exists public.gm_mcp_calls (
  id         bigint generated always as identity primary key,
  uid        uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists gm_mcp_calls_uid_at on public.gm_mcp_calls (uid, created_at);
alter table public.gm_mcp_calls enable row level security;   -- aucune politique : réservé à « gm-mcp »

create table if not exists public.gm_mcp_demo (
  uid        uuid primary key,
  note       text,
  created_at timestamptz not null default now()
);
alter table public.gm_mcp_demo enable row level security;    -- aucune politique : réservé à « gm-mcp »

revoke all on table public.gm_mcp_calls from anon, authenticated;
revoke all on table public.gm_mcp_demo from anon, authenticated;

-- Une question de plus pour ce compte : faux au-delà de p_max par heure.
create or replace function public.gm_mcp_hit(p_uid uuid, p_max int default 120)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  delete from public.gm_mcp_calls where uid = p_uid and created_at < now() - interval '1 hour';
  select count(*) into n from public.gm_mcp_calls where uid = p_uid;
  if n >= p_max then
    return false;
  end if;
  insert into public.gm_mcp_calls (uid) values (p_uid);
  return true;
end;
$$;

-- Boutiques du compte : formule avec « internet », adresse Internet (tunnel) et poste serveur en ligne.
create or replace function public.gm_mcp_stores(p_uid uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'demo', exists (select 1 from public.gm_mcp_demo d where d.uid = p_uid),
    'stores', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', s.code,
        'name', s.name,
        'status', s.status,
        'internet', coalesce((
          select 'internet' = any (p.features)
          from public.gm_subscriptions x join public.gm_plans p on p.code = x.plan_code
          where x.store_id = s.id and x.status = 'active' and x.starts_at <= now() and x.ends_at > now()
          order by p.sort desc limit 1), false),
        'hostname', t.hostname,
        'online', coalesce((
          select g.active and g.last_seen > now() - interval '90 seconds'
          from public.gm_servers g where g.store_id = s.id
          order by g.last_seen desc limit 1), false)
      ) order by s.created_at)
      from public.gm_stores s left join public.gm_tunnels t on t.store_id = s.id
      where s.owner_id = p_uid), '[]'::jsonb)
  );
$$;

revoke all on function public.gm_mcp_hit(uuid, int) from public, anon, authenticated;
revoke all on function public.gm_mcp_stores(uuid) from public, anon, authenticated;
grant execute on function public.gm_mcp_hit(uuid, int) to service_role;
grant execute on function public.gm_mcp_stores(uuid) to service_role;
