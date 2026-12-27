-- The security dashboard's figures, an identity's history for an
-- investigation, and who may act on alerts.
--
-- 1. security_overview: every figure the dashboard shows, counted in the
--    database for the place and period asked for. Nothing is estimated and
--    nothing is made up: a figure with no data behind it is zero or null.
-- 2. investigation_person_events / investigation_events: where and when a
--    person the system knows was seen, and the same facts for a set of
--    events a photo search found. Each search is written to the audit trail
--    (who, for whom, over what period, how many results: never a template).
-- 3. alert_act goes by the permission matrix (act_alerts), so supervisors,
--    site administrators and investigators can work alerts too.

-- ---------------------------------------------------------------- overview

-- The cameras a figure is about: the caller's company, the place asked for,
-- and never beyond the sites the caller is limited to. p_everything says
-- whether that is every camera (so that events with no camera count too).
create or replace function public.overview_cameras(
  p_tenant text, p_site uuid, p_building uuid, p_floor uuid, p_group uuid, out camera_ids uuid[], out everything boolean
)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_scope uuid[] := public.caller_site_scope();
begin
  everything := v_scope is null and p_site is null and p_building is null and p_floor is null and p_group is null;
  select coalesce(array_agg(c.id), '{}') into camera_ids
    from public.cameras c
   where c.tenant_id = p_tenant
     and (v_scope is null or c.site_id = any(v_scope))
     and (p_site is null or c.site_id = p_site)
     and (p_building is null or c.building_id = p_building)
     and (p_floor is null or c.floor_id = p_floor)
     and (p_group is null or exists (select 1 from public.camera_group_members m where m.group_id = p_group and m.camera_id = c.id));
end $$;

create or replace function public.security_overview(
  p_tenant text,
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_site uuid default null,
  p_building uuid default null,
  p_floor uuid default null,
  p_group uuid default null
) returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_since timestamptz := coalesce(p_since, now() - interval '24 hours');
  v_until timestamptz := coalesce(p_until, now());
  v_cams uuid[];
  v_all boolean;
  v_bucket interval;
  v_ent jsonb;
  r jsonb;
begin
  if not public.caller_can(p_tenant, 'view_dashboard') then
    raise exception 'your role cannot see this dashboard' using errcode = '42501';
  end if;
  if v_until <= v_since then
    raise exception 'the period ends before it starts' using errcode = '22023';
  end if;
  select o.camera_ids, o.everything into v_cams, v_all
    from public.overview_cameras(p_tenant, p_site, p_building, p_floor, p_group) o;
  -- Hours for up to three days, days beyond.
  v_bucket := case when v_until - v_since <= interval '72 hours' then interval '1 hour' else interval '1 day' end;
  v_ent := public.tenant_entitlements(p_tenant);

  with ev as (
    select v.id, v.created_at, v.matched, v.camera_id, v.person_id
      from public.verification_logs v
     where v.tenant_id = p_tenant and v.created_at >= v_since and v.created_at < v_until
       and (v_all or v.camera_id = any(v_cams))
  ), wl as (
    select e.id, rv.status
      from ev e
      join public.watchlist_items w on w.tenant_id = p_tenant and w.person_id = e.person_id and w.status = 'active'
      left join public.event_reviews rv on rv.event_id = e.id
     where e.matched
  ), al as (
    select a.* from public.alerts a
     where a.tenant_id = p_tenant and (v_all or a.camera_id = any(v_cams))
  ), cam as (
    select c.* from public.cameras c where c.id = any(v_cams)
  ), series as (
    select date_bin(v_bucket, e.created_at, v_since) as t, count(*) as total, count(*) filter (where e.matched) as matched
      from ev e group by 1
  )
  select jsonb_build_object(
    'since', v_since, 'until', v_until, 'bucket', case when v_bucket = interval '1 hour' then 'hour' else 'day' end,
    'cameras', (select jsonb_build_object(
        'total', count(*),
        'online', count(*) filter (where c.status::text = 'ONLINE'),
        'offline', count(*) filter (where c.status::text = 'OFFLINE'),
        'other', count(*) filter (where c.status::text not in ('ONLINE', 'OFFLINE'))) from cam c),
    -- Devices belong to a site or to none; a building, floor or group does not narrow them.
    'devices', (select jsonb_build_object(
        'total', count(*),
        'online', count(*) filter (where g.status = 'ONLINE'),
        'offline', count(*) filter (where g.status <> 'ONLINE'))
      from public.gateways g
     where g.tenant_id = p_tenant
       and (public.caller_site_scope() is null or g.site_id = any(public.caller_site_scope()))
       and (p_site is null or g.site_id = p_site)),
    'events', (select jsonb_build_object(
        'total', count(*), 'matched', count(*) filter (where e.matched),
        'unknown', count(*) filter (where not e.matched),
        'people', count(distinct e.person_id) filter (where e.matched)) from ev e),
    -- A watchlist match is a camera's opinion until a person has looked.
    'watchlist', (select jsonb_build_object(
        'potential', count(*),
        'pending', count(*) filter (where w.status is null),
        'confirmed', count(*) filter (where w.status = 'confirmed'),
        'rejected', count(*) filter (where w.status = 'rejected'),
        'inconclusive', count(*) filter (where w.status = 'inconclusive')) from wl w),
    'alerts', (select jsonb_build_object(
        'open', count(*) filter (where a.status = 'open'),
        'under_review', count(*) filter (where a.status = 'under_review'),
        'critical_open', count(*) filter (where a.status <> 'resolved' and a.severity = 'critical'),
        'raised', count(*) filter (where a.created_at >= v_since and a.created_at < v_until),
        'resolved', count(*) filter (where a.resolved_at >= v_since and a.resolved_at < v_until)) from al a),
    'incidents', case when public.caller_can(p_tenant, 'view_incidents') then (select jsonb_build_object(
        'open', count(*) filter (where i.status not in ('resolved', 'closed', 'false_positive')),
        'escalated', count(*) filter (where i.status = 'escalated'),
        'unassigned', count(*) filter (where i.assigned_to is null and i.status not in ('resolved', 'closed', 'false_positive')),
        'opened', count(*) filter (where i.created_at >= v_since and i.created_at < v_until))
      from public.incidents i
     where i.tenant_id = p_tenant
       and (public.caller_site_scope() is null or i.site_id = any(public.caller_site_scope()))
       and (p_site is null or i.site_id = p_site)) end,
    'enrollment', (select jsonb_build_object(
        'people', (select count(*) from public.persons p where p.tenant_id = p_tenant),
        'watchlist', (select count(*) from public.watchlist_items w where w.tenant_id = p_tenant and w.status = 'active'))),
    'series', coalesce((select jsonb_agg(jsonb_build_object('t', s.t, 'total', s.total, 'matched', s.matched) order by s.t) from series s), '[]'::jsonb),
    'top_cameras', coalesce((select jsonb_agg(x order by (x->>'events')::bigint desc) from (
        select jsonb_build_object('camera_id', c.id, 'name', c.name, 'events', count(*), 'matched', count(*) filter (where e.matched)) as x
          from ev e join public.cameras c on c.id = e.camera_id
         group by c.id, c.name order by count(*) desc limit 5) t), '[]'::jsonb),
    'license', jsonb_build_object('edition', v_ent->'edition', 'state', v_ent->'state', 'expires_at', v_ent->'expires_at')
  ) into r;
  return r;
