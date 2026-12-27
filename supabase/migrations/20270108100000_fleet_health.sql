-- Fleet and system health.
--
-- What existed: devices (gateways, AI boxes, NVRs) pair with a token, report
-- every few seconds (status, version, what they can do, how they and their
-- cameras run), take commands, and can update themselves. The console showed
-- them on the Gateways page and as a dashboard tile.
--
-- What this adds, beside all of that:
--   * device_health_samples: a device's processor, memory, disk and
--     temperature every five minutes, kept for seven days;
--   * fleet_overview(): every device the caller may see, with its state and
--     the reasons for it, worked out here so every screen agrees;
--   * device_health_history(): the samples of one device;
--   * system_health(): the checks the server can actually make, each with a
--     state. What cannot be checked says "unknown", never "healthy";
--   * device_command_request() / device_commands(): diagnostics and a log
--     excerpt asked of a device, by someone allowed to manage devices, with
--     an audit entry. A device says which of these it supports
--     (capabilities.remote); older agents are not asked;
--   * engine_state_report(): what alert_engine_state() did, and it also
--     notes when the recognition service was last checked.
--
-- Existing gaps closed: any member of a company could write a device's software
-- update command straight into gateway_commands, and change or delete the
-- devices themselves, past the administrator check in the gateway API.
-- Nothing else existing is changed, and no data is rewritten.

-- ───────────────────────── health samples ─────────────────────────

create table if not exists public.device_health_samples (
  id               bigint generated always as identity primary key,
  tenant_id        text not null,
  gateway_id       uuid not null references public.gateways(id) on delete cascade,
  at               timestamptz not null default now(),
  cpu              real,
  memory           real,
  disk             real,
  temperature      real,
  cameras_running  integer,
  cameras_failing  integer
);
create index if not exists device_health_samples_device_at on public.device_health_samples (gateway_id, at desc);
alter table public.device_health_samples enable row level security;
-- Read through device_health_history() only.
revoke all on public.device_health_samples from anon, authenticated;

