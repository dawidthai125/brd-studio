-- Kolejka zadań: start z pobraniem monet w jednej transakcji, zakończenie ze zwrotem przy błędzie,
-- sprzątanie zawieszonych zadań. Wszystko tylko dla serwera (service_role).

create or replace function public.start_beat_job(p_owner uuid, p_params jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_job uuid;
  v_cost int;
  v_project uuid := nullif(p_params->>'project_id', '')::uuid;
begin
  if not public.subscription_active(p_owner) then raise exception 'subscription_required'; end if;
  if (select count(*) from public.jobs where owner_id = p_owner and kind = 'beat' and status in ('queued', 'running')) >= 2 then
    raise exception 'too_many_jobs';
  end if;
  if v_project is not null and not exists (select 1 from public.projects where id = v_project and owner_id = p_owner) then
    raise exception 'project_not_found';
  end if;
  select coalesce((value->>'beat_cost')::int, 1) into v_cost from public.app_config where key = 'coins';
  insert into public.jobs (owner_id, project_id, kind, params, coins_cost)
    values (p_owner, v_project, 'beat', p_params, v_cost) returning id into v_job;
  perform public.coins_apply(p_owner, -v_cost, 'beat_generation', v_job::text);
  return v_job;
end $$;

create or replace function public.mark_job_running(p_job uuid) returns boolean
language sql security definer set search_path = '' as $$
  with u as (update public.jobs set status = 'running', started_at = now() where id = p_job and status = 'queued' returning 1)
  select exists (select 1 from u);
$$;

-- Kończy zadanie raz. Przy błędzie oddaje monety (idempotentnie po id zadania).
create or replace function public.finish_job(p_job uuid, p_ok boolean, p_asset uuid, p_error text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_cost int;
begin
  update public.jobs
     set status = case when p_ok then 'done'::public.job_status else 'failed'::public.job_status end,
         result_asset_id = p_asset, error = left(p_error, 500), finished_at = now()
   where id = p_job and status in ('queued', 'running')
   returning owner_id, coins_cost into v_owner, v_cost;
  if not found then return false; end if;
  if not p_ok and v_cost > 0 then perform public.coins_apply(v_owner, v_cost, 'job_refund', p_job::text); end if;
  return true;
end $$;

create or replace function public.sweep_stale_jobs() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0;
begin
  for r in select id from public.jobs
            where status in ('queued', 'running') and created_at < now() - interval '20 minutes' loop
    if public.finish_job(r.id, false, null, 'timeout') then n := n + 1; end if;
  end loop;
  return n;
end $$;

revoke all on function public.start_beat_job(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.mark_job_running(uuid) from public, anon, authenticated;
revoke all on function public.finish_job(uuid, boolean, uuid, text) from public, anon, authenticated;
revoke all on function public.sweep_stale_jobs() from public, anon, authenticated;
grant execute on function public.start_beat_job(uuid, jsonb), public.mark_job_running(uuid),
  public.finish_job(uuid, boolean, uuid, text), public.sweep_stale_jobs() to service_role;

create extension if not exists pg_cron;
select cron.schedule('brd-sweep-stale-jobs', '*/5 * * * *', 'select public.sweep_stale_jobs()');