end $$;

-- ----------------------------------------------------------- investigation

-- What an investigation shows about an event. Similarity is the engine's
-- score for this comparison: a measure of likeness, not a probability that
-- it is the person.
create or replace function public.investigation_rows(p_tenant text, p_events uuid[])
returns table (
  event_id uuid, created_at timestamptz, matched boolean, similarity real,
  person_id uuid, person_name text, on_watchlist boolean,
  camera_id uuid, camera_name text, site_id uuid, site_name text, floor_id uuid, floor_name text,
  thumbnail_url text, quality real,
  review_status text, reviewed_by text, reviewed_at timestamptz, review_note text,
  incident_ids uuid[]
)
language sql stable security definer
set search_path = public
as $$
  select v.id, v.created_at, v.matched, v.confidence,
         v.person_id, nullif(btrim(concat_ws(' ', p.display_name, p.surname)), ''),
         exists (select 1 from public.watchlist_items w where w.tenant_id = p_tenant and w.person_id = v.person_id and w.status = 'active'),
         c.id, c.name, s.id, s.name, f.id, f.name,
         v.thumbnail_url,
         case when v.metadata->>'quality' ~ '^[0-9.]+$' then (v.metadata->>'quality')::real end,
         rv.status, rv.reviewer_name, rv.reviewed_at, rv.note,
         coalesce((select array_agg(distinct l.incident_id) from public.incident_links l where l.event_id = v.id), '{}')
    from public.verification_logs v
    left join public.cameras c on c.id = v.camera_id
    left join public.sites s on s.id = c.site_id
    left join public.floors f on f.id = c.floor_id
    left join public.persons p on p.id = v.person_id
    left join public.event_reviews rv on rv.event_id = v.id
   where v.tenant_id = p_tenant and v.id = any(p_events)
     and (public.caller_site_scope() is null or c.site_id = any(public.caller_site_scope()));
$$;

create or replace function public.investigation_guard(p_tenant text)
returns void
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.caller_can(p_tenant, 'biometric_search') then
    raise exception 'your role cannot search for people' using errcode = '42501';
  end if;
  perform public.require_module(p_tenant, 'investigation');
end $$;

