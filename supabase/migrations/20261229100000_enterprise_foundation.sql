-- Enterprise foundation: roles and permissions the server checks, where
-- things are (sites, buildings, floors, camera groups), and what a company's
-- licence entitles it to.
--
-- Everything here adds; nothing existing is renamed, retyped or removed. The
-- three roles in use (admin, operator, viewer) keep what they could do, with
-- one correction: a company's cameras, people and watchlist could be written
-- through the database API by any member of the company, a viewer included,
-- because the write policies only checked the company. The console hid the
-- buttons; the server did not refuse. Section 2 makes the server refuse.

-- ── 1. Roles ─────────────────────────────────────────────────────────────────
-- New enum values cannot be used as enum literals in the transaction that
-- adds them, so everything below compares roles as text.
alter type public.app_role add value if not exists 'site_admin';
alter type public.app_role add value if not exists 'supervisor';
alter type public.app_role add value if not exists 'investigator';
alter type public.app_role add value if not exists 'support';
alter type public.app_role add value if not exists 'distributor_admin';

-- What each role may do. The console's copy (src/lib/permissions.ts) only
-- decides what to show; this is what is enforced. A platform administrator
-- (profiles.is_platform_admin) may do everything, in every company.
create or replace function public.role_permissions(p_role text)
returns text[]
language sql immutable
set search_path = public
as $$
  select case p_role
    when 'admin' then array[
      'view_dashboard', 'view_cameras', 'manage_cameras', 'view_enrollment', 'manage_enrollment',
      'run_verification', 'view_events', 'manage_settings', 'manage_users', 'manage_billing',
      'manage_integrations', 'view_audit', 'manage_sites', 'manage_watchlists', 'biometric_search',
      'review_matches', 'act_alerts', 'manage_alert_rules', 'view_incidents', 'manage_incidents',
      'export_evidence', 'view_reports', 'view_system_health', 'manage_edge', 'manage_license', 'use_copilot']
    when 'site_admin' then array[
      'view_dashboard', 'view_cameras', 'manage_cameras', 'view_enrollment', 'manage_enrollment',
      'run_verification', 'view_events', 'manage_settings', 'manage_integrations', 'view_audit',
      'manage_sites', 'manage_watchlists', 'biometric_search', 'review_matches', 'act_alerts',
      'manage_alert_rules', 'view_incidents', 'manage_incidents', 'export_evidence', 'view_reports',
      'view_system_health', 'manage_edge', 'use_copilot']
    when 'supervisor' then array[
      'view_dashboard', 'view_cameras', 'view_enrollment', 'manage_enrollment', 'run_verification',
      'view_events', 'view_audit', 'manage_watchlists', 'biometric_search', 'review_matches',
      'act_alerts', 'manage_alert_rules', 'view_incidents', 'manage_incidents', 'export_evidence',
      'view_reports', 'view_system_health', 'use_copilot']
    when 'operator' then array[
      'view_dashboard', 'view_cameras', 'manage_cameras', 'view_enrollment', 'manage_enrollment',
      'run_verification', 'view_events', 'manage_watchlists', 'review_matches', 'act_alerts',
      'view_incidents', 'manage_incidents']
    when 'investigator' then array[
      'view_dashboard', 'view_cameras', 'view_enrollment', 'run_verification', 'view_events',
      'biometric_search', 'review_matches', 'view_incidents', 'manage_incidents', 'export_evidence',
      'view_reports']
    when 'viewer' then array[
      'view_dashboard', 'view_cameras', 'view_enrollment', 'view_events', 'view_incidents']
    -- Technical support keeps the system running and sees no faces or events.
    when 'support' then array[
      'view_dashboard', 'view_cameras', 'manage_cameras', 'manage_settings', 'manage_integrations',
      'view_audit', 'view_system_health', 'manage_edge']
    -- A distributor looks after the licence and the accounts, not the footage.
    when 'distributor_admin' then array[
      'view_dashboard', 'manage_users', 'manage_license', 'view_system_health']
    else array[]::text[]
  end;
$$;

