-- How long records are kept, and what must not be deleted.
--
--   * retention_policies: days to keep events, alerts, incidents and
--     messages. No row, or null: kept for ever. NOTHING IS DELETED until an
--     administrator sets a number, and then not before a day has passed;
--   * legal_holds: while one is active, what it covers is deleted by nobody:
--     not by retention, not from the console, not by the API;
--   * what belongs to a case (events, alerts) lives as long as the case;
--   * files are deleted from storage by the notify-dispatch function, from a
--     list (file_deletions): the database cannot delete a file itself;
--   * the audit trail is not deleted: it is one chain, and it is the proof of
--     what was deleted.
--
-- Existing data is not touched by this migration.

create table if not exists public.retention_policies (
  tenant_id        text primary key references public.tenants(id) on delete cascade,
  events_days      integer check (events_days between 1 and 3650),
  alerts_days      integer check (alerts_days between 1 and 3650),
  incidents_days   integer check (incidents_days between 30 and 3650),
  messages_days    integer check (messages_days between 7 and 3650),
  starts_at        timestamptz not null default now() + interval '1 day',
  -- Events older than this are gone (a report says so instead of comparing).
  events_gone_before timestamptz,
  alerts_gone_before timestamptz,
  updated_by       uuid,
  updated_by_name  text,
  updated_at       timestamptz not null default now()
);

create table if not exists public.legal_holds (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        text not null references public.tenants(id) on delete cascade,
  name             text not null check (length(btrim(name)) between 1 and 120),
  reason           text not null check (length(btrim(reason)) between 1 and 1000),
  -- All that are given must fit; none given: everything the company has.
  person_id        uuid,
  camera_ids       uuid[],
  site_id          uuid,
  since            timestamptz,
  until            timestamptz,
  covers           text not null default '',
  created_by       uuid,
  created_by_name  text,
  created_at       timestamptz not null default now(),
  released_at      timestamptz,
  released_by_name text,
  release_reason   text,
  check (since is null or until is null or since < until)
);
create index if not exists legal_holds_active on public.legal_holds (tenant_id) where released_at is null;

create table if not exists public.retention_runs (
  id         bigint generated always as identity primary key,
  tenant_id  text not null references public.tenants(id) on delete cascade,
  at         timestamptz not null default now(),
  deleted    jsonb not null default '{}'::jsonb,
  error      text
);
create index if not exists retention_runs_tenant on public.retention_runs (tenant_id, at desc);

create table if not exists public.file_deletions (
  id          bigint generated always as identity primary key,
  tenant_id   text not null,
  bucket      text not null,
  path        text not null,
  attempts    integer not null default 0,
  claimed_at  timestamptz,
  last_error  text,
  created_at  timestamptz not null default now(),
  unique (bucket, path)
);

alter table public.retention_policies enable row level security;
alter table public.legal_holds enable row level security;
alter table public.retention_runs enable row level security;
alter table public.file_deletions enable row level security;
revoke all on public.retention_policies, public.legal_holds, public.retention_runs, public.file_deletions from anon, authenticated;

-- ───────────────────────── legal holds ─────────────────────────

create or replace function public.hold_covers(h public.legal_holds, p_person uuid, p_camera uuid, p_at timestamptz)
returns boolean
language sql stable as $$
  select h.released_at is null
     and (h.person_id is null or h.person_id = p_person)
     and ((h.site_id is null and h.camera_ids is null)
          or p_camera = any(h.camera_ids)
          or (h.site_id is not null and exists (select 1 from public.cameras c where c.id = p_camera and c.site_id = h.site_id)))
     and (h.since is null or p_at >= h.since)
     and (h.until is null or p_at < h.until);
$$;

create or replace function public.on_hold(p_tenant text, p_person uuid, p_camera uuid, p_at timestamptz)
returns boolean
language sql stable as $$
  select exists (select 1 from public.legal_holds h
                  where h.tenant_id = p_tenant and h.released_at is null and public.hold_covers(h, p_person, p_camera, p_at));
$$;

-- An event is also about the person a later search found in it.
create or replace function public.event_on_hold(e public.verification_logs)
returns boolean
language sql stable as $$
  select exists (select 1 from public.legal_holds h where h.tenant_id = e.tenant_id and h.released_at is null)
     and (public.on_hold(e.tenant_id, e.person_id, e.camera_id, e.created_at)
          or exists (select 1 from public.event_faces f where f.event_id = e.id and f.rematch_person_id is not null
                        and public.on_hold(e.tenant_id, f.rematch_person_id, e.camera_id, e.created_at)));
