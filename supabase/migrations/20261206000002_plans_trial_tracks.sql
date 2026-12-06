-- Zlecenie Dawida 6.12.2026:
--  * plan roczny: każdy limit ×2, 10 BRD Coins co miesiąc (miesięczny: 5 przy każdej płatności),
--  * okres próbny: maks. 2 projekty z miksem i masterem, usunięcie projektu nie zwraca miejsca, 1 jednorazowy reset,
--  * ścieżki wokalu: 4 na projekt (×2 w rocznym), +2 na stałe dla całego konta za 1 BRD Coin.

update public.app_config set value = value || '{"tracks": 4, "tracks_step": 2, "trial_projects": 2, "trial_resets": 1}', updated_at = now() where key = 'project_limits';
update public.app_config set value = value || '{"grant_per_month_yearly": 10}', updated_at = now() where key = 'coins';
-- yearly_enabled = false, dopóki Dawid nie zatwierdzi ceny i produktu w sklepach.
-- iOS: osobny produkt w tej samej grupie subskrypcji; Android: plan bazowy „yearly” produktu brd_studio (funkcja przekazuje „brd_studio:yearly”).
update public.app_config set value = value || '{"yearly_products": ["brd_studio_yearly", "brd_studio:yearly"], "limit_multiplier_yearly": 2, "yearly_enabled": false, "yearly_price_pln": 439.89}', updated_at = now() where key = 'store';

alter table public.subscriptions add column if not exists plan text not null default 'monthly' check (plan in ('monthly', 'yearly'));

-- ---------- plan i mnożnik limitów ----------
create or replace function private.plan_of(p_owner uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.plan from public.subscriptions s
    where s.owner_id = p_owner and s.status in ('active', 'grace') and coalesce(s.current_period_end, s.trial_ends_at) > now()
    order by (s.plan = 'yearly') desc limit 1), 'monthly')
$$;
create or replace function private.limit_mult(p_owner uuid) returns int
language sql stable security definer set search_path = '' as $$
  select case when private.plan_of(p_owner) = 'yearly'
    then coalesce((select (value->>'limit_multiplier_yearly')::int from public.app_config where key = 'store'), 2) else 1 end
$$;
-- Okres próbny = jest aktywny trial i nie ma żadnej opłaconej subskrypcji.
create or replace function private.in_trial(p_owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.subscriptions s where s.owner_id = p_owner and s.status = 'trial' and coalesce(s.trial_ends_at, s.current_period_end) > now())
     and not exists (select 1 from public.subscriptions s where s.owner_id = p_owner and s.status in ('active', 'grace') and coalesce(s.current_period_end, s.trial_ends_at) > now())
$$;
revoke all on function private.plan_of(uuid), private.limit_mult(uuid), private.in_trial(uuid) from public, anon, authenticated;

-- Limity w projekcie: podstawa × mnożnik planu + dokupione miejsca.
create or replace function private.project_limit(p_project uuid, p_kind text) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>p_kind)::int from public.app_config where key = 'project_limits'), 5)
           * private.limit_mult((select owner_id from public.projects where id = p_project))
       + coalesce((select case p_kind when 'notes' then extra_notes else extra_masters end
                   from public.project_slots where project_id = p_project), 0)
$$;
create or replace function private.cloud_project_limit(p_owner uuid) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>'cloud_projects')::int from public.app_config where key = 'project_limits'), 5) * private.limit_mult(p_owner)
       + coalesce((select extra_cloud_projects from public.account_slots where owner_id = p_owner), 0)
$$;
revoke all on function private.project_limit(uuid, text), private.cloud_project_limit(uuid) from public, anon, authenticated;

-- ---------- monety w planie rocznym: 10 co miesiąc ----------
create table if not exists public.paid_periods (
  ref text primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  plan text not null,
  starts_at timestamptz not null,
  months int not null,
  created_at timestamptz not null default now()
);
create index if not exists paid_periods_owner_idx on public.paid_periods (owner_id);
alter table public.paid_periods enable row level security;
revoke all on public.paid_periods from anon, authenticated;

