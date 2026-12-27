/**
 * What a rule may say and how it reads. The server refuses a rule its engine
 * would not understand (alert_rule_check); this keeps the editor to rules the
 * server accepts, and to the conditions each trigger actually looks at
 * (rule_conditions_match and what each trigger knows about what happened).
 */
import type { AlertRule, Channel, Firing, OutboxStatus, RuleAction, RuleEscalation, RuleSchedule, RuleWindow, SimOutcome, SimRow } from "./data";

/** As rule_triggers() in the database. */
export const TRIGGERS = [
  "watchlist_match", "person_match", "camera_offline", "camera_online", "device_offline", "device_online",
  "engine_offline", "resource_warning", "sync_failure", "config_change", "license_expiring", "incident_status",
] as const;
export type RuleTrigger = (typeof TRIGGERS)[number];

export const PRIORITIES = ["critical", "high", "medium", "low"] as const;
export type RulePriority = (typeof PRIORITIES)[number];

export type ConditionField =
  | "cameras" | "groups" | "sites" | "people" | "lists" | "devices" | "min_similarity" | "min_quality"
  | "statuses" | "metric" | "above" | "days_before" | "actor_roles_except" | "entities";

/**
 * The conditions each trigger honours. A condition about something the
 * happening does not carry never holds, so offering it would make a rule
 * that never fires.
 */
export const TRIGGER_FIELDS: Record<RuleTrigger, ConditionField[]> = {
  watchlist_match: ["cameras", "groups", "sites", "people", "lists", "min_similarity", "min_quality"],
  person_match: ["cameras", "groups", "sites", "people", "min_similarity", "min_quality"],
  camera_offline: ["cameras", "groups", "sites"],
  camera_online: ["cameras", "groups", "sites"],
  device_offline: ["devices", "sites"],
  device_online: ["devices", "sites"],
  engine_offline: [],
  resource_warning: ["devices", "sites", "metric", "above"],
  sync_failure: [],
  config_change: ["actor_roles_except", "entities"],
  license_expiring: ["days_before"],
  incident_status: ["statuses", "cameras", "groups", "sites"],
};

/** A camera's opinion of who someone is: unverified until a person confirms it. */
export const isFaceTrigger = (t: RuleTrigger) => t === "watchlist_match" || t === "person_match";
/** The triggers with a recorded history the server can replay (alert_rule_simulate). */
export const canSimulate = (t: RuleTrigger) =>
  t === "watchlist_match" || t === "person_match" || t === "camera_offline" || t === "device_offline" || t === "engine_offline";
/** Escalation follows an alert nobody acknowledged: only these triggers leave one open. */
export const canEscalate = canSimulate;

export const ROLES = ["admin", "site_admin", "supervisor", "operator", "investigator", "viewer", "support", "distributor_admin"] as const;
/** Who a notify action with no list tells (rule_run_actions). */
export const DEFAULT_NOTIFY_ROLES = ["admin", "supervisor", "operator"];
export const INCIDENT_STATUSES = ["new", "pending_review", "under_investigation", "confirmed", "rejected", "escalated", "resolved", "closed"] as const;
export const METRICS = ["cpu", "memory", "disk", "gpu"] as const;
/** What a configuration change can be about (rules_on_audit). */
export const ENTITIES = ["settings", "role", "site_access", "license", "camera", "alert_rule", "site", "watchlist"] as const;
/** The roles a configuration change can be made by, plus the server itself. */
export const ACTOR_ROLES = [...ROLES, "system"] as const;