-- May the caller do this in this company? Requests through the database API
-- run as anon or authenticated and are checked; the service role (the edge
-- functions) and administrators connected to the database are trusted, as in
-- caller_can_access_tenant.
create or replace function public.caller_can(p_tenant text, p_permission text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce(current_setting('role', true), 'none') not in ('anon', 'authenticated')
      or (
        auth.uid() is not null
        and (
          public.is_platform_admin(auth.uid())
          or (
            p_tenant = public.get_user_tenant_id(auth.uid())
            and p_permission = any(public.role_permissions(coalesce(public.get_user_role(auth.uid())::text, 'viewer')))
          )
        )
      );
$$;

-- The caller's own role and permissions, for the console.
create or replace function public.my_permissions()
returns table (role text, permissions text[], platform_admin boolean)
language sql stable security definer
set search_path = public
as $$
  select coalesce(public.get_user_role(auth.uid())::text, 'viewer'),
         public.role_permissions(coalesce(public.get_user_role(auth.uid())::text, 'viewer')),
         coalesce(public.is_platform_admin(auth.uid()), false)
   where auth.uid() is not null;
$$;

revoke all on function public.role_permissions(text) from public, anon;
revoke all on function public.caller_can(text, text) from public, anon;
revoke all on function public.my_permissions() from public, anon;
grant execute on function public.role_permissions(text) to authenticated, service_role;
grant execute on function public.caller_can(text, text) to authenticated, service_role;
grant execute on function public.my_permissions() to authenticated, service_role;

-- ── 2. Writes need the permission, not only the company ──────────────────────
-- Restrictive policies narrow what the existing (permissive) company policies
-- allow; they grant nothing by themselves. Reads are untouched.
do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('cameras', 'manage_cameras'),
      ('persons', 'manage_enrollment'),
      ('watchlist_items', 'manage_watchlists')
    ) as v(tbl, perm)
  loop
    execute format('drop policy if exists %I on public.%I', t.tbl || '_write_permission_insert', t.tbl);
    execute format('drop policy if exists %I on public.%I', t.tbl || '_write_permission_update', t.tbl);
    execute format('drop policy if exists %I on public.%I', t.tbl || '_write_permission_delete', t.tbl);
    execute format('create policy %I on public.%I as restrictive for insert to authenticated with check (public.caller_can(tenant_id, %L))',
                   t.tbl || '_write_permission_insert', t.tbl, t.perm);
    execute format('create policy %I on public.%I as restrictive for update to authenticated using (public.caller_can(tenant_id, %L))',
                   t.tbl || '_write_permission_update', t.tbl, t.perm);
    execute format('create policy %I on public.%I as restrictive for delete to authenticated using (public.caller_can(tenant_id, %L))',
                   t.tbl || '_write_permission_delete', t.tbl, t.perm);
  end loop;
end $$;

