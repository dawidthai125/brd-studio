-- Miks i master liczone w aplikacji: klient może dodać plik 'render' tylko jako mix/master.
drop policy "własne pliki – dodanie" on public.assets;
create policy "własne pliki – dodanie" on public.assets for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and storage_path like (select auth.uid())::text || '/%'
    and (source in ('upload', 'record') or (source = 'render' and kind in ('mix', 'master')))
  );
