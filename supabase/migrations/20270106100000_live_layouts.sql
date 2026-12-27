-- Saved layouts for the live camera view: which grid, and which camera is in
-- which place. A layout is its owner's, or shared with the company by someone
-- who manages cameras. Adds one table and three functions; changes nothing
-- that exists.

create table if not exists public.live_layouts (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  -- The grid: columns by rows. The console offers these and no others.
  layout text not null check (layout in ('1x1', '2x1', '2x2', '3x3', '4x4', '8x8', '16x16', '32x32')),
  -- One entry per place, in reading order: a camera's id, "webcam" (the
  -- viewer's own camera), or null for an empty place.
  tiles jsonb not null default '[]'::jsonb check (jsonb_typeof(tiles) = 'array'),
  shared boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists live_layouts_name_idx on public.live_layouts (tenant_id, owner_id, lower(btrim(name)));
create index if not exists live_layouts_shared_idx on public.live_layouts (tenant_id) where shared;

-- Read and written through the functions below, which decide who sees what.
alter table public.live_layouts enable row level security;
revoke all on public.live_layouts from anon, authenticated;

-- How many places a grid has.
create or replace function public.live_layout_places(p_layout text)
returns integer
language sql immutable
set search_path = public
as $$
  select split_part(p_layout, 'x', 1)::integer * split_part(p_layout, 'x', 2)::integer;
$$;

-- The caller's layouts and those shared with the company. A camera the caller
-- may not see (another site's, or since removed) comes back as an empty place.
create or replace function public.live_layout_list(p_tenant text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_scope uuid[] := public.caller_site_scope();
begin
  if auth.uid() is null or not public.caller_can(p_tenant, 'view_cameras') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', l.id, 'name', l.name, 'layout', l.layout, 'shared', l.shared,
             'mine', l.owner_id = auth.uid(),
             'owner', coalesce(p.full_name, p.email, ''),
             'updated_at', l.updated_at,
             'tiles', coalesce((
               select jsonb_agg(case
                        when t.value = '"webcam"'::jsonb then t.value
                        when c.id is not null then t.value
                        else 'null'::jsonb end order by t.ord)
                 from jsonb_array_elements(l.tiles) with ordinality as t(value, ord)
                 left join public.cameras c
                   on jsonb_typeof(t.value) = 'string' and t.value <> '"webcam"'::jsonb
                  and c.id::text = t.value #>> '{}' and c.tenant_id = l.tenant_id
                  and (v_scope is null or c.site_id = any(v_scope))
             ), '[]'::jsonb))
           order by (l.owner_id = auth.uid()) desc, lower(l.name))
      from public.live_layouts l
      left join public.profiles p on p.id = l.owner_id
     where l.tenant_id = p_tenant and (l.owner_id = auth.uid() or l.shared)
  ), '[]'::jsonb);
end;
$$;

-- Saves a new layout (p_id null) or the caller's own. Sharing with the
-- company needs manage_cameras. Every camera must be one the caller can see.
create or replace function public.live_layout_save(
  p_tenant text, p_id uuid, p_name text, p_layout text, p_tiles jsonb, p_shared boolean default false)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  v_scope uuid[] := public.caller_site_scope();
  v_name text := btrim(coalesce(p_name, ''));
  v_tiles jsonb := coalesce(p_tiles, '[]'::jsonb);
  v_ids text[];
  v_id uuid;
begin
  if auth.uid() is null or not public.caller_can(p_tenant, 'view_cameras') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if coalesce(p_shared, false) and not public.caller_can(p_tenant, 'manage_cameras') then
    raise exception 'sharing a layout needs manage_cameras' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 80 then
    raise exception 'a layout needs a name of 1 to 80 characters' using errcode = '22023';
  end if;
  if p_layout is null or p_layout not in ('1x1', '2x1', '2x2', '3x3', '4x4', '8x8', '16x16', '32x32') then
    raise exception 'unknown layout' using errcode = '22023';
  end if;
  if jsonb_typeof(v_tiles) <> 'array' or jsonb_array_length(v_tiles) > public.live_layout_places(p_layout) then
    raise exception 'more cameras than the layout has places' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(v_tiles) t(value) where jsonb_typeof(t.value) not in ('string', 'null')) then
    raise exception 'a place holds a camera or nothing' using errcode = '22023';
  end if;
  select array_agg(t.value #>> '{}') into v_ids
    from jsonb_array_elements(v_tiles) t(value) where jsonb_typeof(t.value) = 'string';
  if (select count(*) <> count(distinct x) from unnest(v_ids) x) then
    raise exception 'a camera can be in one place only' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_ids) x
     where x <> 'webcam'
       and not exists (select 1 from public.cameras c
                        where c.id::text = x and c.tenant_id = p_tenant
                          and (v_scope is null or c.site_id = any(v_scope)))) then
    raise exception 'a camera in the layout was not found' using errcode = '22023';
  end if;

  if p_id is null then
    if (select count(*) from public.live_layouts where tenant_id = p_tenant and owner_id = auth.uid()) >= 50 then
      raise exception 'no more than 50 saved layouts each' using errcode = '22023';
    end if;
    insert into public.live_layouts (tenant_id, owner_id, name, layout, tiles, shared)
    values (p_tenant, auth.uid(), v_name, p_layout, v_tiles, coalesce(p_shared, false))
    returning id into v_id;
  else
    update public.live_layouts
       set name = v_name, layout = p_layout, tiles = v_tiles, shared = coalesce(p_shared, false), updated_at = now()
     where id = p_id and tenant_id = p_tenant and owner_id = auth.uid()
    returning id into v_id;
    if v_id is null then
      raise exception 'layout not found' using errcode = 'P0002';
    end if;
  end if;
  return v_id;
end;
$$;

-- Deletes the caller's own layout, or a shared one for someone who manages cameras.
create or replace function public.live_layout_delete(p_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_row public.live_layouts;
begin
  select * into v_row from public.live_layouts where id = p_id;
  if v_row.id is null or auth.uid() is null or not public.caller_can(v_row.tenant_id, 'view_cameras')
     or not (v_row.owner_id = auth.uid() or v_row.shared) then
    raise exception 'layout not found' using errcode = 'P0002';
  end if;
  if v_row.owner_id <> auth.uid() and not public.caller_can(v_row.tenant_id, 'manage_cameras') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  delete from public.live_layouts where id = p_id;
end;
$$;

revoke all on function public.live_layout_places(text) from public, anon;
revoke all on function public.live_layout_list(text) from public, anon;
revoke all on function public.live_layout_save(text, uuid, text, text, jsonb, boolean) from public, anon;
revoke all on function public.live_layout_delete(uuid) from public, anon;
grant execute on function public.live_layout_places(text) to authenticated, service_role;
grant execute on function public.live_layout_list(text) to authenticated, service_role;
grant execute on function public.live_layout_save(text, uuid, text, text, jsonb, boolean) to authenticated, service_role;
grant execute on function public.live_layout_delete(uuid) to authenticated, service_role;