create or replace function public.stat_number(p jsonb, variadic p_path text[])
returns real language sql immutable as $$
  select case when jsonb_typeof(p #> p_path) = 'number' then (p #>> p_path)::real end;
$$;

-- How many of a device's cameras run, and how many report an error.
create or replace function public.stat_cameras(p_stats jsonb, out running integer, out failing integer)
language sql immutable as $$
  select count(*) filter (where c.value ->> 'state' = 'running')::integer,
         count(*) filter (where c.value ->> 'state' = 'error'
                             or coalesce(c.value ->> 'send_error', '') <> '')::integer
    from jsonb_each(case when jsonb_typeof(p_stats -> 'cameras') = 'object' then p_stats -> 'cameras' else '{}'::jsonb end) c;
$$;

create or replace function public.device_health_sample()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  cams record;
begin
  if new.status <> 'ONLINE' or new.stats is null or jsonb_typeof(new.stats -> 'system') <> 'object' then
    return new;
  end if;
  if exists (select 1 from public.device_health_samples s
              where s.gateway_id = new.id and s.at > now() - interval '5 minutes') then
    return new;
  end if;
  select * into cams from public.stat_cameras(new.stats);
  insert into public.device_health_samples (tenant_id, gateway_id, cpu, memory, disk, temperature, cameras_running, cameras_failing)
  values (new.tenant_id, new.id,
          public.stat_number(new.stats, 'system', 'cpu', 'percent'),
          public.stat_number(new.stats, 'system', 'memory', 'percent'),
          public.stat_number(new.stats, 'system', 'disk', 'percent'),
          public.stat_number(new.stats, 'system', 'temperature'),
          cams.running, cams.failing);
  delete from public.device_health_samples s
   where s.gateway_id = new.id and s.at < now() - interval '7 days';
  return new;
exception when others then
  -- A sample is never worth a lost heartbeat.
  return new;
end $$;

drop trigger if exists gateways_health_sample on public.gateways;
create trigger gateways_health_sample
  after update of stats, last_seen_at on public.gateways
  for each row execute function public.device_health_sample();

-- ───────────────────────── versions ─────────────────────────

-- "1.0.96" against "1.0.95": numbers compared part by part. Unknown is old.
create or replace function public.version_parts(p text)
returns integer[] language sql immutable as $$
  select coalesce(array_agg(coalesce(nullif(regexp_replace(x, '\D', '', 'g'), ''), '0')::integer order by n), '{}')
    from unnest(string_to_array(regexp_replace(coalesce(p, ''), '^v', ''), '.')) with ordinality t(x, n)
   where length(regexp_replace(x, '\D', '', 'g')) < 10;
$$;

create or replace function public.version_older(p_have text, p_latest text)
returns boolean language sql immutable as $$
  select p_latest is not null and p_latest <> ''
     and (p_have is null or p_have = '' or public.version_parts(p_have) < public.version_parts(p_latest));
$$;

-- ───────────────────────── a device's state ─────────────────────────

-- Why a device needs attention. Each reason: code, severity (critical,
-- warning, info) and, where there is one, the figure. Figures of a device that
-- is not reporting are old, so only "offline" is said of it.
create or replace function public.device_problems(g public.gateways, p_latest text)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  out_ jsonb := '[]'::jsonb;
  v real;
  cams record;
  upd text;
begin
  if g.status = 'REVOKED' then return out_; end if;
  if g.last_seen_at is null then
    return jsonb_build_array(jsonb_build_object('code', 'never_connected', 'severity', 'info'));
  end if;
  if g.status <> 'ONLINE' then
    return jsonb_build_array(jsonb_build_object('code', 'offline', 'severity', 'critical', 'since', g.last_seen_at));
  end if;

  v := public.stat_number(g.stats, 'system', 'disk', 'percent');
  if v >= 95 then out_ := out_ || jsonb_build_object('code', 'disk', 'severity', 'critical', 'value', v);
  elsif v >= 85 then out_ := out_ || jsonb_build_object('code', 'disk', 'severity', 'warning', 'value', v); end if;

  v := public.stat_number(g.stats, 'system', 'memory', 'percent');
  if v >= 95 then out_ := out_ || jsonb_build_object('code', 'memory', 'severity', 'critical', 'value', v);
  elsif v >= 90 then out_ := out_ || jsonb_build_object('code', 'memory', 'severity', 'warning', 'value', v); end if;

  -- A busy processor is normal for a moment: a warning, never critical.
  v := public.stat_number(g.stats, 'system', 'cpu', 'percent');
  if v >= 95 then out_ := out_ || jsonb_build_object('code', 'cpu', 'severity', 'warning', 'value', v); end if;

  v := public.stat_number(g.stats, 'system', 'temperature');
  if v >= 85 then out_ := out_ || jsonb_build_object('code', 'temperature', 'severity', 'critical', 'value', v);
  elsif v >= 75 then out_ := out_ || jsonb_build_object('code', 'temperature', 'severity', 'warning', 'value', v); end if;

  if coalesce(g.stats ->> 'config_error', '') <> '' then
    out_ := out_ || jsonb_build_object('code', 'config', 'severity', 'critical', 'detail', left(g.stats ->> 'config_error', 300));
  end if;

  select * into cams from public.stat_cameras(g.stats);
  if cams.failing > 0 then
    out_ := out_ || jsonb_build_object('code', 'cameras', 'severity', 'warning', 'value', cams.failing);
  end if;

  upd := g.stats #>> '{update,state}';
  if upd = 'failed' then
    out_ := out_ || jsonb_build_object('code', 'update_failed', 'severity', 'warning', 'detail', left(coalesce(g.stats #>> '{update,detail}', ''), 300));
  end if;

  if public.version_older(g.version, p_latest) then
    out_ := out_ || jsonb_build_object('code', 'outdated', 'severity', 'info', 'detail', p_latest);
  end if;
  return out_;
end $$;

create or replace function public.device_state(g public.gateways, p_problems jsonb)
returns text language sql immutable as $$
  select case
    when g.status = 'REVOKED' then 'disabled'
    when g.last_seen_at is null then 'never'
    when g.status <> 'ONLINE' then 'offline'
    when p_problems @> '[{"severity":"critical"}]' then 'critical'
    when p_problems @> '[{"severity":"warning"}]' then 'warning'
    else 'healthy' end;
$$;

-- ───────────────────────── the fleet ─────────────────────────

create or replace function public.fleet_overview(p_tenant text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_latest text;
  v_devices jsonb;
begin
  if not public.caller_can(p_tenant, 'view_system_health') then
    raise exception 'Your role cannot see device health.' using errcode = '42501';
  end if;
  select r.version into v_latest from public.gateway_releases r where r.is_latest order by r.created_at desc limit 1;

  select coalesce(jsonb_agg(d.row order by d.rank, d.name), '[]'::jsonb) into v_devices
    from (
      select g.name,
             case public.device_state(g, pr.problems)
               when 'critical' then 0 when 'offline' then 1 when 'warning' then 2
               when 'healthy' then 3 when 'never' then 4 else 5 end as rank,
             jsonb_build_object(
               'id', g.id, 'name', g.name, 'kind', coalesce(g.kind, 'gateway'), 'platform', g.platform,
               'hostname', g.hostname, 'model', g.stats #>> '{system,model}',
               'state', public.device_state(g, pr.problems),
               'problems', pr.problems,
               'last_seen_at', g.last_seen_at, 'created_at', g.created_at,
               'version', g.version, 'outdated', public.version_older(g.version, v_latest),
               'site_id', g.site_id, 'site_name', s.name,
               'cameras', jsonb_build_object(
                 'total', (select count(*) from public.cameras c where c.gateway_id = g.id),
                 'online', (select count(*) from public.cameras c where c.gateway_id = g.id and c.status::text = 'ONLINE')),
               'system', case when g.status = 'ONLINE' then jsonb_strip_nulls(jsonb_build_object(
                 'cpu', public.stat_number(g.stats, 'system', 'cpu', 'percent'),
                 'memory', public.stat_number(g.stats, 'system', 'memory', 'percent'),
                 'disk', public.stat_number(g.stats, 'system', 'disk', 'percent'),
                 'temperature', public.stat_number(g.stats, 'system', 'temperature'),
                 'uptime', public.stat_number(g.stats, 'system', 'uptime'))) else '{}'::jsonb end,
               'engine', jsonb_strip_nulls(jsonb_build_object(
                 'name', g.capabilities #>> '{engine,name}',
                 'model_version', g.stats #>> '{gallery,model_version}',
                 'gallery_size', public.stat_number(g.stats, 'gallery', 'size'))),
               'remote', case when jsonb_typeof(g.capabilities -> 'remote') = 'array' then g.capabilities -> 'remote' else '[]'::jsonb end,
               'self_update', coalesce((g.capabilities ->> 'self_update')::boolean, false),
               'update_state', g.stats #>> '{update,state}'
             ) as row
        from public.gateways g
        left join public.sites s on s.id = g.site_id
        cross join lateral (select public.device_problems(g, v_latest) as problems) pr
       where g.tenant_id = p_tenant
         and (g.site_id is null and public.caller_site_scope() is null or public.caller_can_see_site(g.site_id))
    ) d;

  return jsonb_build_object(
    'latest_version', v_latest,
    'checked_at', now(),
    'devices', v_devices,
    'totals', jsonb_build_object(
      'devices',   jsonb_array_length(v_devices),
      'healthy',   (select count(*) from jsonb_array_elements(v_devices) e where e ->> 'state' = 'healthy'),
      'warning',   (select count(*) from jsonb_array_elements(v_devices) e where e ->> 'state' = 'warning'),
      'critical',  (select count(*) from jsonb_array_elements(v_devices) e where e ->> 'state' = 'critical'),
      'offline',   (select count(*) from jsonb_array_elements(v_devices) e where e ->> 'state' = 'offline'),
      'never',     (select count(*) from jsonb_array_elements(v_devices) e where e ->> 'state' = 'never'),
      'disabled',  (select count(*) from jsonb_array_elements(v_devices) e where e ->> 'state' = 'disabled'),
      'outdated',  (select count(*) from jsonb_array_elements(v_devices) e where (e ->> 'outdated')::boolean and e ->> 'state' <> 'disabled')));
end $$;

-- The caller's device, or nothing: the same answer for another company's
-- device, another site's, and one that does not exist.
create or replace function public.fleet_device(p_gateway uuid, p_permission text)
returns public.gateways
language plpgsql stable security definer set search_path = public as $$
declare
  g public.gateways;
begin
  select * into g from public.gateways where id = p_gateway;
  if not found or not public.caller_can_access_tenant(g.tenant_id)
     or not (g.site_id is null and public.caller_site_scope() is null or public.caller_can_see_site(g.site_id)) then
    raise exception 'No such device.' using errcode = 'P0002';
  end if;
  if not public.caller_can(g.tenant_id, p_permission) then
    raise exception 'Your role does not allow this.' using errcode = '42501';
  end if;
  return g;
end $$;

create or replace function public.device_health_history(p_gateway uuid, p_hours integer default 24)
returns table (at timestamptz, cpu real, memory real, disk real, temperature real, cameras_running integer, cameras_failing integer)
language plpgsql stable security definer set search_path = public as $$
declare
  g public.gateways;
begin
  g := public.fleet_device(p_gateway, 'view_system_health');
  perform public.require_module(g.tenant_id, 'edge_fleet');
  return query
    select s.at, s.cpu, s.memory, s.disk, s.temperature, s.cameras_running, s.cameras_failing
      from public.device_health_samples s
     where s.gateway_id = p_gateway
       and s.at >= now() - make_interval(hours => least(greatest(coalesce(p_hours, 24), 1), 168))
     order by s.at;
end $$;

-- ───────────────────────── remote diagnostics and logs ─────────────────────────

alter table public.gateway_commands add column if not exists requested_by uuid;

-- What a device answered may name cameras and addresses: for those who manage
-- devices. (Other commands' results stay readable as before.)
drop policy if exists gateway_commands_remote_results on public.gateway_commands;
create policy gateway_commands_remote_results on public.gateway_commands
  as restrictive for select to authenticated
  using (command_type not in ('DIAGNOSTICS', 'COLLECT_LOGS') or public.caller_can(tenant_id, 'manage_edge'));

-- Which site a device belongs to: null takes it off its site.
create or replace function public.device_place(p_gateway uuid, p_site uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  g public.gateways;
  v_site text;
begin
  g := public.fleet_device(p_gateway, 'manage_edge');
  if p_site is not null then
    select s.name into v_site from public.sites s where s.id = p_site and s.tenant_id = g.tenant_id;
    if not found or not public.caller_can_see_site(p_site) then
      raise exception 'No such site.' using errcode = 'P0002';
    end if;
  elsif public.caller_site_scope() is not null then
    raise exception 'Only someone who sees every site can take a device off its site.' using errcode = '42501';
  end if;
  if g.site_id is not distinct from p_site then return; end if;
  update public.gateways set site_id = p_site where id = g.id;
  perform public.audit_record(g.tenant_id, 'device.placed', 'device', g.id::text,
    case when p_site is null then g.name || ' taken off its site' else g.name || ' placed at ' || v_site end,
    jsonb_build_object('from', g.site_id, 'to', p_site));
end $$;

-- The gateway API lets only administrators add, change and remove devices;
-- the table let any member of the company do it. Now both agree.
drop policy if exists gateways_managed_insert on public.gateways;
create policy gateways_managed_insert on public.gateways as restrictive for insert to authenticated
  with check (public.caller_can(tenant_id, 'manage_edge'));
drop policy if exists gateways_managed_update on public.gateways;
create policy gateways_managed_update on public.gateways as restrictive for update to authenticated
  using (public.caller_can(tenant_id, 'manage_edge')) with check (public.caller_can(tenant_id, 'manage_edge'));
drop policy if exists gateways_managed_delete on public.gateways;
create policy gateways_managed_delete on public.gateways as restrictive for delete to authenticated
  using (public.caller_can(tenant_id, 'manage_edge'));

-- Commands with a permission of their own go through the function below or the
-- gateway API, which check it. Until now any member of the company could write
-- one straight into the table, a software update included.
drop policy if exists gateway_commands_guarded_insert on public.gateway_commands;
create policy gateway_commands_guarded_insert on public.gateway_commands
  as restrictive for insert to authenticated
  with check (command_type not in ('DIAGNOSTICS', 'COLLECT_LOGS', 'AGENT_UPDATE'));
drop policy if exists gateway_commands_guarded_update on public.gateway_commands;
create policy gateway_commands_guarded_update on public.gateway_commands
  as restrictive for update to authenticated
  using (command_type not in ('DIAGNOSTICS', 'COLLECT_LOGS', 'AGENT_UPDATE'))
  with check (command_type not in ('DIAGNOSTICS', 'COLLECT_LOGS', 'AGENT_UPDATE'));

create or replace function public.device_command_request(p_gateway uuid, p_type text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  g public.gateways;
  v_id uuid;
begin
  if p_type is null or p_type not in ('DIAGNOSTICS', 'COLLECT_LOGS') then
    raise exception 'Unknown request.' using errcode = '22023';
  end if;
  g := public.fleet_device(p_gateway, 'manage_edge');
  perform public.require_module(g.tenant_id, 'edge_fleet');
  if g.status <> 'ONLINE' then
    raise exception '% is not connected. It can be asked once it is back online.', g.name using errcode = '22023', hint = 'offline';
  end if;
  if not coalesce(jsonb_typeof(g.capabilities -> 'remote') = 'array' and g.capabilities -> 'remote' ? p_type, false) then
    raise exception '%''s software does not answer this request yet. Update it first.', g.name using errcode = '22023', hint = 'unsupported';
  end if;
  -- One at a time: asking twice returns the request already waiting.
  select c.id into v_id from public.gateway_commands c
   where c.gateway_id = g.id and c.command_type = p_type
     and c.status in ('PENDING', 'IN_PROGRESS') and c.created_at > now() - interval '5 minutes'
   order by c.created_at desc limit 1;
  if v_id is not null then return v_id; end if;

  insert into public.gateway_commands (tenant_id, gateway_id, command_type, params, requested_by)
  values (g.tenant_id, g.id, p_type, '{}'::jsonb, auth.uid())
  returning id into v_id;
  perform public.audit_record(g.tenant_id, 'device.' || lower(p_type), 'device', g.id::text,
    case p_type when 'DIAGNOSTICS' then 'Diagnostics requested from ' else 'Log excerpt requested from ' end || g.name,
    jsonb_build_object('command_id', v_id));
  return v_id;
end $$;

create or replace function public.device_commands(p_gateway uuid, p_limit integer default 10)
returns table (id uuid, command_type text, status text, result jsonb, error text, created_at timestamptz, updated_at timestamptz, requested_by_name text)
language plpgsql stable security definer set search_path = public as $$
declare
  g public.gateways;
begin
  g := public.fleet_device(p_gateway, 'manage_edge');
  return query
    select c.id, c.command_type,
           -- A request nobody collected: the device went away before it could.
           case when c.status in ('PENDING', 'IN_PROGRESS') and c.created_at < now() - interval '5 minutes' then 'EXPIRED' else c.status end,
           c.result, c.error, c.created_at, c.updated_at,
           (select coalesce(nullif(p.full_name, ''), p.email) from public.profiles p where p.id = c.requested_by)
      from public.gateway_commands c
     where c.gateway_id = g.id and c.command_type in ('DIAGNOSTICS', 'COLLECT_LOGS')
     order by c.created_at desc
     limit least(greatest(coalesce(p_limit, 10), 1), 50);
end $$;

-- ───────────────────────── the recognition service ─────────────────────────

create table if not exists public.health_marks (
  tenant_id text not null,
  key       text not null,
  ok        boolean not null,
  detail    text,
  at        timestamptz not null default now(),
  primary key (tenant_id, key)
);
alter table public.health_marks enable row level security;
revoke all on public.health_marks from anon, authenticated;

-- What the gateway API calls after each check of the face engine (at most
-- once a minute a company, on its devices' heartbeats).
create or replace function public.engine_state_report(p_tenant text, p_up boolean, p_detail text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.health_marks (tenant_id, key, ok, detail, at)
  values (p_tenant, 'engine', p_up, left(p_detail, 300), now())
  on conflict (tenant_id, key) do update set ok = excluded.ok, detail = excluded.detail, at = excluded.at;
  perform public.alert_engine_state(p_tenant, p_up, p_detail);
end $$;

-- ───────────────────────── system health ─────────────────────────

-- The checks the server can make for a company. state: ok, warning, critical,
-- or unknown (not checked, or nothing to check). Never "ok" by default.
create or replace function public.system_health(p_tenant text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  checks jsonb := '[]'::jsonb;
  ent jsonb;
  n_total integer; n_online integer; n_off integer;
  c_total integer; c_online integer; c_error integer;
  m public.health_marks;
  n_dead integer; n_late integer; n_sent integer;
  v_limit integer;
  job record;
  v_state text;
  scope uuid[] := public.caller_site_scope();
begin
  if not public.caller_can(p_tenant, 'view_system_health') then
    raise exception 'Your role cannot see system health.' using errcode = '42501';
  end if;

  -- This answer is the check.
  checks := checks || jsonb_build_object('key', 'database', 'state', 'ok');

  select count(*) filter (where g.status <> 'REVOKED'),
         count(*) filter (where g.status = 'ONLINE'),
         count(*) filter (where g.status not in ('ONLINE', 'REVOKED') and g.last_seen_at is not null)
    into n_total, n_online, n_off
    from public.gateways g
   where g.tenant_id = p_tenant and (scope is null or g.site_id = any(scope));
  checks := checks || jsonb_build_object('key', 'devices',
    'state', case when n_total = 0 then 'unknown' when n_off > 0 then 'critical' else 'ok' end,
    'value', n_online, 'of', n_total, 'count', n_off);

  select count(*), count(*) filter (where c.status::text = 'ONLINE'), count(*) filter (where c.status::text in ('OFFLINE', 'ERROR'))
    into c_total, c_online, c_error
    from public.cameras c
   where c.tenant_id = p_tenant and (scope is null or c.site_id = any(scope));
  checks := checks || jsonb_build_object('key', 'cameras',
    'state', case when c_total = 0 then 'unknown' when c_error > 0 then 'warning' else 'ok' end,
    'value', c_online, 'of', c_total, 'count', c_error);

  -- The recognition service: known only from the last check the server made.
  select * into m from public.health_marks h where h.tenant_id = p_tenant and h.key = 'engine';
  checks := checks || jsonb_build_object('key', 'engine',
    'state', case when m.at is null or m.at < now() - interval '10 minutes' then 'unknown'
                  when m.ok then 'ok' else 'critical' end,
    'at', m.at, 'detail', case when m.at >= now() - interval '10 minutes' and not m.ok then m.detail end,
    'stale', m.at is not null and m.at < now() - interval '10 minutes');

  select count(*) filter (where o.status in ('dead', 'failed') and o.created_at > now() - interval '24 hours'),
         count(*) filter (where o.status in ('pending', 'sending') and o.next_attempt_at < now() - interval '10 minutes'),
         count(*) filter (where o.status = 'sent' and o.sent_at > now() - interval '24 hours')
    into n_dead, n_late, n_sent
    from public.notification_outbox o where o.tenant_id = p_tenant and not o.is_test;
  checks := checks || jsonb_build_object('key', 'notifications',
    'state', case when n_late > 0 then 'critical' when n_dead > 0 then 'warning'
                  when n_sent > 0 then 'ok' else 'unknown' end,
    'value', n_sent, 'count', n_dead, 'late', n_late);

  -- The every-minute job that marks silent devices offline.
  v_state := 'unknown';
  begin
    select j.jobid, (select d.status from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1) as last_status,
           (select d.start_time from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1) as last_run
      into job from cron.job j where j.jobname = 'ayonix-alerts-sweep';
    if not found then v_state := 'warning';
    elsif job.last_run is null or job.last_run < now() - interval '10 minutes' then v_state := 'warning';
    elsif job.last_status = 'failed' then v_state := 'critical';
    else v_state := 'ok'; end if;
    checks := checks || jsonb_build_object('key', 'scheduler', 'state', v_state, 'at', job.last_run,
      'missing', job.jobid is null);
  exception when others then
    -- No scheduler on this installation, or it cannot be read.
    checks := checks || jsonb_build_object('key', 'scheduler', 'state', 'unknown');
  end;

  ent := public.tenant_entitlements(p_tenant);
  v_limit := nullif(ent #>> '{limits,cameras}', '')::integer;
  checks := checks || jsonb_build_object('key', 'licence',
    'state', case ent ->> 'state' when 'active' then 'ok' when 'grace' then 'warning' when 'expired' then 'critical' else 'unknown' end,
    'detail', ent ->> 'state', 'edition', ent ->> 'edition',
    'expires_at', ent ->> 'expires_at', 'grace_until', ent ->> 'grace_until');
  if v_limit is not null and v_limit > 0 then
    select count(*) into c_total from public.cameras c where c.tenant_id = p_tenant;
    checks := checks || jsonb_build_object('key', 'camera_limit',
      'state', case when c_total >= v_limit then 'warning' else 'ok' end,
      'value', c_total, 'of', v_limit);
  end if;

  return jsonb_build_object('checked_at', now(), 'checks', checks);
end $$;

-- ───────────────────────── grants ─────────────────────────

revoke all on function public.device_health_sample() from public, anon, authenticated;
revoke all on function public.fleet_device(uuid, text) from public, anon, authenticated;
revoke all on function public.engine_state_report(text, boolean, text) from public, anon, authenticated;
grant execute on function public.engine_state_report(text, boolean, text) to service_role;

revoke all on function public.fleet_overview(text) from public, anon;
revoke all on function public.device_health_history(uuid, integer) from public, anon;
revoke all on function public.device_command_request(uuid, text) from public, anon;
revoke all on function public.device_commands(uuid, integer) from public, anon;
revoke all on function public.device_place(uuid, uuid) from public, anon;
grant execute on function public.device_place(uuid, uuid) to authenticated;
revoke all on function public.system_health(text) from public, anon;
grant execute on function public.fleet_overview(text) to authenticated;
grant execute on function public.device_health_history(uuid, integer) to authenticated;
grant execute on function public.device_command_request(uuid, text) to authenticated;
grant execute on function public.device_commands(uuid, integer) to authenticated;
grant execute on function public.system_health(text) to authenticated;
