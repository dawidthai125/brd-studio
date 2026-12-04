-- Pakiety BRD Coins (decyzja 4.12.2026): tylko dla osób z aktywną subskrypcją.
-- Ceny ustawia się w App Store Connect i Google Play Console; tu są dla porządku i do wyświetlenia.
alter table public.coin_products add column price_pln numeric(8, 2);

insert into public.coin_products (product_id, platform, coins, price_pln) values
  ('brd_coins_10', 'ios', 10, 14.99),
  ('brd_coins_10', 'android', 10, 14.99),
  ('brd_coins_50', 'ios', 50, 39.99),
  ('brd_coins_50', 'android', 50, 39.99);

update public.app_config
  set value = value || '{"packs_require_subscription": true}', updated_at = now()
  where key = 'coins';
