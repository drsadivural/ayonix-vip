-- Alert rules: what should happen when something happens.
--
-- The database already raises alerts where facts are recorded (alerts.sql).
-- A rule says what follows from one: who is told, whether an incident is
-- opened, which outside systems hear of it. Rules are data an operator
-- builds on the Alert rules page; nothing here needs programming.
--
--   trigger      what sets it off (rule_triggers below)
--   conditions   which cameras, groups, sites, people; how similar; how good
--   schedule     when it applies (a shift is a schedule)
--   actions      notify people, open an incident, send to a channel
--   cooldown     not again for the same person, camera or device for a while
--   max_per_hour a ceiling per rule, so a fault cannot become a storm
--   escalation   what follows when nobody acknowledges the alert in time
--
-- A rule firing is recorded once (rule_firings); what it sends waits in an
-- outbox and is delivered by the notify-dispatch function, with retries, a
-- log of every attempt and an idempotency key for the receiver.
--
-- A camera's opinion is not an identity. With require_verification (the
-- default), messages to people say the match is unverified, and actions on
-- other systems (webhook, VMS event) are held until a person confirms the
-- match, and dropped if they reject it.
--
-- Module: alert_rules (Professional and Enterprise).

-- ── Where messages go ────────────────────────────────────────────────────────
create table if not exists public.notification_channels (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  kind text not null check (kind in ('email', 'webhook', 'teams')),
  -- email: {"to": [...]}; webhook: {"url": "https://..."}; teams: {"host": "..."}.
  -- include_identity (false unless set): whether messages name the person.
  config jsonb not null default '{}'::jsonb,
  -- webhook: the signing secret; teams: the incoming webhook's whole address,
  -- which is itself the credential. Never returned through the API.
  secret text,
  enabled boolean not null default true,
  -- The last successful delivery of a test message. Until then the console
  -- shows the channel as not tested.
  verified_at timestamptz,
  last_error text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists notification_channels_tenant_name on public.notification_channels (tenant_id, lower(name));

alter table public.notification_channels enable row level security;
drop policy if exists notification_channels_read on public.notification_channels;
create policy notification_channels_read on public.notification_channels for select to authenticated
  using (public.caller_can(tenant_id, 'manage_alert_rules'));
revoke all on public.notification_channels from anon, authenticated;
-- Every column but the secret.
grant select (id, tenant_id, name, kind, config, enabled, verified_at, last_error, created_by, created_at, updated_at)
  on public.notification_channels to authenticated;
grant all on public.notification_channels to service_role;

-- ── Rules ────────────────────────────────────────────────────────────────────
create or replace function public.rule_triggers()
returns text[]
language sql immutable
as $$
  select array[
    'watchlist_match',   -- a camera saw someone on the watchlist (a potential match)
    'person_match',      -- a camera recognised an enrolled person
    'camera_offline',    -- a camera disconnected
    'camera_online',     -- a camera reconnected
    'device_offline',    -- an edge device (AI box, NVR, gateway) stopped reporting
    'device_online',     -- an edge device is back
    'engine_offline',    -- the recognition pipeline is not answering
    'resource_warning',  -- a device's processor, memory or disk is nearly full
    'sync_failure',      -- a device could not take the enrolment database
    'config_change',     -- settings, roles, cameras or the licence were changed
    'license_expiring',  -- the licence ends soon
    'incident_status'    -- an incident was opened or changed status
  ];
$$;

create table if not exists public.alert_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  description text not null default '',
  enabled boolean not null default false,
  trigger text not null check (trigger = any(public.rule_triggers())),
  conditions jsonb not null default '{}'::jsonb check (jsonb_typeof(conditions) = 'object'),
  -- null: always. {"timezone": "Asia/Tokyo", "windows": [{"days": [1,2,3,4,5], "from": "22:00", "to": "06:00"}]}
  schedule jsonb check (schedule is null or jsonb_typeof(schedule) = 'object'),
  priority text not null default 'medium' check (priority in ('critical', 'high', 'medium', 'low')),
  actions jsonb not null default '[]'::jsonb check (jsonb_typeof(actions) = 'array'),
  cooldown_seconds integer not null default 300 check (cooldown_seconds between 0 and 86400),
  max_per_hour integer not null default 60 check (max_per_hour between 1 and 1000),
  -- null: none. {"after_minutes": 10, "notify_roles": [...], "channel_ids": [...], "raise_priority": true}
  escalation jsonb check (escalation is null or jsonb_typeof(escalation) = 'object'),
  require_verification boolean not null default true,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_fired_at timestamptz
);
create index if not exists alert_rules_tenant_trigger_idx on public.alert_rules (tenant_id, trigger) where enabled;
create unique index if not exists alert_rules_tenant_name on public.alert_rules (tenant_id, lower(name));

-- What a rule's JSON may say. Refuses what the engine would not understand,
-- so a rule that saves is a rule that runs.
create or replace function public.alert_rule_check()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  a jsonb;
  w jsonb;
  k text;
begin
  perform public.require_module(new.tenant_id, 'alert_rules');
  for k in select jsonb_object_keys(new.conditions) loop
    if k not in ('camera_ids', 'group_ids', 'site_ids', 'person_ids', 'device_ids', 'min_similarity', 'min_quality',
                 'statuses', 'metric', 'above', 'days_before', 'actor_roles_except', 'entities') then
      raise exception 'unknown condition "%"', k using errcode = '22023';
    end if;
  end loop;
  if new.schedule is not null then
    if jsonb_typeof(new.schedule->'windows') is distinct from 'array' or jsonb_array_length(new.schedule->'windows') = 0 then
      raise exception 'a schedule needs at least one window' using errcode = '22023';
    end if;
    if new.schedule ? 'timezone' and not exists (select 1 from pg_timezone_names where name = new.schedule->>'timezone') then
      raise exception 'unknown time zone "%"', new.schedule->>'timezone' using errcode = '22023';
    end if;
    for w in select * from jsonb_array_elements(new.schedule->'windows') loop
      if (w->>'from') !~ '^([01]\d|2[0-3]):[0-5]\d$' or (w->>'to') !~ '^([01]\d|2[0-3]):[0-5]\d$'
         or jsonb_typeof(w->'days') is distinct from 'array' then
        raise exception 'a schedule window needs days, from and to (HH:MM)' using errcode = '22023';
      end if;
    end loop;
  end if;
  for a in select * from jsonb_array_elements(new.actions) loop
    if coalesce(a->>'type', '') not in ('notify', 'channel', 'create_incident') then
      raise exception 'unknown action "%"', coalesce(a->>'type', '') using errcode = '22023';
    end if;
    if a->>'type' = 'channel' and not exists (
         select 1 from public.notification_channels c
          where c.id = nullif(a->>'channel_id', '')::uuid and c.tenant_id = new.tenant_id) then
      raise exception 'a channel action names one of this company''s channels' using errcode = '22023';
    end if;
  end loop;
  if new.enabled and jsonb_array_length(new.actions) = 0 then
    raise exception 'a rule needs at least one action before it is switched on' using errcode = '22023';
  end if;
  new.updated_at := now();
  if auth.uid() is not null then
    new.updated_by := auth.uid();
    if tg_op = 'INSERT' then
      new.created_by := auth.uid();
    end if;
  end if;
  return new;
