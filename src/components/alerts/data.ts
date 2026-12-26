/**
 * Alerts from the database (supabase/migrations/20261220100000_alerts.sql,
 * and 20261223100000_person_match_alerts.sql for everyone recognised):
 * the list and figures for the inbox, one alert's history, who it can be
 * given to, and what people do with it. Live: the page follows changes as
 * they happen, and runs the device check while it is open.
 */
import type { DateBounds } from "@/lib/dateRange";
import { useEffect, useMemo, useRef } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";

export type AlertKind = "watchlist_match" | "person_match" | "camera_offline" | "gateway_offline" | "engine_offline";
export type AlertSeverity = "critical" | "high" | "medium" | "low";
export type AlertStatus = "open" | "under_review" | "resolved";
export type AlertRange = "hour" | "day" | "week" | "month" | "all";
export type AlertAction = "acknowledge" | "resolve" | "dismiss" | "reopen" | "assign" | "note";

export interface AlertDetails {
  person_name?: string;
  camera_name?: string;
  gateway_name?: string;
  gateway_kind?: string;
  thumbnail_url?: string;
  thumbnail_path?: string;
  cameras?: number;
  last_seen_at?: string;
  camera_status?: string;
  detail?: string;
  last_camera_name?: string;
  last_similarity?: number;
}

export interface AlertRow {
  id: string;
  tenant_id: string;
  kind: AlertKind;
  severity: AlertSeverity;
  status: AlertStatus;
  resolution: "resolved" | "dismissed" | "auto" | null;
  camera_id: string | null;
  gateway_id: string | null;
  person_id: string | null;
  event_id: string | null;
  similarity: number | null;
  details: AlertDetails;
  occurrences: number;
  last_seen_at: string;
  assigned_to: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
}

export interface AlertActivity {
  id: string;
  alert_id: string;
  action: string;
  actor_id: string | null;
  actor_name: string | null;
  note: string | null;
  details: { camera_name?: string; similarity?: number; assignee?: string; assignee_name?: string };
  created_at: string;
}

export interface AlertSummary {
  total: number;
  open: number;
  under_review: number;
  resolved: number;
  critical: number;
}

export interface AlertAssignee {
  user_id: string;
  name: string;
  role: string;
}

export interface AlertFilters {
  range: AlertRange;
  /** Chosen days, instead of the range: only the alerts of those days. */
  dates?: DateBounds | null;
  status: AlertStatus | null;
  severity: AlertSeverity | null;
  cameraId: string | null;
  query: string;
  /** The kinds whose title matches the query, in the console's language. */
  kinds: AlertKind[];
}

const RANGE_MS: Record<AlertRange, number | null> = {
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
  month: 30 * 86_400_000,
  all: null,
};

/** Closed alerts from this moment on are listed (unresolved ones always are). */
export function sinceFor(range: AlertRange, now = Date.now()): string | null {
  const ms = RANGE_MS[range];
  return ms === null ? null : new Date(now - ms).toISOString();
}

/** The time asked for: the chosen days, or from the range on. An older server knows no end, so it is sent only when there is one. */
const timeArgs = (range: AlertRange, dates?: DateBounds | null) =>
  dates ? { p_since: dates.from, p_until: dates.to } : { p_since: sinceFor(range) };

// The alert functions and tables are newer than the generated database types.
interface Untyped {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): {
        order(column: string, opts: { ascending: boolean }): PromiseLike<{ data: unknown; error: { message: string } | null }>;
        maybeSingle(): PromiseLike<{ data: unknown; error: { message: string } | null }>;
      };
    };
  };
}
const db = supabase as unknown as Untyped;

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export const PAGE_SIZE = 30;

function useTenantId(): string {
  const { currentTenant } = useTenant();
  return currentTenant?.id ?? "";
}

/** The figures above the inbox. */
export function useAlertSummary(range: AlertRange, dates: DateBounds | null = null) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["alerts", "summary", tenantId, range, dates],
    queryFn: async () => {
      const rows = await rpc<AlertSummary[]>("alert_summary", { p_tenant: tenantId, ...timeArgs(range, dates) });
      const r = rows?.[0];
      return {
        total: Number(r?.total ?? 0),
        open: Number(r?.open ?? 0),
        under_review: Number(r?.under_review ?? 0),
        resolved: Number(r?.resolved ?? 0),
        critical: Number(r?.critical ?? 0),
      } satisfies AlertSummary;
    },
    enabled: !!tenantId,
    refetchInterval: 60_000,
  });
}