-- ── 3. Where things are ──────────────────────────────────────────────────────
-- Company -> site -> building -> floor. A camera or device may be placed on
-- any of them, or on none: every camera that exists today stays unplaced and
-- keeps working exactly as before.
create table if not exists public.sites (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  code text,
  address text,
  timezone text,
  -- For the outdoor map; a site with no position is listed but not drawn.
  geo_lat double precision check (geo_lat between -90 and 90),
  geo_lng double precision check (geo_lng between -180 and 180),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists sites_tenant_name on public.sites (tenant_id, lower(name));

create table if not exists public.buildings (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists buildings_site_name on public.buildings (site_id, lower(name));

create table if not exists public.floors (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants(id) on delete cascade,
  building_id uuid not null references public.buildings(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  -- Its place in the building: 0 the ground floor, negative below it.
  level integer not null default 0,
  -- The plan's image in the floor-plans bucket (<tenant>/<floor>/<file>), and
  -- its size in pixels: cameras are placed as fractions of it, so a plan can
  -- be replaced by a sharper scan without moving them.
  plan_path text,
  plan_width integer,
  plan_height integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists floors_building_name on public.floors (building_id, lower(name));
create index if not exists buildings_tenant_idx on public.buildings (tenant_id);
create index if not exists floors_tenant_idx on public.floors (tenant_id);

create table if not exists public.camera_groups (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists camera_groups_tenant_name on public.camera_groups (tenant_id, lower(name));

create table if not exists public.camera_group_members (
  group_id uuid not null references public.camera_groups(id) on delete cascade,
  camera_id uuid not null references public.cameras(id) on delete cascade,
  tenant_id text not null,
  created_at timestamptz not null default now(),
  primary key (group_id, camera_id)
);
create index if not exists camera_group_members_camera_idx on public.camera_group_members (camera_id);

alter table public.cameras
  add column if not exists site_id uuid references public.sites(id) on delete set null,
  add column if not exists building_id uuid references public.buildings(id) on delete set null,
  add column if not exists floor_id uuid references public.floors(id) on delete set null,
  -- On the floor plan: 0..1 across and down the image. Which way it looks
  -- (degrees clockwise from the top of the plan), how wide and how far.
  add column if not exists map_x real check (map_x between 0 and 1),
  add column if not exists map_y real check (map_y between 0 and 1),
  add column if not exists map_heading real check (map_heading >= 0 and map_heading < 360),
  add column if not exists map_fov real check (map_fov > 0 and map_fov <= 360),
  add column if not exists map_range real check (map_range > 0 and map_range <= 1),
  -- On the outdoor map.
  add column if not exists geo_lat double precision check (geo_lat between -90 and 90),
  add column if not exists geo_lng double precision check (geo_lng between -180 and 180);
create index if not exists cameras_site_idx on public.cameras (site_id) where site_id is not null;
create index if not exists cameras_floor_idx on public.cameras (floor_id) where floor_id is not null;

alter table public.gateways
  add column if not exists site_id uuid references public.sites(id) on delete set null;
create index if not exists gateways_site_idx on public.gateways (site_id) where site_id is not null;

-- A building belongs to its site's company, a floor to its building's, and a
-- camera can only be placed inside its own company. A floor names its
-- building and site, so placing a camera on a floor places it in both.
create or replace function public.org_keep_consistent()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_tenant text;
  v_building uuid;
  v_site uuid;
begin
  if tg_table_name = 'buildings' then
    select tenant_id into v_tenant from public.sites where id = new.site_id;
    if v_tenant is distinct from new.tenant_id then
      raise exception 'that site belongs to another company' using errcode = '23514';
    end if;
  elsif tg_table_name = 'floors' then
    select tenant_id into v_tenant from public.buildings where id = new.building_id;
    if v_tenant is distinct from new.tenant_id then
      raise exception 'that building belongs to another company' using errcode = '23514';
    end if;
  elsif tg_table_name = 'camera_group_members' then
    if (select tenant_id from public.camera_groups where id = new.group_id) is distinct from new.tenant_id
       or (select tenant_id from public.cameras where id = new.camera_id) is distinct from new.tenant_id then
      raise exception 'a camera can only join a group of its own company' using errcode = '23514';
    end if;
  elsif tg_table_name in ('cameras', 'gateways') then
    if tg_table_name = 'cameras' then
      -- A building or site being deleted takes its floors with it and then
      -- clears itself from its cameras, one column at a time: a camera can
      -- for a moment still name a floor or building that is already gone.
      -- That is not somebody placing a camera in another company; the camera
      -- simply comes off what no longer exists. (A new value that does not
      -- exist is still refused, by the column's own reference.)
      if new.floor_id is not null then
        select f.tenant_id, f.building_id, b.site_id into v_tenant, v_building, v_site
          from public.floors f join public.buildings b on b.id = f.building_id
         where f.id = new.floor_id;
        if not found and tg_op = 'UPDATE' and new.floor_id is not distinct from old.floor_id then
          new.floor_id := null;
        elsif v_tenant is distinct from new.tenant_id then
          raise exception 'that floor belongs to another company' using errcode = '23514';
        else
          new.building_id := v_building;
          new.site_id := v_site;
        end if;
      end if;
      if new.floor_id is null and new.building_id is not null then
        select b.tenant_id, b.site_id into v_tenant, v_site from public.buildings b where b.id = new.building_id;
        if not found and tg_op = 'UPDATE' and new.building_id is not distinct from old.building_id then
          new.building_id := null;
        elsif v_tenant is distinct from new.tenant_id then
          raise exception 'that building belongs to another company' using errcode = '23514';
        else
          new.site_id := v_site;
        end if;
      end if;
      -- Off the floor, off its plan.
      if new.floor_id is null then
        new.map_x := null;
        new.map_y := null;
      end if;
    end if;
    if new.site_id is not null then
      select tenant_id into v_tenant from public.sites where id = new.site_id;
      if not found and tg_op = 'UPDATE' and new.site_id is not distinct from old.site_id then
        new.site_id := null;
      elsif v_tenant is distinct from new.tenant_id then
        raise exception 'that site belongs to another company' using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists buildings_consistent on public.buildings;
create trigger buildings_consistent before insert or update of site_id, tenant_id on public.buildings
  for each row execute function public.org_keep_consistent();
drop trigger if exists floors_consistent on public.floors;
create trigger floors_consistent before insert or update of building_id, tenant_id on public.floors
  for each row execute function public.org_keep_consistent();
drop trigger if exists camera_group_members_consistent on public.camera_group_members;
create trigger camera_group_members_consistent before insert or update on public.camera_group_members
  for each row execute function public.org_keep_consistent();
drop trigger if exists cameras_place_consistent on public.cameras;
create trigger cameras_place_consistent before insert or update of site_id, building_id, floor_id, tenant_id on public.cameras
  for each row execute function public.org_keep_consistent();
drop trigger if exists gateways_place_consistent on public.gateways;
create trigger gateways_place_consistent before insert or update of site_id, tenant_id on public.gateways
  for each row execute function public.org_keep_consistent();

do $$
declare
  t text;
begin
  foreach t in array array['sites', 'buildings', 'floors', 'camera_groups'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_updated_at', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.update_updated_at_column()',
                   t || '_updated_at', t);
  end loop;
end $$;

-- ── 4. People who only work at some sites ────────────────────────────────────
-- A user with rows here sees only those sites: their cameras, the events
-- those cameras record, and whatever else is tied to a site. A user with no
-- rows is not restricted, which is every user that exists today.
create table if not exists public.user_site_access (
  user_id uuid not null references auth.users(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  tenant_id text not null,
  granted_by uuid,
  created_at timestamptz not null default now(),
  primary key (user_id, site_id)
);
create index if not exists user_site_access_tenant_idx on public.user_site_access (tenant_id);

-- The sites the caller is limited to, or null when not limited. Not limited:
-- the service role, platform administrators, company administrators and
-- anyone with no rows in user_site_access.
create or replace function public.caller_site_scope()
returns uuid[]
language sql stable security definer
set search_path = public
as $$
  select case
    when coalesce(current_setting('role', true), 'none') not in ('anon', 'authenticated') then null
    when auth.uid() is null then array[]::uuid[]
    when public.is_platform_admin(auth.uid()) then null
    when coalesce(public.get_user_role(auth.uid())::text, 'viewer') = 'admin' then null
    else (select array_agg(a.site_id) from public.user_site_access a where a.user_id = auth.uid())
  end;
$$;

-- May the caller see something at this site? Things at no site are the whole
-- company's, except to someone limited to sites.
create or replace function public.caller_can_see_site(p_site uuid)
returns boolean
language sql stable
set search_path = public
as $$
  select s.scope is null or (p_site is not null and p_site = any(s.scope))
    from (select public.caller_site_scope() as scope) s;
$$;

revoke all on function public.caller_site_scope() from public, anon;
revoke all on function public.caller_can_see_site(uuid) from public, anon;
grant execute on function public.caller_site_scope() to authenticated, service_role;
grant execute on function public.caller_can_see_site(uuid) to authenticated, service_role;

-- Cameras, and what cameras record, follow the site limit. Restrictive: they
-- only ever narrow the company policies, and for an unrestricted user the
-- scope is read once per statement and nothing else is evaluated.
drop policy if exists cameras_site_scope on public.cameras;
create policy cameras_site_scope on public.cameras as restrictive for select to authenticated
  using ((select public.caller_site_scope()) is null or site_id = any((select public.caller_site_scope())::uuid[]));
drop policy if exists verification_logs_site_scope on public.verification_logs;
create policy verification_logs_site_scope on public.verification_logs as restrictive for select to authenticated
  using ((select public.caller_site_scope()) is null
         or camera_id in (select c.id from public.cameras c where c.site_id = any((select public.caller_site_scope())::uuid[])));
drop policy if exists alerts_site_scope on public.alerts;
create policy alerts_site_scope on public.alerts as restrictive for select to authenticated
  using ((select public.caller_site_scope()) is null
         or camera_id in (select c.id from public.cameras c where c.site_id = any((select public.caller_site_scope())::uuid[]))
         or gateway_id in (select g.id from public.gateways g where g.site_id = any((select public.caller_site_scope())::uuid[])));

-- ── 5. Who reads and writes the new tables ───────────────────────────────────
alter table public.sites enable row level security;
alter table public.buildings enable row level security;
alter table public.floors enable row level security;
alter table public.camera_groups enable row level security;
alter table public.camera_group_members enable row level security;
alter table public.user_site_access enable row level security;

drop policy if exists sites_read on public.sites;
create policy sites_read on public.sites for select to authenticated
  using (public.caller_can_access_tenant(tenant_id) and public.caller_can_see_site(id));
drop policy if exists sites_write on public.sites;
create policy sites_write on public.sites for all to authenticated
  using (public.caller_can(tenant_id, 'manage_sites') and public.caller_can_see_site(id))
  with check (public.caller_can(tenant_id, 'manage_sites'));

drop policy if exists buildings_read on public.buildings;
create policy buildings_read on public.buildings for select to authenticated
  using (public.caller_can_access_tenant(tenant_id) and public.caller_can_see_site(site_id));
drop policy if exists buildings_write on public.buildings;
create policy buildings_write on public.buildings for all to authenticated
  using (public.caller_can(tenant_id, 'manage_sites') and public.caller_can_see_site(site_id))
  with check (public.caller_can(tenant_id, 'manage_sites') and public.caller_can_see_site(site_id));

drop policy if exists floors_read on public.floors;
create policy floors_read on public.floors for select to authenticated
  using (public.caller_can_access_tenant(tenant_id)
         and public.caller_can_see_site((select b.site_id from public.buildings b where b.id = building_id)));
drop policy if exists floors_write on public.floors;
create policy floors_write on public.floors for all to authenticated
  using (public.caller_can(tenant_id, 'manage_sites')
         and public.caller_can_see_site((select b.site_id from public.buildings b where b.id = building_id)))
  with check (public.caller_can(tenant_id, 'manage_sites')
              and public.caller_can_see_site((select b.site_id from public.buildings b where b.id = building_id)));

drop policy if exists camera_groups_read on public.camera_groups;
create policy camera_groups_read on public.camera_groups for select to authenticated
  using (public.caller_can_access_tenant(tenant_id));
drop policy if exists camera_groups_write on public.camera_groups;
create policy camera_groups_write on public.camera_groups for all to authenticated
  using (public.caller_can(tenant_id, 'manage_cameras'))
  with check (public.caller_can(tenant_id, 'manage_cameras'));

drop policy if exists camera_group_members_read on public.camera_group_members;
create policy camera_group_members_read on public.camera_group_members for select to authenticated
  using (public.caller_can_access_tenant(tenant_id));
drop policy if exists camera_group_members_write on public.camera_group_members;
create policy camera_group_members_write on public.camera_group_members for all to authenticated
  using (public.caller_can(tenant_id, 'manage_cameras'))
  with check (public.caller_can(tenant_id, 'manage_cameras'));

-- Site access is read by the person it limits and by who manages accounts,
-- and written only by who manages accounts, for people of their own company.
drop policy if exists user_site_access_read on public.user_site_access;
create policy user_site_access_read on public.user_site_access for select to authenticated
  using (user_id = auth.uid() or public.caller_can(tenant_id, 'manage_users'));
drop policy if exists user_site_access_write on public.user_site_access;
create policy user_site_access_write on public.user_site_access for all to authenticated
  using (public.caller_can(tenant_id, 'manage_users'))
  with check (
    public.caller_can(tenant_id, 'manage_users')
    and tenant_id = public.get_user_tenant_id(user_id)
    and tenant_id = (select s.tenant_id from public.sites s where s.id = site_id)
  );

revoke all on public.sites, public.buildings, public.floors, public.camera_groups,
              public.camera_group_members, public.user_site_access from anon;
grant select, insert, update, delete on public.sites, public.buildings, public.floors, public.camera_groups,
              public.camera_group_members, public.user_site_access to authenticated;
grant all on public.sites, public.buildings, public.floors, public.camera_groups,
              public.camera_group_members, public.user_site_access to service_role;

-- ── 6. Floor plans ───────────────────────────────────────────────────────────
-- Private, named <tenant>/<floor>/<file>: read by the company, written by
-- who manages its sites. Images only, 20 MB at most.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('floor-plans', 'floor-plans', false, 20971520, array['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'])
on conflict (id) do nothing;

create or replace function public.can_access_tenant_object(_name text, _permission text default null)
returns boolean
language sql stable
set search_path = public
as $$
  select auth.uid() is not null
     and _name !~ '(^|/)\.{1,2}(/|$)'
     and case when _permission is null
              then public.caller_can_access_tenant(split_part(_name, '/', 1))
              else public.caller_can(split_part(_name, '/', 1), _permission)
         end;
$$;

drop policy if exists floor_plans_select on storage.objects;
create policy floor_plans_select on storage.objects for select to authenticated
  using (bucket_id = 'floor-plans' and public.can_access_tenant_object(name));
drop policy if exists floor_plans_insert on storage.objects;
create policy floor_plans_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'floor-plans' and public.can_access_tenant_object(name, 'manage_sites'));
drop policy if exists floor_plans_update on storage.objects;
create policy floor_plans_update on storage.objects for update to authenticated
  using (bucket_id = 'floor-plans' and public.can_access_tenant_object(name, 'manage_sites'));
drop policy if exists floor_plans_delete on storage.objects;
create policy floor_plans_delete on storage.objects for delete to authenticated
  using (bucket_id = 'floor-plans' and public.can_access_tenant_object(name, 'manage_sites'));

-- ── 7. What the licence entitles the company to ──────────────────────────────
-- license-api stores what a verified key says. A key issued before editions
-- had modules says "Enterprise" or "Local" and nothing more: those companies
-- bought the whole product as it was, and keep the whole product.
alter table public.tenant_licenses
  -- The key's own claims beyond cameras: modules, add-ons and limits
  -- (maxSites, maxEdgeDevices, maxChannels, maxOperators), licence type,
  -- grace days. Written only by license-api after checking the signature.
  add column if not exists entitlements jsonb not null default '{}'::jsonb;

-- The modules of each edition. Standard is the product every customer has
-- had; the rest are the modules added with this release.
create or replace function public.edition_modules(p_edition text)
returns text[]
language sql immutable
set search_path = public
as $$
  select case
    when lower(coalesce(p_edition, '')) in ('enterprise', 'local') then array[
      'live', 'image_match', 'video_match', 'enrollment', 'events', 'alerts',
      'investigation', 'watchlists_advanced', 'alert_rules', 'incidents', 'reports', 'mobile',
      'multi_site', 'edge_fleet', 'maps', 'integrations_enterprise', 'copilot', 'audit']
    when lower(coalesce(p_edition, '')) = 'professional' then array[
      'live', 'image_match', 'video_match', 'enrollment', 'events', 'alerts',
      'investigation', 'watchlists_advanced', 'alert_rules', 'incidents', 'reports', 'mobile']
    else array['live', 'image_match', 'video_match', 'enrollment', 'events', 'alerts']
  end;
$$;

-- The company's entitlements now. A free-test company evaluates the
-- Professional modules. An expired licence keeps its modules through its
-- grace period (14 days unless the key says otherwise) and then falls back to
-- Standard: nothing stops recording and nothing is deleted, the premium
-- modules stop opening until the licence is renewed.
create or replace function public.tenant_entitlements(p_tenant text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  lic record;
  v_trial boolean;
  v_edition text;
  v_modules text[];
  v_state text;
  v_grace integer;
  v_grace_until timestamptz;
begin
  if not public.caller_can_access_tenant(p_tenant) then
    raise exception 'not allowed to read this company''s licence' using errcode = '42501';
  end if;
  select coalesce(t.is_trial, false) into v_trial from public.tenants t where t.id = p_tenant;
  select * into lic from public.tenant_licenses l where l.tenant_id = p_tenant;

  if lic.tenant_id is null or lic.expires_at is null then
    if coalesce(v_trial, false) then
      v_edition := 'Trial'; v_state := 'trial'; v_modules := public.edition_modules('professional');
    else
      v_edition := null; v_state := 'none'; v_modules := public.edition_modules(null);
    end if;
  else
    v_edition := coalesce(nullif(lic.edition, ''), 'Standard');
    v_grace := greatest(0, least(coalesce(nullif(lic.entitlements->>'graceDays', '')::integer, 14), 90));
    v_grace_until := lic.expires_at + make_interval(days => v_grace);
    if lic.expires_at > now() then
      v_state := 'active';
    elsif v_grace_until > now() then
      v_state := 'grace';
    else
      v_state := 'expired';
    end if;
    if v_state = 'expired' then
      v_modules := public.edition_modules(null);
    elsif jsonb_typeof(lic.entitlements->'modules') = 'array' then
      -- A key that lists its modules has exactly those, plus Standard.
      select array(select distinct m from unnest(
               public.edition_modules(null)
               || array(select jsonb_array_elements_text(lic.entitlements->'modules'))) m order by m)
        into v_modules;
    else
      select array(select distinct m from unnest(
               public.edition_modules(v_edition)
               || coalesce(array(select jsonb_array_elements_text(
                     case when jsonb_typeof(lic.entitlements->'addons') = 'array' then lic.entitlements->'addons' else '[]'::jsonb end)), '{}')) m order by m)
        into v_modules;
    end if;
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'edition', v_edition,
    'state', v_state,
    'modules', to_jsonb(v_modules),
    'expires_at', lic.expires_at,
    'grace_until', v_grace_until,
    'license_type', lic.entitlements->>'licenseType',
    'limits', jsonb_strip_nulls(jsonb_build_object(
      'cameras', lic.max_cameras,
      'sites', (lic.entitlements->>'maxSites')::integer,
      'edge_devices', (lic.entitlements->>'maxEdgeDevices')::integer,
      'channels', (lic.entitlements->>'maxChannels')::integer,
      'operators', (lic.entitlements->>'maxOperators')::integer)),
    'white_label', (lic.entitlements->>'whiteLabel')::boolean));
end $$;

create or replace function public.tenant_has_module(p_tenant text, p_module text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select public.tenant_entitlements(p_tenant)->'modules' ? p_module;
$$;

-- For the functions of a licensed module: refuses with the code the console
-- already reads as "licence" (PT402 -> HTTP 402). Platform administrators
-- pass, as they do the console's licence gate.
create or replace function public.require_module(p_tenant text, p_module text)
returns void
language plpgsql stable security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated')
     and auth.uid() is not null and public.is_platform_admin(auth.uid()) then
    return;
  end if;
  if not public.tenant_has_module(p_tenant, p_module) then
    raise exception 'This company''s licence does not include %.', replace(p_module, '_', ' ')
      using errcode = 'PT402', hint = 'module:' || p_module;
  end if;
end $$;

revoke all on function public.edition_modules(text) from public, anon;
revoke all on function public.tenant_entitlements(text) from public, anon;
revoke all on function public.tenant_has_module(text, text) from public, anon;
revoke all on function public.require_module(text, text) from public, anon;
grant execute on function public.edition_modules(text) to authenticated, service_role;
grant execute on function public.tenant_entitlements(text) to authenticated, service_role;
grant execute on function public.tenant_has_module(text, text) to authenticated, service_role;
grant execute on function public.require_module(text, text) to authenticated, service_role;

-- Site limit of the licence: no site beyond it. Without a limit, any number.
create or replace function public.enforce_site_licence()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_max integer;
  v_used integer;
begin
  select (l.entitlements->>'maxSites')::integer into v_max from public.tenant_licenses l where l.tenant_id = new.tenant_id;
  if v_max is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtext('site-licence:' || new.tenant_id));
  select count(*) into v_used from public.sites s where s.tenant_id = new.tenant_id;
  if v_used >= v_max then
    raise exception 'The licence allows % site%, and all are in use.', v_max, case when v_max = 1 then '' else 's' end
      using errcode = 'PT402';
  end if;
  return new;
end $$;

drop trigger if exists sites_licence_limit on public.sites;
create trigger sites_licence_limit before insert on public.sites
  for each row execute function public.enforce_site_licence();
revoke all on function public.enforce_site_licence() from public, anon, authenticated;
revoke all on function public.org_keep_consistent() from public, anon, authenticated;
