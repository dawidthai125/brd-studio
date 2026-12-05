-- Sesje (podejścia, miksy, mastery) zapisują się w telefonie. Na serwer trafiają tylko kopie masterów
-- („Zapisz w chmurze”) – w maksymalnie 5 projektach na konto; każdy kolejny projekt = 1 BRD Coin (decyzja Dawida 5.12.2026).

update public.app_config set value = value || '{"cloud_projects": 5}', updated_at = now() where key = 'project_limits';

create table public.account_slots (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  extra_cloud_projects int not null default 0 check (extra_cloud_projects >= 0),
  updated_at timestamptz not null default now()
);
alter table public.account_slots enable row level security;
create policy "własne miejsca konta" on public.account_slots for select to authenticated using (owner_id = (select auth.uid()));
revoke all on public.account_slots from anon;
revoke insert, update, delete, truncate, references, trigger on public.account_slots from authenticated;

create or replace function private.cloud_project_limit(p_owner uuid) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>'cloud_projects')::int from public.app_config where key = 'project_limits'), 5)
       + coalesce((select extra_cloud_projects from public.account_slots where owner_id = p_owner), 0)
$$;
revoke all on function private.cloud_project_limit(uuid) from public, anon, authenticated;

-- Strażnik masterów: limit w projekcie + limit projektów z kopiami w chmurze na konto.
create or replace function private.enforce_master_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind <> 'master' or new.project_id is null then return new; end if;
  perform 1 from public.projects where id = new.project_id for update;
  if (select count(*) from public.assets where project_id = new.project_id and kind = 'master') >= private.project_limit(new.project_id, 'masters') then
    raise exception 'limit_masters' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.assets where project_id = new.project_id and kind = 'master')
     and (select count(distinct project_id) from public.assets where owner_id = new.owner_id and kind = 'master' and project_id is not null)
         >= private.cloud_project_limit(new.owner_id) then
    raise exception 'limit_cloud_projects' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function private.enforce_master_limit() from public, anon, authenticated;

create or replace function public.buy_account_slot(p_kind text, p_ref uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_cfg jsonb;
  v_balance int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_kind <> 'cloud_projects' then raise exception 'bad_kind'; end if;
  if not public.subscription_active(v_uid) then raise exception 'no_subscription'; end if;
  select value into v_cfg from public.app_config where key = 'project_limits';
  if exists (select 1 from public.coin_ledger where owner_id = v_uid and reason = 'project_slot' and ref = p_ref::text) then
    select balance into v_balance from public.wallets where owner_id = v_uid;
  else
    if exists (select 1 from public.account_slots where owner_id = v_uid and extra_cloud_projects >= coalesce((v_cfg->>'max_extra')::int, 50)) then
      raise exception 'max_slots';
    end if;
    v_balance := public.coins_apply(v_uid, -coalesce((v_cfg->>'slot_cost')::int, 1), 'project_slot', p_ref::text);
    insert into public.account_slots (owner_id, extra_cloud_projects) values (v_uid, 1)
    on conflict (owner_id) do update set extra_cloud_projects = public.account_slots.extra_cloud_projects + 1, updated_at = now();
  end if;
  return jsonb_build_object('limit', private.cloud_project_limit(v_uid), 'balance', v_balance);
end $$;
revoke all on function public.buy_account_slot(text, uuid) from public, anon;
grant execute on function public.buy_account_slot(text, uuid) to authenticated;