$$;

-- The same, for all of a company's events at once: asked one by one, a year
-- of them takes longer than the console waits.
create or replace function public.held_events(p_tenant text)
returns setof uuid
language sql stable security definer set search_path = public as $$
  with h as materialized (
    select x.* from public.legal_holds x where x.tenant_id = p_tenant and x.released_at is null
  ), cam as materialized (
    select h.id as hold, u.camera from h cross join lateral unnest(h.camera_ids) as u(camera)
    union
    select h.id, c.id from h join public.cameras c on c.site_id = h.site_id
  )
  select e.id
    from h join public.verification_logs e on e.tenant_id = p_tenant
   where (h.since is null or e.created_at >= h.since) and (h.until is null or e.created_at < h.until)
     and ((h.site_id is null and h.camera_ids is null) or (h.id, e.camera_id) in (select cam.hold, cam.camera from cam))
     and (h.person_id is null or e.person_id = h.person_id
          or exists (select 1 from public.event_faces f where f.event_id = e.id and f.rematch_person_id = h.person_id));
$$;

create or replace function public.incident_on_hold(i public.incidents)
returns boolean
language sql stable as $$
  select exists (select 1 from public.legal_holds h where h.tenant_id = i.tenant_id and h.released_at is null)
     and (public.on_hold(i.tenant_id, null, i.camera_id, i.created_at)
          -- An incident may name its site and no camera.
          or exists (select 1 from public.legal_holds h where h.tenant_id = i.tenant_id and h.released_at is null
                        and h.person_id is null and h.site_id = i.site_id
                        and (h.since is null or i.created_at >= h.since) and (h.until is null or i.created_at < h.until))
          or exists (select 1 from public.incident_links l join public.verification_logs e on e.id = l.event_id
                      where l.incident_id = i.id and public.event_on_hold(e))
          or exists (select 1 from public.incident_links l join public.alerts a on a.id = l.alert_id
                      where l.incident_id = i.id and public.on_hold(a.tenant_id, a.person_id, a.camera_id, a.created_at)));
$$;

-- Nobody deletes what is on hold, whichever way they come. A company that is
-- being removed altogether takes its holds with it.
create or replace function public.hold_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_held boolean := false;
  v_name text;
begin
  if not exists (select 1 from public.legal_holds h where h.tenant_id = old.tenant_id and h.released_at is null)
     or not exists (select 1 from public.tenants t where t.id = old.tenant_id) then
    return old;
  end if;
  case tg_table_name
    when 'verification_logs' then v_held := public.event_on_hold(old);
    when 'event_logs', 'alerts' then v_held := public.on_hold(old.tenant_id, old.person_id, old.camera_id, old.created_at);
    when 'incidents' then v_held := public.incident_on_hold(old);
    when 'incident_evidence' then
      select public.incident_on_hold(i) into v_held from public.incidents i where i.id = old.incident_id;
    when 'persons' then
      v_held := exists (select 1 from public.legal_holds h where h.tenant_id = old.tenant_id and h.released_at is null
                          and (h.person_id = old.id or (h.person_id is null and h.site_id is null and h.camera_ids is null)))
             or exists (select 1 from public.verification_logs e where e.tenant_id = old.tenant_id and e.person_id = old.id
                          and public.on_hold(e.tenant_id, e.person_id, e.camera_id, e.created_at));
    when 'enrollment_images', 'face_embeddings' then
      v_held := exists (select 1 from public.legal_holds h where h.tenant_id = old.tenant_id and h.released_at is null and h.person_id = old.person_id);
    when 'cameras' then
      v_held := exists (select 1 from public.legal_holds h where h.tenant_id = old.tenant_id and h.released_at is null
                          and (old.id = any(h.camera_ids) or h.site_id = old.site_id
                               or (h.person_id is null and h.site_id is null and h.camera_ids is null)));
    when 'sites' then
      v_held := exists (select 1 from public.legal_holds h where h.tenant_id = old.tenant_id and h.released_at is null and h.site_id = old.id);
  end case;
  if coalesce(v_held, false) then
    raise exception 'This is under a legal hold and cannot be deleted until an administrator releases the hold.' using errcode = '55006';
  end if;
  return old;