end $$;

drop trigger if exists alert_rules_check on public.alert_rules;
create trigger alert_rules_check before insert or update on public.alert_rules
  for each row when (pg_trigger_depth() = 0) execute function public.alert_rule_check();
drop trigger if exists alert_rules_audit on public.alert_rules;
create trigger alert_rules_audit after insert or update of name, enabled, trigger, conditions, schedule, priority, actions,
  cooldown_seconds, max_per_hour, escalation, require_verification or delete on public.alert_rules
  for each row execute function public.audit_row_change('alert_rule', 'name');

alter table public.alert_rules enable row level security;
drop policy if exists alert_rules_read on public.alert_rules;
create policy alert_rules_read on public.alert_rules for select to authenticated
  using (public.caller_can_access_tenant(tenant_id));
drop policy if exists alert_rules_write on public.alert_rules;
create policy alert_rules_write on public.alert_rules for all to authenticated
  using (public.caller_can(tenant_id, 'manage_alert_rules'))
  with check (public.caller_can(tenant_id, 'manage_alert_rules'));
revoke all on public.alert_rules from anon, authenticated;
grant select, insert, update, delete on public.alert_rules to authenticated;
grant all on public.alert_rules to service_role;

-- ── What happened ────────────────────────────────────────────────────────────
create table if not exists public.rule_firings (
  id uuid primary key default gen_random_uuid(),
  rule_id uuid not null references public.alert_rules(id) on delete cascade,
  tenant_id text not null,
  trigger text not null,
  -- Whatever set it off, once: a second dispatch of the same thing is not a second firing.
  dedupe_key text not null,
  -- Who or what it is about, for the cooldown: person:<id>, camera:<id> ...
  subject text not null default '',
  alert_id uuid references public.alerts(id) on delete set null,
  incident_id uuid references public.incidents(id) on delete set null,
  event_id uuid references public.verification_logs(id) on delete set null,
  context jsonb not null default '{}'::jsonb,
  -- How many more would have fired inside the cooldown or over the hourly ceiling.
  suppressed integer not null default 0,
  escalated_at timestamptz,
  created_at timestamptz not null default now(),
  unique (rule_id, dedupe_key)
);
create index if not exists rule_firings_rule_time_idx on public.rule_firings (rule_id, created_at desc);
create index if not exists rule_firings_tenant_time_idx on public.rule_firings (tenant_id, created_at desc);
create index if not exists rule_firings_subject_idx on public.rule_firings (rule_id, subject, created_at desc);
create index if not exists rule_firings_event_idx on public.rule_firings (event_id) where event_id is not null;

create table if not exists public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  rule_id uuid references public.alert_rules(id) on delete set null,
  firing_id uuid references public.rule_firings(id) on delete cascade,
  channel_id uuid references public.notification_channels(id) on delete cascade,
  kind text not null,
  payload jsonb not null,
  -- held: waiting for a person to confirm the match. skipped: they rejected it.
  -- dead: given up after the last retry.
  status text not null default 'pending' check (status in ('held', 'pending', 'sending', 'sent', 'failed', 'dead', 'skipped')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  response_status integer,
  last_error text,
  is_test boolean not null default false,
  idempotency_key text not null unique,
  created_at timestamptz not null default now()
);
create index if not exists notification_outbox_due_idx on public.notification_outbox (next_attempt_at) where status in ('pending', 'failed');
create index if not exists notification_outbox_tenant_idx on public.notification_outbox (tenant_id, created_at desc);
create index if not exists notification_outbox_firing_idx on public.notification_outbox (firing_id);

-- The notification centre: what the console's bell lists, per person.
create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  body text not null default '',
  severity text not null default 'medium',
  -- Where it leads in the console: /alerts?alert=..., /incidents?incident=...
  link text,
  firing_id uuid references public.rule_firings(id) on delete cascade,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists user_notifications_user_idx on public.user_notifications (user_id, created_at desc);
create index if not exists user_notifications_unread_idx on public.user_notifications (user_id) where read_at is null;

alter table public.rule_firings enable row level security;
alter table public.notification_outbox enable row level security;
alter table public.user_notifications enable row level security;
drop policy if exists rule_firings_read on public.rule_firings;
create policy rule_firings_read on public.rule_firings for select to authenticated
  using (public.caller_can_access_tenant(tenant_id));
drop policy if exists notification_outbox_read on public.notification_outbox;
create policy notification_outbox_read on public.notification_outbox for select to authenticated
  using (public.caller_can(tenant_id, 'manage_alert_rules'));
drop policy if exists user_notifications_read on public.user_notifications;
create policy user_notifications_read on public.user_notifications for select to authenticated
  using (user_id = auth.uid());
revoke all on public.rule_firings, public.notification_outbox, public.user_notifications from anon, authenticated;
grant select on public.rule_firings, public.notification_outbox, public.user_notifications to authenticated;
grant all on public.rule_firings, public.notification_outbox, public.user_notifications to service_role;

-- ── Does a rule apply? ───────────────────────────────────────────────────────
-- Is this moment inside the schedule? A window that ends before it starts
-- runs past midnight and belongs to the day it starts on. Days: 1 Monday … 7 Sunday.
create or replace function public.rule_in_schedule(p_schedule jsonb, p_at timestamptz)
returns boolean
language plpgsql stable
set search_path = public
as $$
declare
  v_local timestamp;
  v_dow integer;
  v_prev integer;
  v_time time;
  w jsonb;
  v_from time;
  v_to time;
