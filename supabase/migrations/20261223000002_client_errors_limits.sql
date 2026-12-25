-- Raporty błędów: limity na osobę, osobne pule dla zalogowanych i niezalogowanych, stały rozmiar tabeli.
-- Liczniki są oddzielone od raportów, więc raportu nie da się powiązać z kontem ani adresem.

alter table public.client_errors add column if not exists signed_in boolean not null default false;
create index if not exists client_errors_pool on public.client_errors (signed_in, id);

-- bucket: „pool:…” albo skrót HMAC (zmienny co dzień). Kasowane najpóźniej po 2 dniach.
create table if not exists private.error_quota (
  bucket text not null,
  day date not null,
  day_n int not null,
  minute timestamptz not null,
  minute_n int not null,
  primary key (bucket, day)
);
alter table private.error_quota enable row level security;
revoke all on private.error_quota from public, anon, authenticated;

-- Adres klienta: ostatni publiczny adres w X-Forwarded-For, czyli dopisany przez nasz serwer. IPv6 liczymy po sieci /64.
create or replace function private.client_addr() returns text
language plpgsql stable set search_path = '' as $$
declare v_list text[]; v_ip inet;
begin
  v_list := string_to_array(coalesce(nullif(current_setting('request.headers', true), '')::json->>'x-forwarded-for', ''), ',');
  for i in reverse coalesce(array_length(v_list, 1), 0)..1 loop
    v_ip := trim(v_list[i])::inet;
    if v_ip <<= any (array['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '::1/128', 'fc00::/7', 'fe80::/10']::inet[]) then continue; end if;
    return case when family(v_ip) = 6 then text(network(set_masklen(v_ip, 64))) else host(v_ip) end;
  end loop;
  return 'unknown';
exception when others then return 'unknown';
end $$;

-- Przycina do liczby BAJTÓW, bez rozcinania znaku.
create or replace function private.cut_bytes(p text, p_max int) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := left(coalesce(p, ''), p_max);
begin
  while octet_length(v) > p_max loop
    v := left(v, length(v) - ceil((octet_length(v) - p_max) / 4.0)::int);
  end loop;
  return v;
end $$;

create or replace function private.error_quota_ok(p_bucket text, p_now timestamptz, p_minute int, p_day int) returns boolean
language sql stable set search_path = '' as $$
  select not exists (select 1 from private.error_quota where bucket = p_bucket and day = (p_now at time zone 'utc')::date
    and (day_n >= p_day or (minute = date_trunc('minute', p_now) and minute_n >= p_minute)))
$$;

create or replace function private.error_quota_add(p_bucket text, p_now timestamptz) returns void
language sql volatile set search_path = '' as $$
  insert into private.error_quota as q (bucket, day, day_n, minute, minute_n)
  values (p_bucket, (p_now at time zone 'utc')::date, 1, date_trunc('minute', p_now), 1)
  on conflict (bucket, day) do update set day_n = q.day_n + 1, minute = excluded.minute,
    minute_n = case when q.minute = excluded.minute then q.minute_n + 1 else 1 end
$$;

create or replace function private.errors_purge() returns void
language sql security definer set search_path = '' as $$
  delete from public.client_errors where created_at < now() - interval '29 days'; -- zadanie działa raz na dobę, więc razem najwyżej 30 dni
  delete from private.error_quota where day < (now() at time zone 'utc')::date;
$$;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('brd-errors-purge', '27 3 * * *', 'select private.errors_purge()');
  end if;
end $$;

create or replace function public.report_client_error(
  p_platform text, p_app_version text, p_os_version text, p_screen text, p_kind text, p_message text, p_stack text
) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_in boolean := v_uid is not null;
  v_pool text := case when v_in then 'pool:user' else 'pool:anon' end;
  v_pool_minute int := case when v_in then 60 else 30 end;
  v_pool_day int := case when v_in then 2000 else 500 end;
  v_keep int := case when v_in then 20000 else 5000 end; -- najwyżej tyle wpisów w tabeli, potem wypadają najstarsze
  v_who_minute constant int := 10;
  v_who_day constant int := 40;
  v_now timestamptz := clock_timestamp();
  v_who text;
begin
  -- szybka odmowa bez blokady
  if not private.error_quota_ok(v_pool, v_now, v_pool_minute, v_pool_day) then return; end if;

  -- od tego miejsca po kolei w obrębie puli, więc limity są dokładne
  perform pg_advisory_xact_lock(hashtextextended('client_errors:' || v_pool, 0));
  v_now := clock_timestamp();
  v_who := private.free_hash('error:' || (v_now at time zone 'utc')::date || ':' || case when v_in then 'u:' || v_uid else 'a:' || private.client_addr() end);
  if not private.error_quota_ok(v_pool, v_now, v_pool_minute, v_pool_day)
     or not private.error_quota_ok(v_who, v_now, v_who_minute, v_who_day) then return; end if;
  perform private.error_quota_add(v_pool, v_now);
  perform private.error_quota_add(v_who, v_now);

  insert into public.client_errors (signed_in, platform, app_version, os_version, screen, kind, message, stack)
  values (v_in, private.cut_bytes(p_platform, 16), private.cut_bytes(p_app_version, 32), private.cut_bytes(p_os_version, 32),
          private.cut_bytes(p_screen, 64), private.cut_bytes(p_kind, 24), private.cut_bytes(p_message, 500), private.cut_bytes(p_stack, 2000));
  delete from public.client_errors where signed_in = v_in
    and id <= (select id from public.client_errors where signed_in = v_in order by id desc offset v_keep limit 1);
end $$;

revoke all on function private.client_addr(), private.cut_bytes(text, int), private.error_quota_ok(text, timestamptz, int, int),
  private.error_quota_add(text, timestamptz), private.errors_purge() from public, anon, authenticated;
revoke all on function public.report_client_error(text, text, text, text, text, text, text) from public;
grant execute on function public.report_client_error(text, text, text, text, text, text, text) to anon, authenticated;