/** The rule as it stands on the page: text as typed, switches for what is optional. */
export interface RuleDraft {
  id: string | null;
  name: string;
  description: string;
  trigger: RuleTrigger;
  priority: RulePriority;
  enabled: boolean;
  cameraIds: string[];
  groupIds: string[];
  siteIds: string[];
  /** Named watchlists (watchlists.id): the person must be on one of them. */
  listIds: string[];
  personIds: string[];
  deviceIds: string[];
  /** 0–100 as typed; empty for no floor. */
  minSimilarity: string;
  minQuality: string;
  statuses: string[];
  metric: string;
  above: string;
  /** "30, 7, 1" */
  daysBefore: string;
  actorRolesExcept: string[];
  entities: string[];
  scheduled: boolean;
  timezone: string;
  windows: RuleWindow[];
  notify: boolean;
  notifyRoles: string[];
  notifyUsers: string[];
  channelIds: string[];
  incident: boolean;
  incidentTitle: string;
  cooldown: string;
  maxPerHour: string;
  escalate: boolean;
  escalateAfter: string;
  escalateRoles: string[];
  escalateChannels: string[];
  escalateRaise: boolean;
  requireVerification: boolean;
}

/** What is written to alert_rules. */
export interface RulePayload {
  name: string;
  description: string;
  enabled: boolean;
  trigger: RuleTrigger;
  priority: RulePriority;
  conditions: Record<string, unknown>;
  schedule: RuleSchedule | null;
  actions: RuleAction[];
  cooldown_seconds: number;
  max_per_hour: number;
  escalation: RuleEscalation | null;
  require_verification: boolean;
}

