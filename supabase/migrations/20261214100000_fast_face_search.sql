-- Face search in C: pgvector's cosine distance instead of a PL/pgSQL loop.
--
-- identify_face compared the probe with every template in the company by
-- calling cosine_similarity, a PL/pgSQL loop over each template's 512 (ArcFace)
-- or 1536 (Ayonix) numbers, twice per row. With 1,060 people that took about
-- 230 ms per search on a fast x86 core, and several times that on the ARM
-- server, where the webcam loop searches several times a second. pgvector, part
-- of the Supabase Postgres image, computes the same cosine in C: about 9 ms
-- for 1,060 people, with the same ranking and the same scores (to 1e-7).
--
-- Two behaviour changes come with it, both fixes:
--
--  * identify_face returns each person once, with their best template. It
--    returned one row per template, so a person enrolled from three photos
--    could fill the whole top three.
--  * A template holding NaN or Infinity, or all zeros, matched every probe:
--    its cosine is NaN, and Postgres orders NaN above every number, so
--    "NaN >= threshold" is true. Such templates are deleted here (they can
--    never be compared honestly) and refused from now on.
--
-- The signatures do not change, so the edge functions and the console call
-- them as before.

create extension if not exists vector with schema extensions;

-- A template as a pgvector value, or NULL when it cannot be compared: empty,
-- not finite, or all zeros.
create or replace function public.face_vector(e real[])
returns extensions.vector
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when e is null or cardinality(e) = 0 then null
    when e && array['NaN', 'Infinity', '-Infinity']::real[] then null
    when extensions.vector_norm(e::extensions.vector) = 0 then null
    else e::extensions.vector
  end
$$;

do $$
declare
  nonfinite integer;
  zero integer;
begin
  delete from public.face_embeddings
  where embedding && array['NaN', 'Infinity', '-Infinity']::real[];
  get diagnostics nonfinite = row_count;
  -- Separately: the cast below would fail on the rows just deleted.
  delete from public.face_embeddings
  where cardinality(embedding) > 0
    and extensions.vector_norm(embedding::extensions.vector) = 0;
  get diagnostics zero = row_count;
  if nonfinite + zero > 0 then
    raise notice 'removed % face template(s) that matched every face (% not finite, % all zeros)', nonfinite + zero, nonfinite, zero;
  end if;
end;
$$;

-- CASE, not AND: the cast must not run on a value the earlier branch refuses.
alter table public.face_embeddings
  add constraint face_embeddings_comparable check (
    case
      when embedding is null or cardinality(embedding) = 0 then true
      when embedding && array['NaN', 'Infinity', '-Infinity']::real[] then false
      else extensions.vector_norm(embedding::extensions.vector) > 0
    end
  );

create or replace function public.cosine_similarity(a real[], b real[])
returns real
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when public.face_vector(a) is null or public.face_vector(b) is null then 0::real
    when cardinality(a) <> cardinality(b) then 0::real
    else (1 - (a::extensions.vector operator(extensions.<=>) b::extensions.vector))::real
  end
$$;

create or replace function public.identify_face(p_tenant_id text, p_embedding real[], p_threshold real default 0.6, p_limit integer default 5)
 returns table(person_id uuid, display_name text, tags text[], confidence real)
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
  select b.person_id, p.display_name, p.tags::text[], b.confidence
  from (
    select distinct on (s.person_id) s.person_id, s.confidence
    from (
      select fe.person_id,
             (1 - (fe.embedding::extensions.vector operator(extensions.<=>) q))::real as confidence
      from public.face_embeddings fe
      where fe.tenant_id = p_tenant_id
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
    select max((1 - (fe.embedding::extensions.vector operator(extensions.<=>) q))::real)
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
