-- An exported incident says how each linked match stands now.
--
-- A link keeps a snapshot of its event as it read when it was linked, and the
-- export carried only that: a match confirmed or rejected afterwards still
-- read "unverified" in the exported report. The export now also carries the
-- current verdict on each linked event (who, when, the note), under
-- "reviews". Everything else in the document is as before.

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
    'reviews', coalesce((select jsonb_agg(jsonb_build_object(
                                   'event_id', r.event_id, 'status', r.status, 'note', r.note,
                                   'reviewer_name', r.reviewer_name, 'reviewed_at', r.reviewed_at) order by r.reviewed_at)
                           from public.event_reviews r
                          where r.event_id in (select l.event_id from public.incident_links l
                                                where l.incident_id = i.id and l.kind = 'event')), '[]'::jsonb),
    'exported_at', now(),
    'exported_by', (select coalesce(nullif(full_name, ''), email) from public.profiles where id = auth.uid()))
    into v_doc;
  perform public.audit_record(i.tenant_id, 'evidence.exported', 'incident', i.id::text, i.number,
                              jsonb_build_object('format', p_format,
                                                 'files', jsonb_array_length(v_doc->'evidence')));
  return v_doc;
end $$;
