-- Decyzja: 10 BRD Coins przy każdym opłaconym okresie subskrypcji, 1 moneta za bit.
update public.app_config set value = '{"grant_per_paid_period": 10, "beat_cost": 1}', updated_at = now() where key = 'coins';
