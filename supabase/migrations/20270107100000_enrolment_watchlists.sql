-- Enrolment and watchlists: approval, expiry, custom fields, named lists,
-- CSV import, photo quality, history, and template updates under review.
--
-- Everything here adds. A person enrolled before this migration is approved,
-- has no end date and is on no list, so is recognised exactly as before.
--
-- One behaviour changes on purpose. A template used to learn from a camera's
-- sure match at once (20261222100000_learned_faces). From here on such a face
-- waits until someone allowed to approve enrolments has looked at it; only
-- then is it fused into the template. What templates had already learned is
-- kept. A biometric template is no longer changed by a camera alone.

-- ── Who may approve ──────────────────────────────────────────────────────────

create or replace function public.role_permissions(p_role text)
returns text[]
language sql
immutable
set search_path = public
as $$
  select case p_role
    when 'admin' then array[
      'view_dashboard', 'view_cameras', 'manage_cameras', 'view_enrollment', 'manage_enrollment',
      'run_verification', 'view_events', 'manage_settings', 'manage_users', 'manage_billing',
      'manage_integrations', 'view_audit', 'manage_sites', 'manage_watchlists', 'biometric_search',
      'review_matches', 'act_alerts', 'manage_alert_rules', 'view_incidents', 'manage_incidents',
      'export_evidence', 'view_reports', 'view_system_health', 'manage_edge', 'manage_license', 'use_copilot',
      'approve_enrollment']
    when 'site_admin' then array[
      'view_dashboard', 'view_cameras', 'manage_cameras', 'view_enrollment', 'manage_enrollment',
      'run_verification', 'view_events', 'manage_settings', 'manage_integrations', 'view_audit',
      'manage_sites', 'manage_watchlists', 'biometric_search', 'review_matches', 'act_alerts',
      'manage_alert_rules', 'view_incidents', 'manage_incidents', 'export_evidence', 'view_reports',
      'view_system_health', 'manage_edge', 'use_copilot', 'approve_enrollment']
    when 'supervisor' then array[
      'view_dashboard', 'view_cameras', 'view_enrollment', 'manage_enrollment', 'run_verification',
      'view_events', 'view_audit', 'manage_watchlists', 'biometric_search', 'review_matches',
      'act_alerts', 'manage_alert_rules', 'view_incidents', 'manage_incidents', 'export_evidence',
      'view_reports', 'view_system_health', 'use_copilot', 'approve_enrollment']
    when 'operator' then array[
      'view_dashboard', 'view_cameras', 'manage_cameras', 'view_enrollment', 'manage_enrollment',
      'run_verification', 'view_events', 'manage_watchlists', 'review_matches', 'act_alerts',
      'view_incidents', 'manage_incidents']
    when 'investigator' then array[
      'view_dashboard', 'view_cameras', 'view_enrollment', 'run_verification', 'view_events',
      'biometric_search', 'review_matches', 'view_incidents', 'manage_incidents', 'export_evidence',
      'view_reports']
    when 'viewer' then array[
      'view_dashboard', 'view_cameras', 'view_enrollment', 'view_events', 'view_incidents']
    -- Technical support keeps the system running and sees no faces or events.
    when 'support' then array[
      'view_dashboard', 'view_cameras', 'manage_cameras', 'manage_settings', 'manage_integrations',
      'view_audit', 'view_system_health', 'manage_edge']
    -- A distributor looks after the licence and the accounts, not the footage.
    when 'distributor_admin' then array[
      'view_dashboard', 'manage_users', 'manage_license', 'view_system_health']
    else array[]::text[]
  end;
$$;

-- ── A person: approval, an end date, the company's own fields ────────────────

alter table public.persons
  add column if not exists approval text not null default 'approved',
  add column if not exists approval_note text,
  add column if not exists requested_by uuid,
  add column if not exists reviewed_by uuid,
  add column if not exists reviewed_at timestamptz,
  -- Not searched for after this moment. Nothing is deleted when it passes.
  add column if not exists valid_until timestamptz,
  -- Values of the company's own fields (person_fields), by field key.
  add column if not exists metadata jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'persons_approval_check') then
    alter table public.persons add constraint persons_approval_check
      check (approval in ('pending', 'approved', 'rejected'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'persons_metadata_check') then
    alter table public.persons add constraint persons_metadata_check
      check (jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) < 16384);
  end if;
end $$;

create index if not exists persons_pending_idx on public.persons (tenant_id, created_at desc) where approval = 'pending';
create index if not exists persons_valid_until_idx on public.persons (tenant_id, valid_until) where valid_until is not null;

-- Per company: whether a new person must be approved before being searched for.
alter table public.recognition_settings
  add column if not exists require_approval boolean not null default false;

create or replace function public.enrolment_settings_set(p_tenant text, p_require_approval boolean)
returns boolean
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.caller_can(p_tenant, 'manage_settings') then
    raise exception 'not allowed to change this company''s settings' using errcode = '42501';
  end if;
  insert into recognition_settings (tenant_id, require_approval, updated_at, updated_by)
  values (p_tenant, coalesce(p_require_approval, false), now(), auth.uid())
  on conflict (tenant_id) do update
    set require_approval = excluded.require_approval, updated_at = now(), updated_by = excluded.updated_by;
  return coalesce(p_require_approval, false);
end $$;

-- Approval is decided here and by person_review, never by what a client sends.
create or replace function public.persons_approval_guard()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_user boolean := coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated');
begin
  if not v_user then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if coalesce((select s.require_approval from recognition_settings s where s.tenant_id = new.tenant_id), false)
       and not public.caller_can(new.tenant_id, 'approve_enrollment') then
      new.approval := 'pending';
    else
      new.approval := 'approved';
    end if;
    new.requested_by := auth.uid();
    new.reviewed_by := null;
    new.reviewed_at := null;
    new.approval_note := null;
    return new;
  end if;
  if coalesce(current_setting('ayonix.reviewing', true), '') <> '1'
     and (new.approval, new.approval_note, new.requested_by, new.reviewed_by, new.reviewed_at)
         is distinct from (old.approval, old.approval_note, old.requested_by, old.reviewed_by, old.reviewed_at) then
    raise exception 'an enrolment is approved through review, not by editing it' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists persons_approval_guard on public.persons;
