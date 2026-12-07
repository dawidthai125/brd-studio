-- Najniższa wspierana wersja aplikacji (numer budowy) na platformę. Starsza wersja pokazuje ekran „Zaktualizuj”.
create table if not exists public.app_versions (
  platform text primary key check (platform in ('ios', 'android')),
  min_build integer not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.app_versions enable row level security;
drop policy if exists app_versions_read on public.app_versions;
create policy app_versions_read on public.app_versions for select to anon, authenticated using (true);
revoke all on table public.app_versions from anon, authenticated;
grant select on table public.app_versions to anon, authenticated;
grant all on table public.app_versions to service_role;
insert into public.app_versions (platform, min_build) values ('ios', 0), ('android', 0) on conflict (platform) do nothing;
