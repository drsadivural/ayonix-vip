-- The licence's clock: the latest time this server has been seen at.
--
-- The engine keeps the mark (inference-server/app/licence.py): it follows
-- real time while the machine runs, whatever the date is set to, and a clock
-- set back more than 36 hours behind it stops the licence until the clock is
-- right. The functions keep a copy here (license-api, gateway-api,
-- verification-api), which they show the engine as a witness, so removing the
-- engine's copy does not bring the clock back; nor does removing this one,
-- whose replacement starts from the latest record the database has.
--
-- Only the server reads and writes it: through the API it would let anyone
-- move a company's licence clock.

create table if not exists public.licence_clock (
  id smallint primary key default 1 check (id = 1),
  mark timestamptz not null,
  updated_at timestamptz not null default now()
);
alter table public.licence_clock enable row level security;
revoke all on public.licence_clock from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on public.licence_clock from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on public.licence_clock from authenticated';
  end if;
end $$;

-- The mark. None yet (a new server, or it was removed): the latest moment
-- this database has a record of, which becomes the mark.
create or replace function public.licence_clock_mark()
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  m timestamptz;
begin
  select mark into m from public.licence_clock where id = 1;
  if m is null then
    select greatest(
      (select max(created_at) from public.verification_logs),
      (select max(created_at) from public.enrollment_images),
      (select max(created_at) from public.persons),
      (select max(last_seen_at) from public.gateways)
    ) into m;
    if m is not null then
      insert into public.licence_clock (id, mark) values (1, m) on conflict (id) do nothing;
      select mark into m from public.licence_clock where id = 1;
    end if;
  end if;
  return m;
end;
$$;

-- The engine's trusted time, taken when it is later than the mark.
create or replace function public.licence_clock_observe(p_at timestamptz)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  m timestamptz;
begin
  if p_at is null then
    return public.licence_clock_mark();
  end if;
  perform public.licence_clock_mark();
  insert into public.licence_clock (id, mark, updated_at) values (1, p_at, now())
  on conflict (id) do update
    set mark = greatest(public.licence_clock.mark, excluded.mark),
        updated_at = case when excluded.mark > public.licence_clock.mark then now() else public.licence_clock.updated_at end
  returning mark into m;
  return m;
end;
$$;

-- A clock reset the engine took (a signed one from the vendor, for a clock
-- that was set far ahead by mistake): the mark comes back down with it.
create or replace function public.licence_clock_reset(p_to timestamptz)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_to is null then
    raise exception 'a clock reset needs the time it resets to' using errcode = '22023';
  end if;
  insert into public.licence_clock (id, mark, updated_at) values (1, p_to, now())
  on conflict (id) do update set mark = excluded.mark, updated_at = now();
  return p_to;
end;
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array['licence_clock_mark()', 'licence_clock_observe(timestamptz)', 'licence_clock_reset(timestamptz)'] loop
    execute format('revoke execute on function public.%s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function public.%s from anon', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke execute on function public.%s from authenticated', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function public.%s to service_role', fn);
    end if;
  end loop;
end $$;

-- Cameras: a licence's expiry is judged against the licence's clock too, so
-- setting the date back does not let more cameras in.
create or replace function public.enforce_camera_licence()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  lic record;
  used integer;
  at timestamptz;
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
  at := greatest(now(), coalesce((select mark from public.licence_clock where id = 1), now()));
  if lic.expires_at <= at then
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
