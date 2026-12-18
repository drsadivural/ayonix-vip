-- Licences, enforced by the server. license-api checks a licence key's
-- signature before it stores the key, with what the key says: how many
-- cameras the company may have and until when. Only the server writes them;
-- the console reads them. The functions check the key itself again before any
-- face is detected or recognised (supabase/functions/_shared/license.ts).

alter table public.tenant_licenses
  add column if not exists license_id text,
  add column if not exists customer_name text,
  add column if not exists edition text,
  add column if not exists max_cameras integer,
  add column if not exists issued_at timestamptz,
  add column if not exists expires_at timestamptz,
  add column if not exists verified_at timestamptz;

-- Administrators used to write their company's row from the console, so any
-- text would do as a key. Now only the server does, after checking it.
drop policy if exists "Tenant admins can manage their license" on public.tenant_licenses;

-- How many cameras count against a licence: each camera and each NVR
-- channel; an NVR itself is only where its channels come from.
create or replace function public.licence_cameras_used(p_tenant text)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer from public.cameras c where c.tenant_id = p_tenant and c.kind <> 'NVR';
$$;

-- For the server only (license-api, and the check below): through the API it
-- would tell anyone how many cameras another company has.
revoke execute on function public.licence_cameras_used(text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function public.licence_cameras_used(text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke execute on function public.licence_cameras_used(text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.licence_cameras_used(text) to service_role';
  end if;
end $$;

-- No camera beyond what the company's licence allows, and none without one.
-- A free-test company runs without a licence, as before.
create or replace function public.enforce_camera_licence()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  lic record;
  used integer;
begin
  if new.tenant_id is null or new.kind = 'NVR' then
    return new;
  end if;
  if exists (select 1 from public.tenants t where t.id = new.tenant_id and t.is_trial) then
    return new;
  end if;
  -- One at a time per company, so two at once cannot both take the last place.
  perform pg_advisory_xact_lock(hashtext('camera-licence:' || new.tenant_id));
  select max_cameras, expires_at into lic from public.tenant_licenses where tenant_id = new.tenant_id;
  if not found or lic.max_cameras is null or lic.expires_at is null then
    raise exception 'This company has no licence: an administrator activates one under License before cameras can be added.'
      using errcode = 'PT402';
  end if;
  if lic.expires_at <= now() then
    raise exception 'The licence expired on %: renew it before adding cameras.', to_char(lic.expires_at, 'YYYY-MM-DD')
      using errcode = 'PT402';
  end if;
  used := public.licence_cameras_used(new.tenant_id);
  if used >= lic.max_cameras then
    raise exception 'The licence allows % camera%, and all are in use: remove one, or get a licence for more.',
      lic.max_cameras, case when lic.max_cameras = 1 then '' else 's' end
      using errcode = 'PT402';
  end if;
  return new;
end;
$$;

drop trigger if exists cameras_licence_limit on public.cameras;
create trigger cameras_licence_limit
  before insert on public.cameras
  for each row execute function public.enforce_camera_licence();
