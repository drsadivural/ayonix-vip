-- Investigation: a sighting that a rescan tied to the person searched for
-- shows the score of that rescan.
--
-- investigation_person_events returns two kinds of sighting: events that
-- recognised the person when they were recorded, and events a later rescan
-- matched to the person. For the second kind it returned the event's
-- original score, which belongs to whoever (or nobody) the event recognised
-- at the time. The filter by minimum score already used the rescan's score;
-- now the row shows the same number. Nothing else changes.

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
    select r.event_id, r.created_at, r.matched,
           -- A sighting found by a rescan shows the rescan's score for this
           -- person, not the score the event had when it was recorded (which
           -- was for somebody else, or for nobody).
           case when r.event_id = any(v_rescans)
                then coalesce((select ef.rematch_confidence from public.event_faces ef
                                where ef.event_id = r.event_id and ef.rematch_person_id = p_person
                                order by ef.rematch_confidence desc nulls last limit 1), r.similarity)
                else r.similarity end::real,
           r.person_id, r.person_name, r.on_watchlist,
           r.camera_id, r.camera_name, r.site_id, r.site_name, r.floor_id, r.floor_name,
           r.thumbnail_url, r.quality,
           r.review_status, r.reviewed_by, r.reviewed_at, r.review_note,
           r.incident_ids,
           case when r.event_id = any(v_rescans) then 'rescan' else 'event' end
      from public.investigation_rows(p_tenant, v_ids) r
     order by r.created_at desc;
end $$;
