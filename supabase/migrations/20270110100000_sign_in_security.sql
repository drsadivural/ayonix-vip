-- A second step at sign-in (a code from an authenticator app).
--
-- The sign-in service (GoTrue) keeps the authenticators and checks the codes;
-- a session that passed carries aal2 in its token. This migration makes the
-- database act on it:
--   * whoever has an authenticator must use it: until then their session
--     belongs to no company and has no role, so tables, storage, realtime and
--     functions alike show it nothing (mfa_ok(), asked by the four functions
--     every rule is built on);
--   * a company may require it of its administrators or of everyone, from a
--     date (tenant_security);
--   * an administrator can remove a member's authenticators when the phone is
--     lost, and everything is in the audit trail.
--
-- Nobody is affected until they add an authenticator or their company
-- requires one.

create table if not exists public.tenant_security (
  tenant_id   text primary key references public.tenants(id) on delete cascade,
  mfa_policy  text not null default 'optional' check (mfa_policy in ('optional', 'admins', 'everyone')),
  mfa_from    timestamptz not null default now(),
  updated_by  uuid,
  updated_at  timestamptz not null default now()
);
alter table public.tenant_security enable row level security;
revoke all on public.tenant_security from anon, authenticated;

-- The new permission: sign-in rules, retention and legal holds. Admins only.
do $patch$
declare
  old text := pg_get_functiondef('public.role_permissions(text)'::regprocedure);
  new text;
begin
  if old like '%manage_security%' then return; end if;
  new := regexp_replace(old, $q$('manage_license', 'use_copilot',\s*'approve_enrollment')\]$q$, $q$\1, 'manage_security']$q$);
  if new = old then raise exception 'role_permissions() is not as expected'; end if;
  execute new;
end $patch$;

-- Since when this person's company requires a second step of them; null: it does not.
create or replace function public.mfa_required_from(p_user uuid)
returns timestamptz
language sql stable security definer set search_path = public as $$
  select s.mfa_from
    from public.profiles p join public.tenant_security s on s.tenant_id = p.tenant_id
   where p.id = p_user
     and (s.mfa_policy = 'everyone'
          or (s.mfa_policy = 'admins' and exists (
                select 1 from public.user_roles r where r.user_id = p.id
                   and r.role::text in ('admin', 'site_admin', 'support', 'distributor_admin'))));
$$;

-- Has this session done all that sign-in asks of it?
create or replace function public.mfa_ok()
returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(current_setting('role', true), 'none') not in ('anon', 'authenticated') or auth.uid() is null then
    return true;
  end if;
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'aal', '') = 'aal2' then
    return true;
  end if;
  if exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified') then
    return false;
  end if;
  return coalesce(public.mfa_required_from(auth.uid()) > now(), true);
end $$;

-- The four functions every access rule is built on. For the caller's own
-- session they answer only once mfa_ok(); about other people, as before.
create or replace function public.get_user_tenant_id(_user_id uuid)
returns text language sql stable security definer set search_path to 'public' as $$
  select tenant_id from public.profiles
   where id = _user_id and (_user_id is distinct from auth.uid() or public.mfa_ok()) limit 1;
$$;
create or replace function public.is_platform_admin(_user_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select is_platform_admin from public.profiles
                    where id = _user_id and (not is_platform_admin or _user_id is distinct from auth.uid() or public.mfa_ok())), false);
$$;
create or replace function public.has_role(_user_id uuid, _role app_role)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
     and (_user_id is distinct from auth.uid() or public.mfa_ok());
$$;
create or replace function public.get_user_role(_user_id uuid)
returns app_role language sql stable security definer set search_path to 'public' as $$
  select role from public.user_roles
   where user_id = _user_id and (_user_id is distinct from auth.uid() or public.mfa_ok()) limit 1;
$$;

-- Yes or no, never "unknown". For someone without a company (or without one
-- yet, as above) these compared with null and answered null, and a function
-- that says "if not caller_can(...) then refuse" does not refuse on null.
create or replace function public.caller_can(p_tenant text, p_permission text)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce(current_setting('role', true), 'none') not in ('anon', 'authenticated')
      or coalesce(
        auth.uid() is not null
        and (
          public.is_platform_admin(auth.uid())
          or (
            p_tenant = public.get_user_tenant_id(auth.uid())
            and p_permission = any(public.role_permissions(coalesce(public.get_user_role(auth.uid())::text, 'viewer')))
          )
        ), false);
