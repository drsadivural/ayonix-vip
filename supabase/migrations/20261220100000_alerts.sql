-- Alerts: what needs someone's attention, raised by the database itself.
--
-- An alert is raised where the fact is recorded, so it is raised however the
-- fact arrives (an AI box, the server's own cameras, a browser):
--
--   watchlist_match  a camera saw someone on the watchlist (verification_logs)
--   camera_offline   a camera that was online went offline or into error
--   gateway_offline  an AI box, NVR or gateway stopped reporting
--   engine_offline   the face engine could not be reached (the functions say so)
--
-- Each alert has a key: the person, camera, device or engine. While an alert
-- for that key is open, another sighting or failure adds to it instead of
-- opening another. Cameras and devices that come back close their own alerts.
-- People act on the rest (alert_act): Acknowledge (under review), Resolve,
-- Dismiss, Reopen, Assign, and every step is kept in alert_activity.
--
-- Nothing marked a device offline when it stopped reporting: its row said
-- ONLINE until its next heartbeat, however long that took. alerts_sweep()
-- does, once a minute where pg_cron runs, and whenever the console's Alerts
-- page asks (alerts_check).

-- ── Tables ───────────────────────────────────────────────────────────────────

create table if not exists public.alerts (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  kind text not null check (kind in ('watchlist_match', 'camera_offline', 'gateway_offline', 'engine_offline')),
  severity text not null check (severity in ('critical', 'high', 'medium', 'low')),
  status text not null default 'open' check (status in ('open', 'under_review', 'resolved')),
  -- How a resolved alert was closed: by someone (resolved, dismissed) or by itself (auto).
  resolution text check (resolution in ('resolved', 'dismissed', 'auto')),
  dedupe_key text not null,
  camera_id uuid references public.cameras(id) on delete set null,
  gateway_id uuid references public.gateways(id) on delete set null,
  person_id uuid references public.persons(id) on delete set null,
  event_id uuid references public.verification_logs(id) on delete set null,
  -- The match's confidence, as the sighting recorded it.
  similarity real,
  -- Names and photo links as they were when it was raised (they outlive renames).
  details jsonb not null default '{}'::jsonb,
  search_text text not null default '',
  occurrences integer not null default 1,
  last_seen_at timestamptz not null default now(),
  assigned_to uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid
);

-- One unresolved alert per key: a second raise adds to it.
create unique index if not exists alerts_open_key on public.alerts (tenant_id, dedupe_key) where status <> 'resolved';
create index if not exists alerts_tenant_created_idx on public.alerts (tenant_id, created_at desc);
create index if not exists alerts_camera_idx on public.alerts (camera_id) where camera_id is not null;
create index if not exists alerts_gateway_idx on public.alerts (gateway_id) where gateway_id is not null;
create index if not exists alerts_person_idx on public.alerts (person_id) where person_id is not null;
create index if not exists alerts_event_idx on public.alerts (event_id) where event_id is not null;

create table if not exists public.alert_activity (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.alerts(id) on delete cascade,
  tenant_id text not null,
  -- created, awaiting_verification, seen_again, acknowledged, assigned, unassigned,
  -- resolved, dismissed, reopened, auto_resolved, note
  action text not null,
  actor_id uuid,
  actor_name text,
  note text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists alert_activity_alert_idx on public.alert_activity (alert_id, created_at);

-- The watchlist lookup each sighting makes.
create index if not exists watchlist_items_tenant_person_idx on public.watchlist_items (tenant_id, person_id) where status = 'active';

-- Read by the company's people; written only through the functions below.
alter table public.alerts enable row level security;
alter table public.alert_activity enable row level security;
drop policy if exists alerts_read on public.alerts;
create policy alerts_read on public.alerts for select to authenticated using (public.caller_can_access_tenant(tenant_id));
drop policy if exists alert_activity_read on public.alert_activity;
create policy alert_activity_read on public.alert_activity for select to authenticated using (public.caller_can_access_tenant(tenant_id));
revoke all on public.alerts, public.alert_activity from anon, authenticated;
grant select on public.alerts, public.alert_activity to authenticated;
grant all on public.alerts, public.alert_activity to service_role;

-- ── Raising and closing ──────────────────────────────────────────────────────

-- Opens an alert for the key, or adds to the one already open. Returns its id.
create or replace function public.raise_alert(
  p_tenant text,
  p_kind text,
  p_severity text,
  p_key text,
  p_details jsonb default '{}'::jsonb,
  p_camera uuid default null,
  p_gateway uuid default null,
  p_person uuid default null,
  p_event uuid default null,
  p_similarity real default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_last timestamptz;
  v_details jsonb := coalesce(p_details, '{}'::jsonb);
begin
  -- Two raises of one key at once make one alert.
  perform pg_advisory_xact_lock(hashtext('alert:' || p_tenant || ':' || p_key));
  select id, last_seen_at into v_id, v_last
    from public.alerts
   where tenant_id = p_tenant and dedupe_key = p_key and status <> 'resolved'
   for update;

  if v_id is not null then
    update public.alerts
       set occurrences = occurrences + 1,
           last_seen_at = now(),
           updated_at = now(),
           details = details || jsonb_strip_nulls(jsonb_build_object(
             'last_camera_name', v_details->>'camera_name',
             'last_event_id', p_event,
             'last_similarity', p_similarity))
     where id = v_id;
    -- A sighting after a quiet spell is worth a line; a face standing in view is not.
    if p_kind = 'watchlist_match' and v_last < now() - interval '5 minutes' then
      insert into public.alert_activity (alert_id, tenant_id, action, details)
      values (v_id, p_tenant, 'seen_again', jsonb_strip_nulls(jsonb_build_object(
        'camera_name', v_details->>'camera_name', 'similarity', p_similarity)));
    end if;
    return v_id;
  end if;

  insert into public.alerts (tenant_id, kind, severity, dedupe_key, camera_id, gateway_id, person_id, event_id,
                             similarity, details, search_text)
  values (p_tenant, p_kind, p_severity, p_key, p_camera, p_gateway, p_person, p_event, p_similarity, v_details,
          lower(concat_ws(' ', v_details->>'person_name', v_details->>'camera_name', v_details->>'gateway_name')))
  returning id into v_id;
  insert into public.alert_activity (alert_id, tenant_id, action) values (v_id, p_tenant, 'created');
  if p_kind = 'watchlist_match' then
    insert into public.alert_activity (alert_id, tenant_id, action) values (v_id, p_tenant, 'awaiting_verification');
  end if;
  return v_id;
end $$;

-- Closes the key's unresolved alerts by themselves (the camera is back, say). Returns how many.
create or replace function public.resolve_alerts(p_tenant text, p_key text, p_reason text)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
  r record;
begin
  for r in
    update public.alerts
       set status = 'resolved', resolution = 'auto', resolved_at = now(), updated_at = now()
     where tenant_id = p_tenant and dedupe_key = p_key and status <> 'resolved'
    returning id
  loop
    insert into public.alert_activity (alert_id, tenant_id, action, note) values (r.id, p_tenant, 'auto_resolved', p_reason);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ── Where alerts come from ───────────────────────────────────────────────────

-- A camera saw someone on the watchlist. Not the console's own webcam (no
-- camera), and not a 1:1 check: identification by a camera only.
create or replace function public.alerts_on_sighting()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_person text;
  v_camera text;
  v_gateway text;
begin
  if not (new.matched and new.person_id is not null and new.camera_id is not null and new.mode = 'identify') then
    return null;
  end if;
  select p.display_name into v_person
    from public.watchlist_items w
    join public.persons p on p.id = w.person_id
   where w.tenant_id = new.tenant_id and w.person_id = new.person_id and w.status = 'active'
   limit 1;
  if not found then
    return null;
  end if;
  -- An alert must never stop the sighting itself being recorded.
  begin
    select c.name, g.name into v_camera, v_gateway
      from public.cameras c left join public.gateways g on g.id = c.gateway_id
     where c.id = new.camera_id;
    perform public.raise_alert(
      new.tenant_id, 'watchlist_match', 'high', 'watchlist:' || new.person_id,
      jsonb_strip_nulls(jsonb_build_object(
        'person_name', v_person,
        'camera_name', coalesce(v_camera, new.metadata->>'camera_name'),
        'gateway_name', coalesce(v_gateway, new.metadata->>'device_name'),
        'thumbnail_url', new.thumbnail_url,
        'thumbnail_path', new.metadata->>'thumbnail_path')),
      new.camera_id, null, new.person_id, new.id, new.confidence);
  exception when others then
    raise warning 'alerts: sighting %: %', new.id, sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists alerts_on_sighting on public.verification_logs;
create trigger alerts_on_sighting after insert on public.verification_logs
  for each row execute function public.alerts_on_sighting();

-- A camera went offline, or came back. While its device is offline the
-- device's own alert says so: one alert, not one per camera.
create or replace function public.alerts_on_camera_status()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    if old.status::text = 'ONLINE' and new.status::text in ('OFFLINE', 'ERROR') then
      if new.gateway_id is null
         or exists (select 1 from public.gateways g where g.id = new.gateway_id and g.status = 'ONLINE') then
        perform public.raise_alert(
          new.tenant_id, 'camera_offline', 'critical', 'camera:' || new.id,
          jsonb_strip_nulls(jsonb_build_object(
            'camera_name', new.name,
            'gateway_name', (select g.name from public.gateways g where g.id = new.gateway_id),
            'camera_status', new.status::text)),
          new.id, new.gateway_id);
      end if;
    elsif new.status::text = 'ONLINE' then
      perform public.resolve_alerts(new.tenant_id, 'camera:' || new.id, 'back_online');
    end if;
  exception when others then
    raise warning 'alerts: camera %: %', new.id, sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists alerts_on_camera_status on public.cameras;
create trigger alerts_on_camera_status after update of status on public.cameras
  for each row when (old.status is distinct from new.status)
  execute function public.alerts_on_camera_status();

-- A device went offline (it stopped reporting: alerts_sweep), or came back.
-- Offline, the cameras it reads are offline too; its next heartbeat says
-- which are back.
create or replace function public.alerts_on_gateway_status()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_cameras integer;
begin
  begin
    if old.status = 'ONLINE' and new.status = 'OFFLINE' then
      update public.cameras set status = 'OFFLINE'
       where gateway_id = new.id and edge_role is not null and status::text <> 'OFFLINE';
      select count(*) into v_cameras from public.cameras where gateway_id = new.id;
      perform public.raise_alert(
        new.tenant_id, 'gateway_offline', 'high', 'gateway:' || new.id,
        jsonb_strip_nulls(jsonb_build_object(
          'gateway_name', new.name,
          'gateway_kind', new.kind,
          'cameras', v_cameras,
          'last_seen_at', new.last_seen_at)),
        null, new.id);
    elsif new.status = 'ONLINE' then
      perform public.resolve_alerts(new.tenant_id, 'gateway:' || new.id, 'back_online');
    end if;
  exception when others then
    raise warning 'alerts: device %: %', new.id, sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists alerts_on_gateway_status on public.gateways;
create trigger alerts_on_gateway_status after update of status on public.gateways
  for each row when (old.status is distinct from new.status)
  execute function public.alerts_on_gateway_status();

-- A camera or device that is removed closes its alerts.
create or replace function public.alerts_on_removed()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform public.resolve_alerts(old.tenant_id, tg_argv[0] || ':' || old.id, 'removed');
  exception when others then
    raise warning 'alerts: removed %: %', old.id, sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists alerts_on_camera_removed on public.cameras;
create trigger alerts_on_camera_removed after delete on public.cameras
  for each row execute function public.alerts_on_removed('camera');
drop trigger if exists alerts_on_gateway_removed on public.gateways;
create trigger alerts_on_gateway_removed after delete on public.gateways
  for each row execute function public.alerts_on_removed('gateway');

-- Devices that stopped reporting (no heartbeat for three minutes) are offline.
-- Returns how many it marked.
create or replace function public.alerts_sweep(p_tenant text default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer;
begin
  update public.gateways
     set status = 'OFFLINE', updated_at = now()
   where status = 'ONLINE'
     and (last_seen_at is null or last_seen_at < now() - interval '3 minutes')
     and (p_tenant is null or tenant_id = p_tenant);
  get diagnostics n = row_count;
  return n;
end $$;

-- The console's Alerts page runs the sweep for its company while it is open,
-- so devices are checked even where pg_cron does not run.
create or replace function public.alerts_check(p_tenant text)
returns integer
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_can_access_tenant(p_tenant) then
    raise exception 'not allowed to check this company' using errcode = '42501';
  end if;
  return public.alerts_sweep(p_tenant);
end $$;

-- The functions report the face engine: down opens an alert, up closes it.
create or replace function public.alert_engine_state(p_tenant text, p_up boolean, p_detail text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_up then
    perform public.resolve_alerts(p_tenant, 'engine', 'back_online');
  else
    perform public.raise_alert(p_tenant, 'engine_offline', 'high', 'engine',
                               jsonb_strip_nulls(jsonb_build_object('detail', p_detail)));
  end if;
end $$;

-- ── What people do with them ─────────────────────────────────────────────────

-- acknowledge (open -> under review, and theirs if nobody's), resolve,
-- dismiss (not a real problem: closed), reopen, assign (p_assignee, or null
-- for nobody), note. Administrators and operators; viewers only look.
create or replace function public.alert_act(p_alert uuid, p_action text, p_note text default null, p_assignee uuid default null)
returns public.alerts
language plpgsql security definer set search_path = public as $$
declare
  a public.alerts;
  v_uid uuid := auth.uid();
  v_name text;
  v_assignee_name text;
  v_action text;
begin
  if v_uid is null then
    raise exception 'sign in to act on alerts' using errcode = '42501';
  end if;
  select * into a from public.alerts where id = p_alert for update;
  if not found or not public.caller_can_access_tenant(a.tenant_id) then
    raise exception 'no such alert' using errcode = 'P0002';
  end if;
  if coalesce(public.get_user_role(v_uid)::text, 'viewer') not in ('admin', 'operator')
     and not public.is_platform_admin(v_uid) then
    raise exception 'viewers can look at alerts but not act on them' using errcode = '42501';
  end if;
  select coalesce(nullif(full_name, ''), email) into v_name from public.profiles where id = v_uid;

  case p_action
    when 'acknowledge' then
      if a.status <> 'open' then
        raise exception 'only an open alert can be acknowledged' using errcode = '22023';
      end if;
      update public.alerts set status = 'under_review', assigned_to = coalesce(assigned_to, v_uid), updated_at = now()
       where id = p_alert returning * into a;
      v_action := 'acknowledged';
    when 'resolve', 'dismiss' then
      if a.status = 'resolved' then
        raise exception 'this alert is already closed' using errcode = '22023';
      end if;
      update public.alerts
         set status = 'resolved', resolution = case p_action when 'resolve' then 'resolved' else 'dismissed' end,
             resolved_at = now(), resolved_by = v_uid, updated_at = now()
       where id = p_alert returning * into a;
      v_action := case p_action when 'resolve' then 'resolved' else 'dismissed' end;
    when 'reopen' then
      if a.status <> 'resolved' then
        raise exception 'only a closed alert can be reopened' using errcode = '22023';
      end if;
      if exists (select 1 from public.alerts o
                  where o.tenant_id = a.tenant_id and o.dedupe_key = a.dedupe_key and o.status <> 'resolved') then
        raise exception 'a newer alert for this is already open' using errcode = '22023';
      end if;
      update public.alerts set status = 'open', resolution = null, resolved_at = null, resolved_by = null, updated_at = now()
       where id = p_alert returning * into a;
      v_action := 'reopened';
    when 'assign' then
      if p_assignee is not null then
        if coalesce(public.get_user_tenant_id(p_assignee), '') <> a.tenant_id then
          raise exception 'that person is not in this company' using errcode = '22023';
        end if;
        select coalesce(nullif(full_name, ''), email) into v_assignee_name from public.profiles where id = p_assignee;
      end if;
      update public.alerts set assigned_to = p_assignee, updated_at = now() where id = p_alert returning * into a;
      v_action := case when p_assignee is null then 'unassigned' else 'assigned' end;
    when 'note' then
      if coalesce(btrim(p_note), '') = '' then
        raise exception 'write the note first' using errcode = '22023';
      end if;
      update public.alerts set updated_at = now() where id = p_alert returning * into a;
      v_action := 'note';
    else
      raise exception 'unknown action %', p_action using errcode = '22023';
  end case;

  insert into public.alert_activity (alert_id, tenant_id, action, actor_id, actor_name, note, details)
  values (p_alert, a.tenant_id, v_action, v_uid, v_name, nullif(btrim(coalesce(p_note, '')), ''),
          case when p_action = 'assign'
               then jsonb_strip_nulls(jsonb_build_object('assignee', p_assignee, 'assignee_name', v_assignee_name))
               else '{}'::jsonb end);
  return a;
end $$;

-- The alerts the inbox lists. Unresolved alerts are always listed, whatever
-- their age; closed ones from p_since on. p_kinds: the kinds whose title
-- matches the search, in the console's language.
create or replace function public.alert_list(
  p_tenant text,
  p_since timestamptz default null,
  p_status text default null,
  p_severity text default null,
  p_camera uuid default null,
  p_query text default null,
  p_kinds text[] default null,
  p_limit integer default 50,
  p_offset integer default 0
) returns setof public.alerts
language sql stable security invoker set search_path = public as $$
  select *
    from public.alerts a
   where a.tenant_id = p_tenant
     and (a.status <> 'resolved' or p_since is null or a.created_at >= p_since)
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

-- The figures above the inbox, under the same rule as alert_list.
create or replace function public.alert_summary(p_tenant text, p_since timestamptz default null)
returns table (total bigint, open bigint, under_review bigint, resolved bigint, critical bigint)
language sql stable security invoker set search_path = public as $$
  select count(*),
         count(*) filter (where status = 'open'),
         count(*) filter (where status = 'under_review'),
         count(*) filter (where status = 'resolved'),
         count(*) filter (where status <> 'resolved' and severity = 'critical')
    from public.alerts
   where tenant_id = p_tenant
     and (status <> 'resolved' or p_since is null or created_at >= p_since);
$$;

-- Who an alert can be given to: the company's administrators and operators.
create or replace function public.alert_assignees(p_tenant text)
returns table (user_id uuid, name text, role text)
language sql stable security definer set search_path = public as $$
  select p.id, coalesce(nullif(p.full_name, ''), p.email), r.role::text
    from public.profiles p
    join public.user_roles r on r.user_id = p.id
   where public.caller_can_access_tenant(p_tenant)
     and p.tenant_id = p_tenant
     and r.role::text in ('admin', 'operator')
   order by 2;
$$;

revoke all on function public.raise_alert(text, text, text, text, jsonb, uuid, uuid, uuid, uuid, real) from public, anon, authenticated;
revoke all on function public.resolve_alerts(text, text, text) from public, anon, authenticated;
revoke all on function public.alerts_sweep(text) from public, anon, authenticated;
revoke all on function public.alert_engine_state(text, boolean, text) from public, anon, authenticated;
revoke all on function public.alerts_on_sighting() from public, anon, authenticated;
revoke all on function public.alerts_on_camera_status() from public, anon, authenticated;
revoke all on function public.alerts_on_gateway_status() from public, anon, authenticated;
revoke all on function public.alerts_on_removed() from public, anon, authenticated;
grant execute on function public.raise_alert(text, text, text, text, jsonb, uuid, uuid, uuid, uuid, real) to service_role;
grant execute on function public.resolve_alerts(text, text, text) to service_role;
grant execute on function public.alerts_sweep(text) to service_role;
grant execute on function public.alert_engine_state(text, boolean, text) to service_role;
revoke all on function public.alerts_check(text) from public, anon;
revoke all on function public.alert_act(uuid, text, text, uuid) from public, anon;
revoke all on function public.alert_list(text, timestamptz, text, text, uuid, text, text[], integer, integer) from public, anon;
revoke all on function public.alert_summary(text, timestamptz) from public, anon;
revoke all on function public.alert_assignees(text) from public, anon;
grant execute on function public.alerts_check(text) to authenticated, service_role;
grant execute on function public.alert_act(uuid, text, text, uuid) to authenticated, service_role;
grant execute on function public.alert_list(text, timestamptz, text, text, uuid, text, text[], integer, integer) to authenticated, service_role;
grant execute on function public.alert_summary(text, timestamptz) to authenticated, service_role;
grant execute on function public.alert_assignees(text) to authenticated, service_role;

-- ── Live updates, and the minute check ───────────────────────────────────────

-- The Alerts page updates as alerts change (Supabase Realtime).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables) then
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'alerts') then
      alter publication supabase_realtime add table public.alerts;
    end if;
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'alert_activity') then
      alter publication supabase_realtime add table public.alert_activity;
    end if;
  end if;
end $$;

-- Devices are checked every minute where pg_cron is available (the Supabase
-- Postgres image has it). Without it the Alerts page runs the check.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron;
      perform cron.unschedule(jobid) from cron.job where jobname = 'ayonix-alerts-sweep';
      perform cron.schedule('ayonix-alerts-sweep', '* * * * *', 'select public.alerts_sweep()');
    exception when others then
      raise notice 'alerts: no pg_cron here (%); the Alerts page checks devices while it is open', sqlerrm;
    end;
  end if;
end $$;