-- Dopisuje należne miesięczne monety za opłacone lata (idempotentnie: ref = płatność#mN).
create or replace function private.yearly_catchup(p_owner uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_grant int := coalesce((select (value->>'grant_per_month_yearly')::int from public.app_config where key = 'coins'), 10);
  v_added int := 0;
  r record;
  k int;
begin
  -- po zwrocie lub cofnięciu subskrypcji dalsze miesiące nie są naliczane
  if not exists (select 1 from public.subscriptions where owner_id = p_owner and plan = 'yearly' and status in ('active', 'grace', 'billing_retry', 'expired')) then return 0; end if;
  for r in select * from public.paid_periods where owner_id = p_owner and plan = 'yearly' loop
    for k in 0 .. r.months - 1 loop
      exit when r.starts_at + make_interval(months => k) > now();
      if not exists (select 1 from public.coin_ledger where owner_id = p_owner and reason = 'subscription_grant'
                     and ref = case when k = 0 then r.ref else r.ref || '#m' || k end) then
        perform public.coins_apply(p_owner, v_grant, 'subscription_grant', case when k = 0 then r.ref else r.ref || '#m' || k end);
        v_added := v_added + v_grant;
      end if;
    end loop;
  end loop;
  return v_added;
end $$;
revoke all on function private.yearly_catchup(uuid) from public, anon, authenticated;

-- Aplikacja woła przy starcie / przy sprawdzaniu salda.
create or replace function public.coins_sync() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_added int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  v_added := private.yearly_catchup(v_uid);
  return jsonb_build_object('added', v_added, 'balance', coalesce((select balance from public.wallets where owner_id = v_uid), 0), 'plan', private.plan_of(v_uid));
end $$;
revoke all on function public.coins_sync() from public, anon;
grant execute on function public.coins_sync() to authenticated;

create or replace function public.store_apply_subscription(
  p_owner uuid, p_platform public.platform, p_product text, p_original text, p_status public.sub_status,
  p_trial_end timestamptz, p_period_end timestamptz, p_auto_renew boolean, p_paid_ref text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_existing uuid;
  v_grant int;
  v_balance int;
  v_granted int := 0;
  v_plan text;
begin
  select owner_id into v_existing from public.subscriptions where platform = p_platform and original_tx_id = p_original;
  if v_existing is not null and v_existing <> p_owner then raise exception 'subscription_owned_by_other_account'; end if;
  v_plan := case when (select value->'yearly_products' from public.app_config where key = 'store') ? p_product then 'yearly' else 'monthly' end;

  insert into public.subscriptions (owner_id, platform, product_id, original_tx_id, status, trial_ends_at, current_period_end, auto_renew, first_paid_at, plan)
  values (p_owner, p_platform, p_product, p_original, p_status, p_trial_end, p_period_end, coalesce(p_auto_renew, true),
          case when p_paid_ref is not null then now() end, v_plan)
  on conflict (platform, original_tx_id) do update set
    product_id = excluded.product_id, status = excluded.status, plan = excluded.plan,
    trial_ends_at = coalesce(excluded.trial_ends_at, public.subscriptions.trial_ends_at),
    current_period_end = greatest(excluded.current_period_end, public.subscriptions.current_period_end),
    auto_renew = excluded.auto_renew,
    first_paid_at = coalesce(public.subscriptions.first_paid_at, excluded.first_paid_at);

  if p_paid_ref is not null and p_status in ('active', 'grace') then
    if v_plan = 'yearly' then
      insert into public.paid_periods (ref, owner_id, plan, starts_at, months) values (p_paid_ref, p_owner, 'yearly', now(), 12)
      on conflict (ref) do nothing;
      v_granted := private.yearly_catchup(p_owner);
      select balance into v_balance from public.wallets where owner_id = p_owner;
    else
      select coalesce((value->>'grant_per_paid_period')::int, 5) into v_grant from public.app_config where key = 'coins';
      if not exists (select 1 from public.coin_ledger where owner_id = p_owner and reason = 'subscription_grant' and ref = p_paid_ref) then
        v_granted := v_grant;
      end if;
      v_balance := public.coins_apply(p_owner, v_grant, 'subscription_grant', p_paid_ref);
    end if;
  end if;
  return jsonb_build_object('status', p_status, 'plan', v_plan, 'coins_granted', v_granted, 'balance', v_balance);
end $$;
revoke all on function public.store_apply_subscription(uuid, public.platform, text, text, public.sub_status, timestamptz, timestamptz, boolean, text) from public, anon, authenticated;
grant execute on function public.store_apply_subscription(uuid, public.platform, text, text, public.sub_status, timestamptz, timestamptz, boolean, text) to service_role;

-- ---------- okres próbny: 2 projekty z miksem i masterem ----------
create table if not exists public.trial_claims (
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null, -- bez klucza obcego: usunięcie projektu nie zwraca miejsca
  reset boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (owner_id, project_id)
);
create table if not exists public.trial_state (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  resets_used int not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.trial_claims enable row level security;
alter table public.trial_state enable row level security;
create policy "własne projekty próbne" on public.trial_claims for select to authenticated using (owner_id = (select auth.uid()));
create policy "własny stan próbny" on public.trial_state for select to authenticated using (owner_id = (select auth.uid()));
revoke all on public.trial_claims, public.trial_state from anon;
revoke insert, update, delete, truncate, references, trigger on public.trial_claims, public.trial_state from authenticated;

create or replace function public.trial_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_cfg jsonb;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select value into v_cfg from public.app_config where key = 'project_limits';
  return jsonb_build_object(
    'trial', private.in_trial(v_uid),
    'plan', private.plan_of(v_uid),
    'limit', coalesce((v_cfg->>'trial_projects')::int, 2),
    'used', (select count(*) from public.trial_claims where owner_id = v_uid and not reset),
    'projects', coalesce((select jsonb_agg(project_id) from public.trial_claims where owner_id = v_uid), '[]'::jsonb),
    'resets_left', greatest(0, coalesce((v_cfg->>'trial_resets')::int, 1) - coalesce((select resets_used from public.trial_state where owner_id = v_uid), 0)));
end $$;

-- Zajmuje miejsce okresu próbnego dla projektu (przed pierwszym miksem/masterem). Poza trialem nic nie robi.
create or replace function public.trial_claim(p_project uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_limit int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not public.subscription_active(v_uid) then raise exception 'no_subscription'; end if;
  if not private.in_trial(v_uid) then return public.trial_status(); end if;
  if not exists (select 1 from public.projects where id = p_project and owner_id = v_uid) then raise exception 'no_project'; end if;
  perform 1 from public.trial_state where owner_id = v_uid for update;
  if not exists (select 1 from public.trial_claims where owner_id = v_uid and project_id = p_project) then
    v_limit := coalesce((select (value->>'trial_projects')::int from public.app_config where key = 'project_limits'), 2);
    if (select count(*) from public.trial_claims where owner_id = v_uid and not reset) >= v_limit then
      raise exception 'limit_trial_projects' using errcode = 'P0001';
    end if;
    insert into public.trial_state (owner_id) values (v_uid) on conflict do nothing;
    insert into public.trial_claims (owner_id, project_id) values (v_uid, p_project);
  end if;
  return public.trial_status();
end $$;

-- Jednorazowe odnowienie limitu w okresie próbnym (projekty już odblokowane zostają odblokowane).
create or replace function public.trial_reset() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_max int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not private.in_trial(v_uid) then raise exception 'not_in_trial'; end if;
  v_max := coalesce((select (value->>'trial_resets')::int from public.app_config where key = 'project_limits'), 1);
  insert into public.trial_state (owner_id) values (v_uid) on conflict do nothing;
  if (select resets_used from public.trial_state where owner_id = v_uid for update) >= v_max then raise exception 'no_resets_left'; end if;
  update public.trial_state set resets_used = resets_used + 1, updated_at = now() where owner_id = v_uid;
  update public.trial_claims set reset = true where owner_id = v_uid;
  return public.trial_status();
end $$;
revoke all on function public.trial_status(), public.trial_claim(uuid), public.trial_reset() from public, anon;
grant execute on function public.trial_status(), public.trial_claim(uuid), public.trial_reset() to authenticated;

-- ---------- ścieżki wokalu ----------
alter table public.account_slots add column if not exists extra_tracks int not null default 0 check (extra_tracks >= 0);

create table if not exists public.project_tracks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  name text not null default 'Ścieżka' check (char_length(name) <= 40),
  role text not null default 'other' check (role in ('double', 'adlib', 'harmony', 'other')),
  gain real not null default 0.7 check (gain between 0 and 2),
  pan real not null default 0 check (pan between -1 and 1),
  muted boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists project_tracks_project_idx on public.project_tracks (project_id, created_at);
create index if not exists project_tracks_owner_idx on public.project_tracks (owner_id);
alter table public.project_tracks enable row level security;
create policy "własne ścieżki – odczyt" on public.project_tracks for select to authenticated using (owner_id = (select auth.uid()));
create policy "własne ścieżki – dodanie" on public.project_tracks for insert to authenticated
  with check (owner_id = (select auth.uid()) and exists (select 1 from public.projects p where p.id = project_id and p.owner_id = (select auth.uid())));
create policy "własne ścieżki – zmiana" on public.project_tracks for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "własne ścieżki – usunięcie" on public.project_tracks for delete to authenticated using (owner_id = (select auth.uid()));
revoke all on public.project_tracks from anon;
revoke truncate, references, trigger, update on public.project_tracks from authenticated;
grant update (name, gain, pan, muted) on public.project_tracks to authenticated;

-- Limit ścieżek w projekcie (główny wokal + dodatkowe): podstawa × plan + dokupione dla konta.
create or replace function private.track_limit(p_owner uuid) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>'tracks')::int from public.app_config where key = 'project_limits'), 4) * private.limit_mult(p_owner)
       + coalesce((select extra_tracks from public.account_slots where owner_id = p_owner), 0)
$$;
create or replace function private.enforce_track_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.projects where id = new.project_id for update;
  -- +1: ścieżka główna istnieje zawsze i nie jest zapisana w tabeli
  if (select count(*) from public.project_tracks where project_id = new.project_id) + 1 >= private.track_limit(new.owner_id) then
    raise exception 'limit_tracks' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists project_tracks_limit on public.project_tracks;
create trigger project_tracks_limit before insert on public.project_tracks for each row execute function private.enforce_track_limit();
revoke all on function private.track_limit(uuid), private.enforce_track_limit() from public, anon, authenticated;

-- Strażnik masterów: + w okresie próbnym kopia w chmurze tylko z odblokowanego projektu.
create or replace function private.enforce_master_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind <> 'master' or new.project_id is null then return new; end if;
  perform 1 from public.projects where id = new.project_id for update;
  if private.in_trial(new.owner_id) and not exists (select 1 from public.trial_claims where owner_id = new.owner_id and project_id = new.project_id) then
    raise exception 'limit_trial_projects' using errcode = 'P0001';
  end if;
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

-- Zakup miejsc dla całego konta: projekty w chmurze (+1) albo ścieżki (+2 w każdym projekcie).
create or replace function public.buy_account_slot(p_kind text, p_ref uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_cfg jsonb;
  v_balance int;
  v_step int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_kind not in ('cloud_projects', 'tracks') then raise exception 'bad_kind'; end if;
  if not public.subscription_active(v_uid) then raise exception 'no_subscription'; end if;
  select value into v_cfg from public.app_config where key = 'project_limits';
  v_step := case when p_kind = 'tracks' then coalesce((v_cfg->>'tracks_step')::int, 2) else 1 end;
  if exists (select 1 from public.coin_ledger where owner_id = v_uid and reason = 'project_slot' and ref = p_ref::text) then
    select balance into v_balance from public.wallets where owner_id = v_uid;
  else
    if exists (select 1 from public.account_slots where owner_id = v_uid
               and case p_kind when 'tracks' then extra_tracks / v_step else extra_cloud_projects end >= coalesce((v_cfg->>'max_extra')::int, 50)) then
      raise exception 'max_slots';
    end if;
    v_balance := public.coins_apply(v_uid, -coalesce((v_cfg->>'slot_cost')::int, 1), 'project_slot', p_ref::text);
    insert into public.account_slots (owner_id, extra_cloud_projects, extra_tracks)
      values (v_uid, case when p_kind = 'cloud_projects' then 1 else 0 end, case when p_kind = 'tracks' then v_step else 0 end)
    on conflict (owner_id) do update set
      extra_cloud_projects = public.account_slots.extra_cloud_projects + case when p_kind = 'cloud_projects' then 1 else 0 end,
      extra_tracks = public.account_slots.extra_tracks + case when p_kind = 'tracks' then v_step else 0 end,
      updated_at = now();
  end if;
  return jsonb_build_object('limit', case when p_kind = 'tracks' then private.track_limit(v_uid) else private.cloud_project_limit(v_uid) end, 'balance', v_balance);
end $$;
revoke all on function public.buy_account_slot(text, uuid) from public, anon;
grant execute on function public.buy_account_slot(text, uuid) to authenticated;

-- Limity widoczne w aplikacji (z uwzględnieniem planu).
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
    'masters', case when p_project is null then null else private.project_limit(p_project, 'masters') end,
    'slot_cost', coalesce((v_cfg->>'slot_cost')::int, 1));
end $$;
revoke all on function public.my_limits(uuid) from public, anon;
grant execute on function public.my_limits(uuid) to authenticated;
