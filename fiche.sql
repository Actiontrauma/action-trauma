-- =====================================================================
--  Action Trauma : un employé ou un chef peut modifier sa propre fiche
--  (adresse, date de naissance, retrait d'impôt, téléphone, courriel,
--   véhicule VERS et SUR les évènements). Rien d'autre.
--  À exécuter une fois dans Supabase > SQL Editor > Run. Peut être relancé.
-- =====================================================================
create or replace function public.at_update_my_fiche(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare me text := public.at_my_emp(); c jsonb; e jsonb; pr jsonb; idx int; k text;
begin
  if me is null then raise exception 'Aucun employé n''est associé à ce compte'; end if;
  -- Renseignements personnels (prive/<employé>)
  select data into pr from at_docs where path = 'prive/' || me;
  pr := coalesce(pr, '{}'::jsonb);
  foreach k in array array['adresse', 'naissance', 'impot'] loop
    if p ? k then pr := jsonb_set(pr, array[k], to_jsonb(left(coalesce(p->>k, ''), 300))); end if;
  end loop;
  insert into at_docs(path, col, data, updated_at) values ('prive/' || me, 'prive', pr, now())
    on conflict (path) do update set data = excluded.data, updated_at = now();
  -- Coordonnées et véhicules (liste des employés)
  select data into c from at_docs where path = 'config/entreprise' for update;
  select (t.ord - 1)::int into idx from jsonb_array_elements(c->'employes') with ordinality as t(x, ord) where t.x->>'id' = me;
  if idx is null then raise exception 'Fiche employé introuvable'; end if;
  e := c->'employes'->idx;
  foreach k in array array['tel', 'courriel', 'vers', 'sur'] loop
    if p ? k then e := jsonb_set(e, array[k], to_jsonb(left(coalesce(p->>k, ''), 200))); end if;
  end loop;
  update at_docs set data = jsonb_set(c, array['employes', idx::text], e), updated_at = now() where path = 'config/entreprise';
end $$;
revoke all on function public.at_update_my_fiche(jsonb) from public, anon;
grant execute on function public.at_update_my_fiche(jsonb) to authenticated;
