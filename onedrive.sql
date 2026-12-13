-- =====================================================================
--  Action Trauma : journal des copies de talons et documents fiscaux dans OneDrive.
--  Seule la fonction d'envoi (smooth-task) y écrit. À exécuter une fois. Peut être relancé.
-- =====================================================================
create table if not exists public.at_onedrive_log(
  talon_id text primary key,
  path text,
  copied_at timestamptz not null default now()
);
alter table public.at_onedrive_log enable row level security;
grant select, insert, update, delete on public.at_onedrive_log to service_role;
