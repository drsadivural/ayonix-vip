/**
 * Alert rules from the database (supabase/migrations/20270101100000_alert_rules.sql
 * and 20270102100000_notify_dispatch.sql): the rules, the channels they send
 * to, what fired, what is waiting to be delivered, and what a rule would have
 * done over the past. There is no live feed here: lists are re-read on a timer
 * and after every change.
 */
import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import type { RulePayload, RulePriority, RuleTrigger } from "./present";

export interface RuleAction {
  type: "notify" | "channel" | "create_incident";
  roles?: string[];
  user_ids?: string[];
  channel_id?: string;
  title?: string;
}
export interface RuleWindow { days: number[]; from: string; to: string }
export interface RuleSchedule { timezone?: string; windows: RuleWindow[] }
export interface RuleEscalation { after_minutes?: number; notify_roles?: string[]; channel_ids?: string[]; raise_priority?: boolean }

export interface AlertRule {
  id: string;
  tenant_id: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger: RuleTrigger;
  conditions: Record<string, unknown>;
  schedule: RuleSchedule | null;
  priority: RulePriority;
  actions: RuleAction[];
  cooldown_seconds: number;
  max_per_hour: number;
  escalation: RuleEscalation | null;
  require_verification: boolean;
  created_at: string;
  updated_at: string;
  last_fired_at: string | null;
}

export type ChannelKind = "email" | "webhook" | "teams";
export interface Channel {
  id: string;
  tenant_id: string;
  name: string;
  kind: ChannelKind;
  config: { to?: string[]; url?: string; host?: string; include_identity?: boolean };
  enabled: boolean;
  verified_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface Firing {
  id: string;
  rule_id: string;
  trigger: string;
  subject: string;
  alert_id: string | null;
  incident_id: string | null;
  event_id: string | null;
  context: Record<string, unknown>;
  suppressed: number;
  escalated_at: string | null;
  created_at: string;
}

export type OutboxStatus = "held" | "pending" | "sending" | "sent" | "failed" | "dead" | "skipped";
export interface OutboxRow {
  id: string;
  rule_id: string | null;
  firing_id: string | null;
  channel_id: string | null;
  kind: string;
  status: OutboxStatus;
  attempts: number;
  next_attempt_at: string;
  sent_at: string | null;
  response_status: number | null;
  last_error: string | null;
  is_test: boolean;
  created_at: string;
}

export interface DeliveryStatus {
  sender_configured: boolean;
  waiting: number;
  held: number;
  oldest_waiting: string | null;
  dead_24h: number;
  sent_24h: number;
}

export type SimOutcome = "would_fire" | "cooldown" | "rate_limited" | "outside_schedule";
export interface SimRow {
  at: string;
  outcome: SimOutcome;
  subject: string;
  title: string;
  body: string | null;
  alert_id: string | null;
}

export interface Named { id: string; name: string }
export interface Member { id: string; name: string; role: string }

/** A refusal from the server, with its code (42501 not allowed, PT402 licence, 22023 bad input, P0002 not found). */
export class ServerError extends Error {
  code: string;
  constructor(message: string, code = "") {
    super(message);
    this.code = code;
  }
}

// These tables and functions are newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

interface Answer { data: unknown; error: { message: string; code?: string } | null }
async function ask<T>(query: PromiseLike<Answer>): Promise<T> {
  const { data, error } = await query;
  if (error) throw new ServerError(error.message, error.code ?? "");
  return data as T;
}

function useTenantId(): string {
  return useAuth().user?.tenantId ?? "";
}

const CHANNEL_COLUMNS = "id, tenant_id, name, kind, config, enabled, verified_at, last_error, created_at, updated_at";
const OUTBOX_COLUMNS =
  "id, rule_id, firing_id, channel_id, kind, status, attempts, next_attempt_at, sent_at, response_status, last_error, is_test, created_at";

export function useRules() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["alert-rules", "rules", tenantId],
    queryFn: () => ask<AlertRule[]>(db.from("alert_rules").select("*").eq("tenant_id", tenantId).order("name", { ascending: true })).then((r) => r ?? []),
    enabled: !!tenantId,
    refetchInterval: 30_000,
  });
}

/** Adds a rule, or changes the one named. The server checks the whole of it. */
export function useSaveRule() {
  const tenantId = useTenantId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, rule }: { id: string | null; rule: RulePayload }) =>
      id
        ? ask<AlertRule>(db.from("alert_rules").update(rule).eq("id", id).select("*").single())
        : ask<AlertRule>(db.from("alert_rules").insert({ tenant_id: tenantId, ...rule }).select("*").single()),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["alert-rules"] }),
  });
}

