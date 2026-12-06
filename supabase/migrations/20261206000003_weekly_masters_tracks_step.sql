-- Decyzje Dawida 6.12.2026:
--  * limit masterów odnawia się co 7 dni od pierwszego użycia, osobno dla każdego projektu;
--    usunięcie mastera nie zwalnia miejsca; dokupione miejsca podnoszą limit na stałe (odnawiają się co tydzień);
--  * arkusze tekstu: bez zmian (limit na projekt);
--  * ścieżki wokalu: 4 na projekt, każda kolejna = 1 BRD Coin (na stałe dla konta).
-- Mastery powstają w telefonie, więc aplikacja zgłasza każdy nowy master funkcją master_use przed zapisem.

update public.app_config set value = value || '{"tracks_step": 1, "master_window_days": 7}', updated_at = now() where key = 'project_limits';

create table if not exists public.master_windows (
  project_id uuid primary key, -- bez klucza obcego: liczy się też po usunięciu projektu/mastera
  owner_id uuid not null references auth.users (id) on delete cascade,
  window_start timestamptz not null,
  used int not null default 0,
  refs text[] not null default '{}',
  updated_at timestamptz not null default now()
);
create index if not exists master_windows_owner_idx on public.master_windows (owner_id);
alter table public.master_windows enable row level security;
create policy "własne okna masterów" on public.master_windows for select to authenticated using (owner_id = (select auth.uid()));
revoke all on public.master_windows from anon;
revoke insert, update, delete, truncate, references, trigger on public.master_windows from authenticated;

create or replace function private.master_window_days() returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>'master_window_days')::int from public.app_config where key = 'project_limits'), 7)
$$;
revoke all on function private.master_window_days() from public, anon, authenticated;

create or replace function public.master_week_status(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); w public.master_windows; v_days int := private.master_window_days(); v_active boolean;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into w from public.master_windows where project_id = p_project and owner_id = v_uid;
  v_active := found and w.window_start + make_interval(days => v_days) > now();
  return jsonb_build_object('used', case when v_active then w.used else 0 end,
    'limit', private.project_limit(p_project, 'masters'),
    'resets_at', case when v_active then w.window_start + make_interval(days => v_days) end);
end $$;

-- Zgłoszenie nowego mastera (idempotentne po p_ref). Rzuca limit_masters_week, gdy tydzień jest wykorzystany.
create or replace function public.master_use(p_project uuid, p_ref uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); w public.master_windows; v_days int := private.master_window_days(); v_limit int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not public.subscription_active(v_uid) then raise exception 'no_subscription'; end if;
  if not exists (select 1 from public.projects where id = p_project and owner_id = v_uid) then raise exception 'no_project'; end if;
  if private.in_trial(v_uid) and not exists (select 1 from public.trial_claims where owner_id = v_uid and project_id = p_project) then
    raise exception 'limit_trial_projects' using errcode = 'P0001';
  end if;
  insert into public.master_windows (project_id, owner_id, window_start) values (p_project, v_uid, now()) on conflict (project_id) do nothing;
  select * into w from public.master_windows where project_id = p_project and owner_id = v_uid for update;
  if not found then raise exception 'no_project'; end if;
  if p_ref::text = any (w.refs) then return public.master_week_status(p_project); end if;
  -- nowe okno: 7 dni od pierwszego mastera po wygaśnięciu poprzedniego
  if w.window_start + make_interval(days => v_days) <= now() then
    update public.master_windows set window_start = now(), used = 0, refs = '{}' where project_id = p_project;
    w.used := 0;
  end if;
  v_limit := private.project_limit(p_project, 'masters');
  if w.used >= v_limit then raise exception 'limit_masters_week' using errcode = 'P0001'; end if;
  update public.master_windows set used = used + 1, refs = (refs || p_ref::text)[greatest(1, cardinality(refs) - 98):], updated_at = now() where project_id = p_project;
  return public.master_week_status(p_project);
end $$;
revoke all on function public.master_week_status(uuid), public.master_use(uuid, uuid) from public, anon;
grant execute on function public.master_week_status(uuid), public.master_use(uuid, uuid) to authenticated;