create trigger persons_approval_guard before insert or update on public.persons
  for each row execute function public.persons_approval_guard();

-- Approve or refuse a person awaiting approval. A refused person can be
-- approved later; nobody reviews their own request.
create or replace function public.person_review(p_person uuid, p_approve boolean, p_note text default null)
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  p record;
  v_to text := case when p_approve then 'approved' else 'rejected' end;
begin
  select id, tenant_id, approval, requested_by, display_name, surname into p from persons where id = p_person for update;
  if p.id is null or not public.caller_can_access_tenant(p.tenant_id) then
    raise exception 'no such person' using errcode = 'P0002';
  end if;
  if not public.caller_can(p.tenant_id, 'approve_enrollment') then
    raise exception 'not allowed to approve enrolments' using errcode = '42501';
  end if;
  if p.requested_by is not null and p.requested_by = auth.uid() then
    raise exception 'someone else must review your own request' using errcode = '42501';
  end if;
  if p.approval = 'approved' or (p.approval = 'rejected' and not p_approve) then
    raise exception 'this enrolment is already %', p.approval using errcode = '22023';
  end if;
  perform set_config('ayonix.reviewing', '1', true);
  update persons
     set approval = v_to, approval_note = nullif(btrim(coalesce(p_note, '')), ''),
         reviewed_by = auth.uid(), reviewed_at = now()
   where id = p_person;
  perform set_config('ayonix.reviewing', '', true);
  perform public.audit_record(p.tenant_id, 'enrollment.' || v_to, 'enrollment', p.id::text,
    btrim(p.display_name || ' ' || coalesce(p.surname, '')),
    jsonb_strip_nulls(jsonb_build_object('note', nullif(btrim(coalesce(p_note, '')), ''))));
  return v_to;
end $$;

-- A person's record keeps its history in the audit trail: more of it now.
drop trigger if exists persons_audit on public.persons;
create trigger persons_audit
  after insert or delete or update of display_name, surname, external_id, tags, email, phone, notes, valid_until, metadata
  on public.persons
  for each row execute function public.audit_row_change('enrollment', 'display_name');

-- ── The company's own fields ─────────────────────────────────────────────────

create table if not exists public.person_fields (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  -- How the value is stored in persons.metadata and named in a CSV file.
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (char_length(btrim(label)) between 1 and 60),
  kind text not null default 'text' check (kind in ('text', 'number', 'date', 'choice')),
  options jsonb not null default '[]'::jsonb check (jsonb_typeof(options) = 'array'),
  required boolean not null default false,
  position integer not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  unique (tenant_id, key)
);

alter table public.person_fields enable row level security;
drop policy if exists person_fields_read on public.person_fields;
create policy person_fields_read on public.person_fields for select to authenticated
  using (public.caller_can(tenant_id, 'view_enrollment'));
drop policy if exists person_fields_write on public.person_fields;
create policy person_fields_write on public.person_fields for all to authenticated
  using (public.caller_can(tenant_id, 'manage_settings'))
  with check (public.caller_can(tenant_id, 'manage_settings'));
revoke all on public.person_fields from anon, authenticated;
grant select, insert, update, delete on public.person_fields to authenticated;
grant all on public.person_fields to service_role;

drop trigger if exists person_fields_audit on public.person_fields;
create trigger person_fields_audit after insert or update or delete on public.person_fields
  for each row execute function public.audit_row_change('settings', 'label');

-- ── Named watchlists ─────────────────────────────────────────────────────────
-- A list of people, for the whole company or for chosen sites. The older
-- per-person watch (watchlist_items) stays as it is; a person on an active
-- list is watched as well.