end $$;

do $guards$
declare t text;
begin
  foreach t in array array['verification_logs', 'event_logs', 'alerts', 'incidents', 'incident_evidence', 'persons',
                           'enrollment_images', 'face_embeddings', 'cameras', 'sites'] loop
    execute format('drop trigger if exists hold_guard on public.%I', t);
    execute format('create trigger hold_guard before delete on public.%I for each row execute function public.hold_guard()', t);
  end loop;
end $guards$;

-- The photographs and files too: the console deletes those first.
create or replace function public.file_on_hold(p_bucket text, p_name text)
returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  v_tenant text := public.get_user_tenant_id(auth.uid());
begin
  if not exists (select 1 from public.legal_holds h where h.tenant_id = v_tenant and h.released_at is null) then
    return false;
  end if;
  if p_bucket = 'incident-evidence' then
    return exists (select 1 from public.incident_evidence f join public.incidents i on i.id = f.incident_id
                    where f.tenant_id = v_tenant and f.storage_path = p_name and public.incident_on_hold(i));
  elsif p_bucket = 'enrollment-images' then
    -- A camera's photograph of an event is not looked up: none goes while a hold is active.
    return p_name like 'match-captures/%'
        or exists (select 1 from public.enrollment_images g join public.legal_holds h
                      on h.tenant_id = g.tenant_id and h.released_at is null and h.person_id = g.person_id
                    where g.tenant_id = v_tenant and strpos(g.image_url, p_name) > 0);
  end if;
  return false;
end $$;
drop policy if exists hold_guard on storage.objects;
create policy hold_guard on storage.objects as restrictive for delete to authenticated
  using (bucket_id not in ('incident-evidence', 'enrollment-images') or not public.file_on_hold(bucket_id, name));

-- ───────────────────────── what is due ─────────────────────────

-- Kept whatever their age: what a case refers to, or an alert someone is
-- working on. An alert nobody has opened does not keep its event: every match
-- raises one, so events would never go. The alert itself stays.
create or replace function public.event_in_use(p_event uuid)
returns boolean
language sql stable as $$
  select exists (select 1 from public.incident_links l where l.event_id = p_event)
      or exists (select 1 from public.incident_evidence f where f.source_event_id = p_event)
      or exists (select 1 from public.alerts a where a.event_id = p_event and a.status = 'under_review');
$$;
create index if not exists incident_links_event on public.incident_links (event_id) where event_id is not null;
create index if not exists incident_links_alert on public.incident_links (alert_id) where alert_id is not null;
create index if not exists incident_evidence_event on public.incident_evidence (source_event_id) where source_event_id is not null;
create index if not exists alerts_event on public.alerts (event_id) where event_id is not null;
create index if not exists face_captures_event on public.face_captures (event_id) where event_id is not null;

-- The stored photograph of an event, when it is one of this company's files.
create or replace function public.event_photo_path(p_tenant text, p_link text, p_metadata jsonb)
returns text
language sql immutable set search_path = public as $$
  select x.path
    from (select coalesce(nullif(p_metadata->>'thumbnail_path', ''),
                          substring(split_part(p_link, '?', 1) from '/enrollment-images/(.+)$')) as path) x
   where starts_with(x.path, 'match-captures/' || p_tenant || '/')
     and x.path ~ '^[A-Za-z0-9._/-]+$' and x.path !~ '\.\.';
$$;

