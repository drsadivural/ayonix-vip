-- Incidents (cases), and a person's verdict on a match.
--
-- A recognition is a camera's opinion. event_reviews holds what a person
-- decided after looking: confirmed, rejected or unsure, by whom and when.
-- Nothing in the product treats a match as an identity until someone has
-- said so here.
--
-- An incident gathers what belongs together: recognition events, alerts,
-- evidence files with their SHA-256, notes, who it was given to, and every
-- step it went through. Its history is only ever added to.
--
-- Module: incidents (Professional and Enterprise; require_module).

-- ── A person's verdict on a match ────────────────────────────────────────────
create table if not exists public.event_reviews (
  event_id uuid primary key references public.verification_logs(id) on delete cascade,
  tenant_id text not null,
  status text not null check (status in ('confirmed', 'rejected', 'unsure')),
  note text,
  reviewed_by uuid,
  reviewer_name text,
  reviewed_at timestamptz not null default now()
);
create index if not exists event_reviews_tenant_idx on public.event_reviews (tenant_id, reviewed_at desc);

alter table public.event_reviews enable row level security;
drop policy if exists event_reviews_read on public.event_reviews;
create policy event_reviews_read on public.event_reviews for select to authenticated
  using (public.caller_can_access_tenant(tenant_id));
revoke all on public.event_reviews from anon, authenticated;
grant select on public.event_reviews to authenticated;
grant all on public.event_reviews to service_role;

-- Confirm or reject a match, or take the verdict back (p_status null).
create or replace function public.event_review_set(p_event uuid, p_status text, p_note text default null)
returns public.event_reviews
language plpgsql security definer
set search_path = public
as $$
declare
  e record;
  r public.event_reviews;
  v_uid uuid := auth.uid();
  v_name text;
begin
  select v.id, v.tenant_id, v.person_id, v.confidence into e from public.verification_logs v where v.id = p_event;
  if not found or not public.caller_can_access_tenant(e.tenant_id) then
    raise exception 'no such event' using errcode = 'P0002';
  end if;
  if v_uid is null or not public.caller_can(e.tenant_id, 'review_matches') then
    raise exception 'your role cannot verify matches' using errcode = '42501';
  end if;
  if p_status is null then
    delete from public.event_reviews where event_id = p_event returning * into r;
    perform public.audit_record(e.tenant_id, 'match.review_withdrawn', 'event', p_event::text, '', '{}'::jsonb);
    return r;
  end if;
  if p_status not in ('confirmed', 'rejected', 'unsure') then
    raise exception 'unknown verdict %', p_status using errcode = '22023';
  end if;
  select coalesce(nullif(full_name, ''), email) into v_name from public.profiles where id = v_uid;
  insert into public.event_reviews (event_id, tenant_id, status, note, reviewed_by, reviewer_name, reviewed_at)
  values (p_event, e.tenant_id, p_status, nullif(btrim(coalesce(p_note, '')), ''), v_uid, v_name, now())
  on conflict (event_id) do update
    set status = excluded.status, note = excluded.note, reviewed_by = excluded.reviewed_by,
        reviewer_name = excluded.reviewer_name, reviewed_at = excluded.reviewed_at
  returning * into r;
  perform public.audit_record(e.tenant_id, 'match.' || p_status, 'event', p_event::text, coalesce(v_name, ''),
                              jsonb_strip_nulls(jsonb_build_object('person_id', e.person_id, 'similarity', e.confidence, 'note', r.note)));
  return r;
end $$;
revoke all on function public.event_review_set(uuid, text, text) from public, anon;
grant execute on function public.event_review_set(uuid, text, text) to authenticated, service_role;

-- ── Incidents ────────────────────────────────────────────────────────────────
create table if not exists public.incidents (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants(id) on delete cascade,
  -- INC-2026-000042: counted per company and year.
  number text not null,
  title text not null check (btrim(title) <> ''),
  description text not null default '',
  priority text not null default 'medium' check (priority in ('critical', 'high', 'medium', 'low')),
  status text not null default 'new' check (status in (
    'new', 'pending_review', 'under_investigation', 'confirmed', 'rejected', 'escalated', 'resolved', 'closed')),
  site_id uuid references public.sites(id) on delete set null,
  camera_id uuid references public.cameras(id) on delete set null,
  assigned_to uuid,
  assigned_name text,
  created_by uuid,
  created_by_name text,
  -- Who or what opened it: a person, or an alert rule.
  source text not null default 'manual' check (source in ('manual', 'rule', 'alert')),
  search_text text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (tenant_id, number)
);
create index if not exists incidents_tenant_created_idx on public.incidents (tenant_id, created_at desc);
create index if not exists incidents_tenant_status_idx on public.incidents (tenant_id, status);
create index if not exists incidents_assigned_idx on public.incidents (assigned_to) where assigned_to is not null;
create index if not exists incidents_site_idx on public.incidents (site_id) where site_id is not null;

