-- Reports and analytics.
--
--   * report_build(): the figures of a period, counted from what is stored:
--     events by day, hour and camera, alerts and how long they took, human
--     reviews, incidents, enrolment, and the period before for comparison.
--     Nothing is estimated; what cannot be counted is null;
--   * security_report(): the same, for a signed-in person, within the sites
--     they may see;
--   * report_schedules / report_runs: a report made by itself after each day,
--     week or month, kept as it was, and announced on notification channels
--     (a short summary and a link: the figures stay behind the sign-in);
--   * two mistakes in security_overview() are corrected: reviews marked
--     "unsure" were never counted, and rejected incidents counted as open.
--
-- Nothing existing is removed and no data is rewritten.

do $patch$
declare
  src text := pg_get_functiondef('public.security_overview(text,timestamptz,timestamptz,uuid,uuid,uuid,uuid)'::regprocedure);
begin
  src := replace(src, $q$w.status = 'inconclusive'$q$, $q$w.status = 'unsure'$q$);
  src := replace(src, $q$('resolved', 'closed', 'false_positive')$q$, $q$('resolved', 'closed', 'rejected')$q$);
  execute src;
end $patch$;

-- ───────────────────────── the figures ─────────────────────────

-- p_scope: the sites that count (null: every site, and what has none).
create or replace function public.report_build(
  p_tenant text, p_since timestamptz, p_until timestamptz, p_tz text, p_scope uuid[], p_incidents boolean
) returns jsonb
language sql stable security definer set search_path = public as $$
  with bounds as (
    select p_since as since, p_until as until, p_since - (p_until - p_since) as before
  ), cam as (
    select c.id, c.name, c.site_id, s.name as site_name
      from public.cameras c left join public.sites s on s.id = c.site_id
     where c.tenant_id = p_tenant and (p_scope is null or c.site_id = any(p_scope))
  ), ev as (
    select v.id, v.created_at, v.created_at at time zone p_tz as local, v.matched, v.camera_id, v.person_id
      from public.verification_logs v, bounds b
     where v.tenant_id = p_tenant and v.created_at >= b.since and v.created_at < b.until
       and (p_scope is null or v.camera_id in (select id from cam))
  ), prev as (
    select count(*) as total, count(*) filter (where v.matched) as matched
      from public.verification_logs v, bounds b
     where v.tenant_id = p_tenant and v.created_at >= b.before and v.created_at < b.since
       and (p_scope is null or v.camera_id in (select id from cam))
  ), al as (
    select a.* from public.alerts a
     where a.tenant_id = p_tenant
       and (p_scope is null or a.camera_id in (select id from cam)
            or a.gateway_id in (select g.id from public.gateways g where g.tenant_id = p_tenant and g.site_id = any(p_scope)))
  ), raised as (
    select a.* from al a, bounds b where a.created_at >= b.since and a.created_at < b.until
  ), handled as (
    -- By a person: what the system closed by itself says nothing of how fast people are.
    select extract(epoch from a.resolved_at - a.created_at) / 60 as minutes
      from al a, bounds b
     where a.resolved_at >= b.since and a.resolved_at < b.until and a.resolution is distinct from 'auto'
  ), inc as (
    select i.* from public.incidents i
     where p_incidents and i.tenant_id = p_tenant and (p_scope is null or i.site_id = any(p_scope))
  ), days as (
    select d::date as day
      from bounds b, generate_series((b.since at time zone p_tz)::date, ((b.until - interval '1 microsecond') at time zone p_tz)::date, interval '1 day') d
  )
  select jsonb_build_object(
    'since', p_since, 'until', p_until, 'timezone', p_tz, 'generated_at', now(),
    'events', (select jsonb_build_object('total', count(*), 'matched', count(*) filter (where matched),
                 'unknown', count(*) filter (where not matched), 'people', count(distinct person_id) filter (where matched)) from ev),
    'previous', (select jsonb_build_object('events', p.total, 'matched', p.matched,
                 'alerts', (select count(*) from al a, bounds b where a.created_at >= b.before and a.created_at < b.since)) from prev p),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'total', coalesce(x.total, 0), 'matched', coalesce(x.matched, 0)) order by d.day), '[]')
               from days d left join (select local::date as day, count(*) as total, count(*) filter (where matched) as matched from ev group by 1) x using (day)),
    'hours', (select jsonb_agg(coalesce(x.total, 0) order by h.h)
                from generate_series(0, 23) h(h) left join (select extract(hour from local)::int as h, count(*) as total from ev group by 1) x using (h)),
    'cameras', (select coalesce(jsonb_agg(to_jsonb(x) order by x.events desc, x.name), '[]') from (
                 select c.name, c.site_name as site, count(*) as events, count(*) filter (where e.matched) as matched
                   from ev e join cam c on c.id = e.camera_id group by c.id, c.name, c.site_name order by count(*) desc, c.name limit 20) x),
    'cameras_silent', (select count(*) from cam c where not exists (select 1 from ev e where e.camera_id = c.id)),
    'cameras_total', (select count(*) from cam),
    'sites', (select coalesce(jsonb_agg(to_jsonb(x) order by x.events desc, x.name), '[]') from (
                 select c.site_name as name, count(*) as events, count(*) filter (where e.matched) as matched
                   from ev e join cam c on c.id = e.camera_id where c.site_name is not null group by c.site_name) x),
    -- What a person decided about the period's matches. The rest is still a camera's opinion.
    'reviews', (select jsonb_build_object(
                 'confirmed', count(*) filter (where r.status = 'confirmed'), 'rejected', count(*) filter (where r.status = 'rejected'),
                 'unsure', count(*) filter (where r.status = 'unsure'), 'none', count(*) filter (where r.status is null))
                 from ev e left join public.event_reviews r on r.event_id = e.id where e.matched),
    'alerts', (select jsonb_build_object(
                 'raised', (select count(*) from raised),
                 'still_open', (select count(*) from raised where status <> 'resolved'),
                 'handled', (select count(*) from handled),
                 'median_minutes', (select round((percentile_cont(0.5) within group (order by minutes))::numeric, 1) from handled),
                 'by_kind', (select coalesce(jsonb_object_agg(kind, n), '{}') from (select kind, count(*) as n from raised group by kind) k),
                 'by_severity', (select coalesce(jsonb_object_agg(severity, n), '{}') from (select severity, count(*) as n from raised group by severity) s))),
    'incidents', case when p_incidents then (select jsonb_build_object(
                 'opened', count(*) filter (where i.created_at >= b.since and i.created_at < b.until),
                 'closed', count(*) filter (where i.closed_at >= b.since and i.closed_at < b.until),
                 'open_now', count(*) filter (where i.status not in ('resolved', 'closed', 'rejected')),
                 'by_priority', (select coalesce(jsonb_object_agg(priority, n), '{}') from (
                     select j.priority, count(*) as n from inc j, bounds b2 where j.created_at >= b2.since and j.created_at < b2.until group by j.priority) p))
                 from bounds b left join inc i on true) end,
    'enrolment', case when p_scope is null then (select jsonb_build_object(
                 'added', count(*) filter (where p.created_at >= b.since and p.created_at < b.until), 'total', count(*))
                 from public.persons p, bounds b where p.tenant_id = p_tenant) end
  );
