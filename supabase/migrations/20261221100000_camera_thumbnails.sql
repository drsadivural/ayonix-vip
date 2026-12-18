-- The last frame of each camera, as its thumbnail in the console (Cameras).
--
-- A device sends one a minute for each camera it reads (gateway-api POST
-- /gateways/:id/thumbnails). The picture is kept in storage at
-- camera-thumbnails/<tenant>/<camera>.jpg, overwritten each time. This table
-- holds a link to it that the console can show, and when it was taken. A row
-- of its own, not a column of cameras: rewriting the camera's row every
-- minute would wake its triggers and its live updates for nothing.

create table if not exists public.camera_thumbnails (
  camera_id uuid primary key references public.cameras(id) on delete cascade,
  tenant_id text not null,
  url text not null,
  path text not null,
  taken_at timestamptz not null default now()
);

create index if not exists camera_thumbnails_tenant_idx on public.camera_thumbnails (tenant_id);

alter table public.camera_thumbnails enable row level security;

drop policy if exists camera_thumbnails_select on public.camera_thumbnails;
create policy camera_thumbnails_select on public.camera_thumbnails
  for select to authenticated
  using (public.caller_can_access_tenant(tenant_id));

-- Only the server writes them (gateway-api, with the service role).
revoke all on public.camera_thumbnails from anon;
revoke insert, update, delete on public.camera_thumbnails from authenticated;
grant select on public.camera_thumbnails to authenticated;
grant all on public.camera_thumbnails to service_role;