create table if not exists public.watchlists (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  description text,
  status text not null default 'active' check (status in ('active', 'paused')),
  -- Where the list applies. Empty: everywhere in the company.
  site_ids uuid[] not null default '{}',
  -- Not applied after this moment. Nothing is deleted when it passes.
  valid_until timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists watchlists_name_idx on public.watchlists (tenant_id, lower(btrim(name)));

create table if not exists public.watchlist_members (
  watchlist_id uuid not null references public.watchlists(id) on delete cascade,
  person_id uuid not null references public.persons(id) on delete cascade,
  tenant_id text not null,
  valid_until timestamptz,
  added_by uuid,
  added_at timestamptz not null default now(),
  primary key (watchlist_id, person_id)
);
create index if not exists watchlist_members_person_idx on public.watchlist_members (person_id);

-- A member is of the list's company, and so is the person.
create or replace function public.watchlist_member_guard()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_tenant text;
begin
  select w.tenant_id into v_tenant from watchlists w where w.id = new.watchlist_id;
  if v_tenant is null
     or not exists (select 1 from persons p where p.id = new.person_id and p.tenant_id = v_tenant) then
    raise exception 'the person and the list are not of one company' using errcode = '22023';
  end if;
  new.tenant_id := v_tenant;
  if tg_op = 'INSERT' then
    new.added_by := coalesce(auth.uid(), new.added_by);
  end if;
  return new;
end $$;

drop trigger if exists watchlist_member_guard on public.watchlist_members;
create trigger watchlist_member_guard before insert or update on public.watchlist_members
  for each row execute function public.watchlist_member_guard();

drop trigger if exists watchlists_updated on public.watchlists;
create trigger watchlists_updated before update on public.watchlists
  for each row execute function public.update_updated_at_column();

alter table public.watchlists enable row level security;
alter table public.watchlist_members enable row level security;
drop policy if exists watchlists_read on public.watchlists;
create policy watchlists_read on public.watchlists for select to authenticated
  using (public.caller_can(tenant_id, 'view_enrollment'));
drop policy if exists watchlists_write on public.watchlists;
create policy watchlists_write on public.watchlists for all to authenticated
  using (public.caller_can(tenant_id, 'manage_watchlists'))
  with check (public.caller_can(tenant_id, 'manage_watchlists'));
drop policy if exists watchlist_members_read on public.watchlist_members;
create policy watchlist_members_read on public.watchlist_members for select to authenticated
  using (public.caller_can(tenant_id, 'view_enrollment'));
drop policy if exists watchlist_members_write on public.watchlist_members;
create policy watchlist_members_write on public.watchlist_members for all to authenticated
  using (public.caller_can(tenant_id, 'manage_watchlists'))
  with check (public.caller_can(tenant_id, 'manage_watchlists'));
revoke all on public.watchlists, public.watchlist_members from anon, authenticated;
grant select, insert, update, delete on public.watchlists, public.watchlist_members to authenticated;
grant all on public.watchlists, public.watchlist_members to service_role;

drop trigger if exists watchlists_audit on public.watchlists;
create trigger watchlists_audit
  after insert or delete or update of name, description, status, site_ids, valid_until on public.watchlists
  for each row execute function public.audit_row_change('watchlist', 'name');

-- Joining or leaving a list is part of the person's history.
create or replace function public.watchlist_member_audit()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  r record := case when tg_op = 'DELETE' then old else new end;
  v_person text;
  v_list text;
begin
  begin
    select btrim(p.display_name || ' ' || coalesce(p.surname, '')) into v_person from persons p where p.id = r.person_id;
    select w.name into v_list from watchlists w where w.id = r.watchlist_id;
    -- Gone with the person or the list: their own deletion says so.
    if v_person is not null and v_list is not null then
      perform public.audit_record(r.tenant_id,
        case when tg_op = 'DELETE' then 'enrollment.list_removed' else 'enrollment.list_added' end,
        'enrollment', r.person_id::text, v_person,
        jsonb_build_object('watchlist_id', r.watchlist_id, 'watchlist', v_list));
    end if;
  exception when others then
    raise warning 'audit: watchlist member: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists watchlist_member_audit on public.watchlist_members;
create trigger watchlist_member_audit after insert or delete on public.watchlist_members
  for each row execute function public.watchlist_member_audit();

-- The active lists a person is on that apply at a site (any site when null).
create or replace function public.person_watchlists_at(p_person uuid, p_site uuid)
returns uuid[]
language sql stable security definer
set search_path = public
as $$
  select coalesce(array_agg(w.id), '{}'::uuid[])
    from watchlist_members m
    join watchlists w on w.id = m.watchlist_id
   where m.person_id = p_person
     and public.caller_can_access_tenant(w.tenant_id)
     and w.status = 'active'
     and (w.valid_until is null or w.valid_until > now())
     and (m.valid_until is null or m.valid_until > now())
     and (cardinality(w.site_ids) = 0 or p_site = any(w.site_ids))
$$;

create or replace function public.alerts_on_sighting()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_person text;
  v_watched boolean;
  v_camera text;
  v_gateway text;
  v_lists text[];
begin
  -- Null-safe: a sighting without metadata (or a mode) is simply not one of these.
  if not coalesce(new.matched and new.person_id is not null and new.mode = 'identify'
                  and (new.camera_id is not null or new.metadata->>'source' = 'webcam'), false) then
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
    -- On a named list that applies where this camera is: watched as well.
    select array_agg(w.name order by w.name) into v_lists
      from public.watchlists w
     where w.id = any(public.person_watchlists_at(new.person_id,
             (select c.site_id from public.cameras c where c.id = new.camera_id)));
    v_watched := v_watched or v_lists is not null;
    if new.camera_id is not null then
      select c.name, g.name into v_camera, v_gateway
        from public.cameras c left join public.gateways g on g.id = c.gateway_id
       where c.id = new.camera_id;
    end if;
    perform public.raise_alert(
      new.tenant_id,
      case when v_watched then 'watchlist_match' else 'person_match' end,
      case when v_watched then 'high' else 'low' end,
      case when v_watched then 'watchlist:' else 'person:' end || new.person_id,
      jsonb_strip_nulls(jsonb_build_object(
        'person_name', v_person,
        'watchlists', to_jsonb(v_lists),
        'camera_name', coalesce(v_camera, new.metadata->>'camera_name'),
        'gateway_name', coalesce(v_gateway, new.metadata->>'device_name'),
        'thumbnail_url', new.thumbnail_url,
        'thumbnail_path', new.metadata->>'thumbnail_path')),
      new.camera_id, null, new.person_id, new.id, new.confidence);
  exception when others then
    raise warning 'alerts: sighting %: %', new.id, sqlerrm;
  end;
  return null;
end 
$$;

create or replace function public.rule_conditions_match(p_conditions jsonb, p_ctx jsonb)
returns boolean
language plpgsql stable
set search_path = public
as $$
declare
  c jsonb := coalesce(p_conditions, '{}'::jsonb);
  has boolean;
begin
  if jsonb_typeof(c->'camera_ids') = 'array' and jsonb_array_length(c->'camera_ids') > 0
     and not (c->'camera_ids' ? coalesce(p_ctx->>'camera_id', '')) then
    return false;
  end if;
  if jsonb_typeof(c->'site_ids') = 'array' and jsonb_array_length(c->'site_ids') > 0
     and not (c->'site_ids' ? coalesce(p_ctx->>'site_id', '')) then
    return false;
  end if;
  if jsonb_typeof(c->'person_ids') = 'array' and jsonb_array_length(c->'person_ids') > 0
     and not (c->'person_ids' ? coalesce(p_ctx->>'person_id', '')) then
    return false;
  end if;
  if jsonb_typeof(c->'device_ids') = 'array' and jsonb_array_length(c->'device_ids') > 0
     and not (c->'device_ids' ? coalesce(p_ctx->>'gateway_id', '')) then
    return false;
  end if;
  if jsonb_typeof(c->'group_ids') = 'array' and jsonb_array_length(c->'group_ids') > 0 then
    select exists (
      select 1 from public.camera_group_members m
       where m.camera_id = nullif(p_ctx->>'camera_id', '')::uuid
         and c->'group_ids' ? m.group_id::text) into has;
    if not has then
      return false;
    end if;
  end if;
  if jsonb_typeof(c->'watchlist_ids') = 'array' and jsonb_array_length(c->'watchlist_ids') > 0 then
    select exists (
      select 1 from unnest(public.person_watchlists_at(
               nullif(p_ctx->>'person_id', '')::uuid, nullif(p_ctx->>'site_id', '')::uuid)) w(id)
       where c->'watchlist_ids' ? w.id::text) into has;
    if not has then
      return false;
    end if;
  end if;
  if c ? 'min_similarity' and coalesce((p_ctx->>'similarity')::real, -1) < (c->>'min_similarity')::real then
    return false;
  end if;
  if c ? 'min_quality' and coalesce((p_ctx->>'quality')::real, -1) < (c->>'min_quality')::real then
    return false;
  end if;
  if jsonb_typeof(c->'statuses') = 'array' and jsonb_array_length(c->'statuses') > 0
     and not (c->'statuses' ? coalesce(p_ctx->>'status', '')) then
    return false;
  end if;
  if c ? 'metric' and coalesce(p_ctx->>'metric', '') <> c->>'metric' then
    return false;
  end if;
  if c ? 'above' and coalesce((p_ctx->>'value')::real, -1) < (c->>'above')::real then
    return false;
  end if;
  if jsonb_typeof(c->'days_before') = 'array' and jsonb_array_length(c->'days_before') > 0
     and not (c->'days_before' @> to_jsonb(coalesce((p_ctx->>'days_left')::integer, -1))) then
    return false;
  end if;
  -- A change by one of these roles is expected; by anyone else it is not.
  if jsonb_typeof(c->'actor_roles_except') = 'array' and c->'actor_roles_except' ? coalesce(p_ctx->>'actor_role', '') then
    return false;
  end if;
  if jsonb_typeof(c->'entities') = 'array' and jsonb_array_length(c->'entities') > 0
     and not (c->'entities' ? coalesce(p_ctx->>'entity_type', '')) then
    return false;
  end if;
  return true;
end 
$$;

-- ── Who is searched for ──────────────────────────────────────────────────────

create or replace function public.face_match_scores(
  p_tenant_id text, q extensions.vector, p_model_version text, p_threshold real, p_limit integer,
  p_occluded boolean, p_threshold_occ real, p_occ_delta real)
returns table(person_id uuid, display_name text, tags text[], confidence real, cosine real,
              template_id uuid, learned boolean, reference text)
language sql stable
set search_path = ''
as $$
  with base as (
    select fe.person_id, fe.id, fe.card_embedding is not null as learned, fe.score_shift,
           (1 - (fe.embedding::extensions.vector operator(extensions.<=>) q))::real as cos
    from public.face_embeddings fe
    where fe.tenant_id = p_tenant_id
      and (p_model_version is null or fe.model_version = p_model_version)
      and cardinality(fe.embedding) = extensions.vector_dims(q)
  ),
  -- An occluded face only: each template's closer version.
  versions as (
    select distinct on (fv.face_embedding_id) fv.face_embedding_id, fv.kind,
           (1 - (fv.embedding::extensions.vector operator(extensions.<=>) q))::real as cos
    from public.face_variants fv
    where coalesce(p_occluded, false)
      and p_threshold_occ is not null
      and fv.tenant_id = p_tenant_id
      and (p_model_version is null or fv.model_version = p_model_version)
      and cardinality(fv.embedding) = extensions.vector_dims(q)
    order by fv.face_embedding_id, cos desc
  ),
  scored as (
    select b.person_id, b.id, b.learned,
           (v.face_embedding_id is not null and not b.learned) as occluded_rule,
           b.cos as photo_cos, b.score_shift, v.kind, v.cos as version_cos
    from base b
    left join versions v on v.face_embedding_id = b.id
  ),
  ranked as (
    select s.person_id, s.id, s.learned,
           case
             when s.occluded_rule then
               greatest(s.photo_cos, s.version_cos - coalesce(p_occ_delta, 0))
                 - greatest(0, p_threshold_occ - p_threshold)
             else s.photo_cos - s.score_shift
           end::real as score,
           case
             when s.occluded_rule and s.version_cos - coalesce(p_occ_delta, 0) > s.photo_cos then s.version_cos
             else s.photo_cos
           end::real as cos,
           case
             when s.occluded_rule and s.version_cos - coalesce(p_occ_delta, 0) > s.photo_cos then s.kind
             when s.learned then 'learned'
             else 'photo'
           end as reference
    from scored s
  ),
  best as (
    select distinct on (r.person_id) r.person_id, r.id, r.learned, r.score, r.cos, r.reference
    from ranked r
    where r.score >= p_threshold
    order by r.person_id, r.score desc
  )
  select bs.person_id, p.display_name, p.tags::text[], bs.score, bs.cos, bs.id, bs.learned, bs.reference
  from best bs
  join public.persons p on p.id = bs.person_id and p.tenant_id = p_tenant_id
   -- Someone awaiting approval, refused, or past their date is not searched for.
   and p.approval = 'approved' and (p.valid_until is null or p.valid_until > now())
  order by bs.score desc
  limit p_limit
$$;

create or replace function public.verify_face(p_tenant_id text, p_person_id uuid, p_embedding real[], p_threshold real default 0.6)
returns table(matched boolean, confidence real, display_name text)
language plpgsql stable security definer
set search_path = public
as $$
declare
  q extensions.vector := public.face_vector(p_embedding);
  best_score real;
  p_name text;
begin
  if not public.caller_can_access_tenant(p_tenant_id) then
    raise exception 'not allowed to search this tenant' using errcode = 'insufficient_privilege';
  end if;

  select p.display_name into p_name from public.persons p
   where p.id = p_person_id and p.tenant_id = p_tenant_id
     and p.approval = 'approved' and (p.valid_until is null or p.valid_until > now());
  if p_name is null then
    return query select false, 0::real, ''::text;
    return;
  end if;

  if q is not null then
    select max(((1 - (fe.embedding::extensions.vector operator(extensions.<=>) q)) - fe.score_shift)::real)
    into best_score
    from public.face_embeddings fe
    where fe.person_id = p_person_id
      and fe.tenant_id = p_tenant_id
      and cardinality(fe.embedding) = extensions.vector_dims(q);
  end if;
  best_score := coalesce(best_score, 0);

  return query select (best_score >= p_threshold), best_score, p_name;
end;
$$;

-- ── Template updates wait for review ─────────────────────────────────────────

alter table public.face_captures
  add column if not exists status text not null default 'approved',
  -- What the fusion needs when the face is approved (see learned_template).
  add column if not exists weights real[],
  add column if not exists shift real,
  add column if not exists keep integer,
  add column if not exists reviewed_by uuid,
  add column if not exists reviewed_at timestamptz;
-- Faces already learned stay learned; new ones wait.
alter table public.face_captures alter column status set default 'pending';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'face_captures_status_check') then
    alter table public.face_captures add constraint face_captures_status_check check (status in ('pending', 'approved'));
  end if;
