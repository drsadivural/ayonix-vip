-- Learned faces: a person's template learns how the company's cameras see them.
--
-- An enrolment photo (a passport or ID picture: frontal, evenly lit, sharp)
-- is a poor likeness of the same person under a ceiling camera, looking
-- down, washed out by a window, half blurred by walking. Once a camera face
-- has matched them surely, that face is the best guide to how the same
-- camera will see them next time. This is the Ayonix SDK's template updating
-- (calibration.json "update"; README "Template updating"), validated by the
-- vendor on 24,000 gate passages replayed in time order: missed 1:N searches
-- 114 -> 24, wrong ones 15 -> 8.
--
-- The rule, as the SDK applies it:
--   * a sure match's face (a "capture") is kept with the template it matched,
--     the K most recent (K = 3);
--   * the template becomes the enrolment template and its captures fused per
--     network (the mean of each one's unit vector for that network, at the
--     network's weight in the template);
--   * such a template is scored `shift` lower (thr_upd less the 1e-5 gate,
--     0.0524 for the general profile), which keeps the false-match rate at
--     the enrolment-only level: identify ranks and calibrates it on the
--     enrolment-only scale.
--
-- What counts as a sure match is the caller's decision (gateway-api: a
-- camera match well above the strictest gate and clear of everyone else;
-- stricter than the SDK's 1:1 gate, since a camera claims no identity).
--
-- The enrolment template is kept (card_embedding) so the learned faces can be
-- forgotten: forget_learned_faces puts it back.

alter table public.face_embeddings
  add column if not exists card_embedding real[],
  add column if not exists score_shift real not null default 0,
  add column if not exists learned_at timestamptz;

create table if not exists public.face_captures (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  face_embedding_id uuid not null references public.face_embeddings(id) on delete cascade,
  person_id uuid not null references public.persons(id) on delete cascade,
  embedding real[] not null,
  model_version text not null,
  camera_id uuid references public.cameras(id) on delete set null,
  event_id uuid references public.verification_logs(id) on delete set null,
  -- The face's photo (the event's), in the enrollment-images bucket.
  photo_path text,
  cosine real not null,
  confidence real not null,
  created_at timestamptz not null default now()
);

create index if not exists face_captures_template_idx on public.face_captures (face_embedding_id, created_at desc);
create index if not exists face_captures_person_idx on public.face_captures (tenant_id, person_id, created_at desc);

alter table public.face_captures enable row level security;
drop policy if exists face_captures_read on public.face_captures;
create policy face_captures_read on public.face_captures
  for select to authenticated using (public.caller_can_access_tenant(tenant_id));