begin
  if p_schedule is null or jsonb_typeof(p_schedule->'windows') is distinct from 'array' then
    return true;
  end if;
  v_local := p_at at time zone coalesce(nullif(p_schedule->>'timezone', ''), 'UTC');
  v_dow := extract(isodow from v_local)::integer;
  v_prev := case when v_dow = 1 then 7 else v_dow - 1 end;
  v_time := v_local::time;
  for w in select * from jsonb_array_elements(p_schedule->'windows') loop
    v_from := (w->>'from')::time;
    v_to := (w->>'to')::time;
    if v_from <= v_to then
      if w->'days' @> to_jsonb(v_dow) and v_time >= v_from and v_time < v_to then
        return true;
      end if;
    elsif (w->'days' @> to_jsonb(v_dow) and v_time >= v_from)
       or (w->'days' @> to_jsonb(v_prev) and v_time < v_to) then
      return true;
    end if;
  end loop;
  return false;
end $$;

-- Do the conditions hold for what happened? A condition about something the
-- event does not have (a quality floor on an event with no quality score, a
-- camera list on a device alert) does not hold: when in doubt, a rule about
-- particular things stays quiet rather than guessing.
create or replace function public.rule_conditions_match(p_conditions jsonb, p_ctx jsonb)
returns boolean
language plpgsql stable
set search_path = public
as $$
declare
  c jsonb := coalesce(p_conditions, '{}'::jsonb);
  has boolean;
begin
  if jsonb_typeof(c->'camera_ids') = 'array' and jsonb_array_length(c->'camera_ids') > 0
     and not (c->'camera_ids' ? coalesce(p_ctx->>'camera_id', '')) then
    return false;
  end if;
  if jsonb_typeof(c->'site_ids') = 'array' and jsonb_array_length(c->'site_ids') > 0
     and not (c->'site_ids' ? coalesce(p_ctx->>'site_id', '')) then
    return false;
  end if;
  if jsonb_typeof(c->'person_ids') = 'array' and jsonb_array_length(c->'person_ids') > 0
     and not (c->'person_ids' ? coalesce(p_ctx->>'person_id', '')) then
    return false;
  end if;
  if jsonb_typeof(c->'device_ids') = 'array' and jsonb_array_length(c->'device_ids') > 0
     and not (c->'device_ids' ? coalesce(p_ctx->>'gateway_id', '')) then
    return false;
  end if;
  if jsonb_typeof(c->'group_ids') = 'array' and jsonb_array_length(c->'group_ids') > 0 then
    select exists (
      select 1 from public.camera_group_members m
       where m.camera_id = nullif(p_ctx->>'camera_id', '')::uuid
         and c->'group_ids' ? m.group_id::text) into has;
    if not has then
      return false;
    end if;
  end if;
  if c ? 'min_similarity' and coalesce((p_ctx->>'similarity')::real, -1) < (c->>'min_similarity')::real then
    return false;
  end if;
  if c ? 'min_quality' and coalesce((p_ctx->>'quality')::real, -1) < (c->>'min_quality')::real then
    return false;
  end if;
  if jsonb_typeof(c->'statuses') = 'array' and jsonb_array_length(c->'statuses') > 0
     and not (c->'statuses' ? coalesce(p_ctx->>'status', '')) then
    return false;
  end if;
  if c ? 'metric' and coalesce(p_ctx->>'metric', '') <> c->>'metric' then
    return false;
  end if;
  if c ? 'above' and coalesce((p_ctx->>'value')::real, -1) < (c->>'above')::real then
    return false;
  end if;
  if jsonb_typeof(c->'days_before') = 'array' and jsonb_array_length(c->'days_before') > 0
     and not (c->'days_before' @> to_jsonb(coalesce((p_ctx->>'days_left')::integer, -1))) then
    return false;
  end if;
  -- A change by one of these roles is expected; by anyone else it is not.
  if jsonb_typeof(c->'actor_roles_except') = 'array' and c->'actor_roles_except' ? coalesce(p_ctx->>'actor_role', '') then
    return false;
  end if;
  if jsonb_typeof(c->'entities') = 'array' and jsonb_array_length(c->'entities') > 0
     and not (c->'entities' ? coalesce(p_ctx->>'entity_type', '')) then
    return false;
  end if;
  return true;
end $$;

-- A line a person can read, for a notification's title and body.
create or replace function public.rule_message(p_trigger text, p_ctx jsonb, p_identity boolean)
returns jsonb
language sql stable
set search_path = public
as $$
  select jsonb_build_object(
    'title', case p_trigger
      when 'watchlist_match' then 'Potential watchlist match'
      when 'person_match' then 'Person recognised'
      when 'camera_offline' then 'Camera disconnected'
      when 'camera_online' then 'Camera reconnected'
      when 'device_offline' then 'Edge device offline'
      when 'device_online' then 'Edge device back online'
      when 'engine_offline' then 'Recognition service not answering'
      when 'resource_warning' then 'Device resources running low'
      when 'sync_failure' then 'Enrolment database not synchronised'
      when 'config_change' then 'Configuration changed'
      when 'license_expiring' then 'Licence expiring'
      when 'incident_status' then 'Incident ' || coalesce(p_ctx->>'incident_number', '')
      else p_trigger end,
    'body', nullif(concat_ws(' · ',
      case when p_trigger in ('watchlist_match', 'person_match')
           then case when p_identity then p_ctx->>'person_name' else 'identity withheld' end end,
      p_ctx->>'camera_name',
      p_ctx->>'gateway_name',
      p_ctx->>'site_name',
      case when p_ctx ? 'similarity' then 'similarity score ' || to_char(round((p_ctx->>'similarity')::numeric, 2), 'FM0.00') end,
      case when p_trigger = 'resource_warning' then (p_ctx->>'metric') || ' ' || round((p_ctx->>'value')::numeric) || '%' end,
      case when p_trigger = 'license_expiring' then (p_ctx->>'days_left') || ' day(s) left' end,
      case when p_trigger = 'incident_status' then replace(coalesce(p_ctx->>'status', ''), '_', ' ') end,
      case when p_trigger = 'config_change' then concat_ws(' ', p_ctx->>'action', p_ctx->>'summary', 'by', p_ctx->>'actor_name') end,
      p_ctx->>'detail'), ''));
$$;