end $$;

create index if not exists face_captures_pending_idx on public.face_captures (tenant_id, created_at desc) where status = 'pending';

create or replace function public.learned_template(p_template_id uuid, p_weights real[])
returns real[]
language sql stable
set search_path = ''
as $$
  with src as (
    select 0::bigint as vi, coalesce(fe.card_embedding, fe.embedding) as e
    from public.face_embeddings fe
    where fe.id = p_template_id
    union all
    select row_number() over (order by c.created_at, c.id), c.embedding
    from public.face_captures c
    where c.face_embedding_id = p_template_id and c.status = 'approved'
  ),
  vals as (
    select s.vi, u.i, u.v::float8 as v,
           ((u.i - 1) * greatest(coalesce(cardinality(p_weights), 1), 1)) / cardinality(s.e) as part
    from src s, unnest(s.e) with ordinality as u(v, i)
  ),
  norms as (
    select vi, part, sqrt(sum(v * v)) as n from vals group by vi, part
  ),
  summed as (
    select v.i, v.part, sum(v.v / nullif(n.n, 0)) as m
    from vals v join norms n using (vi, part)
    group by v.i, v.part
  ),
  mnorm as (
    select part, sqrt(sum(m * m)) as n from summed group by part
  )
  select array_agg((coalesce(p_weights[s.part + 1], 1) * s.m / nullif(mn.n, 0))::real order by s.i)
  from summed s join mnorm mn using (part)