/** The inbox's alerts, a page at a time. */
export function useAlertList(filters: AlertFilters) {
  const tenantId = useTenantId();
  return useInfiniteQuery({
    queryKey: ["alerts", "list", tenantId, filters],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      rpc<AlertRow[]>("alert_list", {
        p_tenant: tenantId,
        ...timeArgs(filters.range, filters.dates),
        p_status: filters.status,
        p_severity: filters.severity,
        p_camera: filters.cameraId,
        p_query: filters.query.trim() || null,
        p_kinds: filters.kinds.length ? filters.kinds : null,
        p_limit: PAGE_SIZE,
        p_offset: pageParam,
      }).then((rows) => rows ?? []),
    getNextPageParam: (last, pages) => (last.length < PAGE_SIZE ? undefined : pages.length * PAGE_SIZE),
    enabled: !!tenantId,
    refetchInterval: 60_000,
  });
}

/** One alert, for a link to an alert that is not in the loaded pages. */
export function useAlert(id: string | null, loaded: AlertRow | undefined) {
  return useQuery({
    queryKey: ["alerts", "one", id],
    queryFn: async () => {
      const { data, error } = await db.from("alerts").select("*").eq("id", id!).maybeSingle();
      if (error) throw new Error(error.message);
      return (data as AlertRow | null) ?? null;
    },
    enabled: !!id && !loaded,
  });
}

/** An alert's history, oldest first. */
export function useAlertActivity(alertId: string | null) {
  return useQuery({
    queryKey: ["alerts", "activity", alertId],
    queryFn: async () => {
      const { data, error } = await db.from("alert_activity").select("*").eq("alert_id", alertId!).order("created_at", { ascending: true });
      if (error) throw new Error(error.message);
      return (data as AlertActivity[] | null) ?? [];
    },
    enabled: !!alertId,
  });
}

/** Who alerts can be given to: the company's administrators and operators. */
export function useAlertAssignees() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["alerts", "assignees", tenantId],
    queryFn: () => rpc<AlertAssignee[]>("alert_assignees", { p_tenant: tenantId }).then((rows) => rows ?? []),
    enabled: !!tenantId,
    staleTime: 5 * 60_000,
  });
}

/** Acknowledge, resolve, dismiss, reopen, assign or note. */
export function useAlertAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; action: AlertAction; note?: string; assignee?: string | null }) =>
      rpc<AlertRow>("alert_act", {
        p_alert: v.id,
        p_action: v.action,
        p_note: v.note ?? null,
        p_assignee: v.assignee ?? null,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["alerts"] }),
  });
}

/**
 * While the page is open: follow alerts as they change, and run the device
 * check (devices that stopped reporting are marked offline, which raises
 * their alerts) once a minute, for servers where the database does not.
 */
export function useAlertsLive(): void {
  const tenantId = useTenantId();
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!tenantId) return;
    // Changes come in bursts (a device and its cameras): refresh once for them.
    const refresh = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => queryClient.invalidateQueries({ queryKey: ["alerts"] }), 300);
    };
    const channel = supabase
      .channel(`alerts-${tenantId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "alerts", filter: `tenant_id=eq.${tenantId}` }, refresh)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "alert_activity", filter: `tenant_id=eq.${tenantId}` }, refresh)
      .subscribe();
    const check = () => {
      db.rpc("alerts_check", { p_tenant: tenantId }).then(({ data, error }) => {
        if (!error && Number(data) > 0) refresh();
      });
    };
    check();
    const interval = setInterval(check, 60_000);
    return () => {
      clearInterval(interval);
      if (timer.current) clearTimeout(timer.current);
      supabase.removeChannel(channel);
    };
  }, [tenantId, queryClient]);
}

/** The alerts loaded so far, as one list. */
export function useFlatAlerts(pages: AlertRow[][] | undefined): AlertRow[] {
  return useMemo(() => (pages ?? []).flat(), [pages]);
}
