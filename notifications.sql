-- =====================================================================
--  Action Trauma : notifications (tables, accès, envoi automatique)
--  À exécuter APRÈS avoir déployé la fonction d'envoi (slug « smooth-task »).
--  Supabase > SQL Editor > Run. Peut être relancé.
-- =====================================================================
create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Abonnements des appareils (un par navigateur ou téléphone)
create table if not exists public.at_push_subs (
  id bigserial primary key,
  user_id uuid not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
alter table public.at_push_subs enable row level security;
drop policy if exists at_subs_own on public.at_push_subs;
create policy at_subs_own on public.at_push_subs for select to authenticated using (user_id = auth.uid());

-- Préférences : quelles notifications chaque personne veut recevoir
create table if not exists public.at_notif_prefs (
  user_id uuid primary key,
  prefs jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.at_notif_prefs enable row level security;
drop policy if exists at_prefs_own on public.at_notif_prefs;
create policy at_prefs_own on public.at_notif_prefs for select to authenticated using (user_id = auth.uid());

-- Journal des avis déjà envoyés et secrets de la fonction : aucun accès pour les utilisateurs
create table if not exists public.at_notif_log (key text primary key, sent_at timestamptz not null default now());
alter table public.at_notif_log enable row level security;
create table if not exists public.at_notif_secret (k text primary key, v text not null);
alter table public.at_notif_secret enable row level security;
insert into public.at_notif_secret (k, v) values ('cron', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
on conflict (k) do nothing;
grant select, insert, update, delete on public.at_push_subs, public.at_notif_prefs, public.at_notif_log, public.at_notif_secret to service_role;
grant usage, select on sequence public.at_push_subs_id_seq to service_role;
grant select, insert, update on public.at_docs to service_role; -- la fonction d'envoi lit les données et publie sa clé publique
grant select on public.at_push_subs, public.at_notif_prefs to authenticated;

-- Fonctions appelées par l'application
create or replace function public.at_push_subscribe(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.at_my_role() is null then raise exception 'Accès refusé'; end if;
  insert into at_push_subs(user_id, endpoint, p256dh, auth) values (auth.uid(), p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth;
end $$;
create or replace function public.at_push_unsubscribe(p_endpoint text) returns void
language sql security definer set search_path = public as $$
  delete from at_push_subs where endpoint = p_endpoint and user_id = auth.uid() $$;
create or replace function public.at_set_notif_prefs(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Accès refusé'; end if;
  insert into at_notif_prefs(user_id, prefs, updated_at) values (auth.uid(), coalesce(p, '{}'::jsonb), now())
  on conflict (user_id) do update set prefs = excluded.prefs, updated_at = now();
end $$;
revoke all on function public.at_push_subscribe(text, text, text), public.at_push_unsubscribe(text), public.at_set_notif_prefs(jsonb) from public, anon;
grant execute on function public.at_push_subscribe(text, text, text), public.at_push_unsubscribe(text), public.at_set_notif_prefs(jsonb) to authenticated;

-- Vérification automatique toutes les 2 minutes
select cron.schedule('at-notify', '*/2 * * * *', $$
  select net.http_post(
    url := 'https://juhnkuxxzomaramxmuik.supabase.co/functions/v1/smooth-task',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron', (select v from public.at_notif_secret where k = 'cron')),
    body := '{"action":"run"}'::jsonb)
$$);
