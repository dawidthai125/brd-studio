-- BRD Studio – schemat startowy: profile, projekty, pliki audio, zadania,
-- subskrypcja (App Store / Google Play) i BRD Coins.
-- Zasada: klient czyta tylko swoje dane; zmiany salda, subskrypcji i zadań
-- robi wyłącznie serwer (Edge Functions / workery na service_role).

-- ---------- typy ----------
create type public.platform as enum ('ios', 'android');
create type public.sub_status as enum ('trial', 'active', 'grace', 'billing_retry', 'expired', 'refunded', 'revoked');
create type public.asset_kind as enum ('beat', 'take', 'mix', 'master', 'stem');
create type public.asset_source as enum ('upload', 'record', 'ace', 'stability', 'render');
create type public.job_kind as enum ('beat', 'master', 'cleanup', 'tune');
create type public.job_status as enum ('queued', 'running', 'done', 'failed', 'cancelled');
create type public.coin_reason as enum ('subscription_grant', 'purchase', 'beat_generation', 'job_refund', 'store_refund', 'admin');

-- ---------- pomocnicze ----------
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;

-- ---------- konfiguracja (ceny i limity w jednym miejscu) ----------
create table public.app_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.app_config (key, value) values
  ('subscription', '{"price_pln": 39.99, "period": "month", "trial_days": 3}'),
  ('coins', '{"grant_on_first_payment": 10, "beat_cost": 1}');

-- Pakiety BRD Coins do dokupienia (identyfikatory produktów ze sklepów; ceny ustawia sklep).
create table public.coin_products (
  product_id text not null,
  platform public.platform not null,
  coins int not null check (coins > 0),
  active boolean not null default true,
  primary key (platform, product_id)
);

-- ---------- profile i portfel ----------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(display_name) <= 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

create table public.wallets (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  balance int not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now()
);

create table public.coin_ledger (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  delta int not null check (delta <> 0),
  reason public.coin_reason not null,
  ref text not null,               -- np. id transakcji sklepu albo id zadania; chroni przed podwójnym naliczeniem
  balance_after int not null,
  created_at timestamptz not null default now(),
  unique (owner_id, reason, ref)
);
create index coin_ledger_owner_idx on public.coin_ledger (owner_id, created_at desc);

-- Nowy użytkownik dostaje profil i pusty portfel (monety dopiero po pierwszej płatności).
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  insert into public.wallets (owner_id) values (new.id) on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Jedyna droga zmiany salda. Idempotentna: ten sam (owner, reason, ref) liczy się raz.
-- Zwraca saldo po operacji; przy braku monet rzuca błąd 'insufficient_coins'.
create or replace function public.coins_apply(p_owner uuid, p_delta int, p_reason public.coin_reason, p_ref text)
returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_balance int;
  v_existing int;
begin
  select balance_after into v_existing from public.coin_ledger
    where owner_id = p_owner and reason = p_reason and ref = p_ref;
  if found then return v_existing; end if;

  insert into public.wallets (owner_id) values (p_owner) on conflict do nothing;
  select balance into v_balance from public.wallets where owner_id = p_owner for update;
  if v_balance + p_delta < 0 then raise exception 'insufficient_coins'; end if;

  update public.wallets set balance = v_balance + p_delta, updated_at = now() where owner_id = p_owner;
  insert into public.coin_ledger (owner_id, delta, reason, ref, balance_after)
    values (p_owner, p_delta, p_reason, p_ref, v_balance + p_delta);
  return v_balance + p_delta;
end $$;
revoke all on function public.coins_apply(uuid, int, public.coin_reason, text) from public, anon, authenticated;
grant execute on function public.coins_apply(uuid, int, public.coin_reason, text) to service_role;

-- ---------- subskrypcje ----------
create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  platform public.platform not null,
  product_id text not null,
  original_tx_id text not null,    -- Apple originalTransactionId / Google purchaseToken
  status public.sub_status not null,
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  auto_renew boolean not null default true,
  first_paid_at timestamptz,       -- ustawiane przy pierwszej płatności; wtedy przyznajemy startowe monety
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (platform, original_tx_id)
);
create index subscriptions_owner_idx on public.subscriptions (owner_id);
create trigger subscriptions_touch before update on public.subscriptions
  for each row execute function public.touch_updated_at();

