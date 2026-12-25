-- Raporty błędów z aplikacji (awarie JS, nieobsłużone wyjątki, błędy ekranu).
-- Bez danych konta: tylko treść błędu, fragment stosu, wersja, platforma i ekran. Kasowane po 30 dniach.
create table if not exists public.client_errors (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  platform text not null,
  app_version text not null,
  os_version text not null,
  screen text not null,
  kind text not null,
  message text not null,
  stack text not null
);
create index if not exists client_errors_created_at on public.client_errors (created_at);
alter table public.client_errors enable row level security;
revoke all on table public.client_errors from anon, authenticated;
grant all on table public.client_errors to service_role;

-- Jedyna droga zapisu. Przycina pola i ma bezpiecznik: najwyżej 300 raportów na minutę dla całej aplikacji.
create or replace function public.report_client_error(
  p_platform text, p_app_version text, p_os_version text, p_screen text, p_kind text, p_message text, p_stack text
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.client_errors where created_at > now() - interval '1 minute') >= 300 then return; end if;
  insert into public.client_errors (platform, app_version, os_version, screen, kind, message, stack)
  values (left(coalesce(p_platform, ''), 16), left(coalesce(p_app_version, ''), 32), left(coalesce(p_os_version, ''), 32),
          left(coalesce(p_screen, ''), 64), left(coalesce(p_kind, ''), 24), left(coalesce(p_message, ''), 500), left(coalesce(p_stack, ''), 2000));
  delete from public.client_errors where id in (select id from public.client_errors where created_at < now() - interval '30 days' limit 200);
end $$;
revoke all on function public.report_client_error(text, text, text, text, text, text, text) from public;
grant execute on function public.report_client_error(text, text, text, text, text, text, text) to anon, authenticated;
