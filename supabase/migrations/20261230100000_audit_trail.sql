-- A tamper-evident record of sensitive actions.
--
-- admin_audit_logs (the platform console's log) stays as it is. This is the
-- company's own record: who enrolled or deleted a person, searched by face,
-- changed a watchlist, exported evidence, verified a match, changed a role, a
-- setting or the licence. Rows are only ever added, and each carries a hash
-- of itself and of the row before it, so a row that is edited or removed
-- afterwards breaks the chain from that point on and audit_verify says where.
--
-- What this does and does not give: a database superuser can still rewrite
-- the whole chain. Evidence that it was not rewritten comes from keeping the
-- head (audit_head) somewhere else: on paper, in a ticket, in another system.
-- The console's Audit page shows the head for that purpose.
--
-- Never recorded: face templates, passwords, tokens, keys (audit_scrub).

create table if not exists public.audit_trail (
  tenant_id text not null,
  -- 1, 2, 3 ... within the company: a gap is a missing row.
  seq bigint not null,
  action text not null,
  entity_type text not null,
  entity_id text,
  summary text not null default '',
  details jsonb not null default '{}'::jsonb,
  actor_id uuid,
  actor_name text,
  actor_role text,
  created_at timestamptz not null default clock_timestamp(),
  prev_hash text not null,
  hash text not null,
  primary key (tenant_id, seq)
);
create index if not exists audit_trail_tenant_time_idx on public.audit_trail (tenant_id, created_at desc);
create index if not exists audit_trail_tenant_action_idx on public.audit_trail (tenant_id, action);
create index if not exists audit_trail_entity_idx on public.audit_trail (tenant_id, entity_type, entity_id);

-- Removes anything that must not be written down, at any depth: templates,
-- credentials, and long arrays of numbers whatever they are called.
create or replace function public.audit_scrub(p jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  k text;
  v jsonb;
  o jsonb := '{}'::jsonb;
begin
  if p is null then
    return '{}'::jsonb;
  end if;
  if jsonb_typeof(p) = 'array' then
    if jsonb_array_length(p) > 64 then
      return to_jsonb('[' || jsonb_array_length(p) || ' values not recorded]');
    end if;
    return coalesce((select jsonb_agg(public.audit_scrub(e)) from jsonb_array_elements(p) e), '[]'::jsonb);
  end if;
  if jsonb_typeof(p) <> 'object' then
    return p;
  end if;
  for k, v in select * from jsonb_each(p) loop
    if k ~* '(embedding|template|password|passwd|secret|token|api_?key|license_key|private|credential|authorization|ssh_host_key)' then
      o := o || jsonb_build_object(k, '[not recorded]');
    else
      o := o || jsonb_build_object(k, public.audit_scrub(v));
    end if;
  end loop;
  return o;
end $$;

-- What a row's hash covers: everything in it, and the hash before it.
create or replace function public.audit_row_hash(
  p_prev text, p_tenant text, p_seq bigint, p_action text, p_entity_type text, p_entity_id text,
  p_summary text, p_details jsonb, p_actor uuid, p_actor_name text, p_actor_role text, p_at timestamptz
) returns text
language sql immutable
set search_path = public
as $$
  select encode(sha256(convert_to(concat_ws(E'\x1f',
    p_prev, p_tenant, p_seq::text, p_action, p_entity_type, coalesce(p_entity_id, ''), p_summary,
    p_details::text, coalesce(p_actor::text, ''), coalesce(p_actor_name, ''), coalesce(p_actor_role, ''),
    to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')), 'UTF8')), 'hex');
$$;

-- Adds a row. The only way in: the table takes no insert from the API.
create or replace function public.audit_record(
  p_tenant text,
  p_action text,
  p_entity_type text,
  p_entity_id text default null,
  p_summary text default '',
  p_details jsonb default '{}'::jsonb
) returns bigint
language plpgsql security definer
set search_path = public
as $$
declare
  v_seq bigint;
  v_prev text;
  v_uid uuid := auth.uid();
  v_name text;
  v_role text;
  v_details jsonb := public.audit_scrub(coalesce(p_details, '{}'::jsonb));
  v_at timestamptz := clock_timestamp();
begin
  if p_tenant is null then
    return null;
  end if;
  if v_uid is not null then
    select coalesce(nullif(p.full_name, ''), p.email),
           case when p.is_platform_admin then 'platform_admin' else coalesce(public.get_user_role(v_uid)::text, 'viewer') end
      into v_name, v_role
      from public.profiles p where p.id = v_uid;
  else
    v_name := 'system';
    v_role := 'system';
  end if;
  -- One at a time per company: the chain has one end.
  perform pg_advisory_xact_lock(hashtext('audit:' || p_tenant));
  select a.seq, a.hash into v_seq, v_prev
    from public.audit_trail a where a.tenant_id = p_tenant order by a.seq desc limit 1;
  v_seq := coalesce(v_seq, 0) + 1;
  v_prev := coalesce(v_prev, repeat('0', 64));
  insert into public.audit_trail (tenant_id, seq, action, entity_type, entity_id, summary, details,
                                  actor_id, actor_name, actor_role, created_at, prev_hash, hash)
  values (p_tenant, v_seq, p_action, p_entity_type, p_entity_id, coalesce(p_summary, ''), v_details,
          v_uid, v_name, v_role, v_at, v_prev,
          public.audit_row_hash(v_prev, p_tenant, v_seq, p_action, p_entity_type, p_entity_id,
                                coalesce(p_summary, ''), v_details, v_uid, v_name, v_role, v_at));
  return v_seq;
end $$;

-- Rows are never changed or removed, whoever asks.
create or replace function public.audit_refuse_change()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'the audit trail cannot be changed' using errcode = '42501';
end $$;

drop trigger if exists audit_trail_no_update on public.audit_trail;
create trigger audit_trail_no_update before update or delete on public.audit_trail
  for each row execute function public.audit_refuse_change();
drop trigger if exists audit_trail_no_truncate on public.audit_trail;
create trigger audit_trail_no_truncate before truncate on public.audit_trail
  for each statement execute function public.audit_refuse_change();

-- Checks the chain from the start. ok: every row is where it should be and
-- says what it said when it was written. Otherwise broken_seq is the first
-- row that is missing, out of place or altered.
create or replace function public.audit_verify(p_tenant text)
returns table (ok boolean, checked bigint, broken_seq bigint, head_seq bigint, head_hash text)
language plpgsql stable security definer
set search_path = public
as $$
declare
  r public.audit_trail;
  v_prev text := repeat('0', 64);
  v_expect bigint := 1;
  v_n bigint := 0;
begin
  if not public.caller_can(p_tenant, 'view_audit') then
    raise exception 'not allowed to read this company''s audit trail' using errcode = '42501';
  end if;
  for r in select * from public.audit_trail a where a.tenant_id = p_tenant order by a.seq loop
    if r.seq <> v_expect or r.prev_hash <> v_prev
       or r.hash <> public.audit_row_hash(r.prev_hash, r.tenant_id, r.seq, r.action, r.entity_type, r.entity_id,
                                          r.summary, r.details, r.actor_id, r.actor_name, r.actor_role, r.created_at) then
      return query select false, v_n, v_expect, r.seq, r.hash;
      return;
    end if;
    v_prev := r.hash;
    v_expect := r.seq + 1;
    v_n := v_n + 1;
  end loop;
  return query select true, v_n, null::bigint, v_expect - 1, case when v_n = 0 then null else v_prev end;
end $$;

-- What the console itself reports: things only it knows happened (a file was
-- exported, a search was run). The actor is always the caller; the action
-- must be one of these.
create or replace function public.audit_log_action(
  p_tenant text,
  p_action text,
  p_entity_type text,
  p_entity_id text default null,
  p_summary text default '',
  p_details jsonb default '{}'::jsonb
) returns bigint
language plpgsql security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.caller_can_access_tenant(p_tenant) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_action not in ('evidence.exported', 'events.exported', 'report.exported', 'biometric.search',
                      'audit.exported', 'recording.started', 'recording.stopped', 'snapshot.exported',
                      'copilot.query') then
    raise exception 'unknown action %', p_action using errcode = '22023';
  end if;
  return public.audit_record(p_tenant, p_action, p_entity_type, p_entity_id, left(coalesce(p_summary, ''), 500), p_details);
end $$;

-- The trail, newest first, for the Audit page.
create or replace function public.audit_list(
  p_tenant text,
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_action text default null,
  p_actor uuid default null,
  p_query text default null,
  p_limit integer default 100,
  p_before_seq bigint default null
) returns setof public.audit_trail
language sql stable security invoker
set search_path = public
as $$
  select *
    from public.audit_trail a
   where a.tenant_id = p_tenant
     and (p_since is null or a.created_at >= p_since)
     and (p_until is null or a.created_at < p_until)
     and (p_action is null or a.action = p_action or a.action like p_action || '.%')
     and (p_actor is null or a.actor_id = p_actor)
     and (p_before_seq is null or a.seq < p_before_seq)
     and (coalesce(btrim(p_query), '') = ''
          or position(lower(btrim(p_query)) in lower(a.summary || ' ' || coalesce(a.actor_name, '') || ' ' || a.action)) > 0)
   order by a.seq desc
   limit least(greatest(coalesce(p_limit, 100), 1), 500);
$$;

alter table public.audit_trail enable row level security;
drop policy if exists audit_trail_read on public.audit_trail;
create policy audit_trail_read on public.audit_trail for select to authenticated
  using (public.caller_can(tenant_id, 'view_audit'));
revoke all on public.audit_trail from anon, authenticated;
grant select on public.audit_trail to authenticated;
grant select, insert on public.audit_trail to service_role;

revoke all on function public.audit_scrub(jsonb) from public, anon;
revoke all on function public.audit_row_hash(text, text, bigint, text, text, text, text, jsonb, uuid, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.audit_record(text, text, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.audit_refuse_change() from public, anon, authenticated;
revoke all on function public.audit_verify(text) from public, anon;
revoke all on function public.audit_log_action(text, text, text, text, text, jsonb) from public, anon;
revoke all on function public.audit_list(text, timestamptz, timestamptz, text, uuid, text, integer, bigint) from public, anon;
grant execute on function public.audit_scrub(jsonb) to authenticated, service_role;
grant execute on function public.audit_record(text, text, text, text, text, jsonb) to service_role;
grant execute on function public.audit_verify(text) to authenticated, service_role;
grant execute on function public.audit_log_action(text, text, text, text, text, jsonb) to authenticated, service_role;
grant execute on function public.audit_list(text, timestamptz, timestamptz, text, uuid, text, integer, bigint) to authenticated, service_role;

-- ── Recorded where it happens ────────────────────────────────────────────────
-- One trigger function for the tables whose changes matter. TG_ARGV:
-- the entity's name in the trail, and the column that names a row to a person.
-- A failure to record never stops the change itself.
create or replace function public.audit_row_change()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_entity text := tg_argv[0];
  v_label_col text := tg_argv[1];
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('UPDATE', 'INSERT') then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_tenant text := v_row->>'tenant_id';
  v_changed jsonb := '{}'::jsonb;
  k text;
begin
  begin
    -- A person's role or site access is the company's of that person.
    if v_tenant is null and v_row ? 'user_id' then
      v_tenant := public.get_user_tenant_id((v_row->>'user_id')::uuid);
    end if;
    if v_tenant is null then
      return null;
    end if;
    if tg_op = 'UPDATE' then
      for k in select jsonb_object_keys(v_new) loop
        if k not in ('updated_at', 'last_seen_at', 'last_alert_sent_at', 'verified_at', 'status', 'stats',
                     'discovered_ip', 'discovered_ip_at')
           and v_new->k is distinct from v_old->k then
          v_changed := v_changed || jsonb_build_object(k, jsonb_build_object('from', v_old->k, 'to', v_new->k));
        end if;
      end loop;
      if v_changed = '{}'::jsonb then
        return null;
      end if;
    end if;
    perform public.audit_record(
      v_tenant,
      v_entity || '.' || case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'changed' else 'deleted' end,
      v_entity,
      -- A role or a site grant is about a person: named by the person, not by the row.
      coalesce(v_row->>'user_id', v_row->>'id', v_row->>'tenant_id'),
      coalesce(v_row->>v_label_col, ''),
      case tg_op when 'UPDATE' then jsonb_build_object('changed', v_changed)
                 when 'DELETE' then jsonb_build_object('deleted', v_old - 'tenant_id')
                 else '{}'::jsonb end);
  exception when others then
    raise warning 'audit: % on %: %', tg_op, tg_table_name, sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.audit_row_change() from public, anon, authenticated;

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('persons', 'enrollment', 'display_name', 'insert or update of display_name, surname, external_id, tags, email, phone or delete'),
      ('watchlist_items', 'watchlist', 'person_id', 'insert or update of person_id, notes, cooldown_seconds or delete'),
      ('user_roles', 'role', 'role', 'insert or update of role or delete'),
      ('user_site_access', 'site_access', 'site_id', 'insert or delete'),
      ('tenant_licenses', 'license', 'license_id', 'insert or update of license_id, edition, max_cameras, expires_at, entitlements or delete'),
      ('recognition_settings', 'settings', 'tenant_id', 'insert or update or delete'),
      ('cameras', 'camera', 'name', 'insert or update of name, rtsp_url, ip, port, gateway_id, site_id, floor_id, edge_role or delete'),
      ('sites', 'site', 'name', 'insert or update or delete')
    ) as v(tbl, entity, label, events)
  loop
    if to_regclass('public.' || t.tbl) is not null then
      execute format('drop trigger if exists %I on public.%I', t.tbl || '_audit', t.tbl);
      execute format('create trigger %I after %s on public.%I for each row execute function public.audit_row_change(%L, %L)',
                     t.tbl || '_audit', t.events, t.tbl, t.entity, t.label);
    end if;
  end loop;
end $$;