$$;

create or replace function public.learn_face_capture(
  p_tenant_id text, p_template_id uuid, p_embedding real[], p_model_version text, p_weights real[],
  p_shift real, p_keep integer, p_gap_seconds integer, p_camera_id uuid, p_event_id uuid,
  p_photo_path text, p_cosine real, p_confidence real, p_min_card real default 0,
  p_min_variant real default null)
returns table(learned boolean, captures integer, reason text)
language plpgsql security definer
set search_path = public
as $$
declare
  t record;
  newest record;
  n integer;
  anchored boolean;
begin
  select fe.id, fe.person_id, fe.tenant_id, fe.model_version, fe.embedding, fe.card_embedding
    into t
  from face_embeddings fe
  where fe.id = p_template_id
  for update;
  if t.id is null or t.tenant_id is distinct from p_tenant_id then
    return query select false, 0, 'no such template'::text;
    return;
  end if;
  if t.model_version is distinct from p_model_version
     or public.face_vector(p_embedding) is null
     or cardinality(p_embedding) <> cardinality(coalesce(t.card_embedding, t.embedding)) then
    return query select false, 0, 'not a template of this engine'::text;
    return;
  end if;
  anchored := (1 - (p_embedding::extensions.vector operator(extensions.<=>)
                    coalesce(t.card_embedding, t.embedding)::extensions.vector)) >= coalesce(p_min_card, 0);
  if not anchored and p_min_variant is not null then
    anchored := exists (
      select 1 from face_variants fv
      where fv.face_embedding_id = p_template_id
        and cardinality(fv.embedding) = cardinality(p_embedding)
        and (1 - (p_embedding::extensions.vector operator(extensions.<=>) fv.embedding::extensions.vector)) >= p_min_variant);
  end if;
  if not anchored then
    select count(*)::integer into n from face_captures where face_embedding_id = p_template_id and status = 'approved';
    return query select false, n, 'not alike enough with the enrolment photo'::text;
    return;
  end if;

  -- Held for a person to look at: the template is not touched here.
  select c.id, c.created_at, c.confidence into newest
  from face_captures c
  where c.face_embedding_id = p_template_id and c.status = 'pending'
  order by c.created_at desc, c.id desc
  limit 1;
  if newest.id is not null and newest.created_at > now() - make_interval(secs => greatest(p_gap_seconds, 0)) then
    if p_confidence <= newest.confidence then
      select count(*)::integer into n from face_captures where face_embedding_id = p_template_id and status = 'approved';
      return query select false, n, 'a face from this visit already awaits review'::text;
      return;
    end if;
    delete from face_captures where id = newest.id;
  end if;

  insert into face_captures (tenant_id, face_embedding_id, person_id, embedding, model_version,
                             camera_id, event_id, photo_path, cosine, confidence,
                             status, weights, shift, keep)
  values (p_tenant_id, p_template_id, t.person_id, p_embedding, p_model_version,
          p_camera_id, p_event_id, p_photo_path, p_cosine, p_confidence,
          'pending', p_weights, greatest(coalesce(p_shift, 0), 0), greatest(coalesce(p_keep, 1), 1));
  -- No more waiting than a template can use: the newest are the best guide.
  delete from face_captures
  where id in (
    select c.id from face_captures c
    where c.face_embedding_id = p_template_id and c.status = 'pending'
    order by c.created_at desc, c.id desc
    offset greatest(p_keep, 1)
  );
  select count(*)::integer into n from face_captures where face_embedding_id = p_template_id and status = 'approved';
  return query select false, n, 'awaiting review'::text;