$$;
create or replace function public.caller_can_access_tenant(_tenant_id text)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce(current_setting('role', true), 'none') not in ('anon', 'authenticated')
      or coalesce(
        auth.uid() is not null
        and (public.is_platform_admin(auth.uid()) or _tenant_id = public.get_user_tenant_id(auth.uid())), false);
$$;

-- Rules that ask only "is this row mine". Reading one's own profile and role
-- stays open: the console needs them to say who is signing in.
drop policy if exists mfa_needed on public.user_notifications;
create policy mfa_needed on public.user_notifications as restrictive for all to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));
drop policy if exists mfa_needed_update on public.profiles;
create policy mfa_needed_update on public.profiles as restrictive for update to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));

-- What the console asks right after sign-in.
create or replace function public.my_mfa()
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'ok', public.mfa_ok(),
    'enrolled', exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified'),
    'required_from', public.mfa_required_from(auth.uid()))
   where auth.uid() is not null;
$$;

create or replace function public.sign_in_security(p_tenant text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.caller_can(p_tenant, 'manage_security') and not public.caller_can(p_tenant, 'manage_users') then
    raise exception 'Your role cannot see sign-in security.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'policy', coalesce((select s.mfa_policy from public.tenant_security s where s.tenant_id = p_tenant), 'optional'),
    'from', (select s.mfa_from from public.tenant_security s where s.tenant_id = p_tenant),
    'members', (select coalesce(jsonb_agg(jsonb_build_object(
                  'user_id', p.id, 'name', coalesce(nullif(p.full_name, ''), p.email),
                  'enrolled', exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified'),
                  'required', public.mfa_required_from(p.id) is not null) order by p.full_name, p.email), '[]')
                  from public.profiles p where p.tenant_id = p_tenant));
end $$;

create or replace function public.mfa_policy_save(p_tenant text, p_policy text, p_grace_days integer default 7)
returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  v_old text;
  v_from timestamptz;
begin
  if not public.caller_can(p_tenant, 'manage_security') then
    raise exception 'Your role cannot change sign-in security.' using errcode = '42501';
  end if;
  if p_policy is null or p_policy not in ('optional', 'admins', 'everyone')
     or p_grace_days is null or p_grace_days not between 0 and 90 then
    raise exception 'Choose who needs the second step, and from when.' using errcode = '22023';
  end if;
  -- Whoever locks the door holds a key that was tried.
  if p_policy <> 'optional' and coalesce(current_setting('role', true), 'none') = 'authenticated'
     and coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'aal', '') <> 'aal2' then
    raise exception 'Set up the second step for your own account first.' using errcode = '22023';
  end if;
  select s.mfa_policy into v_old from public.tenant_security s where s.tenant_id = p_tenant;
  v_from := now() + make_interval(days => p_grace_days);
  insert into public.tenant_security (tenant_id, mfa_policy, mfa_from, updated_by)
  values (p_tenant, p_policy, v_from, auth.uid())
  on conflict (tenant_id) do update
     set mfa_policy = excluded.mfa_policy, mfa_from = excluded.mfa_from, updated_by = excluded.updated_by, updated_at = now();
  perform public.audit_record(p_tenant, 'security.mfa_policy', 'security', null, p_policy,
    jsonb_build_object('from', coalesce(v_old, 'optional'), 'to', p_policy, 'required_from', v_from));
  return v_from;
end $$;

