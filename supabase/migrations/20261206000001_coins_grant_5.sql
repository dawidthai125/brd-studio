-- Decyzja Dawida 6.12.2026: 5 BRD Coins przy każdym opłaconym okresie subskrypcji.
update public.app_config set value = jsonb_set(value::jsonb, '{grant_per_paid_period}', '5'), updated_at = now() where key = 'coins';
