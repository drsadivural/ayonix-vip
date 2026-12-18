-- Templates for the devices' face engine.
--
-- An AI box or NVR without an engine of its own makes face templates with
-- its built-in one (ArcFace: gateway/service/edge/engine_local.py), for the
-- feature extraction and face recognition modes. Those templates can only be
-- compared with templates of the same engine, so the server keeps one of
-- that engine for every enrolment photo, beside its own engine's: made from
-- the stored photo by the server's own copy of the engine
-- (inference-server/app/device_templates.py, the ayonix-device-templates
-- service), never taken from a device. Each is linked to its photo, so
-- deleting the photo deletes it too.
--
-- These functions are the server's only: through the API they would let
-- anyone read photo paths or write templates into another company's gallery.

-- Photos whose face could not be read (no face found, a damaged file): not
-- tried again for a day, so they do not hold up the rest.
create table if not exists public.device_template_gaps (
  enrollment_image_id uuid not null references public.enrollment_images(id) on delete cascade,
  model_version text not null,
  reason text,
  noted_at timestamptz not null default now(),
  primary key (enrollment_image_id, model_version)
);
alter table public.device_template_gaps enable row level security;

-- Enrolment photos with no template of this engine yet, oldest first.
create or replace function public.device_templates_missing(p_model_version text, p_limit integer default 25)
returns table(photo_id uuid, tenant_id text, person_id uuid, image_url text)
language sql
stable
security definer
set search_path = public
as $$
  select ei.id, ei.tenant_id, ei.person_id, ei.image_url
  from public.enrollment_images ei
  where not exists (
          select 1 from public.face_embeddings fe
          where fe.enrollment_image_id = ei.id and fe.model_version = p_model_version)
    and not exists (
          select 1 from public.device_template_gaps g
          where g.enrollment_image_id = ei.id and g.model_version = p_model_version
            and g.noted_at > now() - interval '1 day')
  order by ei.created_at, ei.id
  limit greatest(1, least(coalesce(p_limit, 25), 200));
$$;

-- One template for one photo, once: a second call for the same photo and
-- engine (two keepers, a retry) adds nothing. True when it was added.
create or replace function public.add_device_template(p_photo_id uuid, p_model_version text, p_embedding real[])
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  photo record;
begin
  if p_model_version is null or p_embedding is null or cardinality(p_embedding) < 64 then
    raise exception 'a template needs its engine and at least 64 values' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('device-template:' || p_photo_id::text || ':' || p_model_version));
  select ei.id, ei.tenant_id, ei.person_id into photo from public.enrollment_images ei where ei.id = p_photo_id;
  if not found then
    return false;   -- deleted meanwhile
  end if;
  if exists (select 1 from public.face_embeddings fe
             where fe.enrollment_image_id = p_photo_id and fe.model_version = p_model_version) then
    return false;
  end if;
  insert into public.face_embeddings (tenant_id, person_id, embedding, model_version, enrollment_image_id)
  values (photo.tenant_id, photo.person_id, p_embedding, p_model_version, p_photo_id);
  delete from public.device_template_gaps
  where enrollment_image_id = p_photo_id and model_version = p_model_version;
  return true;
end;
$$;

create or replace function public.note_device_template_gap(p_photo_id uuid, p_model_version text, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.enrollment_images where id = p_photo_id) then
    insert into public.device_template_gaps (enrollment_image_id, model_version, reason)
    values (p_photo_id, p_model_version, left(coalesce(p_reason, ''), 300))
    on conflict (enrollment_image_id, model_version)
      do update set reason = excluded.reason, noted_at = now();
  end if;
end;
$$;

-- Where each company stands: its photos, and how many have no template of
-- this engine (still to be made, or with no readable face).
create or replace function public.device_template_progress(p_tenant_id text, p_model_version text)
returns table(photos bigint, missing bigint, unreadable bigint)
language sql
stable
security definer
set search_path = public
as $$
  select
    count(*),
    count(*) filter (where not exists (
      select 1 from public.face_embeddings fe
      where fe.enrollment_image_id = ei.id and fe.model_version = p_model_version)),
    count(*) filter (where exists (
      select 1 from public.device_template_gaps g
      where g.enrollment_image_id = ei.id and g.model_version = p_model_version))
  from public.enrollment_images ei
  where ei.tenant_id = p_tenant_id;
$$;

-- identify_face, among one engine's templates only (a device's template is
-- compared with the gallery templates of its own engine).
create or replace function public.identify_face_version(
  p_tenant_id text, p_embedding real[], p_model_version text, p_threshold real default 0.6, p_limit integer default 5)
returns table(person_id uuid, display_name text, tags text[], confidence real)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  q extensions.vector := public.face_vector(p_embedding);
begin
  if not public.caller_can_access_tenant(p_tenant_id) then
    raise exception 'not allowed to search this tenant' using errcode = 'insufficient_privilege';
  end if;
  if q is null then
    return;
  end if;
  return query
  select b.person_id, p.display_name, p.tags::text[], b.confidence
  from (
    select distinct on (s.person_id) s.person_id, s.confidence
    from (
      select fe.person_id,
             (1 - (fe.embedding::extensions.vector operator(extensions.<=>) q))::real as confidence
      from public.face_embeddings fe
      where fe.tenant_id = p_tenant_id
        and fe.model_version = p_model_version
        and cardinality(fe.embedding) = extensions.vector_dims(q)
    ) s
    where s.confidence >= p_threshold
    order by s.person_id, s.confidence desc
  ) b
  join public.persons p on p.id = b.person_id and p.tenant_id = p_tenant_id
  order by b.confidence desc
  limit p_limit;
end;
$function$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.device_templates_missing(text, integer)',
    'public.add_device_template(uuid, text, real[])',
    'public.note_device_template_gap(uuid, text, text)',
    'public.device_template_progress(text, text)',
    'public.identify_face_version(text, real[], text, real, integer)'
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

create index if not exists face_embeddings_photo_version_idx
  on public.face_embeddings (enrollment_image_id, model_version);