-- Per company: whether templates learn from camera matches (on unless turned
-- off; gateway-api writes it for administrators).
create table if not exists public.recognition_settings (
  tenant_id text primary key,
  learn_from_cameras boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

alter table public.recognition_settings enable row level security;
drop policy if exists recognition_settings_read on public.recognition_settings;
create policy recognition_settings_read on public.recognition_settings
  for select to authenticated using (public.caller_can_access_tenant(tenant_id));

-- A template's enrolment template and its captures as one (the SDK's rule,
-- as in fusion.py): `p_weights` holds each network's weight in the template
-- (its part is an equal share of the template); one network: {1}.
create or replace function public.learned_template(p_template_id uuid, p_weights real[])
returns real[]
language sql
stable
set search_path = ''
as $$
  with src as (
    select 0::bigint as vi, coalesce(fe.card_embedding, fe.embedding) as e
    from public.face_embeddings fe
    where fe.id = p_template_id
    union all
    select row_number() over (order by c.created_at, c.id), c.embedding
    from public.face_captures c
    where c.face_embedding_id = p_template_id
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

-- Keep a sure match's face with the template it matched, and fuse it in.
-- One capture per visit: within `p_gap_seconds` of the last one, a surer
-- face replaces it and a less sure one is not kept. The `p_keep` latest stay.
-- A face less alike with the enrolment template itself than `p_min_card`
-- (cosine) is not kept, however well it matched the learned template: what
-- a template learns stays anchored to the person enrolled, and cannot drift
-- from one face to the next towards somebody else.
create or replace function public.learn_face_capture(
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
  p_min_card real default 0)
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
  if (1 - (p_embedding::extensions.vector operator(extensions.<=>)
           coalesce(t.card_embedding, t.embedding)::extensions.vector)) < coalesce(p_min_card, 0) then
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

-- Forget what a person's templates learned: their enrolment templates back,
-- their captures gone. Administrators (and the service role) only.
create or replace function public.forget_learned_faces(p_person_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  tid text;
  n integer;
begin
  select p.tenant_id into tid from persons p where p.id = p_person_id;
  if tid is null then
    return 0;
  end if;
  if not public.caller_can_access_tenant(tid) then
    raise exception 'not allowed to change this company''s faces' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated')
     and not (public.is_platform_admin(auth.uid()) or public.has_role(auth.uid(), 'admin')) then
    raise exception 'only an administrator can make a person''s templates forget what they learned'
      using errcode = 'insufficient_privilege';
  end if;
  delete from face_captures where person_id = p_person_id;
  get diagnostics n = row_count;
  update face_embeddings
     set embedding = card_embedding, card_embedding = null, score_shift = 0, learned_at = null
   where person_id = p_person_id and card_embedding is not null;
  return n;
end;
$$;

-- Turn learning on or off for a company. Administrators (and the service role) only.
create or replace function public.set_learn_from_cameras(p_tenant_id text, p_on boolean)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  if not public.caller_can_access_tenant(p_tenant_id) then
    raise exception 'not allowed to change this company''s settings' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated')
     and not (public.is_platform_admin(auth.uid()) or public.has_role(auth.uid(), 'admin')) then
    raise exception 'only an administrator can change how faces are learned' using errcode = 'insufficient_privilege';
  end if;
  insert into recognition_settings (tenant_id, learn_from_cameras, updated_at, updated_by)
  values (p_tenant_id, p_on, now(), auth.uid())
  on conflict (tenant_id) do update
    set learn_from_cameras = excluded.learn_from_cameras, updated_at = now(), updated_by = excluded.updated_by;
  return p_on;
end;
$$;

-- Matching: a template that learned is scored `score_shift` lower (the SDK's
-- identify: ranked and calibrated on the enrolment-only scale). `confidence`
-- stays the score matched on (the cosine less the shift); `cosine` is the
-- plain one, `template_id` which template matched, `learned` whether it had.
drop function if exists public.identify_face(text, real[], real, integer);
create function public.identify_face(p_tenant_id text, p_embedding real[], p_threshold real default 0.6, p_limit integer default 5)
 returns table(person_id uuid, display_name text, tags text[], confidence real, cosine real, template_id uuid, learned boolean)
 language plpgsql
 stable security definer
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
  select b.person_id, p.display_name, p.tags::text[], b.score, b.cos, b.id, b.learned
  from (
    select distinct on (s.person_id) s.person_id, s.score, s.cos, s.id, s.learned
    from (
      select fe.person_id, fe.id, fe.card_embedding is not null as learned,
             (1 - (fe.embedding::extensions.vector operator(extensions.<=>) q))::real as cos,
             ((1 - (fe.embedding::extensions.vector operator(extensions.<=>) q)) - fe.score_shift)::real as score
      from public.face_embeddings fe
      where fe.tenant_id = p_tenant_id
        and cardinality(fe.embedding) = extensions.vector_dims(q)
    ) s
    where s.score >= p_threshold
    order by s.person_id, s.score desc
  ) b
  join public.persons p on p.id = b.person_id and p.tenant_id = p_tenant_id
  order by b.score desc
  limit p_limit;
end;
$function$;

drop function if exists public.identify_face_version(text, real[], text, real, integer);
create function public.identify_face_version(
  p_tenant_id text, p_embedding real[], p_model_version text, p_threshold real default 0.6, p_limit integer default 5)
returns table(person_id uuid, display_name text, tags text[], confidence real, cosine real, template_id uuid, learned boolean)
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
  select b.person_id, p.display_name, p.tags::text[], b.score, b.cos, b.id, b.learned
  from (
    select distinct on (s.person_id) s.person_id, s.score, s.cos, s.id, s.learned
    from (
      select fe.person_id, fe.id, fe.card_embedding is not null as learned,
             (1 - (fe.embedding::extensions.vector operator(extensions.<=>) q))::real as cos,
             ((1 - (fe.embedding::extensions.vector operator(extensions.<=>) q)) - fe.score_shift)::real as score
      from public.face_embeddings fe
      where fe.tenant_id = p_tenant_id
        and fe.model_version = p_model_version
        and cardinality(fe.embedding) = extensions.vector_dims(q)
    ) s
    where s.score >= p_threshold
    order by s.person_id, s.score desc
  ) b
  join public.persons p on p.id = b.person_id and p.tenant_id = p_tenant_id
  order by b.score desc
  limit p_limit;
end;
$function$;

create or replace function public.verify_face(p_tenant_id text, p_person_id uuid, p_embedding real[], p_threshold real default 0.6)
 returns table(matched boolean, confidence real, display_name text)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  q extensions.vector := public.face_vector(p_embedding);
  best_score real;
  p_name text;
begin
  if not public.caller_can_access_tenant(p_tenant_id) then
    raise exception 'not allowed to search this tenant' using errcode = 'insufficient_privilege';
  end if;

  select p.display_name into p_name from public.persons p where p.id = p_person_id and p.tenant_id = p_tenant_id;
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
$function$;

-- Learning and the device-only search are the server's (service role) alone;
-- forgetting is checked inside (administrators).
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.learn_face_capture(text, uuid, real[], text, real[], real, integer, integer, uuid, uuid, text, real, real, real)',
    'public.learned_template(uuid, real[])',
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
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function public.forget_learned_faces(uuid) from anon';
    execute 'revoke execute on function public.set_learn_from_cameras(text, boolean) from anon';
  end if;
end $$;