export const newWindow = (): RuleWindow => ({ days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00" });

export function emptyDraft(timezone = "UTC"): RuleDraft {
  return {
    id: null, name: "", description: "", trigger: "watchlist_match", priority: "high", enabled: false,
    cameraIds: [], groupIds: [], siteIds: [], listIds: [], personIds: [], deviceIds: [], minSimilarity: "", minQuality: "",
    statuses: [], metric: "", above: "", daysBefore: "30, 7, 1", actorRolesExcept: [], entities: [],
    scheduled: false, timezone, windows: [newWindow()],
    notify: true, notifyRoles: [...DEFAULT_NOTIFY_ROLES], notifyUsers: [],
    channelIds: [], incident: false, incidentTitle: "",
    cooldown: "300", maxPerHour: "60",
    escalate: false, escalateAfter: "10", escalateRoles: ["supervisor"], escalateChannels: [], escalateRaise: true,
    requireVerification: true,
  };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const uniq = <T,>(xs: T[]): T[] => [...new Set(xs)];
/** 0.8 -> "80"; nothing -> "". */
const asPercent = (v: unknown): string => {
  const n = typeof v === "number" ? v : typeof v === "string" && v !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? String(Math.round(n * 1000) / 10) : "";
};

/** A saved rule, as the editor shows it. */
export function draftFromRule(rule: AlertRule, timezone = "UTC"): RuleDraft {
  const base = emptyDraft(timezone);
  const c = rule.conditions ?? {};
  const actions = Array.isArray(rule.actions) ? rule.actions : [];
  const notifies = actions.filter((a) => a.type === "notify");
  // A notify action with no list tells the default roles: shown as those roles.
  const bare = notifies.some((a) => !("roles" in a) && !("user_ids" in a));
  const incident = actions.find((a) => a.type === "create_incident");
  const e = rule.escalation;
  const days = Array.isArray(c.days_before) ? c.days_before.filter((d): d is number => typeof d === "number") : [];
  return {
    ...base,
    id: rule.id,
    name: rule.name,
    description: rule.description ?? "",
    trigger: rule.trigger,
    priority: rule.priority,
    enabled: rule.enabled,
    cameraIds: strings(c.camera_ids),
    groupIds: strings(c.group_ids),
    siteIds: strings(c.site_ids),
    listIds: strings(c.watchlist_ids),
    personIds: strings(c.person_ids),
    deviceIds: strings(c.device_ids),
    minSimilarity: asPercent(c.min_similarity),
    minQuality: asPercent(c.min_quality),
    statuses: strings(c.statuses),
    metric: typeof c.metric === "string" ? c.metric : "",
    above: c.above === undefined || c.above === null ? "" : String(c.above),
    daysBefore: days.length ? days.join(", ") : base.daysBefore,
    actorRolesExcept: strings(c.actor_roles_except),
    entities: strings(c.entities),
    scheduled: !!rule.schedule,
    timezone: rule.schedule?.timezone || timezone,
    windows: rule.schedule?.windows?.length
      ? rule.schedule.windows.map((w) => ({ days: [...(w.days ?? [])].sort((a, b) => a - b), from: w.from, to: w.to }))
      : base.windows,
    notify: notifies.length > 0,
    notifyRoles: uniq([...(bare ? DEFAULT_NOTIFY_ROLES : []), ...notifies.flatMap((a) => strings(a.roles))]),
    notifyUsers: uniq(notifies.flatMap((a) => strings(a.user_ids))),
    channelIds: uniq(actions.filter((a) => a.type === "channel" && a.channel_id).map((a) => a.channel_id as string)),
    incident: !!incident,
    incidentTitle: incident?.title ?? "",
    cooldown: String(rule.cooldown_seconds),
    maxPerHour: String(rule.max_per_hour),
    escalate: !!e,
    escalateAfter: String(e?.after_minutes ?? 10),
    escalateRoles: e ? strings(e.notify_roles) : base.escalateRoles,
    escalateChannels: e ? strings(e.channel_ids) : [],
    escalateRaise: e ? !!e.raise_priority : base.escalateRaise,
    requireVerification: rule.require_verification,
  };
}

/** A copy to start a new rule from: unsaved, switched off, under a new name. */
export function duplicateDraft(rule: AlertRule, name: string, timezone = "UTC"): RuleDraft {
  return { ...draftFromRule(rule, timezone), id: null, name, enabled: false };
}

const whole = (s: string): number | null => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : null);
const number = (s: string): number | null => (s.trim() !== "" && Number.isFinite(Number(s)) ? Number(s) : null);

/** "30, 7 1" -> [30, 7, 1]; null when something in it is not a whole number of days from 0 to 90. */
export function parseDays(text: string): number[] | null {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  const days = parts.map(whole);
  if (days.some((d) => d === null || d > 90)) return null;
  return uniq(days as number[]).sort((a, b) => b - a);
}

export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** A window that ends before it starts runs past midnight, on the day it starts. */
export const crossesMidnight = (w: Pick<RuleWindow, "from" | "to">) => TIME.test(w.from) && TIME.test(w.to) && w.to < w.from;

/** The draft as the server stores it: only what the trigger honours, only what is filled in. */
export function ruleFromDraft(d: RuleDraft): RulePayload {
  const fields = TRIGGER_FIELDS[d.trigger];
  const has = (f: ConditionField) => fields.includes(f);
  const conditions: Record<string, unknown> = {};
  if (has("cameras") && d.cameraIds.length) conditions.camera_ids = d.cameraIds;
  if (has("groups") && d.groupIds.length) conditions.group_ids = d.groupIds;
  if (has("sites") && d.siteIds.length) conditions.site_ids = d.siteIds;
  if (has("people") && d.personIds.length) conditions.person_ids = d.personIds;
  if (has("lists") && d.listIds.length) conditions.watchlist_ids = d.listIds;
  if (has("devices") && d.deviceIds.length) conditions.device_ids = d.deviceIds;
  const similarity = number(d.minSimilarity);
  if (has("min_similarity") && similarity !== null) conditions.min_similarity = Math.round(similarity * 10) / 1000;
  const quality = number(d.minQuality);
  if (has("min_quality") && quality !== null) conditions.min_quality = Math.round(quality * 10) / 1000;
  if (has("statuses") && d.statuses.length) conditions.statuses = d.statuses;
  if (has("metric") && d.metric) conditions.metric = d.metric;
  const above = number(d.above);
  if (has("above") && above !== null) conditions.above = above;
  const days = parseDays(d.daysBefore);
  if (has("days_before") && days?.length) conditions.days_before = days;
  if (has("actor_roles_except") && d.actorRolesExcept.length) conditions.actor_roles_except = d.actorRolesExcept;
  if (has("entities") && d.entities.length) conditions.entities = d.entities;

  const actions: RuleAction[] = [];
  if (d.notify) {
    actions.push({
      type: "notify",
      ...(d.notifyRoles.length ? { roles: d.notifyRoles } : {}),
      ...(d.notifyUsers.length ? { user_ids: d.notifyUsers } : {}),
      // Never a notify with no list: the server reads that as its default roles.
      ...(!d.notifyRoles.length && !d.notifyUsers.length ? { roles: [] } : {}),
    });
  }
  if (d.incident) actions.push({ type: "create_incident", ...(d.incidentTitle.trim() ? { title: d.incidentTitle.trim() } : {}) });
  for (const id of d.channelIds) actions.push({ type: "channel", channel_id: id });

  return {
    name: d.name.trim(),
    description: d.description.trim(),
    enabled: d.enabled,
    trigger: d.trigger,
    priority: d.priority,
    conditions,
    schedule: d.scheduled
      ? { timezone: d.timezone, windows: d.windows.map((w) => ({ days: [...w.days].sort((a, b) => a - b), from: w.from, to: w.to })) }
      : null,
    actions,
    cooldown_seconds: whole(d.cooldown) ?? 300,
    max_per_hour: whole(d.maxPerHour) ?? 60,
    escalation: d.escalate && canEscalate(d.trigger)
      ? {
          after_minutes: whole(d.escalateAfter) ?? 10,
          notify_roles: d.escalateRoles,
          channel_ids: d.escalateChannels,
          raise_priority: d.escalateRaise,
        }
      : null,
    require_verification: d.requireVerification,
  };
}

export type DraftProblem =
  | "name" | "notifyNobody" | "enabledNoAction" | "noWindow" | "windowDays" | "windowTimes" | "windowEmpty"
  | "cooldown" | "maxPerHour" | "similarity" | "quality" | "above" | "daysBefore" | "escalateAfter" | "escalateNothing"
  | "channelGone";

/** What the server would refuse, or what would make a rule that can never do anything. */
export function validateDraft(d: RuleDraft, channelIds: string[]): DraftProblem[] {
  const problems: DraftProblem[] = [];
  const fields = TRIGGER_FIELDS[d.trigger];
  const between = (s: string, lo: number, hi: number, wholeOnly = false) => {
    const n = wholeOnly ? whole(s) : number(s);
    return n !== null && n >= lo && n <= hi;
  };
  if (!d.name.trim()) problems.push("name");
  if (d.notify && !d.notifyRoles.length && !d.notifyUsers.length) problems.push("notifyNobody");
  if (d.enabled && !d.notify && !d.incident && !d.channelIds.length) problems.push("enabledNoAction");
  if (d.scheduled) {
    if (!d.windows.length) problems.push("noWindow");
    if (d.windows.some((w) => !w.days.length)) problems.push("windowDays");
    if (d.windows.some((w) => !TIME.test(w.from) || !TIME.test(w.to))) problems.push("windowTimes");
    else if (d.windows.some((w) => w.from === w.to)) problems.push("windowEmpty");
  }
  if (!between(d.cooldown, 0, 86_400, true)) problems.push("cooldown");
  if (!between(d.maxPerHour, 1, 1000, true)) problems.push("maxPerHour");
  if (fields.includes("min_similarity") && d.minSimilarity.trim() && !between(d.minSimilarity, 0, 100)) problems.push("similarity");
  if (fields.includes("min_quality") && d.minQuality.trim() && !between(d.minQuality, 0, 100)) problems.push("quality");
  if (fields.includes("above") && d.above.trim() && !between(d.above, 0, 100)) problems.push("above");
  if (fields.includes("days_before") && parseDays(d.daysBefore) === null) problems.push("daysBefore");
  if (d.escalate && canEscalate(d.trigger)) {
    if (!between(d.escalateAfter, 1, 10_080, true)) problems.push("escalateAfter");
    if (!d.escalateRoles.length && !d.escalateChannels.length && !d.escalateRaise) problems.push("escalateNothing");
  }
  const known = new Set(channelIds);
  if ([...d.channelIds, ...(d.escalate ? d.escalateChannels : [])].some((id) => !known.has(id))) problems.push("channelGone");
  return problems;
}

/** 300 -> "5 min", 3600 -> "1 hr", 45 -> "45 sec", in the language's own short form. */
export function formatDuration(seconds: number, locale: string): string {
  const [value, unit] =
    seconds >= 3600 && seconds % 3600 === 0 ? [seconds / 3600, "hour"]
    : seconds >= 60 && seconds % 60 === 0 ? [seconds / 60, "minute"]
    : [seconds, "second"];
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(value);
}

/** The short names of the days, Monday (1) to Sunday (7), as the language writes them. */
export function dayNames(locale: string): string[] {
  const f = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  // 4 January 2027 is a Monday.
  return Array.from({ length: 7 }, (_, i) => f.format(new Date(Date.UTC(2027, 0, 4 + i))));
}

/** The time zones the browser knows, with UTC, and the one a rule already names. */
export function timezones(current?: string): string[] {
  let all: string[] = [];
  try {
    all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    all = [];
  }
  return uniq(["UTC", ...(current ? [current] : []), ...all]);
}

export function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** A channel is not "working" until a test has been delivered to it. */
export type ChannelState = "failing" | "verified" | "untested";
export function channelState(c: Pick<Channel, "verified_at" | "last_error">): ChannelState {
  if (c.last_error) return "failing";
  return c.verified_at ? "verified" : "untested";
}

/** Where a channel sends: the addresses, the address, or the Teams host (its full address is its secret). */
export function channelTarget(c: Pick<Channel, "kind" | "config">): string {
  if (c.kind === "email") return (c.config?.to ?? []).join(", ");
  if (c.kind === "webhook") return c.config?.url ?? "";
  return c.config?.host ?? "";
}

/** "a@x.test, b@x.test" or one per line -> the addresses. */
export function parseEmails(text: string): string[] {
  return uniq(text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean));
}
export const isEmail = (s: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);
export const isHttps = (s: string) => /^https:\/\/[^/\s]+/.test(s.trim());

const GREEN = "bg-success/15 text-success";
const RED = "bg-destructive/15 text-destructive";
const AMBER = "bg-warning/15 text-warning";
const GRAY = "bg-muted text-muted-foreground";
const BLUE = "bg-primary/10 text-primary";

export const PRIORITY_TONE: Record<RulePriority, { badge: string; dot: string }> = {
  critical: { badge: RED, dot: "bg-destructive" },
  high: { badge: "bg-destructive/10 text-destructive", dot: "bg-destructive" },
  medium: { badge: AMBER, dot: "bg-warning" },
  low: { badge: GRAY, dot: "bg-muted-foreground" },
};

export const OUTBOX_TONE: Record<OutboxStatus, string> = {
  held: AMBER, pending: BLUE, sending: BLUE, sent: GREEN, failed: AMBER, dead: RED, skipped: GRAY,
};
export const OUTCOME_TONE: Record<SimOutcome, string> = {
  would_fire: GREEN, cooldown: AMBER, rate_limited: AMBER, outside_schedule: GRAY,
};
export const CHANNEL_TONE: Record<ChannelState | "disabled", string> = {
  verified: GREEN, failing: RED, untested: GRAY, disabled: GRAY,
};

export interface SimSummary { total: number; would_fire: number; cooldown: number; rate_limited: number; outside_schedule: number }
export function summariseSimulation(rows: Pick<SimRow, "outcome">[]): SimSummary {
  const s: SimSummary = { total: rows.length, would_fire: 0, cooldown: 0, rate_limited: 0, outside_schedule: 0 };
  for (const r of rows) if (r.outcome in s) s[r.outcome] += 1;
  return s;
}

/** What a firing was about: the names it carries, in the order a person asks (who, where). */
export function firingAbout(f: Pick<Firing, "context">): string {
  const c = f.context ?? {};
  const text = (k: string) => (typeof c[k] === "string" && c[k] ? (c[k] as string) : null);
  return [
    text("person_name"), text("camera_name"), text("gateway_name"), text("site_name"),
    text("incident_number"), text("summary"), text("detail"),
  ].filter(Boolean).join(" · ");
}

/** A firing's similarity score (0–1), when what set it off was a face. */
export function firingSimilarity(f: Pick<Firing, "context">): number | null {
  const v = f.context?.similarity;
  return typeof v === "number" ? v : null;
}