/** Switches a rule on or off. The switch moves at once, and moves back if the server refuses. */
export function useToggleRule() {
  const tenantId = useTenantId();
  const queryClient = useQueryClient();
  const key = ["alert-rules", "rules", tenantId];
  const mutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean; before?: AlertRule[] }) =>
      ask<AlertRule>(db.from("alert_rules").update({ enabled }).eq("id", id).select("*").single()),
    onError: (_e, v) => {
      if (v.before) queryClient.setQueryData(key, v.before);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  return (id: string, enabled: boolean, onError: (e: Error) => void, onSettled?: () => void) => {
    // A reading already under way would put the old state back.
    void queryClient.cancelQueries({ queryKey: key });
    const before = queryClient.getQueryData<AlertRule[]>(key);
    queryClient.setQueryData<AlertRule[]>(key, (rules) => rules?.map((r) => (r.id === id ? { ...r, enabled } : r)));
    mutation.mutate({ id, enabled, before }, { onError, onSettled });
  };
}

export function useDeleteRule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => ask<unknown>(db.from("alert_rules").delete().eq("id", id).select("id")),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["alert-rules"] }),
  });
}

/** What the rule on the page would have done since then. Nothing is recorded or sent. */
export function useSimulate() {
  const tenantId = useTenantId();
  return useMutation({
    mutationFn: ({ rule, since }: { rule: RulePayload; since: string }) =>
      ask<SimRow[]>(db.rpc("alert_rule_simulate", { p_tenant: tenantId, p_rule: rule, p_since: since, p_until: null })).then((r) => r ?? []),
  });
}

/** The channels, without their secrets: those are written, never read. */
export function useChannels() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["alert-rules", "channels", tenantId],
    queryFn: () =>
      ask<Channel[]>(db.from("notification_channels").select(CHANNEL_COLUMNS).eq("tenant_id", tenantId).order("name", { ascending: true })).then((r) => r ?? []),
    enabled: !!tenantId,
    refetchInterval: 30_000,
  });
}

export interface ChannelInput {
  id: string | null;
  name: string;
  kind: ChannelKind;
  config: Channel["config"];
  /** null keeps the secret the server has. */
  secret: string | null;
  enabled: boolean;
}

export function useSaveChannel() {
  const tenantId = useTenantId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (c: ChannelInput) =>
      ask<string>(db.rpc("notification_channel_save", {
        p_tenant: tenantId, p_id: c.id, p_name: c.name, p_kind: c.kind, p_config: c.config, p_secret: c.secret, p_enabled: c.enabled,
      })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["alert-rules", "channels"] }),
  });
}

export function useDeleteChannel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => ask<unknown>(db.rpc("notification_channel_delete", { p_channel: id })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["alert-rules"] }),
  });
}

/** Queues one test message; the answer is the message's place in the outbox. */
export function useTestChannel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => ask<string>(db.rpc("notification_channel_test", { p_channel: id })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["alert-rules", "delivery"] }),
  });
}

const SETTLED: OutboxStatus[] = ["sent", "dead", "skipped"];

/** One queued message, followed until it is delivered or given up. */
export function useOutboxMessage(id: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["alert-rules", "delivery", "message", id],
    queryFn: () => ask<OutboxRow | null>(db.from("notification_outbox").select(OUTBOX_COLUMNS).eq("id", id).maybeSingle()),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data && SETTLED.includes((q.state.data as OutboxRow).status) ? false : 2_000),
  });
  const status = query.data?.status;
  useEffect(() => {
    // Delivered or given up: the channel's own state has changed with it.
    if (status && SETTLED.includes(status)) queryClient.invalidateQueries({ queryKey: ["alert-rules", "channels"] });
  }, [status, queryClient]);
  return query;
}

export function useFirings() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["alert-rules", "delivery", "firings", tenantId],
    queryFn: () =>
      ask<Firing[]>(db.from("rule_firings")
        .select("id, rule_id, trigger, subject, alert_id, incident_id, event_id, context, suppressed, escalated_at, created_at")
        .eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(50)).then((r) => r ?? []),
    enabled: !!tenantId,
    refetchInterval: 15_000,
  });
}

export function useOutbox() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["alert-rules", "delivery", "outbox", tenantId],
    queryFn: () =>
      ask<OutboxRow[]>(db.from("notification_outbox").select(OUTBOX_COLUMNS)
        .eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(50)).then((r) => r ?? []),
    enabled: !!tenantId,
    refetchInterval: 15_000,
  });
}

export function useDeliveryStatus() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["alert-rules", "delivery", "status", tenantId],
    queryFn: () => ask<DeliveryStatus>(db.rpc("notification_delivery_status", { p_tenant: tenantId })),
    enabled: !!tenantId,
    refetchInterval: 15_000,
  });
}

