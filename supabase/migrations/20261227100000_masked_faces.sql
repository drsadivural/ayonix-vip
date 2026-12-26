-- Masked faces: an enrolment photo is also matched as a masked and as a
-- visor-cut version of itself, when the face being identified is occluded.
--
-- A face in a mask, or with a cap, visor or window edge cutting across the
-- eyes, is a poor likeness of the person's enrolment photo, which shows the
-- whole face: half of what the engine compares is hidden on one side only.
-- The Ayonix SDK (README "First visits: occlusion variants of the card",
-- 1.6.0) therefore also stores two synthetic versions of each enrolment
-- photo, made from the eye positions the engine finds (its occlusion.py): a
-- masked one and a visor-cut one. The engine host makes them (/variants) and
-- verification-api stores them here.
--
-- The rule, as the SDK applies it:
--   * the engine measures how occluded the face being identified looks (its
--     occlusion index, against 500 reference ID photos); only past the
--     profile's line (occ_tau) is the face treated as occluded, and nothing
--     changes for any other face;
--   * an occluded face is scored against a template that holds only its
--     enrolment photo (no learned camera faces) as the best of the photo and
--     its two versions (a version's score lowered by occ_delta), against the
--     occluded-face gate (thr_1to1_occ), which is fitted so occluded faces
--     keep the false-match rate the plain rule gives them;
--   * templates that have learned camera faces are scored as before: those
--     faces already show how the person looks to the cameras, masks included.
--
-- Measured by the vendor on port-gate data (1,001 held-out drivers, first
-- visits): genuine rejections at FMR 1e-5 0.90% -> 0.46%, false-match rate
-- unchanged. On masked phone photos of the general public (halfFace) the
-- vendor measured less: the occluded rule then lands where the plain rule
-- one step looser does (FNMR 9.0% -> 5.6%, the false-match rate 1.2e-4 ->
-- 3.5e-4), so this does not loosen the gate further: callers use the
-- occluded gate at the same false-match rate as the plain one, never lower.
--
-- identify_face reports an occluded face's scores on the plain scale (less
-- the gap between the two gates), as it does learned templates' (less their
-- shift), so one threshold, one ranking and one calibration serve every
-- face; `reference` says what matched: the photo, a learned template, or the
-- masked or visor-cut version.

create table if not exists public.face_variants (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  face_embedding_id uuid not null references public.face_embeddings(id) on delete cascade,
  person_id uuid not null references public.persons(id) on delete cascade,
  kind text not null check (kind in ('mask', 'visor')),
  embedding real[] not null,
  model_version text not null,
  created_at timestamptz not null default now(),
  unique (face_embedding_id, kind),
  -- CASE, not AND: the cast must not run on a value the earlier branch refuses.
  constraint face_variants_comparable check (
    case
      when embedding is null or cardinality(embedding) = 0 then false
      when embedding && array['NaN', 'Infinity', '-Infinity']::real[] then false
      else extensions.vector_norm(embedding::extensions.vector) > 0
    end
  )
);

create index if not exists face_variants_tenant_idx on public.face_variants (tenant_id);

-- When the engine last made (or tried to make) a template's versions: a photo
-- whose face it cannot place the eyes on is not tried again and again.
alter table public.face_embeddings add column if not exists variants_at timestamptz;

-- An event's face: how occluded it looked to the engine, so a rescan treats
-- a masked face as one.
alter table public.event_faces add column if not exists occlusion jsonb;

alter table public.face_variants enable row level security;
drop policy if exists face_variants_read on public.face_variants;
create policy face_variants_read on public.face_variants
  for select to authenticated using (public.caller_can_access_tenant(tenant_id));

-- Each person's best template for a face, as identify_face and
-- identify_face_version return them (see the top of this file). Internal: the
-- two callers check that the caller may search the tenant.
create or replace function public.face_match_scores(
  p_tenant_id text, q extensions.vector, p_model_version text,
  p_threshold real, p_limit integer,
  p_occluded boolean, p_threshold_occ real, p_occ_delta real)
returns table(person_id uuid, display_name text, tags text[], confidence real, cosine real,
              template_id uuid, learned boolean, reference text)
language sql
stable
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
  order by bs.score desc
  limit p_limit
$$;

revoke all on function public.face_match_scores(text, extensions.vector, text, real, integer, boolean, real, real)
  from public, anon, authenticated;

drop function if exists public.identify_face(text, real[], real, integer);
drop function if exists public.identify_face(text, real[], real, integer, boolean, real, real);
create function public.identify_face(
  p_tenant_id text, p_embedding real[], p_threshold real default 0.6, p_limit integer default 5,
  p_occluded boolean default false, p_threshold_occ real default null, p_occ_delta real default 0)
returns table(person_id uuid, display_name text, tags text[], confidence real, cosine real,
              template_id uuid, learned boolean, reference text)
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
  select * from public.face_match_scores(
    p_tenant_id, q, null, p_threshold, p_limit, p_occluded, p_threshold_occ, p_occ_delta);
end;
$function$;

drop function if exists public.identify_face_version(text, real[], text, real, integer);
drop function if exists public.identify_face_version(text, real[], text, real, integer, boolean, real, real);
create function public.identify_face_version(
  p_tenant_id text, p_embedding real[], p_model_version text, p_threshold real default 0.6,
  p_limit integer default 5,
  p_occluded boolean default false, p_threshold_occ real default null, p_occ_delta real default 0)