-- Where and when a person the system knows was seen: the events that named
-- them, and the events a later rescan matched to them.
create or replace function public.investigation_person_events(
  p_tenant text,
  p_person uuid,
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_cameras uuid[] default null,
  p_site uuid default null,
  p_group uuid default null,
  p_min_similarity real default null,
  p_limit integer default 200
) returns table (
  event_id uuid, created_at timestamptz, matched boolean, similarity real,
  person_id uuid, person_name text, on_watchlist boolean,
  camera_id uuid, camera_name text, site_id uuid, site_name text, floor_id uuid, floor_name text,
  thumbnail_url text, quality real,
  review_status text, reviewed_by text, reviewed_at timestamptz, review_note text,
  incident_ids uuid[], via text
)
language plpgsql security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_rescans uuid[];
  v_name text;
begin
  perform public.investigation_guard(p_tenant);
  select nullif(btrim(concat_ws(' ', p.display_name, p.surname)), '') into v_name
    from public.persons p where p.id = p_person and p.tenant_id = p_tenant;
  if not found then
    raise exception 'no such person' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(x.id), '{}'), coalesce(array_agg(x.id) filter (where x.rescan), '{}')
    into v_ids, v_rescans
    from (
      select v.id, (v.person_id is distinct from p_person) as rescan
        from public.verification_logs v
        left join public.event_faces ef on ef.event_id = v.id
        left join public.cameras c on c.id = v.camera_id
       where v.tenant_id = p_tenant
         and ((v.person_id = p_person and v.matched) or ef.rematch_person_id = p_person)
         and (p_since is null or v.created_at >= p_since)
         and (p_until is null or v.created_at < p_until)
         and (p_cameras is null or v.camera_id = any(p_cameras))
         and (p_site is null or c.site_id = p_site)
         and (p_group is null or exists (select 1 from public.camera_group_members m where m.group_id = p_group and m.camera_id = v.camera_id))
         and (p_min_similarity is null
              or (case when v.person_id = p_person then v.confidence else ef.rematch_confidence end) >= p_min_similarity)
       order by v.created_at desc
       limit greatest(1, least(coalesce(p_limit, 200), 1000))
    ) x;

  perform public.audit_record(p_tenant, 'biometric.search', 'person', p_person::text, v_name,
    jsonb_strip_nulls(jsonb_build_object('by', 'identity', 'since', p_since, 'until', p_until,
      'cameras', case when p_cameras is null then null else cardinality(p_cameras) end,
      'site_id', p_site, 'group_id', p_group, 'min_similarity', p_min_similarity, 'results', cardinality(v_ids))));

  return query
    select r.*, case when r.event_id = any(v_rescans) then 'rescan' else 'event' end
      from public.investigation_rows(p_tenant, v_ids) r
     order by r.created_at desc;
end $$;

-- The same facts for events found another way (Event History's search by
-- photo returns event ids and scores). p_by says how they were found; the
-- search is recorded once, here.
create or replace function public.investigation_events(p_tenant text, p_events uuid[], p_by text default 'photo')
returns table (
  event_id uuid, created_at timestamptz, matched boolean, similarity real,
  person_id uuid, person_name text, on_watchlist boolean,
  camera_id uuid, camera_name text, site_id uuid, site_name text, floor_id uuid, floor_name text,
  thumbnail_url text, quality real,
  review_status text, reviewed_by text, reviewed_at timestamptz, review_note text,
  incident_ids uuid[]
)
language plpgsql security definer
set search_path = public
as $$
begin
  perform public.investigation_guard(p_tenant);
  if p_by not in ('photo', 'refresh') then
    raise exception 'unknown search kind' using errcode = '22023';
  end if;
  if cardinality(coalesce(p_events, '{}')) > 1000 then
    raise exception 'too many events at once' using errcode = '22023';
  end if;
  -- Reading results again after a review is not a new search.
  if p_by = 'photo' then
    perform public.audit_record(p_tenant, 'biometric.search', 'search', null, 'Search by photo',
      jsonb_build_object('by', 'photo', 'results', cardinality(coalesce(p_events, '{}'))));
  end if;
  return query select * from public.investigation_rows(p_tenant, coalesce(p_events, '{}'));
end $$;

-- ------------------------------------------------------------- alert_act

-- As 20261220100000_alerts.sql, but who may act is the permission matrix's
-- answer, not a list of two roles.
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
  if not public.caller_can(a.tenant_id, 'act_alerts') then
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

revoke all on function public.overview_cameras(text, uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.investigation_rows(text, uuid[]) from public, anon, authenticated;
revoke all on function public.investigation_guard(text) from public, anon, authenticated;
revoke all on function public.security_overview(text, timestamptz, timestamptz, uuid, uuid, uuid, uuid) from public, anon;
revoke all on function public.investigation_person_events(text, uuid, timestamptz, timestamptz, uuid[], uuid, uuid, real, integer) from public, anon;
revoke all on function public.investigation_events(text, uuid[], text) from public, anon;
grant execute on function public.security_overview(text, timestamptz, timestamptz, uuid, uuid, uuid, uuid) to authenticated;
grant execute on function public.investigation_person_events(text, uuid, timestamptz, timestamptz, uuid[], uuid, uuid, real, integer) to authenticated;
grant execute on function public.investigation_events(text, uuid[], text) to authenticated;