$$;

create or replace function public.report_timezone(p_tz text)
returns text language plpgsql stable as $$
begin
  if p_tz is null or p_tz = '' then return 'UTC'; end if;
  perform now() at time zone p_tz;
  return p_tz;
exception when others then
  raise exception 'Unknown time zone %.', left(p_tz, 60) using errcode = '22023';
end $$;

-- The sites a report may count for the caller: null for all.
create or replace function public.report_scope(p_tenant text, p_site uuid)
returns uuid[] language plpgsql stable security definer set search_path = public as $$
begin
  if p_site is null then return public.caller_site_scope(); end if;
  if not exists (select 1 from public.sites s where s.id = p_site and s.tenant_id = p_tenant) or not public.caller_can_see_site(p_site) then
    raise exception 'No such site.' using errcode = 'P0002';
  end if;
  return array[p_site];
end $$;

create or replace function public.security_report(
  p_tenant text, p_since timestamptz, p_until timestamptz, p_tz text default 'UTC', p_site uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.caller_can(p_tenant, 'view_reports') then
    raise exception 'Your role cannot see reports.' using errcode = '42501';
  end if;
  perform public.require_module(p_tenant, 'reports');
  if p_since is null or p_until is null or p_until <= p_since then
    raise exception 'The period ends before it starts.' using errcode = '22023';
  end if;
  if p_until - p_since > interval '370 days' then
    raise exception 'A report covers at most a year.' using errcode = '22023';
  end if;
  return public.report_build(p_tenant, p_since, p_until, public.report_timezone(p_tz),
    public.report_scope(p_tenant, p_site), public.caller_can(p_tenant, 'view_incidents'));
end $$;

-- ───────────────────────── schedules ─────────────────────────

create table if not exists public.report_schedules (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    text not null,
  name         text not null check (length(btrim(name)) between 1 and 120),
  cadence      text not null check (cadence in ('daily', 'weekly', 'monthly')),
  hour         integer not null default 7 check (hour between 0 and 23),
  timezone     text not null default 'UTC',
  site_id      uuid references public.sites(id) on delete cascade,
  channel_ids  uuid[] not null default '{}',
  enabled      boolean not null default true,
  next_run_at  timestamptz not null,
  last_run_at  timestamptz,
  last_error   text,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists report_schedules_due on public.report_schedules (next_run_at) where enabled;
create index if not exists report_schedules_tenant on public.report_schedules (tenant_id);

create table if not exists public.report_runs (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    text not null,
  schedule_id  uuid references public.report_schedules(id) on delete set null,
  name         text not null,
  cadence      text,
  site_id      uuid,
  site_name    text,
  since        timestamptz not null,
  until        timestamptz not null,
  data         jsonb not null,
  created_at   timestamptz not null default now(),
  unique (schedule_id, since)
);
create index if not exists report_runs_tenant on public.report_runs (tenant_id, created_at desc);

alter table public.report_schedules enable row level security;
alter table public.report_runs enable row level security;
revoke all on public.report_schedules, public.report_runs from anon, authenticated;
grant select on public.report_schedules, public.report_runs to authenticated;
drop policy if exists report_schedules_read on public.report_schedules;
create policy report_schedules_read on public.report_schedules for select to authenticated
  using (public.caller_can(tenant_id, 'view_reports') and public.caller_can_see_site(site_id));
drop policy if exists report_runs_read on public.report_runs;
create policy report_runs_read on public.report_runs for select to authenticated
  using (public.caller_can(tenant_id, 'view_reports') and public.caller_can_see_site(site_id));

-- The first moment after p_after at which a schedule is due: its hour, local
-- time, on every day, on Mondays, or on the first of the month.
create or replace function public.report_next(p_cadence text, p_hour integer, p_tz text, p_after timestamptz)
returns timestamptz language plpgsql stable as $$
declare
  d date := (p_after at time zone p_tz)::date;
  t timestamptz;
begin
  for i in 0..32 loop
    if p_cadence = 'daily'
       or (p_cadence = 'weekly' and extract(isodow from d + i) = 1)
       or (p_cadence = 'monthly' and extract(day from d + i) = 1) then
      t := ((d + i) + make_time(p_hour, 0, 0)) at time zone p_tz;
      if t > p_after then return t; end if;
    end if;
  end loop;
  return null;
end $$;

-- The last whole day, week or month before a moment, local time.
create or replace function public.report_period(p_cadence text, p_tz text, p_at timestamptz, out since timestamptz, out until timestamptz)
language plpgsql stable as $$
declare
  u timestamp;
  unit text := case p_cadence when 'daily' then 'day' when 'weekly' then 'week' else 'month' end;
begin
  u := date_trunc(unit, p_at at time zone p_tz);
  until := u at time zone p_tz;
  since := (u - ('1 ' || unit)::interval) at time zone p_tz;
end $$;

create or replace function public.report_schedule_save(
  p_tenant text, p_id uuid, p_name text, p_cadence text, p_hour integer, p_tz text,
  p_site uuid default null, p_channels uuid[] default '{}', p_enabled boolean default true
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_tz text;
  v_old public.report_schedules;
begin
  -- Deciding what leaves by the channels is the alert rules' permission.
  if not public.caller_can(p_tenant, 'manage_alert_rules') or not public.caller_can(p_tenant, 'view_reports') then
    raise exception 'Your role cannot schedule reports.' using errcode = '42501';
  end if;
  perform public.require_module(p_tenant, 'reports');
  if p_name is null or btrim(p_name) = '' or length(btrim(p_name)) > 120 then
    raise exception 'Give the report a name of up to 120 characters.' using errcode = '22023';
  end if;
  if p_cadence is null or p_cadence not in ('daily', 'weekly', 'monthly') or p_hour is null or p_hour not between 0 and 23 then
    raise exception 'Choose how often and at which hour.' using errcode = '22023';
  end if;
  v_tz := public.report_timezone(p_tz);
  if p_site is null and public.caller_site_scope() is not null then
    raise exception 'Choose one of your sites.' using errcode = '22023';
  end if;
  perform public.report_scope(p_tenant, p_site);
  if exists (select 1 from unnest(coalesce(p_channels, '{}')) c
              where not exists (select 1 from public.notification_channels n where n.id = c and n.tenant_id = p_tenant)) then
    raise exception 'No such channel.' using errcode = 'P0002';
  end if;
  if p_id is null then
    if (select count(*) from public.report_schedules s where s.tenant_id = p_tenant) >= 50 then
      raise exception 'A company can have 50 scheduled reports.' using errcode = '22023';
    end if;
    insert into public.report_schedules (tenant_id, name, cadence, hour, timezone, site_id, channel_ids, enabled, next_run_at, created_by)
    values (p_tenant, btrim(p_name), p_cadence, p_hour, v_tz, p_site, coalesce(p_channels, '{}'), coalesce(p_enabled, true),
            public.report_next(p_cadence, p_hour, v_tz, now()), auth.uid())
    returning id into v_id;
  else
    select * into v_old from public.report_schedules s where s.id = p_id and s.tenant_id = p_tenant for update;
    if not found or not public.caller_can_see_site(v_old.site_id) then
      raise exception 'No such report.' using errcode = 'P0002';
    end if;
    update public.report_schedules
       set name = btrim(p_name), cadence = p_cadence, hour = p_hour, timezone = v_tz, site_id = p_site,
           channel_ids = coalesce(p_channels, '{}'), enabled = coalesce(p_enabled, true),
           next_run_at = public.report_next(p_cadence, p_hour, v_tz, now()), last_error = null, updated_at = now()
     where id = p_id;
    v_id := p_id;
  end if;
  perform public.audit_record(p_tenant, case when p_id is null then 'report.schedule_created' else 'report.schedule_changed' end,
    'report', v_id::text, btrim(p_name), jsonb_build_object('cadence', p_cadence, 'hour', p_hour, 'timezone', v_tz,
      'site_id', p_site, 'channels', coalesce(array_length(p_channels, 1), 0), 'enabled', coalesce(p_enabled, true)));
  return v_id;
end $$;

-- Reports already made are kept.
create or replace function public.report_schedule_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  s public.report_schedules;
begin
  select * into s from public.report_schedules where id = p_id;
  if not found or not public.caller_can_access_tenant(s.tenant_id) or not public.caller_can_see_site(s.site_id) then
    raise exception 'No such report.' using errcode = 'P0002';
  end if;
  if not public.caller_can(s.tenant_id, 'manage_alert_rules') then
    raise exception 'Your role cannot schedule reports.' using errcode = '42501';
  end if;
  delete from public.report_schedules where id = p_id;
  perform public.audit_record(s.tenant_id, 'report.schedule_deleted', 'report', s.id::text, s.name, '{}'::jsonb);
end $$;

-- Every ten minutes: makes what is due. A server that was down makes the
-- last period once, not one report for every one it missed.
create or replace function public.report_schedules_run()
returns integer
language plpgsql security definer set search_path = public as $$
declare
  s public.report_schedules;
  p record;
  v_run uuid;
  v_data jsonb;
  v_site text;
  c record;
  n integer := 0;
begin
  for s in select * from public.report_schedules where enabled and next_run_at <= now() order by next_run_at limit 100 for update skip locked loop
    begin
      if not public.tenant_has_module(s.tenant_id, 'reports') then
        raise exception 'The licence does not include reports.';
      end if;
      select * into p from public.report_period(s.cadence, s.timezone, now());
      select x.name into v_site from public.sites x where x.id = s.site_id;
      v_data := public.report_build(s.tenant_id, p.since, p.until, s.timezone, case when s.site_id is not null then array[s.site_id] end, true);
      insert into public.report_runs (tenant_id, schedule_id, name, cadence, site_id, site_name, since, until, data)
      values (s.tenant_id, s.id, s.name, s.cadence, s.site_id, v_site, p.since, p.until, v_data)
      on conflict (schedule_id, since) do nothing
      returning id into v_run;
      if v_run is not null then
        n := n + 1;
        for c in select ch.id, ch.kind from public.notification_channels ch
                  where ch.id = any(s.channel_ids) and ch.tenant_id = s.tenant_id and ch.enabled loop
          insert into public.notification_outbox (tenant_id, channel_id, kind, payload, idempotency_key)
          values (s.tenant_id, c.id, c.kind, jsonb_build_object(
              'id', v_run, 'trigger', 'report', 'occurred_at', now(), 'title', s.name,
              'text', format('%s to %s%s. Events: %s, matched by a camera: %s. Alerts: %s. Incidents opened: %s.',
                to_char(p.since at time zone s.timezone, 'YYYY-MM-DD'),
                to_char((p.until at time zone s.timezone) - interval '1 second', 'YYYY-MM-DD'),
                coalesce(', ' || v_site, ''),
                v_data #>> '{events,total}', v_data #>> '{events,matched}', v_data #>> '{alerts,raised}', v_data #>> '{incidents,opened}'),
              'link', '/reports?run=' || v_run),
            'report:' || v_run || ':' || c.id)
          on conflict (idempotency_key) do nothing;
        end loop;
      end if;
      update public.report_schedules set last_run_at = now(), last_error = null,
             next_run_at = public.report_next(s.cadence, s.hour, s.timezone, now()) where id = s.id;
    exception when others then
      update public.report_schedules set last_error = left(sqlerrm, 300),
             next_run_at = public.report_next(s.cadence, s.hour, s.timezone, now()) where id = s.id;
    end;
  end loop;
  return n;
end $$;

do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'ayonix-reports';
    perform cron.schedule('ayonix-reports', '*/10 * * * *', 'select public.report_schedules_run()');
  end if;
exception when others then
  raise notice 'reports: no scheduler here (%); scheduled reports are not made', sqlerrm;
end $cron$;

revoke all on function public.report_build(text, timestamptz, timestamptz, text, uuid[], boolean) from public, anon, authenticated;
revoke all on function public.report_scope(text, uuid) from public, anon, authenticated;
revoke all on function public.report_schedules_run() from public, anon, authenticated;
grant execute on function public.report_schedules_run() to service_role;
revoke all on function public.security_report(text, timestamptz, timestamptz, text, uuid) from public, anon;
revoke all on function public.report_schedule_save(text, uuid, text, text, integer, text, uuid, uuid[], boolean) from public, anon;
revoke all on function public.report_schedule_delete(uuid) from public, anon;
grant execute on function public.security_report(text, timestamptz, timestamptz, text, uuid) to authenticated;
grant execute on function public.report_schedule_save(text, uuid, text, text, integer, text, uuid, uuid[], boolean) to authenticated;
grant execute on function public.report_schedule_delete(uuid) to authenticated;
