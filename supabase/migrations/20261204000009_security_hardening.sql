-- Audyt bezpieczeństwa 4.12.2026.

-- 1. Jedna transakcja sklepu = jedno konto. Wcześniej unikalność była (konto, powód, ref),
--    więc ten sam zakup mógł dać monety dwóm kontom.
create unique index if not exists coin_ledger_store_ref_once
  on public.coin_ledger (reason, ref)
  where reason in ('purchase', 'subscription_grant') and ref is not null;

create or replace function public.store_grant_pack(p_owner uuid, p_platform public.platform, p_product text, p_ref text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_coins int; v_balance int; v_other uuid;
begin
  select coins into v_coins from public.coin_products where platform = p_platform and product_id = p_product;
  if v_coins is null then raise exception 'unknown_product'; end if;
  select owner_id into v_other from public.coin_ledger where reason = 'purchase' and ref = p_ref;
  if v_other is not null and v_other <> p_owner then raise exception 'purchase_owned_by_other_account'; end if;
  v_balance := public.coins_apply(p_owner, v_coins, 'purchase', p_ref);
  return jsonb_build_object('coins_granted', case when v_other is null then v_coins else 0 end, 'balance', v_balance);
end $$;
revoke all on function public.store_grant_pack(uuid, public.platform, text, text) from public, anon, authenticated;

-- 2. Pomocnicza funkcja z testów – zakładała konta z pominięciem Auth. Nie jest potrzebna.
drop function if exists public._test_user(text, text);

-- 3. Uprawnienia: RLS i tak blokuje, ale niech rola anon nie ma nic, a zalogowani tylko to, czego używa aplikacja.
revoke all on all tables in schema public from anon;
revoke truncate, references, trigger on all tables in schema public from authenticated;
revoke insert, update, delete on public.wallets, public.coin_ledger, public.subscriptions, public.jobs,
  public.app_config, public.coin_products from authenticated;
revoke insert, delete on public.profiles from authenticated;
revoke update on public.assets from authenticated;
alter default privileges in schema public revoke all on tables from anon;

-- 4. Limit miejsca na pliki: 1 GiB na konto, pojedynczy plik do 60 MB (ok. 10 min WAV mono).
-- Liczy tylko pliki wywołującego (auth.uid()), więc nie zdradza zużycia innych kont.
create or replace function public.my_storage_used()
returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce(sum((metadata->>'size')::bigint), 0)
  from storage.objects where bucket_id = 'audio' and (storage.foldername(name))[1] = (select auth.uid())::text
$$;
revoke all on function public.my_storage_used() from public, anon;
grant execute on function public.my_storage_used() to authenticated;

drop policy if exists "audio – wgrywanie do siebie" on storage.objects;
create policy "audio – wgrywanie do siebie" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'audio'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.my_storage_used() < 1073741824
  );

update storage.buckets set file_size_limit = 62914560 where id = 'audio';

-- 5. Funkcja limitu poza publicznym API (schemat private nie jest wystawiony przez REST).
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;
alter function public.my_storage_used() set schema private;
drop policy if exists "audio – wgrywanie do siebie" on storage.objects;
create policy "audio – wgrywanie do siebie" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'audio'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and private.my_storage_used() < 1073741824
  );
