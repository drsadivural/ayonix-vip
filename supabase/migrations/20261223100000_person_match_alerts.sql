-- Alerts for everyone a camera recognises, not only the watchlist.
--
--   person_match  a camera recognised someone enrolled who is not on the
--                 watchlist (low: nothing to verify, it says who is here)
--
-- One alert per person and visit. Later sightings add to it (how many times,
-- when and where last), and it closes by itself once the person has not been
-- seen for half an hour (alerts_visit_gap): the next sighting opens a new
-- one. So the inbox shows who is here now, and the closed ones who came and
-- when. Someone who acknowledges a person's alert keeps it: it closes when
-- they close it. People on the watchlist keep their own alert as before
-- (watchlist_match, high, awaiting verification).

-- ── The new kind ─────────────────────────────────────────────────────────────

do $$
declare
  c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.alerts'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%watchlist_match%'
  loop
    execute format('alter table public.alerts drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.alerts add constraint alerts_kind_check
  check (kind in ('watchlist_match', 'person_match', 'camera_offline', 'gateway_offline', 'engine_offline'));

-- The sweep's look for visits that are over.
create index if not exists alerts_open_visits_idx on public.alerts (last_seen_at)
  where kind = 'person_match' and status = 'open';

-- How long someone goes unseen before their visit is over.
create or replace function public.alerts_visit_gap()
returns interval
language sql immutable as $$ select interval '30 minutes' $$;

-- Closes a person's alert whose visit is over, as of when it ended (half an
-- hour after they were last seen, however late this runs).
create or replace function public.alerts_end_visit(p_alert uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  a record;
begin
  update public.alerts
     set status = 'resolved', resolution = 'auto',
         resolved_at = least(now(), last_seen_at + public.alerts_visit_gap()), updated_at = now()
   where id = p_alert and kind = 'person_match' and status = 'open'
  returning id, tenant_id, resolved_at into a;
  if not found then
    return false;
  end if;
  insert into public.alert_activity (alert_id, tenant_id, action, note, created_at)
  values (a.id, a.tenant_id, 'auto_resolved', 'not_seen', a.resolved_at);
  return true;
end $$;

-- Every visit that is over, for a company or all of them. Returns how many.
create or replace function public.alerts_close_visits(p_tenant text default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
  r record;
begin
  for r in
    select id from public.alerts
     where kind = 'person_match' and status = 'open'
       and last_seen_at < now() - public.alerts_visit_gap()
       and (p_tenant is null or tenant_id = p_tenant)
     -- A sighting adding to one right now has just seen them: leave it.
     for update skip locked
  loop
    if public.alerts_end_visit(r.id) then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- ── Raising ──────────────────────────────────────────────────────────────────

-- As before, and: a person seen again after the gap is on a new visit (the
-- last one closes here if the sweep has not closed it yet), and a person seen
-- again after a quiet spell gets a line in the history, as a watchlist
-- match does.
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
  v_status text;
  v_details jsonb := coalesce(p_details, '{}'::jsonb);
begin
  -- Two raises of one key at once make one alert.
  perform pg_advisory_xact_lock(hashtext('alert:' || p_tenant || ':' || p_key));
  select id, last_seen_at, status into v_id, v_last, v_status
    from public.alerts
   where tenant_id = p_tenant and dedupe_key = p_key and status <> 'resolved'
   for update;

  if v_id is not null and p_kind = 'person_match' and v_status = 'open'
     and v_last < now() - public.alerts_visit_gap() then
    perform public.alerts_end_visit(v_id);
    v_id := null;
  end if;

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
    if p_kind in ('watchlist_match', 'person_match') and v_last < now() - interval '5 minutes' then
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

-- A camera recognised someone: on the watchlist, a watchlist match (high, to
-- be verified); anyone else, their visit's alert (low). Not the console's own
-- webcam (no camera), and not a 1:1 check: identification by a camera only.
create or replace function public.alerts_on_sighting()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_person text;
  v_watched boolean;
  v_camera text;
  v_gateway text;
begin
  if not (new.matched and new.person_id is not null and new.camera_id is not null and new.mode = 'identify') then
    return null;
  end if;
  -- An alert must never stop the sighting itself being recorded.
  begin
    select p.display_name,
           exists (select 1 from public.watchlist_items w
                    where w.tenant_id = new.tenant_id and w.person_id = p.id and w.status = 'active')
      into v_person, v_watched
      from public.persons p
     where p.id = new.person_id and p.tenant_id = new.tenant_id;
    if not found then
      return null;
    end if;
    select c.name, g.name into v_camera, v_gateway
      from public.cameras c left join public.gateways g on g.id = c.gateway_id
     where c.id = new.camera_id;
    perform public.raise_alert(
      new.tenant_id,
      case when v_watched then 'watchlist_match' else 'person_match' end,
      case when v_watched then 'high' else 'low' end,
      case when v_watched then 'watchlist:' else 'person:' end || new.person_id,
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

-- ── The minute check ─────────────────────────────────────────────────────────

-- Devices that stopped reporting (no heartbeat for three minutes) are offline,
-- and visits that are over end. Returns how many it changed.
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
  return n + public.alerts_close_visits(p_tenant);
end $$;

revoke all on function public.alerts_visit_gap() from public, anon, authenticated;
revoke all on function public.alerts_end_visit(uuid) from public, anon, authenticated;
revoke all on function public.alerts_close_visits(text) from public, anon, authenticated;
grant execute on function public.alerts_visit_gap() to service_role;
grant execute on function public.alerts_end_visit(uuid) to service_role;
grant execute on function public.alerts_close_visits(text) to service_role;
