-- Zakupy ze sklepów (po weryfikacji w Edge Functions). Tylko service_role.

-- Pakiety tylko dla tych produktów; subskrypcje rozpoznajemy po identyfikatorze z konfiguracji.
insert into public.app_config (key, value) values
  ('store', '{"subscription_products": ["brd_studio_monthly", "brd_studio"], "bundle_id": "pl.brdstudio.app"}')
on conflict (key) do nothing;

-- Subskrypcja: zapis stanu + monety za opłacony okres (raz na transakcję odnowienia).
create or replace function public.store_apply_subscription(
  p_owner uuid, p_platform public.platform, p_product text, p_original text, p_status public.sub_status,
  p_trial_end timestamptz, p_period_end timestamptz, p_auto_renew boolean, p_paid_ref text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_existing uuid;
  v_grant int;
  v_balance int;
  v_granted boolean := false;
begin
  select owner_id into v_existing from public.subscriptions where platform = p_platform and original_tx_id = p_original;
  if v_existing is not null and v_existing <> p_owner then raise exception 'subscription_owned_by_other_account'; end if;

  insert into public.subscriptions (owner_id, platform, product_id, original_tx_id, status, trial_ends_at, current_period_end, auto_renew, first_paid_at)
  values (p_owner, p_platform, p_product, p_original, p_status, p_trial_end, p_period_end, coalesce(p_auto_renew, true),
          case when p_paid_ref is not null then now() end)
  on conflict (platform, original_tx_id) do update set
    product_id = excluded.product_id, status = excluded.status,
    trial_ends_at = coalesce(excluded.trial_ends_at, public.subscriptions.trial_ends_at),
    current_period_end = greatest(excluded.current_period_end, public.subscriptions.current_period_end),
    auto_renew = excluded.auto_renew,
    first_paid_at = coalesce(public.subscriptions.first_paid_at, excluded.first_paid_at);

  if p_paid_ref is not null and p_status in ('active', 'grace') then
    select coalesce((value->>'grant_per_paid_period')::int, 10) into v_grant from public.app_config where key = 'coins';
    if not exists (select 1 from public.coin_ledger where owner_id = p_owner and reason = 'subscription_grant' and ref = p_paid_ref) then
      v_granted := true;
    end if;
    v_balance := public.coins_apply(p_owner, v_grant, 'subscription_grant', p_paid_ref);
  end if;
  return jsonb_build_object('status', p_status, 'coins_granted', case when v_granted then v_grant else 0 end, 'balance', v_balance);
end $$;

-- Zmiana stanu bez nowej płatności (wygaśnięcie, zwrot, wyłączenie odnawiania) – właściciel z istniejącego wpisu.
create or replace function public.store_update_status(p_platform public.platform, p_original text, p_status public.sub_status, p_period_end timestamptz, p_auto_renew boolean)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.subscriptions set status = p_status,
    current_period_end = coalesce(p_period_end, current_period_end), auto_renew = coalesce(p_auto_renew, auto_renew)
  where platform = p_platform and original_tx_id = p_original;
  return found;
end $$;

-- Pakiet monet: tylko znane produkty, raz na transakcję.
create or replace function public.store_grant_pack(p_owner uuid, p_platform public.platform, p_product text, p_ref text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_coins int; v_balance int; v_new boolean;
begin
  select coins into v_coins from public.coin_products where platform = p_platform and product_id = p_product;
  if v_coins is null then raise exception 'unknown_product'; end if;
  v_new := not exists (select 1 from public.coin_ledger where owner_id = p_owner and reason = 'purchase' and ref = p_ref);
  v_balance := public.coins_apply(p_owner, v_coins, 'purchase', p_ref);
  return jsonb_build_object('coins_granted', case when v_new then v_coins else 0 end, 'balance', v_balance);
end $$;

-- Zwrot pieniędzy za pakiet: odbieramy monety, ale nie schodzimy poniżej zera.
create or replace function public.store_refund_pack(p_platform public.platform, p_purchase_ref text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_coins int; v_balance int; v_take int;
begin
  select owner_id, delta into v_owner, v_coins from public.coin_ledger where reason = 'purchase' and ref = p_purchase_ref;
  if v_owner is null then return jsonb_build_object('found', false); end if;
  select balance into v_balance from public.wallets where owner_id = v_owner;
  v_take := least(v_coins, coalesce(v_balance, 0));
  if v_take > 0 then v_balance := public.coins_apply(v_owner, -v_take, 'store_refund', p_purchase_ref); end if;
  return jsonb_build_object('found', true, 'coins_removed', v_take, 'balance', v_balance);
end $$;

revoke all on function public.store_apply_subscription(uuid, public.platform, text, text, public.sub_status, timestamptz, timestamptz, boolean, text) from public, anon, authenticated;
revoke all on function public.store_update_status(public.platform, text, public.sub_status, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.store_grant_pack(uuid, public.platform, text, text) from public, anon, authenticated;
revoke all on function public.store_refund_pack(public.platform, text) from public, anon, authenticated;
grant execute on function public.store_apply_subscription(uuid, public.platform, text, text, public.sub_status, timestamptz, timestamptz, boolean, text),
  public.store_update_status(public.platform, text, public.sub_status, timestamptz, boolean),
  public.store_grant_pack(uuid, public.platform, text, text), public.store_refund_pack(public.platform, text) to service_role;
