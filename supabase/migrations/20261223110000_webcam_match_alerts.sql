-- Alerts for matches made with the console's own webcam, too.
--
-- The console's Live Recognition page records a match it makes with the
-- browser's webcam without a camera (camera_id is null; metadata says
-- source 'webcam' and camera_name 'Local Webcam'). Sightings without a camera
-- raised no alert, so a match there never reached the Alerts page. Now it
-- does, like a camera's: someone on the watchlist raises the watchlist match,
-- anyone else their visit's person alert, at "Local Webcam". A search by
-- photo through the API (no camera, no webcam) is not a sighting and still
-- raises none, nor does a 1:1 check or an unknown face.

create or replace function public.alerts_on_sighting()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_person text;
  v_watched boolean;
  v_camera text;
  v_gateway text;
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
        'camera_name', coalesce(v_camera, new.metadata->>'camera_name'),
        'gateway_name', coalesce(v_gateway, new.metadata->>'device_name'),
        'thumbnail_url', new.thumbnail_url,
        'thumbnail_path', new.metadata->>'thumbnail_path')),
      new.camera_id, null, new.person_id, new.id, new.confidence);
  exception when others then
    raise warning 'alerts: sighting %: %', new.id, sqlerrm;
  end;
  return null;
end $$;

revoke all on function public.alerts_on_sighting() from public, anon, authenticated;
