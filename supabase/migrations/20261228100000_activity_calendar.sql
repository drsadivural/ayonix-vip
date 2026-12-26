-- The Calendar: what was recorded each day, and which videos, photos, photo
-- searches and batches were processed.
--
-- Events, enrolments and alerts were kept already (verification_logs,
-- persons, alerts). That a video or a photo was checked was kept nowhere:
-- processing_runs keeps it from now on, as the file's name and counts. The
-- video, the photo and the faces in them are not kept.

create table if not exists public.processing_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  kind text not null check (kind in ('video', 'image', 'photo_search', 'batch_enrol')),
  file_name text check (char_length(file_name) <= 300),
  -- Different faces found; how many of them were recognised (a photo search:
  -- the events or people found; a batch: the photos enrolled).
  faces integer check (faces >= 0),
  matched integer check (matched >= 0),
  -- Counts and lengths only: a video's seconds, a batch's skipped photos.
  details jsonb not null default '{}'::jsonb check (pg_column_size(details) <= 4096),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists processing_runs_tenant_created_idx on public.processing_runs (tenant_id, created_at desc);

alter table public.processing_runs enable row level security;
drop policy if exists processing_runs_read on public.processing_runs;
create policy processing_runs_read on public.processing_runs for select to authenticated
  using (public.caller_can_access_tenant(tenant_id));
drop policy if exists processing_runs_add on public.processing_runs;
create policy processing_runs_add on public.processing_runs for insert to authenticated
  with check (public.caller_can_access_tenant(tenant_id) and created_by = auth.uid());
revoke all on public.processing_runs from anon, authenticated;
grant select on public.processing_runs to authenticated;
-- When it was, and by whom, are the database's to say.
grant insert (tenant_id, kind, file_name, faces, matched, details) on public.processing_runs to authenticated;
grant all on public.processing_runs to service_role;

-- A company's records of a time, newest first (Event History's dates, the calendar).
create index if not exists verification_logs_tenant_created_idx on public.verification_logs (tenant_id, created_at desc);
create index if not exists persons_tenant_created_idx on public.persons (tenant_id, created_at desc);

-- How many of each a company had each day, days being those of the caller's
-- time zone. Checks once who asks, then counts with its owner's rights: row
-- security would check again for every event of the month.
create or replace function public.activity_days(p_tenant text, p_from timestamptz, p_to timestamptz, p_tz text default 'UTC')
returns table (day date, matches bigint, unknown bigint, enrolled bigint, alerts bigint,
               videos bigint, images bigint, searches bigint, batches bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  -- Six weeks are a month's page; no more than a quarter is counted at once.
  v_to timestamptz := least(p_to, p_from + interval '93 days');
begin
  if not public.caller_can_access_tenant(p_tenant) then
    raise exception 'not allowed to read this company' using errcode = 'insufficient_privilege';
  end if;
  return query
  select (r.at at time zone p_tz)::date,
         count(*) filter (where r.what = 'match'),
         count(*) filter (where r.what = 'unknown'),
         count(*) filter (where r.what = 'enrolled'),
         count(*) filter (where r.what = 'alert'),
         count(*) filter (where r.what = 'video'),
         count(*) filter (where r.what = 'image'),
         count(*) filter (where r.what = 'photo_search'),
         count(*) filter (where r.what = 'batch_enrol')
    from (
      select v.created_at as at, case when v.matched then 'match' else 'unknown' end as what
        from public.verification_logs v
       where v.tenant_id = p_tenant and v.created_at >= p_from and v.created_at < v_to
      union all
      select p.created_at, 'enrolled' from public.persons p
       where p.tenant_id = p_tenant and p.created_at >= p_from and p.created_at < v_to
      union all
      select a.created_at, 'alert' from public.alerts a
       where a.tenant_id = p_tenant and a.created_at >= p_from and a.created_at < v_to
      union all
      select u.created_at, u.kind from public.processing_runs u
       where u.tenant_id = p_tenant and u.created_at >= p_from and u.created_at < v_to
    ) r
   group by 1
   order by 1;
end $$;
revoke all on function public.activity_days(text, timestamptz, timestamptz, text) from public, anon;
grant execute on function public.activity_days(text, timestamptz, timestamptz, text) to authenticated, service_role;

-- The Alerts page's chosen dates: with an end (p_until), only the alerts of
-- those dates, closed or not. Without one, as before: unresolved alerts are
-- always listed.
drop function if exists public.alert_list(text, timestamptz, text, text, uuid, text, text[], integer, integer);
create or replace function public.alert_list(
  p_tenant text,
  p_since timestamptz default null,
  p_status text default null,
  p_severity text default null,
  p_camera uuid default null,
  p_query text default null,
  p_kinds text[] default null,
  p_limit integer default 50,
  p_offset integer default 0,
  p_until timestamptz default null
) returns setof public.alerts
language sql stable security invoker set search_path = public as $$
  select *
    from public.alerts a
   where a.tenant_id = p_tenant
     and (p_since is null or a.created_at >= p_since or (p_until is null and a.status <> 'resolved'))
     and (p_until is null or a.created_at < p_until)
     and (p_status is null or a.status = p_status)
     and (p_severity is null or a.severity = p_severity)
     and (p_camera is null or a.camera_id = p_camera)
     and (coalesce(btrim(p_query), '') = ''
          or position(lower(btrim(p_query)) in a.search_text) > 0
          or a.kind = any(coalesce(p_kinds, '{}')))
   order by a.created_at desc, a.id
   limit least(greatest(coalesce(p_limit, 50), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

drop function if exists public.alert_summary(text, timestamptz);
create or replace function public.alert_summary(p_tenant text, p_since timestamptz default null, p_until timestamptz default null)
returns table (total bigint, open bigint, under_review bigint, resolved bigint, critical bigint)
language sql stable security invoker set search_path = public as $$
  select count(*),
         count(*) filter (where status = 'open'),
         count(*) filter (where status = 'under_review'),
         count(*) filter (where status = 'resolved'),
         count(*) filter (where status <> 'resolved' and severity = 'critical')
    from public.alerts
   where tenant_id = p_tenant
     and (p_since is null or created_at >= p_since or (p_until is null and status <> 'resolved'))
     and (p_until is null or created_at < p_until);
$$;
revoke all on function public.alert_list(text, timestamptz, text, text, uuid, text, text[], integer, integer, timestamptz) from public, anon;
revoke all on function public.alert_summary(text, timestamptz, timestamptz) from public, anon;
grant execute on function public.alert_list(text, timestamptz, text, text, uuid, text, text[], integer, integer, timestamptz) to authenticated, service_role;
grant execute on function public.alert_summary(text, timestamptz, timestamptz) to authenticated, service_role;

notify pgrst, 'reload schema';
