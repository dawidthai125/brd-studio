-- Audyt bezpieczeństwa 14.12.2026, druga kontrola: limity odporne na równoległe żądania.

-- 1. Limit paczek monet z zakupów testowych (sandbox): sprawdzenie i zapis pod blokadą konta.
create or replace function public.store_sandbox_pack_claim(p_owner uuid, p_ref text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_limit int; v_n int;
begin
  perform pg_advisory_xact_lock(hashtext('sandbox_pack:' || p_owner::text));
  if exists (select 1 from public.store_sandbox_packs where ref = p_ref) then
    if exists (select 1 from public.store_sandbox_packs where ref = p_ref and owner_id <> p_owner) then
      raise exception 'purchase_owned_by_other_account';
    end if;
    return true;
  end if;
  select coalesce((value->>'sandbox_pack_limit')::int, 2) into v_limit from public.app_config where key = 'store';
  select count(*) into v_n from public.store_sandbox_packs where owner_id = p_owner;
  if v_n >= v_limit then raise exception 'sandbox_limit'; end if;
  insert into public.store_sandbox_packs (owner_id, ref) values (p_owner, p_ref);
  return true;
end $$;
revoke all on function public.store_sandbox_pack_claim(uuid, text) from public, anon, authenticated;
grant execute on function public.store_sandbox_pack_claim(uuid, text) to service_role;

-- 2. Limit miejsca na pliki przy samym zapisie pliku (nie tylko przy wydaniu linku do wgrania):
-- blokada konta, suma z już zapisanych plików + rozmiar nowego. Działa też dla podpisanych linków i równoległych wgrań.
create or replace function private.enforce_audio_quota() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_used bigint; v_size bigint;
begin
  if new.bucket_id <> 'audio' then return new; end if;
  if coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '') = 'service_role' then return new; end if;
  begin
    v_owner := (storage.foldername(new.name))[1]::uuid;
  exception when others then
    raise exception 'invalid_path' using errcode = 'P0001';
  end;
  perform pg_advisory_xact_lock(hashtext('audio_quota:' || v_owner::text));
  if tg_op = 'INSERT' and not public.subscription_active(v_owner) then
    raise exception 'no_subscription' using errcode = 'P0001';
  end if;
  v_size := coalesce((new.metadata->>'size')::bigint, 0);
  select coalesce(sum((o.metadata->>'size')::bigint), 0) into v_used
  from storage.objects o
  where o.bucket_id = 'audio' and (storage.foldername(o.name))[1] = v_owner::text and o.id <> new.id;
  if v_used + v_size > 1073741824::bigint * private.limit_mult(v_owner) then
    raise exception 'storage_quota_exceeded' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function private.enforce_audio_quota() from public, anon, authenticated;

drop trigger if exists audio_quota on storage.objects;
create trigger audio_quota before insert or update of metadata, name on storage.objects
  for each row execute function private.enforce_audio_quota();
