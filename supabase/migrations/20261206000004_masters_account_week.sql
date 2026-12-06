-- Limit masterów: jeden tygodniowy limit na KONTO (decyzja Dawida 6.12.2026), nie osobno na projekt.
-- Okno 7 dni od pierwszego mastera, usunięcie nie zwalnia miejsca, dokupione miejsca (+1 za coin) na stałe dla konta.

alter table public.account_slots add column if not exists extra_masters int not null default 0;

-- dotychczas kupione miejsca w projektach przechodzą na konto
insert into public.account_slots (owner_id, extra_cloud_projects, extra_tracks, extra_masters)
select owner_id, 0, 0, sum(extra_masters) from public.project_slots where extra_masters > 0 group by owner_id
on conflict (owner_id) do update set extra_masters = public.account_slots.extra_masters + excluded.extra_masters, updated_at = now();
update public.project_slots set extra_masters = 0 where extra_masters > 0;

create table if not exists public.master_account_windows (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  window_start timestamptz not null default now(),
  used int not null default 0,
  refs text[] not null default '{}',
  updated_at timestamptz not null default now()
);
alter table public.master_account_windows enable row level security;
revoke all on public.master_account_windows from anon, authenticated;

-- aktywne okna projektów łączą się w okno konta
insert into public.master_account_windows (owner_id, window_start, used, refs)
select w.owner_id, min(w.window_start), sum(w.used),
       coalesce((select array_agg(r) from public.master_windows x, unnest(x.refs) r
                 where x.owner_id = w.owner_id and x.window_start + make_interval(days => private.master_window_days()) > now()), '{}')
from public.master_windows w
where w.window_start + make_interval(days => private.master_window_days()) > now()
group by w.owner_id
on conflict (owner_id) do nothing;

create or replace function private.master_limit(p_owner uuid) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>'masters')::int from public.app_config where key = 'project_limits'), 5) * private.limit_mult(p_owner)
       + coalesce((select extra_masters from public.account_slots where owner_id = p_owner), 0)
$$;

-- limit masterów zapisanych w projekcie (kopie w chmurze) rośnie razem z miejscami konta
create or replace function private.project_limit(p_project uuid, p_kind text) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>p_kind)::int from public.app_config where key = 'project_limits'), 5)
           * private.limit_mult((select owner_id from public.projects where id = p_project))
       + coalesce((select case p_kind when 'notes' then extra_notes else extra_masters end
                   from public.project_slots where project_id = p_project), 0)
       + case when p_kind = 'masters' then coalesce((select a.extra_masters from public.account_slots a
                   join public.projects p on p.owner_id = a.owner_id where p.id = p_project), 0) else 0 end
$$;

create or replace function public.master_week_status(p_project uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); w public.master_account_windows; v_days int := private.master_window_days(); v_active boolean;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into w from public.master_account_windows where owner_id = v_uid;
  v_active := found and w.window_start + make_interval(days => v_days) > now();
  return jsonb_build_object('used', case when v_active then w.used else 0 end,
    'limit', private.master_limit(v_uid),
    'resets_at', case when v_active then w.window_start + make_interval(days => v_days) end,
    'scope', 'account');
end $$;

create or replace function public.master_use(p_project uuid, p_ref uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); w public.master_account_windows; v_days int := private.master_window_days(); v_limit int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not public.subscription_active(v_uid) then raise exception 'no_subscription'; end if;
  if not exists (select 1 from public.projects where id = p_project and owner_id = v_uid) then raise exception 'no_project'; end if;
  if private.in_trial(v_uid) and not exists (select 1 from public.trial_claims where owner_id = v_uid and project_id = p_project) then
    raise exception 'limit_trial_projects' using errcode = 'P0001';
  end if;
  insert into public.master_account_windows (owner_id, window_start) values (v_uid, now()) on conflict (owner_id) do nothing;
  select * into w from public.master_account_windows where owner_id = v_uid for update;
  if p_ref::text = any (w.refs) then return public.master_week_status(p_project); end if;
  if w.window_start + make_interval(days => v_days) <= now() then
    update public.master_account_windows set window_start = now(), used = 0, refs = '{}' where owner_id = v_uid;
    w.used := 0;
  end if;
  v_limit := private.master_limit(v_uid);
  if w.used >= v_limit then raise exception 'limit_masters_week' using errcode = 'P0001'; end if;
  update public.master_account_windows set used = used + 1, refs = (refs || p_ref::text)[greatest(1, cardinality(refs) - 98):], updated_at = now()
   where owner_id = v_uid;
  return public.master_week_status(p_project);
end $$;