-- Counts for the administrator before anything is decided. Deletes nothing.
create or replace function public.retention_preview(
  p_tenant text, p_events integer, p_alerts integer, p_incidents integer, p_messages integer
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.caller_can(p_tenant, 'manage_security') then
    raise exception 'Your role cannot see retention.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'events', (select jsonb_build_object('due', count(*) filter (where not k), 'kept', count(*) filter (where k), 'total',
                 (select count(*) from public.verification_logs t where t.tenant_id = p_tenant), 'oldest', min(at))
                 from (select e.created_at as at, public.event_in_use(e.id) or e.id in (select public.held_events(p_tenant)) as k
                         from public.verification_logs e
                        where e.tenant_id = p_tenant and e.created_at < now() - make_interval(days => p_events)) x),
    'alerts', (select jsonb_build_object('due', count(*) filter (where not k), 'kept', count(*) filter (where k), 'total',
                 (select count(*) from public.alerts t where t.tenant_id = p_tenant), 'oldest', min(at))
                 from (select a.created_at as at, a.status <> 'resolved' or exists (select 1 from public.incident_links l where l.alert_id = a.id)
                              or public.on_hold(a.tenant_id, a.person_id, a.camera_id, a.created_at) as k
                         from public.alerts a
                        where a.tenant_id = p_tenant
                          and case when a.status = 'resolved' then coalesce(a.resolved_at, a.updated_at) else a.created_at end < now() - make_interval(days => p_alerts)) x),
    'incidents', (select jsonb_build_object('due', count(*) filter (where not k), 'kept', count(*) filter (where k), 'total',
                 (select count(*) from public.incidents t where t.tenant_id = p_tenant), 'oldest', min(at))
                 from (select i.created_at as at, i.status not in ('resolved', 'closed', 'rejected') or public.incident_on_hold(i) as k
                         from public.incidents i
                        where i.tenant_id = p_tenant
                          and case when i.status in ('resolved', 'closed', 'rejected') then coalesce(i.closed_at, i.updated_at) else i.created_at end < now() - make_interval(days => p_incidents)) x),
    'messages', (select jsonb_build_object('due', count(*), 'kept', 0, 'total',
                 (select count(*) from public.user_notifications t where t.tenant_id = p_tenant)
                 + (select count(*) from public.notification_outbox t where t.tenant_id = p_tenant), 'oldest', min(at))
                 from (select n.created_at as at from public.user_notifications n
                        where n.tenant_id = p_tenant and n.created_at < now() - make_interval(days => p_messages)
                       union all
                       select o.created_at from public.notification_outbox o
                        where o.tenant_id = p_tenant and o.status in ('sent', 'dead', 'skipped')
                          and o.created_at < now() - make_interval(days => p_messages)) x));
end $$;

-- ───────────────────────── settings ─────────────────────────

create or replace function public.retention_save(
  p_tenant text, p_events integer, p_alerts integer, p_incidents integer, p_messages integer
) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  o public.retention_policies;
  v_stricter boolean;
  v_start timestamptz;
  v_name text;
begin
  if not public.caller_can(p_tenant, 'manage_security') then
    raise exception 'Your role cannot change retention.' using errcode = '42501';
  end if;
  if (p_events is not null and p_events not between 1 and 3650) or (p_alerts is not null and p_alerts not between 1 and 3650)
     or (p_incidents is not null and p_incidents not between 30 and 3650) or (p_messages is not null and p_messages not between 7 and 3650) then
    raise exception 'Days must be 1 to 3650; for incidents at least 30, for messages at least 7.' using errcode = '22023';
  end if;
  select * into o from public.retention_policies r where r.tenant_id = p_tenant for update;
  v_stricter := coalesce(p_events, 100000) < coalesce(o.events_days, 100000) or coalesce(p_alerts, 100000) < coalesce(o.alerts_days, 100000)
             or coalesce(p_incidents, 100000) < coalesce(o.incidents_days, 100000) or coalesce(p_messages, 100000) < coalesce(o.messages_days, 100000);
  -- A day to think again whenever more would be deleted than before.
  v_start := case when v_stricter then now() + interval '1 day' else coalesce(o.starts_at, now() + interval '1 day') end;
  select coalesce(nullif(p.full_name, ''), p.email) into v_name from public.profiles p where p.id = auth.uid();
  insert into public.retention_policies (tenant_id, events_days, alerts_days, incidents_days, messages_days, starts_at, updated_by, updated_by_name)
  values (p_tenant, p_events, p_alerts, p_incidents, p_messages, v_start, auth.uid(), v_name)
  on conflict (tenant_id) do update
     set events_days = excluded.events_days, alerts_days = excluded.alerts_days, incidents_days = excluded.incidents_days,
         messages_days = excluded.messages_days, starts_at = excluded.starts_at, updated_by = excluded.updated_by,
         updated_by_name = excluded.updated_by_name, updated_at = now();
  perform public.audit_record(p_tenant, 'retention.changed', 'retention', null, '', jsonb_build_object(
    'from', jsonb_build_object('events', o.events_days, 'alerts', o.alerts_days, 'incidents', o.incidents_days, 'messages', o.messages_days),
    'to', jsonb_build_object('events', p_events, 'alerts', p_alerts, 'incidents', p_incidents, 'messages', p_messages),
    'starts_at', v_start));
  return v_start;
