-- GestiMarket 0.41 — jetons des assistants IA : seulement la lecture de la boutique, rien d'autre dans Supabase.
--
-- Un jeton OAuth remis à Claude, ChatGPT… (claim « client_id ») a par défaut les mêmes droits qu'une session de la
-- personne (documentation Supabase, « Token Security and Row Level Security »). Le connecteur n'en a besoin que pour :
--   - la passerelle gm-mcp (clé de service, elle vérifie le jeton elle-même) ;
--   - le poste serveur de la boutique, qui appelle /rest/v1/rpc/gm_my_stores pour vérifier la propriétaire.
-- Tout le reste est refusé :
--   1. API de données (PostgREST) : fonction de pré-requête gm_api_guard (pgrst.db_pre_request) ;
--   2. Stockage : politique restrictive sur storage.objects ;
--   3. Temps réel : politiques restrictives sur les tables publiées que les comptes peuvent lire.
-- Supabase Auth refuse déjà ces jetons pour changer mot de passe, e-mail, téléphone, facteurs à 2 étapes et pour
-- se déconnecter (requireAuthentication) ; GET /auth/v1/user les accepte encore : les fonctions Edge qui reconnaissent
-- la personne par là (gm-pay, gm-tunnel, gm-cinetpay) refusent elles-mêmes les jetons d'assistants.
-- Appliqué le 2026-12-16 (migration gestimarket_0_41_assistant_securite), après essais.

create or replace function public.gm_api_guard() returns void
language plpgsql stable set search_path = ''
as $$
declare
  claims text := current_setting('request.jwt.claims', true);
  client text;
begin
  -- Chemin rapide : la plupart des requêtes n'ont pas de « client_id ».
  if claims is null or claims = '' or position('client_id' in claims) = 0 then
    return;
  end if;
  client := nullif(claims::jsonb ->> 'client_id', '');
  if client is null then
    return;
  end if;
  -- Chemin vu par PostgREST, sans /rest/v1 (ex. « /rpc/gm_my_stores »).
  if coalesce(current_setting('request.path', true), '') ~ '(^|/)rpc/gm_my_stores/?$' then
    return;
  end if;
  raise sqlstate 'PGRST' using
    message = json_build_object('code', 'GM403',
      'message', 'Les assistants IA ne peuvent que lire la boutique, par le connecteur GestiMarket.',
      'details', null, 'hint', null)::text,
    detail = json_build_object('status', 403, 'headers', json_build_object())::text;
end $$;

revoke all on function public.gm_api_guard() from public;
grant execute on function public.gm_api_guard() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.gm_api_guard';
notify pgrst, 'reload config';

-- Stockage (photos et documents de Sugu Eden…) : rien pour les jetons d'assistants.
create policy gm_no_oauth_clients on storage.objects
  as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'client_id') is null)
  with check ((select auth.jwt() ->> 'client_id') is null);

-- Temps réel : tables publiées que les comptes peuvent lire (gm_servers et gm_servers_statut n'ont aucune politique).
create policy gm_no_oauth_clients on public.gm_stores
  as restrictive for select to authenticated using ((select auth.jwt() ->> 'client_id') is null);
create policy gm_no_oauth_clients on public.gm_subscriptions
  as restrictive for select to authenticated using ((select auth.jwt() ->> 'client_id') is null);
create policy gm_no_oauth_clients on public.sugu_messages
  as restrictive for select to authenticated using ((select auth.jwt() ->> 'client_id') is null);
create policy gm_no_oauth_clients on public.sugu_notifications
  as restrictive for select to authenticated using ((select auth.jwt() ->> 'client_id') is null);
