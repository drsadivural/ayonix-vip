-- Adding an AI box or NVR from the console by its address and login
-- (Gateways → Add NVR / AI box → Add automatically): the server signs in to
-- it over SSH and installs the agent (deploy/tencent/installer). Kept, to
-- update or remove the agent later: where the device is, the login's name,
-- and its SSH host key, which later sign-ins must match. Never the password.

alter table public.gateways
  add column if not exists address text,
  add column if not exists ssh_port integer,
  add column if not exists ssh_user text,
  add column if not exists ssh_host_key text;

-- The connection key the install used carries the same, until the device
-- pairs with it and they move to its row; and then the device it became.
alter table public.pairing_codes
  add column if not exists address text,
  add column if not exists ssh_port integer,
  add column if not exists ssh_user text,
  add column if not exists ssh_host_key text,
  add column if not exists gateway_id uuid references public.gateways(id) on delete set null;

-- Removing a device from the console deletes its row. A camera it hosted then
-- has no host (it can be given to another device) unless the console removes
-- it too; the foreign key used to stop the delete instead.
do $$
begin
  if exists (select 1 from pg_constraint where conname = 'cameras_gateway_id_fkey') then
    alter table public.cameras drop constraint cameras_gateway_id_fkey;
  end if;
  alter table public.cameras
    add constraint cameras_gateway_id_fkey
    foreign key (gateway_id) references public.gateways(id) on delete set null;
end $$;
