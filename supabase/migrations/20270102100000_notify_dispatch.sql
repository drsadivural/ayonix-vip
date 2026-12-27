-- Getting queued notifications sent.
--
-- The rules (20270101100000_alert_rules.sql) put messages in
-- notification_outbox. The notify-dispatch function takes them from there
-- and sends them. This is what wakes that function: at once when a message
-- is queued or released, and every minute for retries.
--
-- The database calls the function over HTTP with pg_net, where the server
-- has it (the Supabase Postgres image does). The call carries a key made
-- here, which the function hands back to be checked, so that nobody else
-- can set it running. Where pg_net or the address is missing nothing is
-- lost: messages wait in the outbox, and the console says they are waiting.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- One row: where the function is, and the key the database calls it with.
create table if not exists private.notify_config (
  id boolean primary key default true check (id),
  url text,
  key text not null default encode(extensions.gen_random_bytes(32), 'hex'),
  updated_at timestamptz not null default now()
);
insert into private.notify_config (id) values (true) on conflict do nothing;

-- Set by the server's own tooling (deploy/tencent/server.sh; on Supabase
-- cloud, once, from the SQL editor). Null turns the calls off.
create or replace function public.notify_dispatch_configure(p_url text)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if p_url is not null and p_url !~ '^https?://[^[:space:]]+$' then
    raise exception 'the address must start with http:// or https://' using errcode = '22023';
  end if;
  update private.notify_config set url = p_url, updated_at = now() where id;
end $$;

-- The function asks: is this the key you called me with?
create or replace function public.outbox_kick_check(p_key text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce(
    (select extensions.digest(c.key, 'sha256') = extensions.digest(coalesce(p_key, ''), 'sha256')
       from private.notify_config c where c.id), false);
$$;

-- Wakes the function when something is due. Never raises: a message that
-- could not be announced is still in the outbox for the next minute.
create or replace function public.outbox_kick()
returns boolean
language plpgsql security definer
set search_path = public
as $$
declare
  c private.notify_config;
begin
  select * into c from private.notify_config where id;
  if c.url is null then return false; end if;
  if not exists (select 1 from pg_extension where extname = 'pg_net') then return false; end if;
  if not exists (
    select 1 from public.notification_outbox o
     where (o.status in ('pending', 'failed') and o.next_attempt_at <= now())
        or (o.status = 'sending' and o.claimed_at < now() - interval '5 minutes')
  ) then
    return false;
  end if;
  execute 'select net.http_post(url := $1, body := ''{}''::jsonb, headers := $2, timeout_milliseconds := 60000)'
    using c.url, jsonb_build_object('Content-Type', 'application/json', 'x-dispatch-key', c.key);
  return true;
exception when others then
  raise warning 'notifications: could not wake the sender: %', sqlerrm;
  return false;
end $$;

create or replace function public.outbox_kick_trg()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  perform public.outbox_kick();
  return null;
end $$;

-- Queued: once per statement, however many messages it queued.
drop trigger if exists outbox_kick_on_insert on public.notification_outbox;
create trigger outbox_kick_on_insert after insert on public.notification_outbox
  for each statement execute function public.outbox_kick_trg();

-- Released by a person confirming a match.
drop trigger if exists outbox_kick_on_release on public.notification_outbox;
create trigger outbox_kick_on_release after update of status on public.notification_outbox
  for each row when (old.status = 'held' and new.status = 'pending')
  execute function public.outbox_kick_trg();

-- What the console shows about delivery: is anything able to send, and is
-- anything waiting. Never the key, never the address.
create or replace function public.notification_delivery_status(p_tenant text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.caller_can(p_tenant, 'manage_alert_rules') then
    raise exception 'your role cannot see notification delivery' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'sender_configured', (select c.url is not null from private.notify_config c where c.id)
                         and exists (select 1 from pg_extension where extname = 'pg_net'),
    'waiting', (select count(*) from public.notification_outbox o
                 where o.tenant_id = p_tenant and o.status in ('pending', 'failed', 'sending')),
    'held', (select count(*) from public.notification_outbox o where o.tenant_id = p_tenant and o.status = 'held'),
    'oldest_waiting', (select min(o.created_at) from public.notification_outbox o
                        where o.tenant_id = p_tenant and o.status in ('pending', 'failed', 'sending')),
    'dead_24h', (select count(*) from public.notification_outbox o
                  where o.tenant_id = p_tenant and o.status = 'dead' and o.created_at > now() - interval '24 hours'),
    'sent_24h', (select count(*) from public.notification_outbox o
                  where o.tenant_id = p_tenant and o.status = 'sent' and o.sent_at > now() - interval '24 hours'));
end $$;

revoke all on table private.notify_config from public, anon, authenticated;
revoke all on function public.notify_dispatch_configure(text) from public, anon, authenticated;
revoke all on function public.outbox_kick_check(text) from public, anon, authenticated;
revoke all on function public.outbox_kick() from public, anon, authenticated;
revoke all on function public.outbox_kick_trg() from public, anon, authenticated;
revoke all on function public.notification_delivery_status(text) from public, anon;
grant execute on function public.notify_dispatch_configure(text) to service_role;
grant execute on function public.outbox_kick_check(text) to service_role;
grant execute on function public.outbox_kick() to service_role;
grant execute on function public.notification_delivery_status(text) to authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    begin
      create extension if not exists pg_net;
    exception when others then
      raise notice 'notifications: no pg_net here (%); messages wait in the outbox', sqlerrm;
    end;
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron;
      perform cron.unschedule(jobid) from cron.job where jobname = 'ayonix-outbox-kick';
      perform cron.schedule('ayonix-outbox-kick', '* * * * *', 'select public.outbox_kick()');
    exception when others then
      raise notice 'notifications: no pg_cron here (%); retries wait for the next message', sqlerrm;
    end;
  end if;
end $$;
