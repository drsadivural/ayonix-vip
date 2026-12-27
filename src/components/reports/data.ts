/** What the Reports page reads and saves (supabase/migrations/20270109100000_reports.sql). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";

// These tables and functions are newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
type Answer<T> = { data: T | null; error: { message: string } | null };
async function ask<T>(q: PromiseLike<Answer<T>>): Promise<T> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data as T;
}

export interface ReportData {
  since: string;
  until: string;
  timezone: string;
  generated_at: string;
  /** Older events, or alerts, were deleted by the company's retention rule (absent in reports made before it existed). */
  events_gone_before?: string | null;
  alerts_gone_before?: string | null;
  events: { total: number; matched: number; unknown: number; people: number };
  previous: { events: number; matched: number; alerts: number };
  days: { day: string; total: number; matched: number }[];
  hours: number[];
  cameras: { name: string; site: string | null; events: number; matched: number }[];
  cameras_silent: number;
  cameras_total: number;
  sites: { name: string; events: number; matched: number }[];
  reviews: { confirmed: number; rejected: number; unsure: number; none: number };
  alerts: { raised: number; still_open: number; handled: number; median_minutes: number | null; by_kind: Record<string, number>; by_severity: Record<string, number> };
  /** Null when the reader may not see incidents. */
  incidents: { opened: number; closed: number; open_now: number; by_priority: Record<string, number> } | null;
  /** Null for a report of some sites: people are enrolled for the whole company. */
  enrolment: { added: number; total: number } | null;
}

export type Cadence = "daily" | "weekly" | "monthly";
export interface Schedule {
  id: string;
  name: string;
  cadence: Cadence;
  hour: number;
  timezone: string;
  site_id: string | null;
  channel_ids: string[];
  enabled: boolean;
  next_run_at: string;
  last_run_at: string | null;
  last_error: string | null;
}
export interface Run { id: string; name: string; cadence: Cadence | null; site_name: string | null; since: string; until: string; created_at: string; timezone: string }
export type RunFull = Omit<Run, "timezone"> & { data: ReportData };

export function useTenantId(): string {
  const { currentTenant } = useTenant();
  return currentTenant?.id ?? "";
}

export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export function useReport(range: { from: string; to: string }, site: string | null, enabled: boolean) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["report", tenantId, range.from, range.to, site],
    enabled: enabled && !!tenantId,
    retry: false,
    queryFn: () => ask<ReportData>(db.rpc("security_report", { p_tenant: tenantId, p_since: range.from, p_until: range.to, p_tz: timeZone(), p_site: site })),
  });
}

export function useRun(id: string | null) {
  return useQuery({
    queryKey: ["report-run", id],
    enabled: !!id,
    retry: false,
    queryFn: () => ask<RunFull | null>(db.from("report_runs").select("id, name, cadence, site_name, since, until, created_at, data").eq("id", id).maybeSingle()),
  });
}

export function useRuns(enabled: boolean) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["report-runs", tenantId],
    enabled: enabled && !!tenantId,
    queryFn: () => ask<Run[]>(db.from("report_runs").select("id, name, cadence, site_name, since, until, created_at, timezone:data->>timezone").eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(100)),
  });
}

export function useSchedules(enabled: boolean) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["report-schedules", tenantId],
    enabled: enabled && !!tenantId,
    queryFn: () => ask<Schedule[]>(db.from("report_schedules").select("id, name, cadence, hour, timezone, site_id, channel_ids, enabled, next_run_at, last_run_at, last_error").eq("tenant_id", tenantId).order("name")),
  });
}

export function useNames(table: "sites" | "notification_channels", enabled = true) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["report-names", table, tenantId],
    enabled: enabled && !!tenantId,
    queryFn: () => ask<{ id: string; name: string }[]>(db.from(table).select("id, name").eq("tenant_id", tenantId).order("name")),
  });
}

export type ScheduleInput = Pick<Schedule, "name" | "cadence" | "hour" | "timezone" | "site_id" | "channel_ids" | "enabled"> & { id: string | null };
export function useSaveSchedule() {
  const qc = useQueryClient();
  const tenantId = useTenantId();
  return useMutation({
    mutationFn: (s: ScheduleInput) => ask<string>(db.rpc("report_schedule_save", {
      p_tenant: tenantId, p_id: s.id, p_name: s.name, p_cadence: s.cadence, p_hour: s.hour, p_tz: s.timezone,
      p_site: s.site_id, p_channels: s.channel_ids, p_enabled: s.enabled,
    })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["report-schedules"] }),
  });
}
export function useDeleteSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => ask<null>(db.rpc("report_schedule_delete", { p_id: id })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["report-schedules"] }),
  });
}

/** Written to the audit trail before the file is made: an export that could not be recorded is not made. */
export function recordExport(tenantId: string, summary: string, details: Record<string, unknown>) {
  return ask<number>(db.rpc("audit_log_action", {
    p_tenant: tenantId, p_action: "report.exported", p_entity_type: "report", p_entity_id: null, p_summary: summary, p_details: details,
  }));
}