end;
$$;

-- Approve a waiting camera face into its template, or discard it. A discarded
-- face is deleted: no biometric data is kept of a refusal.
create or replace function public.template_update_review(p_capture uuid, p_approve boolean)
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  c record;
  t record;
  v_name text;
begin
  select * into c from face_captures where id = p_capture for update;
  if c.id is null or not public.caller_can_access_tenant(c.tenant_id) then
    raise exception 'no such template update' using errcode = 'P0002';
  end if;
  if not public.caller_can(c.tenant_id, 'approve_enrollment') then
    raise exception 'not allowed to approve template updates' using errcode = '42501';
  end if;
  if c.status <> 'pending' then
    raise exception 'this template update is already approved' using errcode = '22023';
  end if;
  select btrim(p.display_name || ' ' || coalesce(p.surname, '')) into v_name from persons p where p.id = c.person_id;

  if not p_approve then
    delete from face_captures where id = p_capture;
    perform public.audit_record(c.tenant_id, 'enrollment.template_update_rejected', 'enrollment', c.person_id::text,
      coalesce(v_name, ''), jsonb_strip_nulls(jsonb_build_object('camera_id', c.camera_id, 'event_id', c.event_id)));
    return 'rejected';
  end if;

  select fe.id, fe.embedding, fe.card_embedding into t from face_embeddings fe where fe.id = c.face_embedding_id for update;
  if t.card_embedding is null then
    update face_embeddings set card_embedding = t.embedding where id = t.id;
  end if;
  update face_captures set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now() where id = p_capture;
  -- The template keeps the newest few, as it always has.
  delete from face_captures
  where id in (
    select x.id from face_captures x
    where x.face_embedding_id = t.id and x.status = 'approved'
    order by x.created_at desc, x.id desc
    offset greatest(coalesce(c.keep, 3), 1)
  );
  update face_embeddings
     set embedding = public.learned_template(t.id, c.weights),
         score_shift = greatest(coalesce(c.shift, 0), 0),
         learned_at = now()
   where id = t.id;
  perform public.audit_record(c.tenant_id, 'enrollment.template_update_approved', 'enrollment', c.person_id::text,
    coalesce(v_name, ''), jsonb_strip_nulls(jsonb_build_object('camera_id', c.camera_id, 'event_id', c.event_id)));
  return 'approved';
end $$;

-- What awaits review: new people, and camera faces offered to templates.
create or replace function public.enrolment_reviews(p_tenant text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.caller_can(p_tenant, 'view_enrollment') then
    raise exception 'not allowed to see this company''s enrolments' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'can_review', public.caller_can(p_tenant, 'approve_enrollment'),
    'require_approval', coalesce((select s.require_approval from recognition_settings s where s.tenant_id = p_tenant), false),
    'people', coalesce((
      select jsonb_agg(x order by x.created_at) from (
        select p.id, p.display_name, p.surname, p.external_id, p.tags::text[] as tags, p.created_at, p.status,
               p.requested_by, p.requested_by = auth.uid() as own,
               (select coalesce(nullif(u.full_name, ''), u.email) from profiles u where u.id = p.requested_by) as requested_by_name,
               (select count(*) from enrollment_images i where i.person_id = p.id) as photos,
               (select i.image_url from enrollment_images i where i.person_id = p.id order by i.created_at limit 1) as photo
          from persons p
         where p.tenant_id = p_tenant and p.approval = 'pending'
         limit 500) x), '[]'::jsonb),
    'updates', coalesce((
      select jsonb_agg(x order by x.created_at) from (
        select c.id, c.person_id, p.display_name, p.surname, c.camera_id, cam.name as camera_name, c.event_id,
               c.photo_path, c.cosine, c.confidence, c.created_at,
               (select i.image_url from enrollment_images i
                 where i.id = (select fe.enrollment_image_id from face_embeddings fe where fe.id = c.face_embedding_id)) as reference_photo,
               (select count(*) from face_captures a where a.face_embedding_id = c.face_embedding_id and a.status = 'approved') as learned
          from face_captures c
          join persons p on p.id = c.person_id
          left join cameras cam on cam.id = c.camera_id
         where c.tenant_id = p_tenant and c.status = 'pending'
         limit 500) x), '[]'::jsonb));
end $$;

-- ── Photo quality ────────────────────────────────────────────────────────────

-- What was measured of an enrolment photo: size, the face in it, pose,
-- sharpness, light, what covers the face. Measured where the photo is read.
alter table public.enrollment_images add column if not exists quality jsonb;

