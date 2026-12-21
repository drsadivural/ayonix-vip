-- Event faces: the face template of each recognition event, so that Event
-- History can match past events again against the people enrolled now
-- (Rescan) and find the events a face appears in (Search by photo).
--
-- An event's own result is never changed: a rescan's match is recorded here,
-- beside it, and the console shows both. The templates stay on the server:
-- the console may read what a rescan found, never a template (column grants
-- below). gateway-api writes the rows: a template as a device's face comes in,
-- and, for older events and the webcam's, when an event is rescanned (from its
-- photo).

create table if not exists public.event_faces (
  event_id uuid primary key references public.verification_logs(id) on delete cascade,
  tenant_id text not null,
  -- The engine the template was made with (as face_embeddings.model_version),
  -- and its calibration for this face (the engine's per-probe parameters).
  model_version text,
  embedding real[],
  calibration jsonb,
  -- Why there is no template: the event kept no photo, or no face was found in it.
  missing text check (missing in ('no_photo', 'no_face')),
  -- The last rescan: who it found (nobody: null), how surely, and when.
  rematch_person_id uuid references public.persons(id) on delete set null,
  rematch_confidence real,
  rematch_cosine real,
  rematched_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint event_faces_template_or_reason check (embedding is not null or missing is not null),
  -- As face_embeddings: a template that is not finite, or all zeros, would
  -- compare as NaN and match every face. CASE: the cast must not run first.
  constraint event_faces_comparable check (
    case
      when embedding is null then true
      when cardinality(embedding) = 0 then false
      when embedding && array['NaN', 'Infinity', '-Infinity']::real[] then false
      else extensions.vector_norm(embedding::extensions.vector) > 0
    end
  )
);

create index if not exists event_faces_tenant_model on public.event_faces (tenant_id, model_version);

alter table public.event_faces enable row level security;

drop policy if exists event_faces_read on public.event_faces;
create policy event_faces_read on public.event_faces
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) or public.is_platform_admin(auth.uid()));

-- What the console may read: a rescan's result, not the template.
revoke all on public.event_faces from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on public.event_faces from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on public.event_faces from authenticated';
    execute 'grant select (event_id, tenant_id, model_version, missing, rematch_person_id, rematch_confidence, '
      || 'rematch_cosine, rematched_at, created_at, updated_at) on public.event_faces to authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant all on public.event_faces to service_role';
  end if;
end $$;

-- ── The events a rescan takes, newest first, a page at a time ──
-- scope: 'unknown' (the events that matched nobody), 'all', or 'unindexed'
-- (the events with no face template yet: those a search by photo cannot see).
-- The page after (p_after_created, p_after_id); a period of created_at.
create or replace function public.event_rescan_queue(
  p_tenant_id text, p_scope text, p_since timestamptz, p_until timestamptz,
  p_after_created timestamptz, p_after_id uuid, p_limit integer default 8)
returns table(id uuid, created_at timestamptz, person_id uuid, thumbnail_url text, metadata jsonb)
language sql
stable
security definer
set search_path = public
as $$
  select v.id, v.created_at, v.person_id, v.thumbnail_url, v.metadata
  from public.verification_logs v
  where v.tenant_id = p_tenant_id
    and (p_since is null or v.created_at >= p_since)
    and (p_until is null or v.created_at < p_until)
    and (p_after_created is null or (v.created_at, v.id) < (p_after_created, coalesce(p_after_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
    and case p_scope
      when 'unknown' then v.person_id is null
      when 'unindexed' then not exists (select 1 from public.event_faces f where f.event_id = v.id)
      else true
    end
  order by v.created_at desc, v.id desc
  limit greatest(1, least(coalesce(p_limit, 8), 50));
$$;

create or replace function public.event_rescan_count(p_tenant_id text, p_scope text, p_since timestamptz, p_until timestamptz)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select count(*)
  from public.verification_logs v
  where v.tenant_id = p_tenant_id
    and (p_since is null or v.created_at >= p_since)
    and (p_until is null or v.created_at < p_until)
    and case p_scope
      when 'unknown' then v.person_id is null
      when 'unindexed' then not exists (select 1 from public.event_faces f where f.event_id = v.id)
      else true
    end;
$$;

-- ── Search by photo ──
-- The events whose face is at least p_threshold (cosine) like the probe's,
-- most alike first: among the templates of the probe's engine, in a period.
create or replace function public.search_event_faces(
  p_tenant_id text, p_embedding real[], p_model_version text, p_threshold real,
  p_limit integer default 100, p_since timestamptz default null, p_until timestamptz default null)
returns table(event_id uuid, cosine real)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  q extensions.vector := public.face_vector(p_embedding);
begin
  if q is null then
    return;
  end if;
  return query
  select s.event_id, s.cos
  from (
    select f.event_id, (1 - (f.embedding::extensions.vector operator(extensions.<=>) q))::real as cos
    from public.event_faces f
    join public.verification_logs v on v.id = f.event_id
    where f.tenant_id = p_tenant_id
      and f.model_version = p_model_version
      and f.embedding is not null
      and cardinality(f.embedding) = extensions.vector_dims(q)
      and (p_since is null or v.created_at >= p_since)
      and (p_until is null or v.created_at < p_until)
  ) s
  where s.cos >= p_threshold
  order by s.cos desc
  limit greatest(1, least(coalesce(p_limit, 100), 500));
end;
$$;

-- How much of a period a search by photo sees: its events, and those with a
-- template of this engine.
create or replace function public.event_search_coverage(
  p_tenant_id text, p_model_version text, p_since timestamptz, p_until timestamptz)
returns table(total bigint, indexed bigint)
language sql
stable
security definer
set search_path = public
as $$
  select count(*),
         count(*) filter (where f.embedding is not null and f.model_version = p_model_version)
  from public.verification_logs v
  left join public.event_faces f on f.event_id = v.id
  where v.tenant_id = p_tenant_id
    and (p_since is null or v.created_at >= p_since)
    and (p_until is null or v.created_at < p_until);
$$;

-- Only the functions (the service role) call these: they take any company's id.
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.event_rescan_queue(text, text, timestamptz, timestamptz, timestamptz, uuid, integer)',
    'public.event_rescan_count(text, text, timestamptz, timestamptz)',
    'public.search_event_faces(text, real[], text, real, integer, timestamptz, timestamptz)',
    'public.event_search_coverage(text, text, timestamptz, timestamptz)'
  ] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke execute on function %s from authenticated', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', fn);
    end if;
  end loop;
end $$;

-- The console reads event_faces through the events' select (PostgREST).
notify pgrst, 'reload schema';
