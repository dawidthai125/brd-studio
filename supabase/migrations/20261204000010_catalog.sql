-- Katalog bitów BRD Studio: bity w cenie subskrypcji (decyzja Dawida 4.12.2026).
-- Lista widoczna dla zalogowanych, pliki tylko dla osób z aktywną subskrypcją. Dodaje tylko serwer (service_role / migracje).

create table public.catalog_beats (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) <= 80),
  style text not null check (char_length(style) <= 40),
  bpm numeric(6,2),
  musical_key text check (char_length(musical_key) <= 20),
  duration_s numeric(7,2),
  storage_path text not null unique,
  provider text not null default 'ACE-Step 1.5',
  sort int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.catalog_beats enable row level security;
create policy "katalog czytelny" on public.catalog_beats for select to authenticated using (active);
revoke all on public.catalog_beats from anon;
revoke insert, update, delete on public.catalog_beats from authenticated;

alter table public.projects add column catalog_beat_id uuid references public.catalog_beats(id) on delete set null;
create index projects_catalog_beat_idx on public.projects (catalog_beat_id);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('catalog', 'catalog', false, 62914560, array['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/x-wav'])
on conflict (id) do nothing;

create policy "katalog – odczyt z subskrypcją" on storage.objects for select to authenticated
  using (bucket_id = 'catalog' and (select public.my_subscription_active()));
