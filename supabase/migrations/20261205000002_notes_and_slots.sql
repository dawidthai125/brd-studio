-- Notatnik z tekstem utworu (arkusze w projekcie) i limity miejsc w projekcie.
-- W każdym projekcie: 5 arkuszy tekstu i 5 zapisanych masterów. Każde kolejne miejsce
-- kosztuje 1 BRD Coin i dotyczy tylko tego jednego projektu (decyzja Dawida 5.12.2026).

insert into public.app_config (key, value) values
  ('project_limits', '{"notes": 5, "masters": 5, "slot_cost": 1, "note_chars": 6000, "max_extra": 50}')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- ---------- arkusze tekstu ----------
create table public.project_notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  title text not null default 'Tekst' check (char_length(title) <= 60),
  body text not null default '' check (char_length(body) <= 6000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index project_notes_project_idx on public.project_notes (project_id, created_at);
create index project_notes_owner_idx on public.project_notes (owner_id);
create trigger project_notes_touch before update on public.project_notes
  for each row execute function public.touch_updated_at();

alter table public.project_notes enable row level security;
create policy "własne teksty – odczyt" on public.project_notes for select to authenticated using (owner_id = (select auth.uid()));
create policy "własne teksty – dodanie" on public.project_notes for insert to authenticated
  with check (owner_id = (select auth.uid())
              and exists (select 1 from public.projects p where p.id = project_id and p.owner_id = (select auth.uid())));
create policy "własne teksty – zmiana" on public.project_notes for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "własne teksty – usunięcie" on public.project_notes for delete to authenticated using (owner_id = (select auth.uid()));
revoke all on public.project_notes from anon;
revoke truncate, references, trigger on public.project_notes from authenticated;
revoke update on public.project_notes from authenticated;
grant update (title, body) on public.project_notes to authenticated;

-- ---------- dokupione miejsca (tylko serwer zmienia) ----------
create table public.project_slots (
  project_id uuid primary key references public.projects (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  extra_notes int not null default 0 check (extra_notes >= 0),
  extra_masters int not null default 0 check (extra_masters >= 0),
  updated_at timestamptz not null default now()
);
create index project_slots_owner_idx on public.project_slots (owner_id);
alter table public.project_slots enable row level security;
create policy "własne miejsca" on public.project_slots for select to authenticated using (owner_id = (select auth.uid()));
revoke all on public.project_slots from anon;
revoke insert, update, delete, truncate, references, trigger on public.project_slots from authenticated;

-- Limit danego rodzaju w projekcie: podstawa z app_config + dokupione miejsca.
create or replace function private.project_limit(p_project uuid, p_kind text) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>p_kind)::int from public.app_config where key = 'project_limits'), 5)
       + coalesce((select case p_kind when 'notes' then extra_notes else extra_masters end
                   from public.project_slots where project_id = p_project), 0)
$$;
revoke all on function private.project_limit(uuid, text) from public, anon, authenticated;

-- Strażnicy limitów (blokada projektu chroni przed równoległym dodawaniem).
create or replace function private.enforce_note_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.projects where id = new.project_id for update;
  if (select count(*) from public.project_notes where project_id = new.project_id) >= private.project_limit(new.project_id, 'notes') then
    raise exception 'limit_notes' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger project_notes_limit before insert on public.project_notes
  for each row execute function private.enforce_note_limit();

create or replace function private.enforce_master_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind <> 'master' or new.project_id is null then return new; end if;
  perform 1 from public.projects where id = new.project_id for update;
  if (select count(*) from public.assets where project_id = new.project_id and kind = 'master') >= private.project_limit(new.project_id, 'masters') then
    raise exception 'limit_masters' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger assets_master_limit before insert on public.assets
  for each row execute function private.enforce_master_limit();
revoke all on function private.enforce_note_limit(), private.enforce_master_limit() from public, anon, authenticated;

-- Zakup miejsca za monety. p_ref (uuid z aplikacji) chroni przed podwójnym pobraniem przy ponowieniu.
create or replace function public.buy_project_slot(p_project uuid, p_kind text, p_ref uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_cfg jsonb;
  v_cost int;
  v_balance int;
  v_done boolean;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_kind not in ('notes', 'masters') then raise exception 'bad_kind'; end if;
  if not exists (select 1 from public.projects where id = p_project and owner_id = v_uid) then raise exception 'no_project'; end if;
  if not public.subscription_active(v_uid) then raise exception 'no_subscription'; end if;
  select value into v_cfg from public.app_config where key = 'project_limits';
  v_cost := coalesce((v_cfg->>'slot_cost')::int, 1);

  -- ponowienie tego samego zakupu: nic nie pobieraj drugi raz
  v_done := exists (select 1 from public.coin_ledger where owner_id = v_uid and reason = 'project_slot' and ref = p_ref::text);
  if not v_done then
    if exists (select 1 from public.project_slots where project_id = p_project
               and case p_kind when 'notes' then extra_notes else extra_masters end >= coalesce((v_cfg->>'max_extra')::int, 50)) then
      raise exception 'max_slots';
    end if;
    v_balance := public.coins_apply(v_uid, -v_cost, 'project_slot', p_ref::text);
    insert into public.project_slots (project_id, owner_id, extra_notes, extra_masters)
      values (p_project, v_uid, case when p_kind = 'notes' then 1 else 0 end, case when p_kind = 'masters' then 1 else 0 end)
    on conflict (project_id) do update set
      extra_notes = public.project_slots.extra_notes + case when p_kind = 'notes' then 1 else 0 end,
      extra_masters = public.project_slots.extra_masters + case when p_kind = 'masters' then 1 else 0 end,
      updated_at = now();
  else
    select balance into v_balance from public.wallets where owner_id = v_uid;
  end if;
  return jsonb_build_object('limit', private.project_limit(p_project, p_kind), 'balance', v_balance);
end $$;
revoke all on function public.buy_project_slot(uuid, text, uuid) from public, anon;
grant execute on function public.buy_project_slot(uuid, text, uuid) to authenticated;