create or replace function public.buy_account_slot(p_kind text, p_ref uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_cfg jsonb;
  v_balance int;
  v_step int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_kind not in ('cloud_projects', 'tracks', 'masters') then raise exception 'bad_kind'; end if;
  if not public.subscription_active(v_uid) then raise exception 'no_subscription'; end if;
  select value into v_cfg from public.app_config where key = 'project_limits';
  v_step := case when p_kind = 'tracks' then coalesce((v_cfg->>'tracks_step')::int, 2) else 1 end;
  if exists (select 1 from public.coin_ledger where owner_id = v_uid and reason = 'project_slot' and ref = p_ref::text) then
    select balance into v_balance from public.wallets where owner_id = v_uid;
  else
    if exists (select 1 from public.account_slots where owner_id = v_uid
               and case p_kind when 'tracks' then extra_tracks / v_step when 'masters' then extra_masters else extra_cloud_projects end
                   >= coalesce((v_cfg->>'max_extra')::int, 50)) then
      raise exception 'max_slots';
    end if;
    v_balance := public.coins_apply(v_uid, -coalesce((v_cfg->>'slot_cost')::int, 1), 'project_slot', p_ref::text);
    insert into public.account_slots (owner_id, extra_cloud_projects, extra_tracks, extra_masters)
      values (v_uid, case when p_kind = 'cloud_projects' then 1 else 0 end, case when p_kind = 'tracks' then v_step else 0 end,
              case when p_kind = 'masters' then 1 else 0 end)
    on conflict (owner_id) do update set
      extra_cloud_projects = public.account_slots.extra_cloud_projects + case when p_kind = 'cloud_projects' then 1 else 0 end,
      extra_tracks = public.account_slots.extra_tracks + case when p_kind = 'tracks' then v_step else 0 end,
      extra_masters = public.account_slots.extra_masters + case when p_kind = 'masters' then 1 else 0 end,
      updated_at = now();
  end if;
  return jsonb_build_object('limit', case p_kind when 'tracks' then private.track_limit(v_uid) when 'masters' then private.master_limit(v_uid)
                                     else private.cloud_project_limit(v_uid) end, 'balance', v_balance);
end $$;

-- stare wersje aplikacji kupują master „w projekcie” – trafia na konto
create or replace function public.buy_project_slot(p_project uuid, p_kind text, p_ref uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_cfg jsonb;
  v_cost int;
  v_balance int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_kind not in ('notes', 'masters') then raise exception 'bad_kind'; end if;
  if not exists (select 1 from public.projects where id = p_project and owner_id = v_uid) then raise exception 'no_project'; end if;
  if p_kind = 'masters' then return public.buy_account_slot('masters', p_ref); end if;
  if not public.subscription_active(v_uid) then raise exception 'no_subscription'; end if;
  select value into v_cfg from public.app_config where key = 'project_limits';
  v_cost := coalesce((v_cfg->>'slot_cost')::int, 1);
  if not exists (select 1 from public.coin_ledger where owner_id = v_uid and reason = 'project_slot' and ref = p_ref::text) then
    if exists (select 1 from public.project_slots where project_id = p_project and extra_notes >= coalesce((v_cfg->>'max_extra')::int, 50)) then
      raise exception 'max_slots';
    end if;
    v_balance := public.coins_apply(v_uid, -v_cost, 'project_slot', p_ref::text);
    insert into public.project_slots (project_id, owner_id, extra_notes, extra_masters) values (p_project, v_uid, 1, 0)
    on conflict (project_id) do update set extra_notes = public.project_slots.extra_notes + 1, updated_at = now();
  else
    select balance into v_balance from public.wallets where owner_id = v_uid;
  end if;
  return jsonb_build_object('limit', private.project_limit(p_project, p_kind), 'balance', v_balance);
end $$;

create or replace function public.my_limits(p_project uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_cfg jsonb;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select value into v_cfg from public.app_config where key = 'project_limits';
  return jsonb_build_object(
    'plan', private.plan_of(v_uid), 'mult', private.limit_mult(v_uid),
    'tracks', private.track_limit(v_uid), 'tracks_step', coalesce((v_cfg->>'tracks_step')::int, 2),
    'cloud_projects', private.cloud_project_limit(v_uid),
    'notes', case when p_project is null then null else private.project_limit(p_project, 'notes') end,
    'masters', private.master_limit(v_uid),
    'slot_cost', coalesce((v_cfg->>'slot_cost')::int, 1));
end $$;

-- plan roczny włączony (produkty w App Store i Google Play założone 6.12.2026), cena jak w sklepach
update public.app_config set value = value || '{"yearly_enabled": true, "yearly_price_pln": 439.99}', updated_at = now() where key = 'store';