create or replace function public.enrollment_image_quality_set(p_image uuid, p_quality jsonb)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_tenant text;
begin
  select tenant_id into v_tenant from enrollment_images where id = p_image;
  if v_tenant is null or not public.caller_can_access_tenant(v_tenant) then
    raise exception 'no such photo' using errcode = 'P0002';
  end if;
  if not public.caller_can(v_tenant, 'manage_enrollment') then
    raise exception 'not allowed to change enrolments' using errcode = '42501';
  end if;
  if jsonb_typeof(p_quality) <> 'object' or pg_column_size(p_quality) > 4096 then
    raise exception 'not a quality report' using errcode = '22023';
  end if;
  update enrollment_images set quality = p_quality where id = p_image;
end $$;

-- Adding or removing a photo is part of the person's history.
create or replace function public.enrollment_image_audit()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  r record := case when tg_op = 'DELETE' then old else new end;
  v_person text;
begin
  begin
    select btrim(p.display_name || ' ' || coalesce(p.surname, '')) into v_person from persons p where p.id = r.person_id;
    if v_person is not null then
      perform public.audit_record(r.tenant_id,
        case when tg_op = 'DELETE' then 'enrollment.photo_removed' else 'enrollment.photo_added' end,
        'enrollment', r.person_id::text, v_person,
        jsonb_build_object('image_id', r.id, 'source', r.source::text));
    end if;
  exception when others then
    raise warning 'audit: enrolment photo: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists enrollment_image_audit on public.enrollment_images;
create trigger enrollment_image_audit after insert or delete on public.enrollment_images
  for each row execute function public.enrollment_image_audit();

-- ── A person's history ───────────────────────────────────────────────────────

create or replace function public.person_history(p_person uuid, p_limit integer default 200)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_tenant text;
begin
  select tenant_id into v_tenant from persons where id = p_person;
  if v_tenant is null or not public.caller_can_access_tenant(v_tenant) then
    raise exception 'no such person' using errcode = 'P0002';
  end if;
  if not public.caller_can(v_tenant, 'view_enrollment') then
    raise exception 'not allowed to see this company''s enrolments' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'seq', a.seq, 'action', a.action, 'summary', a.summary, 'details', a.details,
             'actor_name', a.actor_name, 'actor_role', a.actor_role, 'at', a.created_at) order by a.seq desc)
      from (select * from audit_trail t
             where t.tenant_id = v_tenant and t.entity_type = 'enrollment' and t.entity_id = p_person::text
             order by t.seq desc
             limit least(greatest(coalesce(p_limit, 200), 1), 500)) a), '[]'::jsonb);
end $$;

-- ── Import from a file ───────────────────────────────────────────────────────
-- Rows of people (no photos): checked, and with p_commit written. A row with
-- an ID already in use updates that person; rows with errors are left out and
-- reported. Runs as the caller, so the row rules apply as they do by hand.

create or replace function public.persons_import(p_tenant text, p_rows jsonb, p_commit boolean default false)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  r jsonb;
  i integer := 0;
  errs text[];
  out_rows jsonb := '[]'::jsonb;
  seen text[] := '{}';
  f record;
  v_name text;
  v_ext text;
  v_tags public.person_tag[];
  v_until timestamptz;
  v_meta jsonb;
  v_lists uuid[];
  v_existing uuid[];
  v_id uuid;
  v_action text;
  x text;
  v text;
  n_created integer := 0;
  n_updated integer := 0;
  n_failed integer := 0;
  can_lists boolean := public.caller_can(p_tenant, 'manage_watchlists');