create table if not exists public.incident_counters (
  tenant_id text not null,
  year integer not null,
  last integer not null default 0,
  primary key (tenant_id, year)
);

-- The events and alerts of an incident, with how they read when added: a
-- person renamed or an event deleted later does not rewrite the case.
create table if not exists public.incident_links (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  tenant_id text not null,
  kind text not null check (kind in ('event', 'alert')),
  event_id uuid references public.verification_logs(id) on delete set null,
  alert_id uuid references public.alerts(id) on delete set null,
  snapshot jsonb not null default '{}'::jsonb,
  added_by uuid,
  created_at timestamptz not null default now()
);
create unique index if not exists incident_links_event on public.incident_links (incident_id, event_id) where event_id is not null;
create unique index if not exists incident_links_alert on public.incident_links (incident_id, alert_id) where alert_id is not null;
create index if not exists incident_links_event_idx on public.incident_links (event_id) where event_id is not null;
create index if not exists incident_links_alert_idx on public.incident_links (alert_id) where alert_id is not null;

-- Files of the case, in the incident-evidence bucket (<tenant>/<incident>/<file>).
-- sha256 is taken in the browser from the bytes that were uploaded, and is
-- what an export states, so a copy can be checked against it later.
create table if not exists public.incident_evidence (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  tenant_id text not null,
  kind text not null check (kind in ('image', 'video', 'document')),
  storage_path text not null,
  file_name text not null,
  mime_type text,
  size_bytes bigint not null check (size_bytes >= 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  description text,
  source_event_id uuid references public.verification_logs(id) on delete set null,
  added_by uuid,
  added_by_name text,
  created_at timestamptz not null default now()
);
create index if not exists incident_evidence_incident_idx on public.incident_evidence (incident_id, created_at);

-- created, status, assigned, unassigned, priority, edited, comment, linked,
-- unlinked, evidence_added, evidence_removed, exported
create table if not exists public.incident_activity (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  tenant_id text not null,
  action text not null,
  actor_id uuid,
  actor_name text,
  note text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists incident_activity_incident_idx on public.incident_activity (incident_id, created_at);

-- A case's history is not edited. (Deleting the incident removes it whole,
-- which only the retention sweep and a company's removal do.)
drop trigger if exists incident_activity_no_update on public.incident_activity;
create trigger incident_activity_no_update before update on public.incident_activity
  for each row execute function public.audit_refuse_change();

alter table public.incidents enable row level security;
alter table public.incident_links enable row level security;
alter table public.incident_evidence enable row level security;
alter table public.incident_activity enable row level security;
alter table public.incident_counters enable row level security;

-- Read by who may see incidents, within their sites; written only through
-- the functions below.
drop policy if exists incidents_read on public.incidents;
create policy incidents_read on public.incidents for select to authenticated
  using (public.caller_can(tenant_id, 'view_incidents')
         and ((select public.caller_site_scope()) is null or site_id = any((select public.caller_site_scope())::uuid[])));
drop policy if exists incident_links_read on public.incident_links;
create policy incident_links_read on public.incident_links for select to authenticated
  using (exists (select 1 from public.incidents i where i.id = incident_id));
drop policy if exists incident_evidence_read on public.incident_evidence;
create policy incident_evidence_read on public.incident_evidence for select to authenticated
  using (exists (select 1 from public.incidents i where i.id = incident_id));
drop policy if exists incident_activity_read on public.incident_activity;
create policy incident_activity_read on public.incident_activity for select to authenticated
  using (exists (select 1 from public.incidents i where i.id = incident_id));

revoke all on public.incidents, public.incident_links, public.incident_evidence, public.incident_activity,
              public.incident_counters from anon, authenticated;
grant select on public.incidents, public.incident_links, public.incident_evidence, public.incident_activity to authenticated;
grant all on public.incidents, public.incident_links, public.incident_evidence, public.incident_activity,
             public.incident_counters to service_role;

insert into storage.buckets (id, name, public, file_size_limit)
values ('incident-evidence', 'incident-evidence', false, 524288000)
on conflict (id) do nothing;

drop policy if exists incident_evidence_storage_select on storage.objects;
create policy incident_evidence_storage_select on storage.objects for select to authenticated
  using (bucket_id = 'incident-evidence' and public.can_access_tenant_object(name, 'view_incidents'));
drop policy if exists incident_evidence_storage_insert on storage.objects;
create policy incident_evidence_storage_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'incident-evidence' and public.can_access_tenant_object(name, 'manage_incidents'));
drop policy if exists incident_evidence_storage_delete on storage.objects;
create policy incident_evidence_storage_delete on storage.objects for delete to authenticated
  using (bucket_id = 'incident-evidence' and public.can_access_tenant_object(name, 'manage_incidents'));

-- ── Inside ───────────────────────────────────────────────────────────────────
create or replace function public.incident_note(
  p_incident uuid, p_tenant text, p_action text, p_note text default null, p_details jsonb default '{}'::jsonb
) returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
begin
  if v_uid is not null then
    select coalesce(nullif(full_name, ''), email) into v_name from public.profiles where id = v_uid;
  end if;
  insert into public.incident_activity (incident_id, tenant_id, action, actor_id, actor_name, note, details)
  values (p_incident, p_tenant, p_action, v_uid, coalesce(v_name, 'system'),
          nullif(btrim(coalesce(p_note, '')), ''), coalesce(p_details, '{}'::jsonb));
  update public.incidents set updated_at = now() where id = p_incident;
end $$;

-- How an event or alert reads now, to keep with the link.
create or replace function public.incident_snapshot(p_event uuid, p_alert uuid)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  select case
    when p_event is not null then (
      select jsonb_strip_nulls(jsonb_build_object(
        'at', v.created_at, 'matched', v.matched, 'similarity', v.confidence, 'mode', v.mode,
        'person_id', v.person_id, 'person_name', nullif(btrim(concat_ws(' ', p.display_name, p.surname)), ''),
        'camera_id', v.camera_id, 'camera_name', coalesce(c.name, v.metadata->>'camera_name'),
        'thumbnail_url', v.thumbnail_url, 'thumbnail_path', v.metadata->>'thumbnail_path',
        'review', (select r.status from public.event_reviews r where r.event_id = v.id)))
        from public.verification_logs v
        left join public.persons p on p.id = v.person_id
        left join public.cameras c on c.id = v.camera_id
       where v.id = p_event)
    else (
      select jsonb_strip_nulls(jsonb_build_object(
        'at', a.created_at, 'kind', a.kind, 'severity', a.severity, 'similarity', a.similarity,
        'person_id', a.person_id, 'person_name', a.details->>'person_name',
        'camera_id', a.camera_id, 'camera_name', a.details->>'camera_name',
        'gateway_name', a.details->>'gateway_name',
        'thumbnail_url', a.details->>'thumbnail_url', 'thumbnail_path', a.details->>'thumbnail_path'))
        from public.alerts a where a.id = p_alert)
  end;
$$;

-- The incident, locked, if the caller may change incidents of its company.
create or replace function public.incident_for_change(p_incident uuid)
returns public.incidents
language plpgsql security definer
set search_path = public
as $$
declare
  i public.incidents;
begin
  select * into i from public.incidents where id = p_incident for update;
  if not found or not public.caller_can(i.tenant_id, 'view_incidents')
     or not (public.caller_site_scope() is null or i.site_id = any(public.caller_site_scope())) then
    raise exception 'no such incident' using errcode = 'P0002';
  end if;
  if not public.caller_can(i.tenant_id, 'manage_incidents') then
    raise exception 'your role can look at incidents but not change them' using errcode = '42501';
  end if;
  perform public.require_module(i.tenant_id, 'incidents');
  return i;
end $$;

revoke all on function public.incident_note(uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.incident_snapshot(uuid, uuid) from public, anon, authenticated;
revoke all on function public.incident_for_change(uuid) from public, anon, authenticated;

-- ── What people do ───────────────────────────────────────────────────────────
-- Opens an incident, with the events and alerts it starts from. Its site and
-- camera default to the first event's or alert's.
-- The opening itself, without asking who is asking: for incident_create
-- below, and for the alert rules, which open incidents on nobody's behalf.
-- Not callable through the API.
create or replace function public.incident_open(
  p_tenant text,
  p_title text,
  p_description text,
  p_priority text,
  p_site uuid,
  p_camera uuid,
  p_event_ids uuid[],
  p_alert_ids uuid[],
  p_source text,
  p_enforce_scope boolean
) returns public.incidents
language plpgsql security definer
set search_path = public
as $$
declare
  i public.incidents;
  v_uid uuid := auth.uid();
  v_name text;
  v_year integer := extract(year from now())::integer;
  v_n integer;
  v_camera uuid := p_camera;
  v_site uuid := p_site;
  v_id uuid;
begin
  if coalesce(btrim(p_title), '') = '' then
    raise exception 'give the incident a title' using errcode = '22023';
  end if;

  if v_camera is null and p_event_ids is not null then
    select v.camera_id into v_camera from public.verification_logs v
     where v.id = any(p_event_ids) and v.tenant_id = p_tenant and v.camera_id is not null
     order by v.created_at limit 1;
  end if;
  if v_camera is null and p_alert_ids is not null then
    select a.camera_id into v_camera from public.alerts a
     where a.id = any(p_alert_ids) and a.tenant_id = p_tenant and a.camera_id is not null
     order by a.created_at limit 1;
  end if;
  if v_camera is not null then
    select c.id, coalesce(v_site, c.site_id) into v_camera, v_site
      from public.cameras c where c.id = v_camera and c.tenant_id = p_tenant;
  end if;
  if v_site is not null and not exists (select 1 from public.sites s where s.id = v_site and s.tenant_id = p_tenant) then
    raise exception 'that site belongs to another company' using errcode = '22023';
  end if;
  if p_enforce_scope and not public.caller_can_see_site(v_site) then
    raise exception 'you can only open incidents at your own sites' using errcode = '42501';
  end if;

  -- An incident a rule opens is nobody's, whoever's action set the rule off.
  if p_source = 'rule' then
    v_uid := null;
  end if;
  if v_uid is not null then
    select coalesce(nullif(full_name, ''), email) into v_name from public.profiles where id = v_uid;
  end if;
  insert into public.incident_counters (tenant_id, year, last) values (p_tenant, v_year, 1)
  on conflict (tenant_id, year) do update set last = public.incident_counters.last + 1
  returning last into v_n;

  insert into public.incidents (tenant_id, number, title, description, priority, site_id, camera_id,
                                created_by, created_by_name, source, search_text)
  values (p_tenant, format('INC-%s-%s', v_year, lpad(v_n::text, 6, '0')), btrim(p_title), coalesce(p_description, ''),
          coalesce(p_priority, 'medium'), v_site, v_camera, v_uid, coalesce(v_name, 'system'),
          coalesce(p_source, 'manual'), '')
  returning * into i;
  update public.incidents
     set search_text = lower(concat_ws(' ', i.number, i.title, i.description))
   where id = i.id returning * into i;
  perform public.incident_note(i.id, p_tenant, 'created', null, jsonb_build_object('source', i.source));

  if p_event_ids is not null then
    foreach v_id in array p_event_ids loop
      if exists (select 1 from public.verification_logs v where v.id = v_id and v.tenant_id = p_tenant) then
        insert into public.incident_links (incident_id, tenant_id, kind, event_id, snapshot, added_by)
        values (i.id, p_tenant, 'event', v_id, coalesce(public.incident_snapshot(v_id, null), '{}'::jsonb), v_uid)
        on conflict do nothing;
      end if;
    end loop;
  end if;
  if p_alert_ids is not null then
    foreach v_id in array p_alert_ids loop
      if exists (select 1 from public.alerts a where a.id = v_id and a.tenant_id = p_tenant) then
        insert into public.incident_links (incident_id, tenant_id, kind, alert_id, snapshot, added_by)
        values (i.id, p_tenant, 'alert', v_id, coalesce(public.incident_snapshot(null, v_id), '{}'::jsonb), v_uid)
        on conflict do nothing;
      end if;
    end loop;
  end if;

  perform public.audit_record(p_tenant, 'incident.created', 'incident', i.id::text, i.number || ' ' || i.title,
                              jsonb_build_object('priority', i.priority, 'source', i.source));
  return i;
end $$;

create or replace function public.incident_create(
  p_tenant text,
  p_title text,
  p_description text default '',
  p_priority text default 'medium',
  p_site uuid default null,
  p_camera uuid default null,
  p_event_ids uuid[] default null,
  p_alert_ids uuid[] default null,
  p_source text default 'manual'
) returns public.incidents
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.caller_can(p_tenant, 'manage_incidents') then
    raise exception 'your role cannot open incidents' using errcode = '42501';
  end if;
  perform public.require_module(p_tenant, 'incidents');
  return public.incident_open(p_tenant, p_title, p_description, p_priority, p_site, p_camera, p_event_ids, p_alert_ids,
                              case when p_source = 'alert' then 'alert' else 'manual' end, true);
end $$;
revoke all on function public.incident_open(text, text, text, text, uuid, uuid, uuid[], uuid[], text, boolean) from public, anon, authenticated;

-- From one status, where an incident may go next.
create or replace function public.incident_next_statuses(p_status text)
returns text[]
language sql immutable
set search_path = public
as $$
  select case p_status
    when 'new' then array['pending_review', 'under_investigation', 'rejected', 'escalated']
    when 'pending_review' then array['under_investigation', 'confirmed', 'rejected', 'escalated']
    when 'under_investigation' then array['confirmed', 'rejected', 'escalated', 'resolved']
    when 'confirmed' then array['escalated', 'resolved']
    when 'rejected' then array['under_investigation', 'closed']
    when 'escalated' then array['under_investigation', 'confirmed', 'rejected', 'resolved']
    when 'resolved' then array['under_investigation', 'closed']
    when 'closed' then array['under_investigation']
    else array[]::text[]
  end;
$$;

-- status (p_status), assign (p_assignee, or null for nobody), priority
-- (p_priority), edit (p_title, p_description), comment (p_note).
-- Confirming or rejecting is a person's decision and needs review_matches.
create or replace function public.incident_act(
  p_incident uuid,
  p_action text,
  p_note text default null,
  p_status text default null,
  p_assignee uuid default null,
  p_priority text default null,
  p_title text default null,
  p_description text default null
) returns public.incidents
language plpgsql security definer
set search_path = public
as $$
declare
  i public.incidents := public.incident_for_change(p_incident);
  v_assignee_name text;
begin
  case p_action
    when 'status' then
      if p_status is null or not (p_status = any(public.incident_next_statuses(i.status))) then
        raise exception 'an incident that is % cannot become %', replace(i.status, '_', ' '), replace(coalesce(p_status, '?'), '_', ' ')
          using errcode = '22023';
      end if;
      if p_status in ('confirmed', 'rejected') and not public.caller_can(i.tenant_id, 'review_matches') then
        raise exception 'your role cannot confirm or reject an incident' using errcode = '42501';
      end if;
      if p_status in ('confirmed', 'rejected', 'closed') and auth.uid() is null
         and coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated') then
        raise exception 'a person confirms, rejects or closes an incident' using errcode = '42501';
      end if;
      update public.incidents
         set status = p_status, updated_at = now(),
             closed_at = case when p_status = 'closed' then now() else null end
       where id = p_incident;
      perform public.incident_note(p_incident, i.tenant_id, 'status', p_note,
                                   jsonb_build_object('from', i.status, 'to', p_status));
      perform public.audit_record(i.tenant_id, 'incident.status', 'incident', i.id::text, i.number,
                                  jsonb_build_object('from', i.status, 'to', p_status));
    when 'assign' then
      if p_assignee is not null then
        if coalesce(public.get_user_tenant_id(p_assignee), '') <> i.tenant_id
           or not ('manage_incidents' = any(public.role_permissions(coalesce(public.get_user_role(p_assignee)::text, 'viewer')))) then
          raise exception 'that person cannot be given incidents of this company' using errcode = '22023';
        end if;
        select coalesce(nullif(full_name, ''), email) into v_assignee_name from public.profiles where id = p_assignee;
      end if;
      update public.incidents set assigned_to = p_assignee, assigned_name = v_assignee_name, updated_at = now()
       where id = p_incident;
      perform public.incident_note(p_incident, i.tenant_id, case when p_assignee is null then 'unassigned' else 'assigned' end, p_note,
                                   jsonb_strip_nulls(jsonb_build_object('assignee', p_assignee, 'assignee_name', v_assignee_name)));
    when 'priority' then
      if p_priority is null or p_priority not in ('critical', 'high', 'medium', 'low') then
        raise exception 'unknown priority' using errcode = '22023';
      end if;
      update public.incidents set priority = p_priority, updated_at = now() where id = p_incident;
      perform public.incident_note(p_incident, i.tenant_id, 'priority', p_note,
                                   jsonb_build_object('from', i.priority, 'to', p_priority));
    when 'edit' then
      if p_title is not null and btrim(p_title) = '' then
        raise exception 'give the incident a title' using errcode = '22023';
      end if;
      update public.incidents
         set title = coalesce(btrim(p_title), title),
             description = coalesce(p_description, description),
             search_text = lower(concat_ws(' ', number, coalesce(btrim(p_title), title), coalesce(p_description, description))),
             updated_at = now()
       where id = p_incident;
      perform public.incident_note(p_incident, i.tenant_id, 'edited', null, '{}'::jsonb);
    when 'comment' then
      if coalesce(btrim(p_note), '') = '' then
        raise exception 'write the comment first' using errcode = '22023';
      end if;
      perform public.incident_note(p_incident, i.tenant_id, 'comment', p_note, '{}'::jsonb);
    else
      raise exception 'unknown action %', p_action using errcode = '22023';
  end case;
  select * into i from public.incidents where id = p_incident;
  return i;
end $$;

-- Add an event or an alert to the incident, or take one out (p_remove).
create or replace function public.incident_link(
  p_incident uuid, p_event uuid default null, p_alert uuid default null, p_remove boolean default false
) returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  i public.incidents := public.incident_for_change(p_incident);
  n integer := 0;
begin
  if (p_event is null) = (p_alert is null) then
    raise exception 'name one event or one alert' using errcode = '22023';
  end if;
  if p_remove then
    delete from public.incident_links
     where incident_id = p_incident and ((p_event is not null and event_id = p_event) or (p_alert is not null and alert_id = p_alert));
    get diagnostics n = row_count;
    if n > 0 then
      perform public.incident_note(p_incident, i.tenant_id, 'unlinked', null,
                                   jsonb_strip_nulls(jsonb_build_object('event_id', p_event, 'alert_id', p_alert)));
    end if;
    return n;
  end if;
  if p_event is not null and not exists (select 1 from public.verification_logs v where v.id = p_event and v.tenant_id = i.tenant_id) then
    raise exception 'no such event' using errcode = 'P0002';
  end if;
  if p_alert is not null and not exists (select 1 from public.alerts a where a.id = p_alert and a.tenant_id = i.tenant_id) then
    raise exception 'no such alert' using errcode = 'P0002';
  end if;
  insert into public.incident_links (incident_id, tenant_id, kind, event_id, alert_id, snapshot, added_by)
  values (p_incident, i.tenant_id, case when p_event is not null then 'event' else 'alert' end, p_event, p_alert,
          coalesce(public.incident_snapshot(p_event, p_alert), '{}'::jsonb), auth.uid())
  on conflict do nothing;
  get diagnostics n = row_count;
  if n > 0 then
    perform public.incident_note(p_incident, i.tenant_id, 'linked', null,
                                 jsonb_strip_nulls(jsonb_build_object('event_id', p_event, 'alert_id', p_alert)));
  end if;
  return n;
end $$;

-- Records a file already uploaded to the incident's folder, with its hash.
create or replace function public.incident_add_evidence(
  p_incident uuid,
  p_kind text,
  p_storage_path text,
  p_file_name text,
  p_mime_type text,
  p_size_bytes bigint,
  p_sha256 text,
  p_description text default null,
  p_source_event uuid default null
) returns public.incident_evidence
language plpgsql security definer
set search_path = public
as $$
declare
  i public.incidents := public.incident_for_change(p_incident);
  e public.incident_evidence;
  v_name text;
begin
  if p_storage_path not like i.tenant_id || '/' || i.id || '/%' or p_storage_path ~ '(^|/)\.{1,2}(/|$)' then
    raise exception 'evidence belongs in the incident''s own folder' using errcode = '22023';
  end if;
  select coalesce(nullif(full_name, ''), email) into v_name from public.profiles where id = auth.uid();
  insert into public.incident_evidence (incident_id, tenant_id, kind, storage_path, file_name, mime_type, size_bytes,
                                        sha256, description, source_event_id, added_by, added_by_name)
  values (p_incident, i.tenant_id, p_kind, p_storage_path, p_file_name, p_mime_type, p_size_bytes, lower(p_sha256),
          nullif(btrim(coalesce(p_description, '')), ''), p_source_event, auth.uid(), v_name)
  returning * into e;
  perform public.incident_note(p_incident, i.tenant_id, 'evidence_added', null,
                               jsonb_build_object('file_name', e.file_name, 'sha256', e.sha256, 'size_bytes', e.size_bytes));
  perform public.audit_record(i.tenant_id, 'evidence.added', 'incident', i.id::text, i.number || ' ' || e.file_name,
                              jsonb_build_object('sha256', e.sha256, 'size_bytes', e.size_bytes));
  return e;
end $$;

create or replace function public.incident_remove_evidence(p_evidence uuid, p_note text default null)
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  e public.incident_evidence;
  i public.incidents;
begin
  select * into e from public.incident_evidence where id = p_evidence;
  if not found then
    raise exception 'no such evidence' using errcode = 'P0002';
  end if;
  i := public.incident_for_change(e.incident_id);
  delete from public.incident_evidence where id = p_evidence;
  perform public.incident_note(e.incident_id, i.tenant_id, 'evidence_removed', p_note,
                               jsonb_build_object('file_name', e.file_name, 'sha256', e.sha256));
  perform public.audit_record(i.tenant_id, 'evidence.removed', 'incident', i.id::text, i.number || ' ' || e.file_name,
                              jsonb_build_object('sha256', e.sha256));
  -- The caller removes the stored file itself, by this path.
  return e.storage_path;
end $$;

-- The list, newest first, with how much each holds.
create or replace function public.incident_list(
  p_tenant text,
  p_status text[] default null,
  p_priority text default null,
  p_site uuid default null,
  p_camera uuid default null,
  p_assignee uuid default null,
  p_query text default null,
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_limit integer default 50,
  p_offset integer default 0
) returns table (
  id uuid, tenant_id text, number text, title text, description text, priority text, status text,
  site_id uuid, camera_id uuid, assigned_to uuid, assigned_name text, created_by uuid, created_by_name text,
  source text, created_at timestamptz, updated_at timestamptz, closed_at timestamptz,
  site_name text, camera_name text, events bigint, alerts bigint, evidence bigint
)
language sql stable security invoker
set search_path = public
as $$
  select i.id, i.tenant_id, i.number, i.title, i.description, i.priority, i.status,
         i.site_id, i.camera_id, i.assigned_to, i.assigned_name, i.created_by, i.created_by_name,
         i.source, i.created_at, i.updated_at, i.closed_at,
         (select s.name from public.sites s where s.id = i.site_id),
         (select c.name from public.cameras c where c.id = i.camera_id),
         (select count(*) from public.incident_links l where l.incident_id = i.id and l.kind = 'event'),
         (select count(*) from public.incident_links l where l.incident_id = i.id and l.kind = 'alert'),
         (select count(*) from public.incident_evidence e where e.incident_id = i.id)
    from public.incidents i
   where i.tenant_id = p_tenant
     and (p_status is null or i.status = any(p_status))
     and (p_priority is null or i.priority = p_priority)
     and (p_site is null or i.site_id = p_site)
     and (p_camera is null or i.camera_id = p_camera)
     and (p_assignee is null or i.assigned_to = p_assignee)
     and (p_since is null or i.created_at >= p_since)
     and (p_until is null or i.created_at < p_until)
     and (coalesce(btrim(p_query), '') = '' or position(lower(btrim(p_query)) in i.search_text) > 0)
   order by i.created_at desc, i.id
   limit least(greatest(coalesce(p_limit, 50), 1), 500)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

create or replace function public.incident_summary(p_tenant text)
returns table (total bigint, open bigint, unassigned bigint, critical bigint, awaiting_review bigint, closed bigint)
language sql stable security invoker
set search_path = public
as $$
  select count(*),
         count(*) filter (where status not in ('resolved', 'closed', 'rejected')),
         count(*) filter (where status not in ('resolved', 'closed', 'rejected') and assigned_to is null),
         count(*) filter (where status not in ('resolved', 'closed', 'rejected') and priority = 'critical'),
         count(*) filter (where status in ('new', 'pending_review')),
         count(*) filter (where status in ('resolved', 'closed', 'rejected'))
    from public.incidents
   where tenant_id = p_tenant;
$$;

-- Who an incident can be given to.
create or replace function public.incident_assignees(p_tenant text)
returns table (user_id uuid, name text, role text)
language sql stable security definer
set search_path = public
as $$
  select p.id, coalesce(nullif(p.full_name, ''), p.email), r.role::text
    from public.profiles p
    join public.user_roles r on r.user_id = p.id
   where public.caller_can(p_tenant, 'view_incidents')
     and p.tenant_id = p_tenant
     and 'manage_incidents' = any(public.role_permissions(r.role::text))
   order by 2;
$$;

-- The whole case as one document, for a report or an evidence export, and a
-- line in the audit trail that it was taken. Needs export_evidence.
create or replace function public.incident_export(p_incident uuid, p_format text default 'report')
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  i public.incidents;
  v_doc jsonb;
begin
  select * into i from public.incidents where id = p_incident;
  if not found or not public.caller_can(i.tenant_id, 'view_incidents')
     or not (public.caller_site_scope() is null or i.site_id = any(public.caller_site_scope())) then
    raise exception 'no such incident' using errcode = 'P0002';
  end if;
  if not public.caller_can(i.tenant_id, 'export_evidence') then
    raise exception 'your role cannot export incidents or evidence' using errcode = '42501';
  end if;
  perform public.require_module(i.tenant_id, 'incidents');
  -- Recorded first, so the document itself says that it was exported.
  perform public.incident_note(p_incident, i.tenant_id, 'exported', null, jsonb_build_object('format', p_format));
  select jsonb_build_object(
    'incident', to_jsonb(i) - 'search_text'
      || jsonb_build_object(
           'site_name', (select s.name from public.sites s where s.id = i.site_id),
           'camera_name', (select c.name from public.cameras c where c.id = i.camera_id),
           'company', (select t.company_name from public.tenants t where t.id = i.tenant_id)),
    'links', coalesce((select jsonb_agg(to_jsonb(l) - 'tenant_id' order by l.created_at)
                         from public.incident_links l where l.incident_id = i.id), '[]'::jsonb),
    'evidence', coalesce((select jsonb_agg(to_jsonb(e) - 'tenant_id' order by e.created_at)
                            from public.incident_evidence e where e.incident_id = i.id), '[]'::jsonb),
    'activity', coalesce((select jsonb_agg(to_jsonb(a) - 'tenant_id' order by a.created_at)
                            from public.incident_activity a where a.incident_id = i.id), '[]'::jsonb),
    'exported_at', now(),
    'exported_by', (select coalesce(nullif(full_name, ''), email) from public.profiles where id = auth.uid()))
    into v_doc;
  perform public.audit_record(i.tenant_id, 'evidence.exported', 'incident', i.id::text, i.number,
                              jsonb_build_object('format', p_format,
                                                 'files', jsonb_array_length(v_doc->'evidence')));
  return v_doc;
end $$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'incident_create(text, text, text, text, uuid, uuid, uuid[], uuid[], text)',
    'incident_act(uuid, text, text, text, uuid, text, text, text)',
    'incident_link(uuid, uuid, uuid, boolean)',
    'incident_add_evidence(uuid, text, text, text, text, bigint, text, text, uuid)',
    'incident_remove_evidence(uuid, text)',
    'incident_list(text, text[], text, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, integer)',
    'incident_summary(text)',
    'incident_assignees(text)',
    'incident_export(uuid, text)',
    'incident_next_statuses(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

-- Live: the Incidents page follows changes as they happen.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables) then
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'incidents') then
      alter publication supabase_realtime add table public.incidents;
    end if;
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'incident_activity') then
      alter publication supabase_realtime add table public.incident_activity;
    end if;
  end if;
end $$;