create or replace function public.has_active_subscription(p_owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.subscriptions s
    where s.owner_id = p_owner
      and s.status in ('trial', 'active', 'grace')
      and coalesce(s.current_period_end, s.trial_ends_at) > now()
  );
$$;
revoke all on function public.has_active_subscription(uuid) from public, anon;
grant execute on function public.has_active_subscription(uuid) to authenticated, service_role;

-- ---------- projekty, pliki, zadania ----------
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null default 'Nowy projekt' check (char_length(title) <= 120),
  bpm numeric(6, 2),
  musical_key text,
  beat_asset_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index projects_owner_idx on public.projects (owner_id, updated_at desc);
create trigger projects_touch before update on public.projects
  for each row execute function public.touch_updated_at();

create table public.assets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete cascade,
  kind public.asset_kind not null,
  source public.asset_source not null,
  storage_path text not null unique,   -- w kubełku 'audio': <owner_id>/...
  duration_s numeric(8, 2),
  meta jsonb not null default '{}',    -- zmierzone tempo, tonacja, LUFS, wynik kontroli wokalu itd.
  created_at timestamptz not null default now()
);
create index assets_owner_idx on public.assets (owner_id, created_at desc);
create index assets_project_idx on public.assets (project_id);
alter table public.projects add constraint projects_beat_asset_fk
  foreign key (beat_asset_id) references public.assets (id) on delete set null;

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  kind public.job_kind not null,
  status public.job_status not null default 'queued',
  params jsonb not null default '{}',
  coins_cost int not null default 0 check (coins_cost >= 0),
  result_asset_id uuid references public.assets (id) on delete set null,
  error text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index jobs_owner_idx on public.jobs (owner_id, created_at desc);
create index jobs_queue_idx on public.jobs (kind, created_at) where status = 'queued';
create index jobs_project_idx on public.jobs (project_id);

-- ---------- RLS ----------
alter table public.app_config enable row level security;
alter table public.coin_products enable row level security;
alter table public.profiles enable row level security;
alter table public.wallets enable row level security;
alter table public.coin_ledger enable row level security;
alter table public.subscriptions enable row level security;
alter table public.projects enable row level security;
alter table public.assets enable row level security;
alter table public.jobs enable row level security;

create policy "config czytelny" on public.app_config for select to authenticated using (true);
create policy "pakiety czytelne" on public.coin_products for select to authenticated using (active);

create policy "własny profil – odczyt" on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy "własny profil – zmiana" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "własny portfel" on public.wallets for select to authenticated using (owner_id = (select auth.uid()));
create policy "własna historia monet" on public.coin_ledger for select to authenticated using (owner_id = (select auth.uid()));
create policy "własne subskrypcje" on public.subscriptions for select to authenticated using (owner_id = (select auth.uid()));

create policy "własne projekty – odczyt" on public.projects for select to authenticated using (owner_id = (select auth.uid()));
create policy "własne projekty – dodanie" on public.projects for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "własne projekty – zmiana" on public.projects for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "własne projekty – usunięcie" on public.projects for delete to authenticated using (owner_id = (select auth.uid()));

-- Klient sam dodaje tylko nagrania i wgrane bity; wyniki generacji i masteringu dopisuje serwer.
create policy "własne pliki – odczyt" on public.assets for select to authenticated using (owner_id = (select auth.uid()));
create policy "własne pliki – dodanie" on public.assets for insert to authenticated
  with check (owner_id = (select auth.uid()) and source in ('upload', 'record')
              and storage_path like (select auth.uid())::text || '/%');
create policy "własne pliki – usunięcie" on public.assets for delete to authenticated using (owner_id = (select auth.uid()));

create policy "własne zadania – odczyt" on public.jobs for select to authenticated using (owner_id = (select auth.uid()));

-- ---------- Storage: prywatny kubełek na audio, każdy w swoim folderze ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('audio', 'audio', false, 104857600,
        array['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/flac', 'audio/ogg', 'audio/webm'])
on conflict (id) do nothing;

create policy "audio – odczyt własnych" on storage.objects for select to authenticated
  using (bucket_id = 'audio' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "audio – wgrywanie do siebie" on storage.objects for insert to authenticated
  with check (bucket_id = 'audio' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "audio – usuwanie własnych" on storage.objects for delete to authenticated
  using (bucket_id = 'audio' and (storage.foldername(name))[1] = (select auth.uid())::text);