-- ── Doing what a rule says ───────────────────────────────────────────────────
-- p_which: 'actions', or 'escalation' for the follow-up of an unacknowledged alert.
create or replace function public.rule_run_actions(p_rule public.alert_rules, p_firing public.rule_firings, p_which text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  a jsonb;
  n integer := 0;
  v_actions jsonb;
  v_face boolean := p_rule.trigger in ('watchlist_match', 'person_match');
  v_unverified boolean := v_face and not exists (
    select 1 from public.event_reviews r where r.event_id = p_firing.event_id and r.status = 'confirmed');
  v_link text := case
    when p_firing.incident_id is not null then '/incidents?incident=' || p_firing.incident_id
    when p_firing.alert_id is not null then '/alerts?alert=' || p_firing.alert_id
    else null end;
  v_msg jsonb;
  v_ch public.notification_channels;
  v_incident public.incidents;
  v_site uuid := nullif(p_firing.context->>'site_id', '')::uuid;
  v_esc boolean := p_which = 'escalation';
begin
  if v_esc then
    -- An escalation is written as who else to tell; it runs as actions do.
    select coalesce(jsonb_agg(x), '[]'::jsonb) into v_actions from (
      select jsonb_build_object('type', 'notify', 'roles', p_rule.escalation->'notify_roles') as x
       where jsonb_typeof(p_rule.escalation->'notify_roles') = 'array' and jsonb_array_length(p_rule.escalation->'notify_roles') > 0
      union all
      select jsonb_build_object('type', 'channel', 'channel_id', c) from jsonb_array_elements_text(
        case when jsonb_typeof(p_rule.escalation->'channel_ids') = 'array' then p_rule.escalation->'channel_ids' else '[]'::jsonb end) c
    ) s;
    if coalesce((p_rule.escalation->>'raise_priority')::boolean, false) and p_firing.alert_id is not null then
      update public.alerts set severity = 'critical', updated_at = now()
       where id = p_firing.alert_id and status <> 'resolved' and severity <> 'critical';
    end if;
  else
    v_actions := p_rule.actions;
  end if;

  -- An incident is opened first, whatever the order the actions were written
  -- in, so that every message this firing sends can point at it. Each action
  -- keeps its own number: that number is part of a message's idempotency key.
  for a, n in
    select e.value, e.ordinality from jsonb_array_elements(v_actions) with ordinality e
    order by (e.value->>'type' = 'create_incident') desc, e.ordinality
  loop
    if a->>'type' = 'create_incident' then
      if p_firing.incident_id is null and public.tenant_has_module(p_rule.tenant_id, 'incidents') then
        v_incident := public.incident_open(
          p_rule.tenant_id,
          coalesce(nullif(btrim(a->>'title'), ''), (public.rule_message(p_rule.trigger, p_firing.context, true)->>'title'))
            || coalesce(' · ' || nullif(p_firing.context->>'camera_name', ''), ''),
          'Opened by the rule "' || p_rule.name || '".'
            || case when v_face then ' The match is a camera''s opinion until a person confirms it.' else '' end,
          p_rule.priority, v_site, nullif(p_firing.context->>'camera_id', '')::uuid,
          case when p_firing.event_id is not null then array[p_firing.event_id] end,
          case when p_firing.alert_id is not null then array[p_firing.alert_id] end,
          'rule', false);
        update public.rule_firings set incident_id = v_incident.id where id = p_firing.id;
        v_link := '/incidents?incident=' || v_incident.id;
      end if;

    elsif a->>'type' = 'notify' then
      v_msg := public.rule_message(p_rule.trigger, p_firing.context, true);
      insert into public.user_notifications (tenant_id, user_id, title, body, severity, link, firing_id)
      select p_rule.tenant_id, p.id,
             case when v_esc then 'Escalated: ' else '' end || (v_msg->>'title')
               || case when v_unverified then ' (unverified)' else '' end,
             concat_ws(' · ', v_msg->>'body', 'Rule: ' || p_rule.name),
             case when v_esc then 'critical' else p_rule.priority end, v_link, p_firing.id
        from public.profiles p
        join public.user_roles r on r.user_id = p.id
       where p.tenant_id = p_rule.tenant_id
         and p.status is distinct from 'disabled'
         and (
           (jsonb_typeof(a->'roles') = 'array' and a->'roles' ? r.role::text)
           or (jsonb_typeof(a->'user_ids') = 'array' and a->'user_ids' ? p.id::text)
           or (not (a ? 'roles') and not (a ? 'user_ids') and r.role::text in ('admin', 'supervisor', 'operator'))
         )
         -- Someone limited to sites hears only of theirs.
         and (v_site is null
              or not exists (select 1 from public.user_site_access s where s.user_id = p.id)
              or exists (select 1 from public.user_site_access s where s.user_id = p.id and s.site_id = v_site)
              or r.role::text = 'admin');

    elsif a->>'type' = 'channel' then
      select * into v_ch from public.notification_channels c
       where c.id = nullif(a->>'channel_id', '')::uuid and c.tenant_id = p_rule.tenant_id;
      if found and v_ch.enabled then
        v_msg := public.rule_message(p_rule.trigger, p_firing.context, coalesce((v_ch.config->>'include_identity')::boolean, false));
        insert into public.notification_outbox (tenant_id, rule_id, firing_id, channel_id, kind, payload, status, idempotency_key)
        values (
          p_rule.tenant_id, p_rule.id, p_firing.id, v_ch.id, v_ch.kind,
          jsonb_strip_nulls(jsonb_build_object(
            'id', p_firing.id,
            'rule', jsonb_build_object('id', p_rule.id, 'name', p_rule.name, 'priority', p_rule.priority),
            'trigger', p_rule.trigger,
            'escalation', v_esc,
            'occurred_at', p_firing.created_at,
            'title', v_msg->>'title',
            'text', v_msg->>'body',
            'unverified', v_unverified,
            'notice', case when v_unverified then 'Automated potential match. Not a confirmed identity: a person must verify it.' end,
            'link', v_link,
            'subject', (p_firing.context - 'person_name' - 'quality')
              || case when coalesce((v_ch.config->>'include_identity')::boolean, false)
                      then jsonb_build_object('person_name', p_firing.context->>'person_name') else '{}'::jsonb end)),
          -- Other systems act; people only read. Acting waits for a person.
          case when v_ch.kind = 'webhook' and v_unverified and p_rule.require_verification then 'held' else 'pending' end,
          p_firing.id || ':' || p_which || ':' || n)
        on conflict (idempotency_key) do nothing;
      end if;
    end if;
  end loop;
end $$;

-- Something happened: fire the rules it sets off. Returns how many fired.
-- p_dedupe names the happening (so it fires a rule once, however often it is
-- reported); p_subject names what it is about (for the cooldown).
create or replace function public.rule_dispatch(
  p_tenant text, p_trigger text, p_ctx jsonb, p_dedupe text, p_subject text default ''
) returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  r public.alert_rules;
  f public.rule_firings;
  v_last uuid;
  n integer := 0;
begin
  if not exists (select 1 from public.alert_rules x where x.tenant_id = p_tenant and x.trigger = p_trigger and x.enabled) then
    return 0;
  end if;
  if not public.tenant_has_module(p_tenant, 'alert_rules') then
    return 0;
  end if;
  for r in select * from public.alert_rules x
            where x.tenant_id = p_tenant and x.trigger = p_trigger and x.enabled order by x.created_at loop
    -- One rule failing never stops the others, nor what set them off.
    begin
      if not public.rule_conditions_match(r.conditions, p_ctx) or not public.rule_in_schedule(r.schedule, now()) then
        continue;
      end if;
      perform pg_advisory_xact_lock(hashtext('rule:' || r.id));
      if exists (select 1 from public.rule_firings x where x.rule_id = r.id and x.dedupe_key = p_dedupe) then
        continue;
      end if;
      -- Inside the cooldown for this subject, or over the hour's ceiling:
      -- counted on the last firing, not sent.
      select x.id into v_last from public.rule_firings x
       where x.rule_id = r.id and x.subject = p_subject
         and x.created_at > now() - make_interval(secs => r.cooldown_seconds)
       order by x.created_at desc limit 1;
      if v_last is null and (select count(*) from public.rule_firings x
                              where x.rule_id = r.id and x.created_at > now() - interval '1 hour') >= r.max_per_hour then
        select x.id into v_last from public.rule_firings x where x.rule_id = r.id order by x.created_at desc limit 1;
      end if;
      if v_last is not null then
        update public.rule_firings set suppressed = suppressed + 1 where id = v_last;
        continue;
      end if;

      insert into public.rule_firings (rule_id, tenant_id, trigger, dedupe_key, subject, alert_id, incident_id, event_id, context)
      values (r.id, p_tenant, p_trigger, p_dedupe, coalesce(p_subject, ''),
              nullif(p_ctx->>'alert_id', '')::uuid, nullif(p_ctx->>'incident_id', '')::uuid,
              nullif(p_ctx->>'event_id', '')::uuid, p_ctx)
      returning * into f;
      update public.alert_rules set last_fired_at = now() where id = r.id;
      perform public.rule_run_actions(r, f, 'actions');
      n := n + 1;
    exception when others then
      raise warning 'rules: % (%): %', r.name, r.id, sqlerrm;
    end;
  end loop;
  return n;
end $$;

-- ── What sets rules off ──────────────────────────────────────────────────────
create or replace function public.rules_on_alert()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_trigger text;
  v_ctx jsonb;
  v_site uuid;
  v_site_name text;
begin
  begin
    if tg_op = 'INSERT' then
      v_trigger := case new.kind when 'gateway_offline' then 'device_offline' else new.kind end;
    elsif new.status = 'resolved' and new.resolution = 'auto' and old.status <> 'resolved'
          and new.kind in ('camera_offline', 'gateway_offline') then
      v_trigger := case new.kind when 'camera_offline' then 'camera_online' else 'device_online' end;
    else
      return null;
    end if;
    select coalesce(c.site_id, g.site_id) into v_site
      from (select 1) one
      left join public.cameras c on c.id = new.camera_id
      left join public.gateways g on g.id = new.gateway_id;
    select s.name into v_site_name from public.sites s where s.id = v_site;
    v_ctx := jsonb_strip_nulls(jsonb_build_object(
      'alert_id', new.id, 'kind', new.kind, 'severity', new.severity,
      'camera_id', new.camera_id, 'camera_name', new.details->>'camera_name',
      'gateway_id', new.gateway_id, 'gateway_name', new.details->>'gateway_name',
      'site_id', v_site, 'site_name', v_site_name,
      'person_id', new.person_id, 'person_name', new.details->>'person_name',
      'event_id', new.event_id, 'similarity', new.similarity,
      'quality', (select nullif(v.metadata->>'quality', '')::real from public.verification_logs v where v.id = new.event_id),
      'detail', new.details->>'detail'));
    perform public.rule_dispatch(
      new.tenant_id, v_trigger, v_ctx,
      v_trigger || ':' || new.id,
      coalesce('person:' || new.person_id, 'camera:' || new.camera_id, 'device:' || new.gateway_id, new.kind));
  exception when others then
    raise warning 'rules: alert %: %', new.id, sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists rules_on_alert_insert on public.alerts;
create trigger rules_on_alert_insert after insert on public.alerts
  for each row execute function public.rules_on_alert();
drop trigger if exists rules_on_alert_resolved on public.alerts;
create trigger rules_on_alert_resolved after update of status on public.alerts
  for each row when (old.status is distinct from new.status) execute function public.rules_on_alert();

create or replace function public.rules_on_incident_activity()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  i public.incidents;
begin
  begin
    if new.action not in ('created', 'status') then
      return null;
    end if;
    select * into i from public.incidents where id = new.incident_id;
    -- An incident a rule opened does not set rules off again.
    if not found or (new.action = 'created' and i.source = 'rule') then
      return null;
    end if;
    perform public.rule_dispatch(
      i.tenant_id, 'incident_status',
      jsonb_strip_nulls(jsonb_build_object(
        'incident_id', i.id, 'incident_number', i.number, 'status', i.status, 'priority', i.priority,
        'camera_id', i.camera_id, 'site_id', i.site_id,
        'site_name', (select s.name from public.sites s where s.id = i.site_id),
        'camera_name', (select c.name from public.cameras c where c.id = i.camera_id),
        'detail', i.title)),
      'incident:' || new.id, 'incident:' || i.id || ':' || i.status);
  exception when others then
    raise warning 'rules: incident %: %', new.incident_id, sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists rules_on_incident_activity on public.incident_activity;
create trigger rules_on_incident_activity after insert on public.incident_activity
  for each row execute function public.rules_on_incident_activity();

create or replace function public.rules_on_audit()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  begin
    if new.entity_type not in ('settings', 'role', 'site_access', 'license', 'camera', 'alert_rule', 'site', 'watchlist')
       or new.action like 'alert_rule.%' and new.actor_role = 'system' then
      return null;
    end if;
    perform public.rule_dispatch(
      new.tenant_id, 'config_change',
      jsonb_strip_nulls(jsonb_build_object(
        'action', new.action, 'entity_type', new.entity_type, 'entity_id', new.entity_id,
        'summary', new.summary, 'actor_id', new.actor_id, 'actor_name', new.actor_name, 'actor_role', new.actor_role)),
      'audit:' || new.seq, 'config:' || new.entity_type || ':' || coalesce(new.entity_id, ''));
  exception when others then
    raise warning 'rules: audit %: %', new.seq, sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists rules_on_audit on public.audit_trail;
create trigger rules_on_audit after insert on public.audit_trail
  for each row execute function public.rules_on_audit();

-- A device that could not take a person's template.
create or replace function public.rules_on_template_gap()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_tenant text;
begin
  begin
    select e.tenant_id into v_tenant from public.enrollment_images e where e.id = new.enrollment_image_id;
    if v_tenant is not null then
      perform public.rule_dispatch(v_tenant, 'sync_failure',
        jsonb_build_object('detail', new.reason, 'model_version', new.model_version),
        'gap:' || new.enrollment_image_id || ':' || new.model_version, 'sync:' || new.model_version);
    end if;
  exception when others then
    raise warning 'rules: template gap: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists rules_on_template_gap on public.device_template_gaps;
create trigger rules_on_template_gap after insert on public.device_template_gaps
  for each row execute function public.rules_on_template_gap();

-- What no single change announces: a licence nearing its end, a device
-- running out of room, an alert nobody acknowledged. Once a minute where
-- pg_cron runs, and whenever the console asks (rules_check).
create or replace function public.rules_sweep(p_tenant text default null)
returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  n integer := 0;
  x record;
  r public.alert_rules;
  f public.rule_firings;
  v_days integer;
begin
  for x in
    select l.tenant_id, l.expires_at, l.license_id
      from public.tenant_licenses l
     where l.expires_at is not null and (p_tenant is null or l.tenant_id = p_tenant)
       and exists (select 1 from public.alert_rules a where a.tenant_id = l.tenant_id and a.trigger = 'license_expiring' and a.enabled)
  loop
    v_days := ceil(extract(epoch from (x.expires_at - now())) / 86400.0)::integer;
    if v_days between 0 and 90 then
      n := n + public.rule_dispatch(x.tenant_id, 'license_expiring',
        jsonb_build_object('days_left', v_days, 'expires_at', x.expires_at, 'license_id', x.license_id),
        'license:' || coalesce(x.license_id, '') || ':' || v_days, 'license');
    end if;
  end loop;

  for x in
    select g.tenant_id, g.id, g.name, g.site_id, m.metric, m.value
      from public.gateways g
      cross join lateral (values
        ('cpu', nullif(g.stats #>> '{system,cpu,percent}', '')::real),
        ('memory', nullif(g.stats #>> '{system,memory,percent}', '')::real),
        ('disk', nullif(g.stats #>> '{system,disk,percent}', '')::real),
        ('gpu', nullif(g.stats #>> '{system,gpu,percent}', '')::real)) as m(metric, value)
     where g.status = 'ONLINE' and m.value is not null and m.value >= 50
       and (p_tenant is null or g.tenant_id = p_tenant)
       and exists (select 1 from public.alert_rules a where a.tenant_id = g.tenant_id and a.trigger = 'resource_warning' and a.enabled)
  loop
    n := n + public.rule_dispatch(x.tenant_id, 'resource_warning',
      jsonb_strip_nulls(jsonb_build_object('gateway_id', x.id, 'gateway_name', x.name, 'site_id', x.site_id,
                                           'metric', x.metric, 'value', x.value)),
      'resource:' || x.id || ':' || x.metric || ':' || to_char(now(), 'YYYYMMDDHH24'), 'device:' || x.id || ':' || x.metric);
  end loop;

  -- Escalation: the rule fired, its alert is still open (nobody acknowledged
  -- it), and the time the rule allows has passed.
  for f in
    select fi.* from public.rule_firings fi
      join public.alert_rules a on a.id = fi.rule_id
      join public.alerts al on al.id = fi.alert_id
     where fi.escalated_at is null and a.enabled and a.escalation is not null
       and al.status = 'open'
       and fi.created_at <= now() - make_interval(mins => greatest(1, coalesce((a.escalation->>'after_minutes')::integer, 10)))
       and (p_tenant is null or fi.tenant_id = p_tenant)
     for update of fi skip locked
  loop
    begin
      select * into r from public.alert_rules where id = f.rule_id;
      update public.rule_firings set escalated_at = now() where id = f.id;
      perform public.rule_run_actions(r, f, 'escalation');
      n := n + 1;
    exception when others then
      raise warning 'rules: escalation %: %', f.id, sqlerrm;
    end;
  end loop;
  return n;
end $$;

create or replace function public.rules_check(p_tenant text)
returns integer
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.caller_can_access_tenant(p_tenant) then
    raise exception 'not allowed to check this company' using errcode = '42501';
  end if;
  return public.rules_sweep(p_tenant);
end $$;

-- A person's verdict releases what was waiting for it, or drops it.
create or replace function public.rules_on_review()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  begin
    if tg_op = 'DELETE' then
      return null;
    end if;
    if new.status = 'confirmed' then
      update public.notification_outbox o
         set status = 'pending', next_attempt_at = now(),
             payload = o.payload - 'notice' || jsonb_build_object('unverified', false, 'verified_by', new.reviewer_name, 'verified_at', new.reviewed_at)
       where o.status = 'held' and o.firing_id in (select f.id from public.rule_firings f where f.event_id = new.event_id);
    elsif new.status = 'rejected' then
      update public.notification_outbox o
         set status = 'skipped', last_error = 'the match was rejected by ' || coalesce(new.reviewer_name, 'a reviewer')
       where o.status = 'held' and o.firing_id in (select f.id from public.rule_firings f where f.event_id = new.event_id);
    end if;
  exception when others then
    raise warning 'rules: review %: %', new.event_id, sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists rules_on_review on public.event_reviews;
create trigger rules_on_review after insert or update of status on public.event_reviews
  for each row execute function public.rules_on_review();

-- ── Delivery (the notify-dispatch function) ──────────────────────────────────
-- Takes what is due, a batch at a time; two workers never take the same row.
-- A row left "sending" for five minutes (its worker died) is due again.
create or replace function public.outbox_claim(p_limit integer default 20)
returns table (id uuid, tenant_id text, kind text, payload jsonb, attempts integer, idempotency_key text,
               is_test boolean, channel_config jsonb, channel_secret text)
language plpgsql security definer
set search_path = public
as $$
begin
  return query
  with due as (
    select o.id from public.notification_outbox o
     where (o.status in ('pending', 'failed') and o.next_attempt_at <= now())
        or (o.status = 'sending' and o.claimed_at < now() - interval '5 minutes')
     order by o.next_attempt_at
     limit least(greatest(coalesce(p_limit, 20), 1), 100)
     for update skip locked
  ), taken as (
    update public.notification_outbox o
       set status = 'sending', attempts = o.attempts + 1, claimed_at = now()
      from due where o.id = due.id
    returning o.*
  )
  select t.id, t.tenant_id, t.kind, t.payload, t.attempts, t.idempotency_key, t.is_test, c.config, c.secret
    from taken t left join public.notification_channels c on c.id = t.channel_id;
end $$;

-- The result of an attempt. A failure worth retrying waits 1, 5, 15, 60 and
-- 240 minutes; after the sixth attempt, or at once when retrying cannot help
-- (the receiver said the request itself is wrong), it is given up as dead.
create or replace function public.outbox_complete(
  p_id uuid, p_ok boolean, p_response_status integer default null, p_error text default null, p_retry boolean default true
) returns text
language plpgsql security definer
set search_path = public
as $$
declare
  o public.notification_outbox;
  v_status text;
  v_wait interval;
begin
  select * into o from public.notification_outbox where id = p_id for update;
  if not found or o.status <> 'sending' then
    return null;
  end if;
  if p_ok then
    v_status := 'sent';
  elsif not coalesce(p_retry, true) or o.attempts >= 6 then
    v_status := 'dead';
  else
    v_status := 'failed';
    v_wait := (array['1 minute', '5 minutes', '15 minutes', '1 hour', '4 hours'])[least(o.attempts, 5)]::interval;
  end if;
  update public.notification_outbox
     set status = v_status, response_status = p_response_status,
         last_error = case when p_ok then null else left(coalesce(p_error, 'failed'), 500) end,
         sent_at = case when p_ok then now() end,
         next_attempt_at = case when v_status = 'failed' then now() + v_wait else next_attempt_at end
   where id = p_id;
  if o.channel_id is not null then
    update public.notification_channels
       set last_error = case when p_ok then null else left(coalesce(p_error, 'failed'), 500) end,
           verified_at = case when p_ok and o.is_test then now() else verified_at end
     where id = o.channel_id;
  end if;
  return v_status;
end $$;

revoke all on function public.outbox_claim(integer) from public, anon, authenticated;
revoke all on function public.outbox_complete(uuid, boolean, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.outbox_claim(integer) to service_role;
grant execute on function public.outbox_complete(uuid, boolean, integer, text, boolean) to service_role;

-- ── What people do ───────────────────────────────────────────────────────────
-- Adds or changes a channel. p_secret null keeps the one stored.
create or replace function public.notification_channel_save(
  p_tenant text, p_id uuid, p_name text, p_kind text, p_config jsonb, p_secret text default null, p_enabled boolean default true
) returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  v_id uuid := p_id;
  v_url text;
  v_config jsonb := coalesce(p_config, '{}'::jsonb);
begin
  if not public.caller_can(p_tenant, 'manage_alert_rules') then
    raise exception 'your role cannot change notification channels' using errcode = '42501';
  end if;
  perform public.require_module(p_tenant, 'alert_rules');
  if p_kind = 'webhook' then
    v_url := v_config->>'url';
  elsif p_kind = 'teams' then
    v_url := p_secret;
    if p_secret is not null then
      v_config := v_config || jsonb_build_object('host', substring(p_secret from '^https://([^/]+)'));
    end if;
  elsif p_kind = 'email' then
    if jsonb_typeof(v_config->'to') is distinct from 'array' or jsonb_array_length(v_config->'to') = 0
       or exists (select 1 from jsonb_array_elements_text(v_config->'to') e where e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
      raise exception 'an email channel needs at least one valid address' using errcode = '22023';
    end if;
  else
    raise exception 'unknown kind of channel' using errcode = '22023';
  end if;
  -- Outside systems are reached over HTTPS only.
  if p_kind in ('webhook', 'teams') and (v_id is null or v_url is not null) and coalesce(v_url, '') !~ '^https://[^/\s]+' then
    raise exception 'the address must start with https://' using errcode = '22023';
  end if;

  if v_id is null then
    insert into public.notification_channels (tenant_id, name, kind, config, secret, enabled, created_by)
    values (p_tenant, btrim(p_name), p_kind, v_config, p_secret, coalesce(p_enabled, true), auth.uid())
    returning id into v_id;
    perform public.audit_record(p_tenant, 'channel.created', 'channel', v_id::text, btrim(p_name), jsonb_build_object('kind', p_kind));
  else
    update public.notification_channels c
       set name = btrim(p_name), config = v_config, enabled = coalesce(p_enabled, true), updated_at = now(),
           secret = coalesce(p_secret, c.secret),
           -- A new address has not been tested.
           verified_at = case when p_secret is not null or c.config is distinct from v_config then null else c.verified_at end
     where c.id = v_id and c.tenant_id = p_tenant and c.kind = p_kind;
    if not found then
      raise exception 'no such channel' using errcode = 'P0002';
    end if;
    perform public.audit_record(p_tenant, 'channel.changed', 'channel', v_id::text, btrim(p_name), jsonb_build_object('kind', p_kind));
  end if;
  return v_id;
end $$;

create or replace function public.notification_channel_delete(p_channel uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  c public.notification_channels;
begin
  select * into c from public.notification_channels where id = p_channel;
  if not found or not public.caller_can(c.tenant_id, 'manage_alert_rules') then
    raise exception 'no such channel' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.alert_rules r
              where r.tenant_id = c.tenant_id
                and (r.actions @> jsonb_build_array(jsonb_build_object('type', 'channel', 'channel_id', p_channel::text))
                     or r.escalation->'channel_ids' ? p_channel::text)) then
    raise exception 'a rule still sends to this channel: change the rule first' using errcode = '23503';
  end if;
  delete from public.notification_channels where id = p_channel;
  perform public.audit_record(c.tenant_id, 'channel.deleted', 'channel', p_channel::text, c.name, jsonb_build_object('kind', c.kind));
end $$;

-- Sends one test message to the channel; a delivery marks it verified.
create or replace function public.notification_channel_test(p_channel uuid)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  c public.notification_channels;
  v_id uuid;
begin
  select * into c from public.notification_channels where id = p_channel;
  if not found or not public.caller_can(c.tenant_id, 'manage_alert_rules') then
    raise exception 'no such channel' using errcode = 'P0002';
  end if;
  insert into public.notification_outbox (tenant_id, channel_id, kind, payload, is_test, idempotency_key)
  values (c.tenant_id, c.id, c.kind,
          jsonb_build_object('id', gen_random_uuid(), 'test', true, 'trigger', 'test', 'occurred_at', now(),
                             'title', 'Ayonix FRS test message',
                             'text', 'This channel is set up correctly. No alert was raised.'),
          true, 'test:' || c.id || ':' || gen_random_uuid())
  returning id into v_id;
  return v_id;
end $$;

-- What a rule would have done over a past period, without doing any of it:
-- nothing is recorded, nobody is told. p_rule is the rule as it stands on the
-- page, saved or not.
create or replace function public.alert_rule_simulate(
  p_tenant text, p_rule jsonb, p_since timestamptz default null, p_until timestamptz default null
) returns table (at timestamptz, outcome text, subject text, title text, body text, alert_id uuid)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_trigger text := p_rule->>'trigger';
  v_conditions jsonb := coalesce(p_rule->'conditions', '{}'::jsonb);
  v_schedule jsonb := case when jsonb_typeof(p_rule->'schedule') = 'object' then p_rule->'schedule' end;
  v_cooldown integer := coalesce((p_rule->>'cooldown_seconds')::integer, 300);
  v_max integer := coalesce((p_rule->>'max_per_hour')::integer, 60);
  v_since timestamptz := coalesce(p_since, now() - interval '7 days');
  v_until timestamptz := coalesce(p_until, now());
  x record;
  v_ctx jsonb;
  v_last jsonb := '{}'::jsonb;
  v_fired timestamptz[] := '{}';
  v_msg jsonb;
  v_out text;
begin
  if not public.caller_can(p_tenant, 'manage_alert_rules') then
    raise exception 'your role cannot test alert rules' using errcode = '42501';
  end if;
  if v_trigger is null or not (v_trigger = any(public.rule_triggers())) then
    raise exception 'unknown trigger' using errcode = '22023';
  end if;
  if v_trigger not in ('watchlist_match', 'person_match', 'camera_offline', 'device_offline', 'engine_offline') then
    raise exception 'this trigger has no recorded history to replay; it can be tested by switching the rule on with a notify action only'
      using errcode = '0A000';
  end if;
  for x in
    select a.*, coalesce(c.site_id, g.site_id) as the_site,
           (select nullif(v.metadata->>'quality', '')::real from public.verification_logs v where v.id = a.event_id) as quality
      from public.alerts a
      left join public.cameras c on c.id = a.camera_id
      left join public.gateways g on g.id = a.gateway_id
     where a.tenant_id = p_tenant and a.created_at >= v_since and a.created_at < v_until
       and a.kind = case v_trigger when 'device_offline' then 'gateway_offline' else v_trigger end
     order by a.created_at
     limit 2000
  loop
    v_ctx := jsonb_strip_nulls(jsonb_build_object(
      'alert_id', x.id, 'camera_id', x.camera_id, 'camera_name', x.details->>'camera_name',
      'gateway_id', x.gateway_id, 'gateway_name', x.details->>'gateway_name', 'site_id', x.the_site,
      'person_id', x.person_id, 'person_name', x.details->>'person_name',
      'similarity', x.similarity, 'quality', x.quality));
    subject := coalesce('person:' || x.person_id, 'camera:' || x.camera_id, 'device:' || x.gateway_id, x.kind);
    if not public.rule_conditions_match(v_conditions, v_ctx) then
      continue;
    end if;
    if not public.rule_in_schedule(v_schedule, x.created_at) then
      v_out := 'outside_schedule';
    elsif v_last ? subject and (v_last->>subject)::timestamptz > x.created_at - make_interval(secs => v_cooldown) then
      v_out := 'cooldown';
    elsif (select count(*) from unnest(v_fired) t where t > x.created_at - interval '1 hour') >= v_max then
      v_out := 'rate_limited';
    else
      v_out := 'would_fire';
      v_last := v_last || jsonb_build_object(subject, x.created_at);
      v_fired := v_fired || x.created_at;
    end if;
    v_msg := public.rule_message(v_trigger, v_ctx, true);
    at := x.created_at; outcome := v_out; title := v_msg->>'title'; body := v_msg->>'body'; alert_id := x.id;
    return next;
  end loop;
end $$;

-- The bell: mark as read (p_ids null: all of the caller's).
create or replace function public.notifications_mark_read(p_ids uuid[] default null)
returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  n integer;
begin
  update public.user_notifications set read_at = now()
   where user_id = auth.uid() and read_at is null and (p_ids is null or id = any(p_ids));
  get diagnostics n = row_count;
  return n;
end $$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'rule_run_actions(public.alert_rules, public.rule_firings, text)',
    'rule_dispatch(text, text, jsonb, text, text)',
    'rules_on_alert()', 'rules_on_incident_activity()', 'rules_on_audit()', 'rules_on_template_gap()',
    'rules_on_review()', 'rules_sweep(text)', 'alert_rule_check()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  execute 'grant execute on function public.rule_dispatch(text, text, jsonb, text, text) to service_role';
  execute 'grant execute on function public.rules_sweep(text) to service_role';
  foreach f in array array[
    'rule_triggers()', 'rule_in_schedule(jsonb, timestamptz)', 'rule_conditions_match(jsonb, jsonb)',
    'rule_message(text, jsonb, boolean)', 'rules_check(text)',
    'notification_channel_save(text, uuid, text, text, jsonb, text, boolean)',
    'notification_channel_delete(uuid)', 'notification_channel_test(uuid)',
    'alert_rule_simulate(text, jsonb, timestamptz, timestamptz)', 'notifications_mark_read(uuid[])'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

-- Live: the bell follows new notifications.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables)
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'user_notifications') then
    alter publication supabase_realtime add table public.user_notifications;
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron;
      perform cron.unschedule(jobid) from cron.job where jobname = 'ayonix-rules-sweep';
      perform cron.schedule('ayonix-rules-sweep', '* * * * *', 'select public.rules_sweep()');
    exception when others then
      raise notice 'rules: no pg_cron here (%); the console checks while it is open', sqlerrm;
    end;
  end if;
end $$;