end $$;

create or replace function public.legal_hold_create(
  p_tenant text, p_name text, p_reason text, p_person uuid default null, p_site uuid default null,
  p_cameras uuid[] default null, p_since timestamptz default null, p_until timestamptz default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_covers text[] := '{}';
  v_cameras uuid[] := nullif(p_cameras, '{}');
  v_label text;
begin
  if not public.caller_can(p_tenant, 'manage_security') then
    raise exception 'Your role cannot place a legal hold.' using errcode = '42501';
  end if;
  if p_name is null or btrim(p_name) = '' or length(btrim(p_name)) > 120 or p_reason is null or btrim(p_reason) = '' or length(p_reason) > 1000 then
    raise exception 'Give the hold a name and a reason.' using errcode = '22023';
  end if;
  if p_since is not null and p_until is not null and p_since >= p_until then
    raise exception 'The period ends before it starts.' using errcode = '22023';
  end if;
  if p_person is not null then
    select btrim(concat_ws(' ', x.display_name, x.surname)) into v_label from public.persons x where x.id = p_person and x.tenant_id = p_tenant;
    if not found then raise exception 'No such person.' using errcode = 'P0002'; end if;
    v_covers := v_covers || v_label;
  end if;
  if p_site is not null then
    select x.name into v_label from public.sites x where x.id = p_site and x.tenant_id = p_tenant;
    if not found then raise exception 'No such site.' using errcode = 'P0002'; end if;
    v_covers := v_covers || v_label;
    -- Those there now stay covered if they are moved.
    select array_agg(distinct i) into v_cameras
      from (select c.id as i from public.cameras c where c.site_id = p_site and c.tenant_id = p_tenant union select unnest(v_cameras)) x;
  end if;
  if exists (select 1 from unnest(p_cameras) i where not exists (select 1 from public.cameras c where c.id = i and c.tenant_id = p_tenant)) then
    raise exception 'No such camera.' using errcode = 'P0002';
  end if;
  if nullif(p_cameras, '{}') is not null then
    select v_covers || array_agg(c.name order by c.name) into v_covers from public.cameras c where c.id = any(p_cameras);
  end if;
  insert into public.legal_holds (tenant_id, name, reason, person_id, site_id, camera_ids, since, until, covers, created_by, created_by_name)
  values (p_tenant, btrim(p_name), btrim(p_reason), p_person, p_site, v_cameras, p_since, p_until, array_to_string(v_covers, ', '), auth.uid(),
          (select coalesce(nullif(p.full_name, ''), p.email) from public.profiles p where p.id = auth.uid()))
  returning id into v_id;
  perform public.audit_record(p_tenant, 'legal_hold.placed', 'legal_hold', v_id::text, btrim(p_name),
    jsonb_build_object('reason', btrim(p_reason), 'person_id', p_person, 'site_id', p_site, 'cameras', p_cameras, 'since', p_since, 'until', p_until));
  return v_id;
end $$;

create or replace function public.legal_hold_release(p_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  h public.legal_holds;
begin
  select * into h from public.legal_holds x where x.id = p_id for update;
  if not found or not public.caller_can_access_tenant(h.tenant_id) then
    raise exception 'No such hold.' using errcode = 'P0002';
  end if;
  if not public.caller_can(h.tenant_id, 'manage_security') then
    raise exception 'Your role cannot release a legal hold.' using errcode = '42501';
  end if;
  if h.released_at is not null then
    raise exception 'This hold is already released.' using errcode = '22023';
  end if;
  if p_reason is null or btrim(p_reason) = '' or length(p_reason) > 1000 then
    raise exception 'Say why the hold is released.' using errcode = '22023';
  end if;
  update public.legal_holds
     set released_at = now(), release_reason = btrim(p_reason),
         released_by_name = (select coalesce(nullif(p.full_name, ''), p.email) from public.profiles p where p.id = auth.uid())
   where id = p_id;
  -- And a day before what it covered can go.
  update public.retention_policies set starts_at = greatest(starts_at, now() + interval '1 day') where tenant_id = h.tenant_id;
  perform public.audit_record(h.tenant_id, 'legal_hold.released', 'legal_hold', h.id::text, h.name, jsonb_build_object('reason', btrim(p_reason)));
end $$;

create or replace function public.retention_status(p_tenant text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_job boolean := false;
begin
  if not public.caller_can(p_tenant, 'manage_security') then
    raise exception 'Your role cannot see retention.' using errcode = '42501';
  end if;
  begin
    execute 'select exists (select 1 from cron.job where jobname = ''ayonix-retention'' and active)' into v_job;
  exception when others then v_job := false;
  end;
  return jsonb_build_object(
    'policy', (select to_jsonb(r) - 'tenant_id' - 'updated_by' from public.retention_policies r where r.tenant_id = p_tenant),
    'holds', (select coalesce(jsonb_agg(to_jsonb(h) - 'tenant_id' - 'created_by' order by h.released_at nulls first, h.created_at desc), '[]')
                from public.legal_holds h where h.tenant_id = p_tenant),
    'runs', (select coalesce(jsonb_agg(jsonb_build_object('at', r.at, 'deleted', r.deleted, 'error', r.error) order by r.at desc), '[]')
               from (select * from public.retention_runs x where x.tenant_id = p_tenant order by x.at desc limit 20) r),
    'files_waiting', (select count(*) from public.file_deletions f where f.tenant_id = p_tenant and f.attempts < 10),
    'files_failed', (select count(*) from public.file_deletions f where f.tenant_id = p_tenant and f.attempts >= 10),
    'scheduler', v_job,
    'file_worker', exists (select 1 from private.notify_config c where c.url is not null)
                   and exists (select 1 from pg_extension where extname = 'pg_net'));
end $$;

-- ───────────────────────── deleting ─────────────────────────

create or replace function public.queue_file(p_tenant text, p_bucket text, p_path text)
returns void
language sql security definer set search_path = public as $$
  insert into public.file_deletions (tenant_id, bucket, path) select p_tenant, p_bucket, p_path where p_path is not null
  on conflict (bucket, path) do nothing;
$$;

-- One company's due records, at most p_max of each kind; the next run goes on.
create or replace function public.retention_apply(p_tenant text, p_max integer default 10000)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.retention_policies;
  v_ids uuid[];
  v_cut timestamptz;
  v_n integer;
  v_files integer := 0;
  v_done jsonb := '{}'::jsonb;
begin
  select * into r from public.retention_policies x where x.tenant_id = p_tenant for update;
  if not found or r.starts_at > now() then return v_done; end if;

  -- Incidents first: what they held on to is due once they are gone.
  if r.incidents_days is not null then
    select array_agg(id) into v_ids from (
      select i.id from public.incidents i
       where i.tenant_id = p_tenant and i.status in ('resolved', 'closed', 'rejected')
         and coalesce(i.closed_at, i.updated_at) < now() - make_interval(days => r.incidents_days)
         and not public.incident_on_hold(i)
       order by i.created_at limit least(p_max, 500)) x;
    if v_ids is not null then
      perform public.queue_file(p_tenant, 'incident-evidence', f.storage_path) from public.incident_evidence f where f.incident_id = any(v_ids);
      get diagnostics v_n = row_count; v_files := v_files + v_n;
      delete from public.incidents i where i.id = any(v_ids);
      get diagnostics v_n = row_count; v_done := v_done || jsonb_build_object('incidents', v_n);
    end if;
  end if;

  if r.alerts_days is not null then
    delete from public.alerts a where a.id in (
      select x.id from public.alerts x
       where x.tenant_id = p_tenant and x.status = 'resolved'
         and coalesce(x.resolved_at, x.updated_at) < now() - make_interval(days => r.alerts_days)
         and not exists (select 1 from public.incident_links l where l.alert_id = x.id)
         and not public.on_hold(x.tenant_id, x.person_id, x.camera_id, x.created_at)
       order by x.created_at limit p_max);
    get diagnostics v_n = row_count;
    if v_n > 0 then
      v_done := v_done || jsonb_build_object('alerts', v_n);
      update public.retention_policies set alerts_gone_before = greatest(alerts_gone_before, now() - make_interval(days => r.alerts_days)) where tenant_id = p_tenant;
    end if;
  end if;

  if r.events_days is not null then
    v_cut := now() - make_interval(days => r.events_days);
    select array_agg(id) into v_ids from (
      select e.id from public.verification_logs e
       where e.tenant_id = p_tenant and e.created_at < v_cut
         and not public.event_in_use(e.id) and e.id not in (select public.held_events(p_tenant))
       order by e.created_at limit p_max) x;
    -- Camera faces nobody approved go with their event; an approved one is part of the enrolment.
    delete from public.face_captures c
     where c.tenant_id = p_tenant and c.status = 'pending'
       and (c.event_id = any(v_ids) or (c.event_id is null and c.created_at < v_cut))
       and not public.on_hold(c.tenant_id, c.person_id, c.camera_id, c.created_at);
    get diagnostics v_n = row_count;
    if v_n > 0 then v_done := v_done || jsonb_build_object('camera_faces', v_n); end if;
    if v_ids is not null then
      with photo as (
        select distinct public.event_photo_path(e.tenant_id, e.thumbnail_url, e.metadata) as path
          from public.verification_logs e where e.id = any(v_ids)
      ), enrolled as materialized (
        select g.image_url from public.enrollment_images g where g.tenant_id = p_tenant and strpos(g.image_url, 'match-captures/') > 0
      ), learned as materialized (
        select c.photo_path from public.face_captures c where c.tenant_id = p_tenant and c.photo_path is not null
      )
      insert into public.file_deletions (tenant_id, bucket, path)
      select p_tenant, 'enrollment-images', p.path from photo p
       where p.path is not null
         and not exists (select 1 from learned l where l.photo_path = p.path)
         and not exists (select 1 from enrolled g where strpos(g.image_url, p.path) > 0)
      on conflict (bucket, path) do nothing;
      get diagnostics v_n = row_count; v_files := v_files + v_n;
      delete from public.verification_logs e where e.id = any(v_ids);
      get diagnostics v_n = row_count; v_done := v_done || jsonb_build_object('events', v_n);
      update public.retention_policies set events_gone_before = greatest(events_gone_before, v_cut) where tenant_id = p_tenant;
    end if;
    delete from public.event_logs e where e.id in (
      select x.id from public.event_logs x where x.tenant_id = p_tenant and x.created_at < v_cut
         and not public.on_hold(x.tenant_id, x.person_id, x.camera_id, x.created_at) limit p_max);
    get diagnostics v_n = row_count;
    if v_n > 0 then v_done := v_done || jsonb_build_object('event_log', v_n); end if;
  end if;

  if r.messages_days is not null then
    v_cut := now() - make_interval(days => r.messages_days);
    delete from public.user_notifications n where n.id in (
      select x.id from public.user_notifications x where x.tenant_id = p_tenant and x.created_at < v_cut limit p_max);
    get diagnostics v_n = row_count;
    delete from public.notification_outbox o where o.id in (
      select x.id from public.notification_outbox x where x.tenant_id = p_tenant and x.created_at < v_cut
         and x.status in ('sent', 'dead', 'skipped') limit p_max);
    declare m integer; begin
      get diagnostics m = row_count; v_n := v_n + m;
    end;
    -- What a rule did, unless a message of it still waits for a person or a retry.
    delete from public.rule_firings f where f.id in (
      select x.id from public.rule_firings x where x.tenant_id = p_tenant and x.created_at < v_cut
         and not exists (select 1 from public.notification_outbox o where o.firing_id = x.id)
         and not exists (select 1 from public.user_notifications n where n.firing_id = x.id) limit p_max);
    if v_n > 0 then v_done := v_done || jsonb_build_object('messages', v_n); end if;
  end if;

  if v_done <> '{}'::jsonb then
    if v_files > 0 then v_done := v_done || jsonb_build_object('files', v_files); end if;
    insert into public.retention_runs (tenant_id, deleted) values (p_tenant, v_done);
    perform public.audit_record(p_tenant, 'retention.deleted', 'retention', null, '', v_done);
  end if;
  return v_done;
end $$;

create or replace function public.retention_run()
returns integer
language plpgsql security definer set search_path = public as $$
declare
  t text;
  n integer := 0;
begin
  -- One at a time: a long run is not joined by the next.
  if not pg_try_advisory_xact_lock(hashtext('ayonix:retention')) then return 0; end if;
  for t in select r.tenant_id from public.retention_policies r
            where r.starts_at <= now() and coalesce(r.events_days, r.alerts_days, r.incidents_days, r.messages_days) is not null loop
    begin
      if public.retention_apply(t) <> '{}'::jsonb then n := n + 1; end if;
    exception when others then
      insert into public.retention_runs (tenant_id, error) values (t, left(sqlerrm, 300));
    end;
  end loop;
  delete from public.retention_runs r where r.at < now() - interval '400 days';
  return n;
end $$;

-- ───────────────────────── files ─────────────────────────

create or replace function public.file_deletions_claim(p_limit integer default 100)
returns table (id bigint, bucket text, path text)
language sql security definer set search_path = public as $$
  update public.file_deletions f set claimed_at = now(), attempts = f.attempts + 1
   where f.id in (select x.id from public.file_deletions x
                   where x.attempts < 10 and (x.claimed_at is null or x.claimed_at < now() - interval '10 minutes')
                   order by x.id limit greatest(1, least(p_limit, 500)) for update skip locked)
  returning f.id, f.bucket, f.path;
$$;

-- p_error null: they are gone. Otherwise they are tried again in ten minutes.
create or replace function public.file_deletions_done(p_ids bigint[], p_error text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_error is null then
    delete from public.file_deletions f where f.id = any(p_ids);
  else
    update public.file_deletions f set last_error = left(p_error, 300) where f.id = any(p_ids);
  end if;
end $$;

-- The sender is also woken when files wait.
do $kick$
declare
  src text := pg_get_functiondef('public.outbox_kick()'::regprocedure);
  new text;
begin
  if src like '%file_deletions%' then return; end if;
  new := replace(src, $q$or (o.status = 'sending' and o.claimed_at < now() - interval '5 minutes')
  ) then$q$, $q$or (o.status = 'sending' and o.claimed_at < now() - interval '5 minutes')
  ) and not exists (
    select 1 from public.file_deletions f
     where f.attempts < 10 and (f.claimed_at is null or f.claimed_at < now() - interval '10 minutes')
  ) then$q$);
  if new = src then raise exception 'outbox_kick() is not as expected'; end if;
  execute new;
end $kick$;

-- A report says when part of what it would compare with was deleted.
do $report$
declare
  src text := pg_get_functiondef('public.report_build(text,timestamptz,timestamptz,text,uuid[],boolean)'::regprocedure);
  new text;
begin
  if src like '%events_gone_before%' then return; end if;
  new := replace(src, $q$'generated_at', now(),$q$, $q$'generated_at', now(),
    'events_gone_before', (select r.events_gone_before from public.retention_policies r where r.tenant_id = p_tenant),
    'alerts_gone_before', (select r.alerts_gone_before from public.retention_policies r where r.tenant_id = p_tenant),$q$);
  if new = src then raise exception 'report_build() is not as expected'; end if;
  execute new;
end $report$;

do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'ayonix-retention';
    perform cron.schedule('ayonix-retention', '7,22,37,52 * * * *', 'select public.retention_run()');
  end if;
exception when others then
  raise notice 'retention: no scheduler here (%); nothing is deleted by itself', sqlerrm;
end $cron$;

do $grants$
declare f text;
begin
  foreach f in array array['hold_covers(public.legal_holds,uuid,uuid,timestamptz)', 'on_hold(text,uuid,uuid,timestamptz)',
    'event_on_hold(public.verification_logs)', 'held_events(text)', 'incident_on_hold(public.incidents)', 'hold_guard()', 'event_in_use(uuid)',
    'event_photo_path(text,text,jsonb)', 'queue_file(text,text,text)', 'retention_apply(text,integer)', 'retention_run()',
    'file_deletions_claim(integer)', 'file_deletions_done(bigint[],text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop;
  foreach f in array array['file_on_hold(text,text)', 'retention_preview(text,integer,integer,integer,integer)',
    'retention_save(text,integer,integer,integer,integer)', 'retention_status(text)',
    'legal_hold_create(text,text,text,uuid,uuid,uuid[],timestamptz,timestamptz)', 'legal_hold_release(uuid,text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $grants$;
grant execute on function public.retention_run() to service_role;
grant execute on function public.file_deletions_claim(integer) to service_role;
grant execute on function public.file_deletions_done(bigint[], text) to service_role;
