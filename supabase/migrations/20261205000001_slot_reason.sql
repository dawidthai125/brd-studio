-- Powód w historii monet: dokupione miejsce w projekcie (arkusz tekstu albo zapisany master).
alter type public.coin_reason add value if not exists 'project_slot';
