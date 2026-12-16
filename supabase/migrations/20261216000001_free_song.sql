-- Wersja próbna bez karty: konto, które nigdy nie miało subskrypcji, może zrobić JEDEN utwór na bicie z katalogu.
-- Zasada: wszystkiego, co da się policzyć na serwerze, pilnuje serwer. Aplikacja tylko pokazuje wynik.
--  * darmowy utwór powstaje wyłącznie przez free_start(); zwykły INSERT do projects nadal wymaga subskrypcji,
--  * wpis o wykorzystaniu zostaje po usunięciu utworu i po usunięciu konta (skrót, bez adresu i numeru urządzenia),
--  * pełny plik bitu tylko do darmowego utworu; reszta katalogu to krótkie podglądy (katalog preview/),
--  * bit darmowego utworu jest stały, więc jeden utwór nie zamienia się w wiele.

create table if not exists public.free_slots (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  project_id uuid not null,
  opening boolean not null default true, -- true tylko w trakcie free_start()
  created_at timestamptz not null default now()
);
alter table public.free_slots enable row level security;
revoke all on public.free_slots from public, anon, authenticated;
grant all on public.free_slots to service_role;

-- Bez powiązania z kontem: to zostaje po jego usunięciu. Skrót HMAC z kluczem, który istnieje tylko w bazie.
create table if not exists private.free_used (
  key_hash text primary key,
  kind text not null check (kind in ('email', 'login', 'device')),
  created_at timestamptz not null default now()
);
create table if not exists private.free_secret (
  id boolean primary key default true check (id),
  secret text not null
);
insert into private.free_secret (secret) values (encode(extensions.gen_random_bytes(32), 'hex')) on conflict do nothing;
alter table private.free_used enable row level security;
alter table private.free_secret enable row level security;
revoke all on private.free_used, private.free_secret from public, anon, authenticated;

-- Wyłącznik bez wydawania nowej wersji aplikacji.
insert into public.app_config (key, value) values ('free_song', '{"enabled": true, "keep_months": 24}') on conflict (key) do nothing;

create or replace function private.free_hash(p text) returns text
language sql stable security definer set search_path = '' as $$
  select encode(extensions.hmac(p, (select secret from private.free_secret), 'sha256'), 'hex')
$$;

-- Ten sam adres zapisany inaczej (wielkie litery, dopisek +cos, kropki w Gmailu) to ten sam adres.
create or replace function private.norm_email(p text) returns text
language sql immutable set search_path = '' as $$
  select case when d in ('gmail.com', 'googlemail.com') then replace(l, '.', '') || '@gmail.com' else l || '@' || d end
  from (select split_part(split_part(lower(trim(p)), '@', 1), '+', 1) as l, split_part(lower(trim(p)), '@', 2) as d) x
$$;

create or replace function private.free_enabled() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>'enabled')::boolean from public.app_config where key = 'free_song'), false)
$$;

-- Skróty kasujemy po upływie terminu z polityki prywatności.
create or replace function private.free_purge() returns void
language sql security definer set search_path = '' as $$
  delete from private.free_used where created_at < now()
    - make_interval(months => coalesce((select (value->>'keep_months')::int from public.app_config where key = 'free_song'), 24))
$$;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('brd-free-purge', '17 3 * * *', 'select private.free_purge()');
  end if;
end $$;

create or replace function private.free_identity_keys(p_uid uuid) returns table (kind text, key_hash text)
language sql stable security definer set search_path = '' as $$
  select 'email', private.free_hash('email:' || private.norm_email(u.email)) from auth.users u where u.id = p_uid and coalesce(u.email, '') <> ''
  union
  select 'login', private.free_hash('login:' || i.provider || ':' || i.provider_id) from auth.identities i where i.user_id = p_uid and i.provider <> 'email'
$$;

create or replace function public.free_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_project uuid; v_used boolean;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select p.id into v_project from public.free_slots f join public.projects p on p.id = f.project_id and p.owner_id = v_uid where f.owner_id = v_uid;
  v_used := exists (select 1 from public.free_slots where owner_id = v_uid)
    or exists (select 1 from private.free_identity_keys(v_uid) k join private.free_used u on u.key_hash = k.key_hash);
  return jsonb_build_object(
    -- rozpoczęty utwór zostaje dostępny także po wyłączeniu oferty
    'enabled', (private.free_enabled() or v_project is not null) and not exists (select 1 from public.subscriptions where owner_id = v_uid),
    'used', v_used, 'project_id', v_project);
end $$;

