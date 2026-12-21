-- The dashboard's Matches Today chart: how many matches each hour from a
-- given time, counted here. The database API returns at most 1000 rows to a
-- query, so counting rows in the browser falls short on a busy day.
--
-- Hours are counted from p_since, which the console sets to the start of a
-- clock hour in its own time zone: they are the console's hours, wherever it
-- is. Security invoker: the caller's row security applies (its own company's
-- events, or any company's for a platform administrator).

create index if not exists verification_logs_matches_idx
  on public.verification_logs (tenant_id, created_at desc) where matched;

create or replace function public.match_hours(p_tenant_id text, p_since timestamptz, p_hours integer default 24)
returns table (bucket integer, matches bigint)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select floor(extract(epoch from (v.created_at - p_since)) / 3600)::integer as bucket,
         count(*) as matches
  from public.verification_logs v
  where v.tenant_id = p_tenant_id
    and v.matched
    and v.created_at >= p_since
    and v.created_at < p_since + make_interval(hours => least(greatest(coalesce(p_hours, 24), 1), 168))
  group by 1
  order by 1;
$$;

revoke all on function public.match_hours(text, timestamptz, integer) from public, anon;
grant execute on function public.match_hours(text, timestamptz, integer) to authenticated, service_role;