-- The phone is lost: the member signs in with the password alone and, where
-- the company requires it, sets up a new one at once. Signs them out everywhere.
create or replace function public.mfa_reset(p_user uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_tenant text;
  v_name text;
  n integer;
begin
  select p.tenant_id, coalesce(nullif(p.full_name, ''), p.email) into v_tenant, v_name from public.profiles p where p.id = p_user;
  if v_tenant is null or not public.caller_can_access_tenant(v_tenant) then
    raise exception 'No such person.' using errcode = 'P0002';
  end if;
  if not public.caller_can(v_tenant, 'manage_users') then
    raise exception 'Your role cannot do this.' using errcode = '42501';
  end if;
  if p_user = auth.uid() then
    raise exception 'Change your own under Sign-in security.' using errcode = '22023';
  end if;
  -- Nobody opens the account of someone above them.
  if (exists (select 1 from public.user_roles r where r.user_id = p_user and r.role::text = 'admin')
        and not public.caller_can(v_tenant, 'manage_security'))
     or (exists (select 1 from public.profiles p where p.id = p_user and p.is_platform_admin)
        and coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated') and not public.is_platform_admin(auth.uid())) then
    raise exception 'Your role cannot do this for an administrator.' using errcode = '42501';
  end if;
  delete from auth.mfa_factors f where f.user_id = p_user;
  get diagnostics n = row_count;
  delete from auth.sessions s where s.user_id = p_user;
  perform public.audit_record(v_tenant, 'security.mfa_reset', 'user', p_user::text, v_name, jsonb_build_object('authenticators', n));
  return n;
end $$;

-- Added and removed authenticators in the audit trail. Never the secret, and
-- never in the way of signing in.
create or replace function public.mfa_factor_audit()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  f record := case when tg_op = 'DELETE' then old else new end;
  p record;
begin
  begin
    if f.status::text = 'verified' and (tg_op = 'DELETE' or old.status::text <> 'verified') then
      select x.tenant_id, coalesce(nullif(x.full_name, ''), x.email) as name into p from public.profiles x where x.id = f.user_id;
      perform public.audit_record(p.tenant_id, case tg_op when 'DELETE' then 'security.mfa_removed' else 'security.mfa_added' end,
        'user', f.user_id::text, p.name, '{}'::jsonb);
    end if;
  exception when others then
    raise warning 'mfa audit: %', sqlerrm;
  end;
  return null;
end $$;
do $trg$
begin
  drop trigger if exists mfa_factor_audit on auth.mfa_factors;
  create trigger mfa_factor_audit after update of status or delete on auth.mfa_factors
    for each row execute function public.mfa_factor_audit();
exception when others then
  raise notice 'mfa: authenticators are not audited here (%)', sqlerrm;
end $trg$;

-- The rules asked these functions again for every row: 20,000 events took
-- seconds. The answer cannot differ between rows (it depends on the caller
-- alone), so it is now asked once per query. Same rule, same answer.
do $once$
declare
  p record;
  v_using text;
  v_check text;
  v_sql text;
  v_call constant text :=
    '(?<!SELECT )(?<!SELECT public\.)((?:public\.)?(?:get_user_tenant_id|is_platform_admin|has_role)\((?:auth\.)?uid\(\)(?:, ''[a-z_]+''::(?:public\.)?app_role)?\))';
begin
  for p in select * from pg_policies where schemaname = 'public'
              and coalesce(qual, '') || coalesce(with_check, '') ~ v_call loop
    v_using := regexp_replace(p.qual, v_call, '(select \1)', 'g');
    v_check := regexp_replace(p.with_check, v_call, '(select \1)', 'g');
    v_sql := format('alter policy %I on public.%I', p.policyname, p.tablename)
      || case when v_using is not null then format(' using (%s)', v_using) else '' end
      || case when v_check is not null then format(' with check (%s)', v_check) else '' end;
    execute v_sql;
  end loop;
end $once$;

revoke all on function public.mfa_required_from(uuid) from public, anon, authenticated;
revoke all on function public.mfa_factor_audit() from public, anon, authenticated;
revoke all on function public.mfa_ok() from public;
revoke all on function public.my_mfa() from public, anon;
revoke all on function public.sign_in_security(text) from public, anon;
revoke all on function public.mfa_policy_save(text, text, integer) from public, anon;
revoke all on function public.mfa_reset(uuid) from public, anon;
grant execute on function public.mfa_ok() to anon, authenticated, service_role;
grant execute on function public.my_mfa() to authenticated;
grant execute on function public.sign_in_security(text) to authenticated;
grant execute on function public.mfa_policy_save(text, text, integer) to authenticated;
grant execute on function public.mfa_reset(uuid) to authenticated;
