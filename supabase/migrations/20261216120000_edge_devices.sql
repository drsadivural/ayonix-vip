-- AI boxes and NVRs: edge devices that run the Ayonix agent (the camera
-- gateway software) and process the faces of the cameras they host.
--
-- A device is a row of public.gateways, now with a kind. A camera is hosted
-- by the device in cameras.gateway_id, and cameras.edge_role says what the
-- device does with its faces:
--   detection    finds and tracks faces; sends the best face of each track
--                (photo and landmarks) to the server, which extracts and
--                matches it
--   extraction   also makes the face template on the device; the server
--                matches it
--   recognition  matches on the device against a copy of the gallery it
--                keeps in sync; the server records the result and alerts
-- No role: the device only streams the camera (live view), as before.

-- ── Devices ────────────────────────────────────────────────
alter table public.gateways
  add column if not exists kind text not null default 'gateway',
  add column if not exists platform text,
  add column if not exists hostname text,
  -- What the device reports it can do: roles, its local engine and version.
  add column if not exists capabilities jsonb not null default '{}'::jsonb,
  -- Its cameras' workers as it last reported them (frames, faces, errors).
  add column if not exists stats jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'gateways_kind_check') then
    alter table public.gateways
      add constraint gateways_kind_check check (kind in ('gateway', 'aibox', 'nvr'));
  end if;
end $$;

-- ── Connection codes ───────────────────────────────────────
-- The add-device flow's codes: named, for one kind of device, valid 24 hours,
-- and with a long key for the one-line install command (stored hashed; the
-- short code is for typing into an installer).
alter table public.pairing_codes
  add column if not exists name text,
  add column if not exists kind text,
  add column if not exists platform text,
  add column if not exists key_hash text;

create unique index if not exists pairing_codes_key_hash_key
  on public.pairing_codes (key_hash) where key_hash is not null;

-- ── Cameras ────────────────────────────────────────────────
alter table public.cameras add column if not exists edge_role text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'cameras_edge_role_check') then
    alter table public.cameras
      add constraint cameras_edge_role_check
      check (edge_role is null or edge_role in ('detection', 'extraction', 'recognition'));
  end if;
end $$;

create index if not exists cameras_tenant_gateway_idx on public.cameras (tenant_id, gateway_id);

-- The credentials an edge device needs to open a camera's stream. Kept apart
-- from public.cameras, which the console reads: no policy lets a user read or
-- write this table, so only the functions (service role) can, and they hand
-- a camera's credentials only to the device that hosts it. Moving a camera to
-- another device moves nothing here: the new host reads the same row.
create table if not exists public.camera_secrets (
  camera_id uuid primary key references public.cameras(id) on delete cascade,
  tenant_id text not null,
  username text,
  password text,
  -- The stream address with its credentials, when known.
  stream_url text,
  updated_at timestamptz not null default now()
);

alter table public.camera_secrets enable row level security;
revoke all on public.camera_secrets from anon, authenticated;

-- ── Gallery copies on recognition devices ──────────────────
-- A recognition device pages through its company's templates of one engine.
create index if not exists face_embeddings_tenant_version_idx
  on public.face_embeddings (tenant_id, model_version, id);