returns table(person_id uuid, display_name text, tags text[], confidence real, cosine real,
              template_id uuid, learned boolean, reference text)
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
  select * from public.face_match_scores(
    p_tenant_id, q, p_model_version, p_threshold, p_limit, p_occluded, p_threshold_occ, p_occ_delta);
end;
$function$;

-- Templates still waiting for their masked and visor-cut versions: made by
-- the engine from the enrolment photo the template came from (so only
-- templates linked to a stored photo, and not yet tried), for the console's
-- "Prepare for masked faces" and verification-api's step after enrolment.
-- `remaining` counts them all, `with_variants` the templates that have them.
create or replace function public.templates_without_variants(p_tenant_id text, p_model_version text, p_limit integer default 10)
returns table(template_id uuid, person_id uuid, enrollment_image_id uuid, image_url text,
              remaining bigint, with_variants bigint, templates bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select fe.id, fe.person_id, fe.enrollment_image_id, fe.variants_at, fe.created_at
    from public.face_embeddings fe
    where fe.tenant_id = p_tenant_id
      and fe.model_version = p_model_version
  ),
  todo as (
    select m.id, m.person_id, m.enrollment_image_id, ei.image_url, m.created_at
    from mine m
    join public.enrollment_images ei on ei.id = m.enrollment_image_id and ei.tenant_id = p_tenant_id
    where m.variants_at is null
  ),
  counts as (
    select (select count(*) from todo) as remaining,
           (select count(distinct fv.face_embedding_id) from public.face_variants fv
              join mine m on m.id = fv.face_embedding_id) as with_variants,
           (select count(*) from mine) as templates
  )
  select t.id, t.person_id, t.enrollment_image_id, t.image_url, c.remaining, c.with_variants, c.templates
  from counts c
  left join lateral (select * from todo order by todo.created_at desc limit greatest(0, p_limit)) t on true
$$;

revoke all on function public.templates_without_variants(text, text, integer) from public, anon, authenticated;

-- Learning from a face matched through a masked or visor-cut version: the
-- capture is anchored to that version of the photo (p_min_variant, a cosine)
-- when it is not alike enough with the photo itself, or a person in a mask
-- could never be learned. Otherwise as before (20261222100000_learned_faces).
drop function if exists public.learn_face_capture(text, uuid, real[], text, real[], real, integer, integer, uuid, uuid, text, real, real, real);
drop function if exists public.learn_face_capture(text, uuid, real[], text, real[], real, integer, integer, uuid, uuid, text, real, real, real, real);
create function public.learn_face_capture(
  p_tenant_id text,
  p_template_id uuid,
  p_embedding real[],
  p_model_version text,
  p_weights real[],
  p_shift real,
  p_keep integer,
  p_gap_seconds integer,
  p_camera_id uuid,
  p_event_id uuid,
  p_photo_path text,
  p_cosine real,
  p_confidence real,
  p_min_card real default 0,
  p_min_variant real default null)
returns table(learned boolean, captures integer, reason text)
language plpgsql
volatile
security definer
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
    select count(*)::integer into n from face_captures where face_embedding_id = p_template_id;
    return query select false, n, 'not alike enough with the enrolment photo'::text;
    return;
  end if;

  select c.id, c.created_at, c.confidence into newest
  from face_captures c
  where c.face_embedding_id = p_template_id
  order by c.created_at desc, c.id desc
  limit 1;
  if newest.id is not null and newest.created_at > now() - make_interval(secs => greatest(p_gap_seconds, 0)) then
    if p_confidence <= newest.confidence then
      select count(*)::integer into n from face_captures where face_embedding_id = p_template_id;
      return query select false, n, 'learned from this visit already'::text;
      return;
    end if;
    delete from face_captures where id = newest.id;
  end if;

  if t.card_embedding is null then
    update face_embeddings set card_embedding = t.embedding where id = p_template_id;
  end if;
  insert into face_captures (tenant_id, face_embedding_id, person_id, embedding, model_version,
                             camera_id, event_id, photo_path, cosine, confidence)
  values (p_tenant_id, p_template_id, t.person_id, p_embedding, p_model_version,
          p_camera_id, p_event_id, p_photo_path, p_cosine, p_confidence);
  delete from face_captures
  where id in (
    select c.id from face_captures c
    where c.face_embedding_id = p_template_id
    order by c.created_at desc, c.id desc
    offset greatest(p_keep, 1)
  );
  select count(*)::integer into n from face_captures where face_embedding_id = p_template_id;
  update face_embeddings
     set embedding = public.learned_template(p_template_id, p_weights),
         score_shift = greatest(coalesce(p_shift, 0), 0),
         learned_at = now()
   where id = p_template_id;
  return query select true, n, null::text;
end;
$$;

-- As before (20261222100000_learned_faces): learning and the device-only
-- search are the server's (service role) alone. Their signatures changed, so
-- the grants are set again.
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.learn_face_capture(text, uuid, real[], text, real[], real, integer, integer, uuid, uuid, text, real, real, real, real)',
    'public.identify_face_version(text, real[], text, real, integer, boolean, real, real)'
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
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.face_match_scores(text, extensions.vector, text, real, integer, boolean, real, real) to service_role';
    execute 'grant execute on function public.templates_without_variants(text, text, integer) to service_role';
  end if;
end $$;
