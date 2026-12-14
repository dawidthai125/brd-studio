-- Audyt bezpieczeństwa 14.12.2026.
-- 1. Cofnięte transakcje (zwrot / odebranie): zapis, żeby stary dowód zakupu nie przywracał subskrypcji.
-- 2. Zakupy testowe (sandbox): konfiguracja kont z pełnym dostępem testowym.
-- 3. Wgrywanie plików tylko z aktywną subskrypcją, limit miejsca zależny od planu.
-- 4. Limity liczby rekordów na konto i długości pól.

-- ---------- 1. Cofnięte transakcje ----------
create table if not exists public.store_revocations (
  platform public.platform not null,
  original_tx_id text not null,
  transaction_id text not null default '',
  revoked_at timestamptz not null default now(),
  reason text not null,
  primary key (platform, original_tx_id, transaction_id)
);
alter table public.store_revocations enable row level security;
revoke all on public.store_revocations from public, anon, authenticated;
grant all on public.store_revocations to service_role;

-- Subskrypcje już oznaczone jako zwrócone / odebrane: blokada starszych dowodów zakupu.
insert into public.store_revocations (platform, original_tx_id, revoked_at, reason)
select platform, original_tx_id, updated_at, status::text from public.subscriptions where status in ('refunded', 'revoked')
on conflict do nothing;

-- Datę zakupu względem cofnięcia sprawdza serwer (store.ts); baza dodatkowo odrzuca opłacony okres z cofniętej transakcji.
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
  if p_paid_ref is not null and exists (select 1 from public.store_revocations r
      where r.platform = p_platform and r.transaction_id <> '' and p_paid_ref in ('ios:' || r.transaction_id, 'gp:' || r.transaction_id)) then
    raise exception 'transaction_revoked' using errcode = 'P0001';
  end if;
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

-- Zwrot pakietu monet też zapisuje cofnięcie (ponowne przesłanie dowodu i tak nie dodaje monet – ledger po ref).
create or replace function public.store_refund_pack(p_platform public.platform, p_purchase_ref text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_coins int; v_balance int; v_take int;
begin
  insert into public.store_revocations (platform, original_tx_id, transaction_id, reason)
  values (p_platform, p_purchase_ref, regexp_replace(p_purchase_ref, '^(ios|gp):', ''), 'pack_refund') on conflict do nothing;
  select owner_id, delta into v_owner, v_coins from public.coin_ledger where reason = 'purchase' and ref = p_purchase_ref;
  if v_owner is null then return jsonb_build_object('found', false); end if;
  select balance into v_balance from public.wallets where owner_id = v_owner;
  v_take := least(v_coins, coalesce(v_balance, 0));
  if v_take > 0 then v_balance := public.coins_apply(v_owner, -v_take, 'store_refund', p_purchase_ref); end if;
  return jsonb_build_object('found', true, 'coins_removed', v_take, 'balance', v_balance);
end $$;
revoke all on function public.store_refund_pack(public.platform, text) from public, anon, authenticated;
grant execute on function public.store_refund_pack(public.platform, text) to service_role;

-- ---------- 2. Zakupy testowe ----------
-- Konta z pełnym dostępem testowym (monety z zakupów sandbox). Pozostali: sandbox daje tylko krótki dostęp z dowodu, bez monet.
-- Konta testowe właściciela (UUID kont, nie dane osobowe): konto właściciela, testowe tabletu, recenzenta Google i testera iOS.
update public.app_config set value = value || jsonb_build_object(
  'sandbox_full_owners', coalesce(value->'sandbox_full_owners', '["efc10992-23bd-413d-bcc9-d09c0c1d473b","42676247-93ee-4f52-860c-fad313059664","a982b25a-3934-4ec8-b25b-65c706ebfc6a","5024267f-17f0-4404-aad3-9208ab2072d1"]'::jsonb),
  'sandbox_pack_limit', coalesce(value->'sandbox_pack_limit', '2'::jsonb))
where key = 'store';

create table if not exists public.store_sandbox_packs (
  owner_id uuid not null references auth.users(id) on delete cascade,
  ref text primary key,
  created_at timestamptz not null default now()
);
create index if not exists store_sandbox_packs_owner on public.store_sandbox_packs (owner_id);
alter table public.store_sandbox_packs enable row level security;
revoke all on public.store_sandbox_packs from public, anon, authenticated;
grant all on public.store_sandbox_packs to service_role;

-- ---------- 3. Wgrywanie plików ----------
create or replace function private.can_upload(p_owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.subscription_active(p_owner)
     and private.my_storage_used() < 1073741824::bigint * private.limit_mult(p_owner)
$$;
revoke all on function private.can_upload(uuid) from public, anon;
grant execute on function private.can_upload(uuid) to authenticated;

drop policy if exists "audio – wgrywanie do siebie" on storage.objects;
create policy "audio – wgrywanie do siebie" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'audio'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and private.can_upload((select auth.uid()))
  );

-- ---------- 4. Limity rekordów i pól ----------
update public.app_config set value = value || jsonb_build_object(
  'max_projects', coalesce(value->'max_projects', '300'::jsonb),
  'max_assets', coalesce(value->'max_assets', '3000'::jsonb))
where key = 'project_limits';

create or replace function private.enforce_account_rows() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_max int; v_n int;
begin
  if auth.uid() is null then return new; end if; -- service_role / zadania serwera
  if not public.subscription_active(new.owner_id) then raise exception 'no_subscription' using errcode = 'P0001'; end if;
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
drop trigger if exists projects_account_rows on public.projects;
create trigger projects_account_rows before insert on public.projects for each row execute function private.enforce_account_rows();
drop trigger if exists assets_account_rows on public.assets;
create trigger assets_account_rows before insert on public.assets for each row execute function private.enforce_account_rows();
drop trigger if exists project_notes_account_rows on public.project_notes;
create trigger project_notes_account_rows before insert on public.project_notes for each row execute function private.enforce_account_rows();
drop trigger if exists project_tracks_account_rows on public.project_tracks;
create trigger project_tracks_account_rows before insert on public.project_tracks for each row execute function private.enforce_account_rows();

alter table public.assets drop constraint if exists assets_meta_size;
alter table public.assets add constraint assets_meta_size check (pg_column_size(meta) <= 8192);
alter table public.assets drop constraint if exists assets_path_len;
alter table public.assets add constraint assets_path_len check (char_length(storage_path) <= 300);
alter table public.projects drop constraint if exists projects_key_len;
alter table public.projects add constraint projects_key_len check (char_length(musical_key) <= 20);
