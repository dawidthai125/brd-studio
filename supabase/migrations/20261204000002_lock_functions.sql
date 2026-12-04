-- Funkcja wyzwalacza nie może być wołana przez API.
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- Sprawdzanie subskrypcji: klient pyta tylko o siebie (RLS), serwer może o dowolnego użytkownika.
drop function public.has_active_subscription(uuid);

create function public.my_subscription_active() returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.subscriptions s
    where s.owner_id = (select auth.uid())
      and s.status in ('trial', 'active', 'grace')
      and coalesce(s.current_period_end, s.trial_ends_at) > now()
  );
$$;
revoke all on function public.my_subscription_active() from public, anon;
grant execute on function public.my_subscription_active() to authenticated;

create function public.subscription_active(p_owner uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.subscriptions s
    where s.owner_id = p_owner
      and s.status in ('trial', 'active', 'grace')
      and coalesce(s.current_period_end, s.trial_ends_at) > now()
  );
$$;
revoke all on function public.subscription_active(uuid) from public, anon, authenticated;
grant execute on function public.subscription_active(uuid) to service_role;
