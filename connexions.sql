-- =====================================================================
--  Action Trauma : dernière connexion de chaque utilisateur
--  (visible par les administrateurs dans l'onglet Utilisateurs).
--  À exécuter une fois dans Supabase > SQL Editor > Run. Peut être relancé.
-- =====================================================================
create table if not exists public.at_last_seen(
  user_id uuid primary key references auth.users(id) on delete cascade,
  seen_at timestamptz not null default now()
);
alter table public.at_last_seen enable row level security;

-- Chaque utilisateur connecté inscrit sa propre visite (rien d'autre).
create or replace function public.at_touch() returns void
language sql security definer set search_path = public as $$
  insert into at_last_seen(user_id, seen_at)
  select auth.uid(), now() where auth.uid() is not null
  on conflict (user_id) do update set seen_at = now();
$$;

-- Liste des dernières connexions : administrateurs seulement.
create or replace function public.at_last_seen_list()
returns table(uid text, seen_at timestamptz, sign_in timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if public.at_my_role() is distinct from 'admin' then raise exception 'Réservé aux administrateurs'; end if;
  return query select u.id::text, l.seen_at, u.last_sign_in_at from auth.users u left join at_last_seen l on l.user_id = u.id;
end $$;

revoke all on function public.at_touch() from public, anon;
revoke all on function public.at_last_seen_list() from public, anon;
grant execute on function public.at_touch() to authenticated;
grant execute on function public.at_last_seen_list() to authenticated;