begin
  if not public.caller_can(p_tenant, 'manage_enrollment') then
    raise exception 'not allowed to change enrolments' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'no rows to import' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 2000 then
    raise exception 'at most 2000 rows in one file' using errcode = '22023';
  end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    i := i + 1;
    errs := '{}';
    v_id := null;
    v_tags := '{}';
    v_until := null;
    v_meta := '{}'::jsonb;
    v_lists := '{}';
    if jsonb_typeof(r) <> 'object' then
      r := '{}'::jsonb;
    end if;
    v_name := btrim(coalesce(r->>'display_name', ''));
    v_ext := nullif(btrim(coalesce(r->>'external_id', '')), '');
    if v_name = '' then
      errs := array_append(errs, 'A name is needed.');
    elsif char_length(v_name) > 120 then
      errs := array_append(errs, 'The name is too long.');
    end if;
    if v_ext is not null then
      if v_ext = any(seen) then
        errs := array_append(errs, 'The same ID is in the file twice.');
      end if;
      seen := array_append(seen, v_ext);
      select array_agg(p.id) into v_existing from persons p where p.tenant_id = p_tenant and p.external_id = v_ext;
      if cardinality(v_existing) > 1 then
        errs := array_append(errs, 'More than one person already has this ID.');
      elsif cardinality(v_existing) = 1 then
        v_id := v_existing[1];
      end if;
    end if;
    if nullif(btrim(coalesce(r->>'email', '')), '') is not null and r->>'email' !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      errs := array_append(errs, 'The email address is not valid.');
    end if;

    if jsonb_typeof(r->'tags') = 'array' then
      for x in select btrim(value) from jsonb_array_elements_text(r->'tags') loop
        continue when x = '';
        select t::text into v from unnest(enum_range(null::public.person_tag)) t where lower(t::text) = lower(x);
        if v is null then
          errs := array_append(errs, format('Unknown category "%s".', x));
        elsif not (v::public.person_tag = any(v_tags)) then
          v_tags := array_append(v_tags, v::public.person_tag);
        end if;
      end loop;
    end if;

    x := nullif(btrim(coalesce(r->>'valid_until', '')), '');
    if x is not null then
      begin
        -- A plain date means through that day.
        v_until := case when x ~ '^\d{4}-\d{2}-\d{2}$' then (x::date + 1)::timestamp at time zone 'UTC' else x::timestamptz end;
      exception when others then
        errs := array_append(errs, format('"%s" is not a date (use YYYY-MM-DD).', x));
      end;
    end if;

    if jsonb_typeof(r->'fields') = 'object' then
      for x in select jsonb_object_keys(r->'fields') loop
        if not exists (select 1 from person_fields pf where pf.tenant_id = p_tenant and pf.key = x and not pf.archived) then
          errs := array_append(errs, format('Unknown field "%s".', x));
        end if;
      end loop;
    end if;
    for f in select * from person_fields pf where pf.tenant_id = p_tenant and not pf.archived order by pf.position, pf.label loop
      v := nullif(btrim(coalesce(r->'fields'->>f.key, '')), '');
      if v is null then
        -- Needed of a new person; an update may leave what is there.
        if f.required and v_id is null then
          errs := array_append(errs, format('"%s" is needed.', f.label));
        end if;
        continue;
      end if;
      if f.kind = 'number' and v !~ '^-?\d+(\.\d+)?$' then
        errs := array_append(errs, format('"%s" must be a number.', f.label));
      elsif f.kind = 'date' and v !~ '^\d{4}-\d{2}-\d{2}$' then
        errs := array_append(errs, format('"%s" must be a date (YYYY-MM-DD).', f.label));
      elsif f.kind = 'choice' and not (f.options ? v) then
        errs := array_append(errs, format('"%s" must be one of the choices.', f.label));
      elsif char_length(v) > 500 then
        errs := array_append(errs, format('"%s" is too long.', f.label));
      else
        v_meta := v_meta || jsonb_build_object(f.key, v);
      end if;
    end loop;

    if jsonb_typeof(r->'lists') = 'array' and jsonb_array_length(r->'lists') > 0 then
      if not can_lists then
        errs := array_append(errs, 'You may not change watchlists.');
      else
        for x in select btrim(value) from jsonb_array_elements_text(r->'lists') loop
          continue when x = '';
          select w.id into v_existing from (select array_agg(w2.id) as id from watchlists w2
                                             where w2.tenant_id = p_tenant and lower(btrim(w2.name)) = lower(x)) w;
          if v_existing is null then
            errs := array_append(errs, format('No watchlist named "%s".', x));
          else
            v_lists := v_lists || v_existing;
          end if;
        end loop;
      end if;
    end if;

    if cardinality(errs) > 0 then
      v_action := 'error';
      n_failed := n_failed + 1;
    elsif v_id is not null then
      v_action := 'update';
      n_updated := n_updated + 1;
    else
      v_action := 'create';
      n_created := n_created + 1;
    end if;

    if p_commit and v_action = 'create' then
      insert into persons (tenant_id, display_name, surname, external_id, email, phone, notes, tags, valid_until, metadata, status)
      values (p_tenant, v_name, btrim(coalesce(r->>'surname', '')), v_ext,
              nullif(btrim(coalesce(r->>'email', '')), ''), nullif(btrim(coalesce(r->>'phone', '')), ''),
              nullif(btrim(coalesce(r->>'notes', '')), ''), v_tags, v_until, v_meta, 'pending')
      returning id into v_id;
    elsif p_commit and v_action = 'update' then
      -- Only what the file has a column for is changed.
      update persons p
         set display_name = v_name,
             surname = case when r ? 'surname' then btrim(coalesce(r->>'surname', '')) else p.surname end,
             email = case when r ? 'email' then nullif(btrim(coalesce(r->>'email', '')), '') else p.email end,
             phone = case when r ? 'phone' then nullif(btrim(coalesce(r->>'phone', '')), '') else p.phone end,
             notes = case when r ? 'notes' then nullif(btrim(coalesce(r->>'notes', '')), '') else p.notes end,
             tags = case when r ? 'tags' then v_tags else p.tags end,
             valid_until = case when r ? 'valid_until' then v_until else p.valid_until end,
             metadata = p.metadata || v_meta
       where p.id = v_id;
    end if;
    if p_commit and v_action <> 'error' and cardinality(v_lists) > 0 then
      insert into watchlist_members (watchlist_id, person_id, tenant_id)
      select l, v_id, p_tenant from unnest(v_lists) l
      on conflict do nothing;
    end if;

    out_rows := out_rows || jsonb_build_object(
      'row', i, 'action', v_action, 'name', v_name, 'external_id', v_ext,
      'person_id', v_id, 'errors', to_jsonb(errs));
  end loop;

  return jsonb_build_object('committed', coalesce(p_commit, false), 'created', n_created, 'updated', n_updated,
                            'failed', n_failed, 'rows', out_rows);
end $$;

-- ── Who may call what ────────────────────────────────────────────────────────

revoke all on function public.enrolment_settings_set(text, boolean) from public, anon;
revoke all on function public.person_review(uuid, boolean, text) from public, anon;
revoke all on function public.template_update_review(uuid, boolean) from public, anon;
revoke all on function public.enrolment_reviews(text) from public, anon;
revoke all on function public.enrollment_image_quality_set(uuid, jsonb) from public, anon;
revoke all on function public.person_history(uuid, integer) from public, anon;
revoke all on function public.persons_import(text, jsonb, boolean) from public, anon;
revoke all on function public.person_watchlists_at(uuid, uuid) from public, anon;
grant execute on function public.enrolment_settings_set(text, boolean) to authenticated, service_role;
grant execute on function public.person_review(uuid, boolean, text) to authenticated, service_role;
grant execute on function public.template_update_review(uuid, boolean) to authenticated, service_role;
grant execute on function public.enrolment_reviews(text) to authenticated, service_role;
grant execute on function public.enrollment_image_quality_set(uuid, jsonb) to authenticated, service_role;
grant execute on function public.person_history(uuid, integer) to authenticated, service_role;
grant execute on function public.persons_import(text, jsonb, boolean) to authenticated, service_role;
grant execute on function public.person_watchlists_at(uuid, uuid) to authenticated, service_role;