/** What a rule's conditions and actions choose from. */
export function useRuleOptions() {
  const tenantId = useTenantId();
  const { user } = useAuth();
  const userId = user?.id ?? "";
  const named = (table: string) => () =>
    ask<Named[]>(db.from(table).select("id, name").eq("tenant_id", tenantId).order("name", { ascending: true })).then((r) => r ?? []);
  const opts = { enabled: !!tenantId, staleTime: 60_000 };
  const cameras = useQuery({ queryKey: ["alert-rules", "options", "cameras", tenantId], queryFn: named("cameras"), ...opts });
  const groups = useQuery({ queryKey: ["alert-rules", "options", "groups", tenantId], queryFn: named("camera_groups"), ...opts });
  const sites = useQuery({ queryKey: ["alert-rules", "options", "sites", tenantId], queryFn: named("sites"), ...opts });
  const devices = useQuery({ queryKey: ["alert-rules", "options", "devices", tenantId], queryFn: named("gateways"), ...opts });
  // Named watchlists; none on a server from before them.
  const lists = useQuery({ queryKey: ["alert-rules", "options", "lists", tenantId], queryFn: () => named("watchlists")().catch(() => [] as Named[]), ...opts });
  // Who can be told by name. An administrator reads the company's members;
  // other roles are shown whoever the assignment lists name.
  const members = useQuery({
    queryKey: ["alert-rules", "options", "members", tenantId, userId],
    queryFn: async () => {
      const found = new Map<string, Member>();
      type Assignee = { user_id: string; name: string; role: string };
      type Profile = { id: string; full_name: string; email: string; status: string };
      const assignees = (fn: string) =>
        ask<Assignee[] | null>(db.rpc(fn, { p_tenant: tenantId })).then((rows) => (rows ?? []).map((m) => ({ id: m.user_id, name: m.name, role: m.role })));
      const lists = await Promise.allSettled<Member[]>([
        assignees("alert_assignees"),
        assignees("incident_assignees"),
        ask<Profile[] | null>(db.from("profiles").select("id, full_name, email, status").eq("tenant_id", tenantId)).then((rows) =>
          (rows ?? []).filter((p) => p.status !== "disabled").map((p) => ({ id: p.id, name: p.full_name || p.email, role: "" }))),
      ]);
      for (const list of lists) {
        if (list.status !== "fulfilled") continue;
        for (const m of list.value) found.set(m.id, { ...m, role: m.role || found.get(m.id)?.role || "" });
      }
      return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
    },
    ...opts,
  });
  return {
    cameras: cameras.data ?? [],
    groups: groups.data ?? [],
    sites: sites.data ?? [],
    devices: devices.data ?? [],
    lists: lists.data ?? [],
    members: members.data ?? [],
  };
}

/** Enrolled people by name, for a rule about particular people; and the names of those already chosen. */
export function usePeople(search: string, chosen: string[]) {
  const tenantId = useTenantId();
  const q = search.trim();
  const found = useQuery({
    queryKey: ["alert-rules", "options", "people", tenantId, q],
    queryFn: () => {
      let query = db.from("persons").select("id, display_name").eq("tenant_id", tenantId);
      if (q) query = query.ilike("display_name", `%${q.replace(/[%_\\]/g, "\\$&")}%`);
      return ask<{ id: string; display_name: string }[]>(query.order("display_name", { ascending: true }).limit(50))
        .then((rows) => (rows ?? []).map((p) => ({ id: p.id, name: p.display_name })));
    },
    enabled: !!tenantId,
    staleTime: 30_000,
  });
  const key = [...chosen].sort().join(",");
  const picked = useQuery({
    queryKey: ["alert-rules", "options", "people-chosen", tenantId, key],
    queryFn: () =>
      ask<{ id: string; display_name: string }[]>(db.from("persons").select("id, display_name").in("id", chosen))
        .then((rows) => (rows ?? []).map((p) => ({ id: p.id, name: p.display_name }))),
    enabled: !!tenantId && chosen.length > 0,
    staleTime: 60_000,
  });
  return { found: (found.data ?? []) as Named[], chosen: (picked.data ?? []) as Named[] };
}

/**
 * While the page is open: ask the server once a minute to look at what no
 * single change announces (a licence nearing its end, a device running out
 * of room, an alert nobody acknowledged), for servers that do not do it
 * themselves.
 */
export function useRulesCheck(): void {
  const tenantId = useTenantId();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!tenantId) return;
    const check = () => {
      db.rpc("rules_check", { p_tenant: tenantId }).then(({ data, error }: Answer) => {
        if (!error && Number(data) > 0) queryClient.invalidateQueries({ queryKey: ["alert-rules"] });
      });
    };
    check();
    const interval = setInterval(check, 60_000);
    return () => clearInterval(interval);
  }, [tenantId, queryClient]);
}