create or replace function public.free_start(p_beat uuid, p_title text, p_device text) returns public.projects
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_row public.projects; v_id uuid := gen_random_uuid(); v_beat public.catalog_beats;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not private.free_enabled() or exists (select 1 from public.subscriptions where owner_id = v_uid) then
    raise exception 'no_subscription' using errcode = 'P0001';
  end if;
  if p_device is null or p_device !~ '^(ios|android):[A-Za-z0-9_-]{8,80}$' then raise exception 'bad_device' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtext('free_song:' || v_uid::text));
  -- Powtórka po zerwanym połączeniu: utwór już jest, oddaj go zamiast błędu.
  select p.* into v_row from public.free_slots f join public.projects p on p.id = f.project_id and p.owner_id = v_uid where f.owner_id = v_uid;
  if found then return v_row; end if;
  if exists (select 1 from public.free_slots where owner_id = v_uid) then raise exception 'free_used' using errcode = 'P0001'; end if;
  select * into v_beat from public.catalog_beats where id = p_beat and active;
  if not found then raise exception 'no_beat' using errcode = 'P0001'; end if;

  perform private.free_purge();
  begin
    insert into private.free_used (key_hash, kind) select k.key_hash, k.kind from private.free_identity_keys(v_uid) k;
  exception when unique_violation then raise exception 'free_used' using errcode = 'P0001'; end;
  begin
    insert into private.free_used (key_hash, kind) values (private.free_hash('device:' || p_device), 'device');
  exception when unique_violation then raise exception 'free_used_device' using errcode = 'P0001'; end;

  insert into public.free_slots (owner_id, project_id) values (v_uid, v_id);
  insert into public.projects (id, owner_id, title, catalog_beat_id, bpm, musical_key)
  values (v_id, v_uid, left(coalesce(nullif(trim(p_title), ''), v_beat.title), 120), v_beat.id, v_beat.bpm, v_beat.musical_key)
  returning * into v_row;
  update public.free_slots set opening = false where owner_id = v_uid;
  return v_row;
end $$;

-- Zapis wierszy konta: bez subskrypcji tylko darmowy utwór (w trakcie free_start) i notatki w nim.
create or replace function private.enforce_account_rows() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_max int; v_n int; v_row jsonb := to_jsonb(new);
begin
  if auth.uid() is null then return new; end if; -- service_role / zadania serwera
  if not public.subscription_active(new.owner_id) then
    if tg_table_name = 'projects' and exists (
      select 1 from public.free_slots where owner_id = new.owner_id and project_id = new.id and opening) then return new; end if;
    if tg_table_name = 'project_notes' and exists (
      select 1 from public.free_slots where owner_id = new.owner_id and project_id = (v_row->>'project_id')::uuid) then return new; end if;
    raise exception 'no_subscription' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext(tg_table_name || new.owner_id::text));
  if tg_table_name = 'projects' then
    select coalesce((value->>'max_projects')::int, 300) into v_max from public.app_config where key = 'project_limits';
    select count(*) into v_n from public.projects where owner_id = new.owner_id;
    if v_n >= v_max then raise exception 'limit_projects' using errcode = 'P0001'; end if;
  elsif tg_table_name = 'assets' then
    select coalesce((value->>'max_assets')::int, 3000) into v_max from public.app_config where key = 'project_limits';
    select count(*) into v_n from public.assets where owner_id = new.owner_id;
    if v_n >= v_max then raise exception 'limit_assets' using errcode = 'P0001'; end if;
  end if;
  return new;
end $$;

-- Zmiana projektu: id i właściciel są stałe dla wszystkich, a bez subskrypcji także bit.
create or replace function private.guard_project_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return new; end if;
  if new.id is distinct from old.id or new.owner_id is distinct from old.owner_id then
    raise exception 'project_locked' using errcode = 'P0001';
  end if;
  if ((new.catalog_beat_id is not null and new.catalog_beat_id is distinct from old.catalog_beat_id)
      or (new.beat_asset_id is not null and new.beat_asset_id is distinct from old.beat_asset_id))
     and not public.subscription_active(new.owner_id) then
    raise exception 'free_beat_locked' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists projects_guard on public.projects;
create trigger projects_guard before update on public.projects for each row execute function private.guard_project_update();

-- Pliki katalogu: subskrypcja = całość; bez niej podglądy i bit własnego darmowego utworu.
create or replace function private.free_beat_path() returns text
language sql stable security definer set search_path = '' as $$
  select c.storage_path from public.free_slots f
  join public.projects p on p.id = f.project_id and p.owner_id = f.owner_id
  join public.catalog_beats c on c.id = p.catalog_beat_id
  where f.owner_id = (select auth.uid())
$$;
drop policy if exists "katalog – podgląd i darmowy utwór" on storage.objects;
create policy "katalog – podgląd i darmowy utwór" on storage.objects for select to authenticated
  using (bucket_id = 'catalog' and (name like 'preview/%' or name = (select private.free_beat_path())));

revoke all on function private.free_hash(text), private.free_purge(), private.norm_email(text), private.free_enabled(), private.free_identity_keys(uuid),
  private.free_beat_path(), private.guard_project_update(), private.enforce_account_rows() from public, anon, authenticated;
grant execute on function private.free_beat_path() to authenticated; -- używa jej polityka
revoke all on function public.free_status(), public.free_start(uuid, text, text) from public, anon;
grant execute on function public.free_status(), public.free_start(uuid, text, text) to authenticated;
