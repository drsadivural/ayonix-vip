-- Each face template remembers the enrolment photo it was made from, and is
-- deleted with that photo.
--
-- Removing a photo in the person editor deleted the picture and its row but
-- not the template made from it, so the person was still recognised from that
-- face. Removing a photo that batch enrolment had merged into the wrong person
-- (a twin, say) did not undo the merge. Nothing tied a template to its photo,
-- so nothing could find it.
--
-- The key includes the person, so a template can only point at a photo of the
-- same person. ON UPDATE CASCADE means a photo moved to someone else takes its
-- template along. Templates with no photo (enrolled through the API, or before
-- this) keep a null link and are unaffected.

create unique index if not exists enrollment_images_id_person_key
  on public.enrollment_images (id, person_id);

alter table public.face_embeddings
  add column if not exists enrollment_image_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'face_embeddings_enrollment_image_fkey') then
    alter table public.face_embeddings
      add constraint face_embeddings_enrollment_image_fkey
      foreign key (enrollment_image_id, person_id)
      references public.enrollment_images (id, person_id)
      on delete cascade on update cascade;
  end if;
end $$;

create index if not exists face_embeddings_enrollment_image_id_idx
  on public.face_embeddings (enrollment_image_id);

-- Link the templates that already exist. Every enrolment path so far stored a
-- photo and made its template within a second of it (batch enrolment: 0.25 s
-- apart). Within each person, the n-th photo is paired with the n-th template
-- in time, but only for people whose photos and templates pair up one to one
-- and where every pair is less than 30 s apart. Anyone else is left unlinked
-- rather than guessed at: for example, someone enrolled from several faces
-- with only the best one stored as a photo.
do $$
declare
  linked integer;
  left_unlinked integer;
begin
  with photos as (
    select id, person_id, created_at,
           row_number() over (partition by person_id order by created_at, id) as n,
           count(*) over (partition by person_id) as total
    from public.enrollment_images
  ), templates as (
    select id, person_id, created_at,
           row_number() over (partition by person_id order by created_at, id) as n,
           count(*) over (partition by person_id) as total
    from public.face_embeddings
  ), pairs as (
    select t.id as template_id, p.id as photo_id, t.person_id,
           abs(extract(epoch from t.created_at - p.created_at)) as gap
    from templates t
    join photos p on p.person_id = t.person_id and p.n = t.n and p.total = t.total
  ), people as (
    select person_id from pairs group by person_id having max(gap) < 30
  )
  update public.face_embeddings fe
     set enrollment_image_id = pairs.photo_id
    from pairs
    join people using (person_id)
   where fe.id = pairs.template_id
     and fe.enrollment_image_id is null;
  get diagnostics linked = row_count;

  select count(*) into left_unlinked from public.face_embeddings where enrollment_image_id is null;
  raise notice 'linked % face template(s) to the photo each was made from; % left without a photo link', linked, left_unlinked;
end $$;
