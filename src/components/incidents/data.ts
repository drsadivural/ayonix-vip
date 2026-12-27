/**
 * Incidents from the database (supabase/migrations/20261231100000_incidents.sql):
 * the figures and the list, one incident with its history, links, evidence
 * and the verdicts on its events, and what people do with it. Everything is
 * written through the database's functions, which decide who may.
 */
import { useEffect, useRef } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import type { DateBounds } from "@/lib/dateRange";
import { evidenceKind, evidencePath, sha256Hex } from "./present";

export type IncidentStatus =
  | "new" | "pending_review" | "under_investigation" | "confirmed" | "rejected" | "escalated" | "resolved" | "closed";
export type IncidentPriority = "critical" | "high" | "medium" | "low";
export type ReviewStatus = "confirmed" | "rejected" | "unsure";
export type ExportFormat = "json" | "csv" | "pdf";

export interface Incident {
  id: string;
  tenant_id: string;
  number: string;
  title: string;
  description: string;
  priority: IncidentPriority;
  status: IncidentStatus;
  site_id: string | null;
  camera_id: string | null;
  assigned_to: string | null;
  assigned_name: string | null;
  created_by: string | null;
  created_by_name: string | null;
  source: "manual" | "rule" | "alert";
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

/** A row of the list: the incident, where it is, and how much it holds. */
export interface IncidentListRow extends Incident {
  site_name: string | null;
  camera_name: string | null;
  events: number;
  alerts: number;
  evidence: number;
}

export interface IncidentSummary {
  total: number;
  open: number;
  unassigned: number;
  critical: number;
  awaiting_review: number;
  closed: number;
}

/** How an event or alert read when it was added to the incident. */
export interface LinkSnapshot {
  at?: string;
  matched?: boolean;
  similarity?: number;
  mode?: string;
  kind?: string;
  severity?: string;
  person_id?: string;
  person_name?: string;
  camera_id?: string;
  camera_name?: string;
  gateway_name?: string;
  thumbnail_url?: string;
  thumbnail_path?: string;
  review?: ReviewStatus;
}

export interface IncidentLink {
  id: string;
  incident_id: string;
  kind: "event" | "alert";
  event_id: string | null;
  alert_id: string | null;
  snapshot: LinkSnapshot;
  added_by: string | null;
  created_at: string;
}

export interface IncidentEvidence {
  id: string;
  incident_id: string;
  kind: "image" | "video" | "document";
  storage_path: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number;
  sha256: string;
  description: string | null;
  source_event_id: string | null;
  added_by: string | null;
  added_by_name: string | null;
  created_at: string;
}

export interface IncidentActivity {
  id: string;
  incident_id: string;
  action: string;
  actor_id: string | null;
  actor_name: string | null;
  note: string | null;
  details: {
    source?: string;
    from?: string;
    to?: string;
    assignee?: string;
    assignee_name?: string;
    event_id?: string;
    alert_id?: string;
    file_name?: string;
    sha256?: string;
    size_bytes?: number;
    format?: string;
  };
  created_at: string;
}

export interface EventReview {
  event_id: string;
  status: ReviewStatus;
  note: string | null;
  reviewed_by: string | null;
  reviewer_name: string | null;
  reviewed_at: string;
}

export interface IncidentAssignee {
  user_id: string;
  name: string;
  role: string;
}

/** What incident_export returns: the whole case as one document. */
export interface IncidentExportDoc {
  incident: Incident & { site_name: string | null; camera_name: string | null; company: string | null };
  links: IncidentLink[];
  evidence: IncidentEvidence[];
  activity: IncidentActivity[];
  /** How each linked match stands now (absent from an older server). */
  reviews?: { event_id: string; status: string; note: string | null; reviewer_name: string | null; reviewed_at: string }[];
  exported_at: string;
  exported_by: string | null;
}

export interface IncidentFilters {
  statuses: IncidentStatus[];
  priority: IncidentPriority | null;
  siteId: string | null;
  cameraId?: string | null;
  assigneeId: string | null;
  query: string;
  dates: DateBounds | null;
}

/** An error from the database, with its code (42501 not allowed, PT402 not licensed, 22023 bad input, P0002 not found). */
export class IncidentError extends Error {
  code: string | null;
  constructor(message: string, code?: string | null) {
    super(message);
    this.name = "IncidentError";
    this.code = code ?? null;
  }
}

type Failure = { message: string; code?: string } | null;
type Result = PromiseLike<{ data: unknown; error: Failure }>;
interface Filter extends Result {
  eq(column: string, value: string): Filter;
  in(column: string, values: string[]): Filter;
  order(column: string, opts: { ascending: boolean }): Filter;
  maybeSingle(): Result;
}
// The incident functions and tables are newer than the generated database types.
interface Untyped {
  rpc(fn: string, args: Record<string, unknown>): Result;
  from(table: string): { select(columns: string): Filter };
}
const db = supabase as unknown as Untyped;

async function settle<T>(call: Result): Promise<T> {
  const { data, error } = await call;
  if (error) throw new IncidentError(error.message, error.code);
  return data as T;
}
const rpc = <T,>(fn: string, args: Record<string, unknown>) => settle<T>(db.rpc(fn, args));

export const PAGE_SIZE = 20;
export const EVIDENCE_BUCKET = "incident-evidence";
/** The bucket's own limit (500 MB). */
export const EVIDENCE_MAX_BYTES = 524_288_000;

function useTenantId(): string {
  const { currentTenant } = useTenant();
  return currentTenant?.id ?? "";
}

/** The figures above the list. */
export function useIncidentSummary() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["incidents", "summary", tenantId],
    queryFn: async () => {
      const r = (await rpc<Record<string, unknown>[]>("incident_summary", { p_tenant: tenantId }))?.[0] ?? {};
      return {
        total: Number(r.total ?? 0),
        open: Number(r.open ?? 0),
        unassigned: Number(r.unassigned ?? 0),
        critical: Number(r.critical ?? 0),
        awaiting_review: Number(r.awaiting_review ?? 0),
        closed: Number(r.closed ?? 0),
      } satisfies IncidentSummary;
    },
    enabled: !!tenantId,
    refetchInterval: 30_000,
  });
}

/** One page of the list, newest first; one more row is asked for to know whether a next page exists. */
export function useIncidentList(filters: IncidentFilters, page: number) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["incidents", "list", tenantId, filters, page],
    queryFn: async () => {
      const rows =
        (await rpc<IncidentListRow[]>("incident_list", {
          p_tenant: tenantId,
          p_status: filters.statuses.length ? filters.statuses : null,
          p_priority: filters.priority,
          p_site: filters.siteId,
          p_camera: filters.cameraId ?? null,
          p_assignee: filters.assigneeId,
          p_query: filters.query.trim() || null,
          p_since: filters.dates?.from ?? null,
          p_until: filters.dates?.to ?? null,
          p_limit: PAGE_SIZE + 1,
          p_offset: page * PAGE_SIZE,
        })) ?? [];
      return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE };
    },
    enabled: !!tenantId,
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
}

/** One incident, by its id (a link from a notification opens it without the list). */
export function useIncident(id: string | null) {
  return useQuery({
    queryKey: ["incidents", "one", id],
    queryFn: async () => (await settle<Incident | null>(db.from("incidents").select("*").eq("id", id!).maybeSingle())) ?? null,
    enabled: !!id,
    refetchInterval: 30_000,
  });
}

/** An incident's history, oldest first. */
export function useIncidentActivity(id: string | null) {
  return useQuery({
    queryKey: ["incidents", "activity", id],
    queryFn: async () =>
      (await settle<IncidentActivity[] | null>(
        db.from("incident_activity").select("*").eq("incident_id", id!).order("created_at", { ascending: true }),
      )) ?? [],
    enabled: !!id,
    refetchInterval: 30_000,
  });
}

export function useIncidentLinks(id: string | null) {
  return useQuery({
    queryKey: ["incidents", "links", id],
    queryFn: async () =>
      (await settle<IncidentLink[] | null>(
        db.from("incident_links").select("*").eq("incident_id", id!).order("created_at", { ascending: true }),
      )) ?? [],
    enabled: !!id,
  });
}

export function useIncidentEvidence(id: string | null) {
  return useQuery({
    queryKey: ["incidents", "evidence", id],
    queryFn: async () =>
      (await settle<IncidentEvidence[] | null>(
        db.from("incident_evidence").select("*").eq("incident_id", id!).order("created_at", { ascending: true }),
      )) ?? [],
    enabled: !!id,
  });
}

/** What people have decided about these events, by event. Events nobody has looked at are absent. */
export function useEventReviews(eventIds: string[]) {
  const ids = [...eventIds].sort();
  return useQuery({
    queryKey: ["incidents", "reviews", ids],
    queryFn: async () => {
      const rows = (await settle<EventReview[] | null>(db.from("event_reviews").select("*").in("event_id", ids))) ?? [];
      return Object.fromEntries(rows.map((r) => [r.event_id, r])) as Record<string, EventReview>;
    },
    enabled: ids.length > 0,
  });
}

/** Who an incident can be given to. */
export function useIncidentAssignees() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["incidents", "assignees", tenantId],
    queryFn: async () => (await rpc<IncidentAssignee[]>("incident_assignees", { p_tenant: tenantId })) ?? [],
    enabled: !!tenantId,
    staleTime: 5 * 60_000,
  });
}

/** Where an incident in this status may go next: the database's own answer. */
export function useNextStatuses(status: IncidentStatus | undefined) {
  return useQuery({
    queryKey: ["incidents", "next", status],
    queryFn: async () => (await rpc<IncidentStatus[]>("incident_next_statuses", { p_status: status })) ?? [],
    enabled: !!status,
    staleTime: Infinity,
  });
}

/** The company's sites, by name. */
export function useIncidentSites() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["incidents", "sites", tenantId],
    queryFn: async () =>
      (await settle<{ id: string; name: string }[] | null>(
        db.from("sites").select("id, name").eq("tenant_id", tenantId).order("name", { ascending: true }),
      )) ?? [],
    enabled: !!tenantId,
    staleTime: 5 * 60_000,
  });
}

export interface NewIncident {
  title: string;
  description?: string;
  priority?: IncidentPriority;
  siteId?: string | null;
  cameraId?: string | null;
  eventIds?: string[];
  alertIds?: string[];
  source?: "manual" | "alert";
  /** The company, when it is not the one being looked at (an alert's own). */
  tenantId?: string;
}

export function useIncidentCreate() {
  const tenantId = useTenantId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: NewIncident) =>
      rpc<Incident>("incident_create", {
        p_tenant: v.tenantId ?? tenantId,
        p_title: v.title,
        p_description: v.description ?? "",
        p_priority: v.priority ?? "medium",
        p_site: v.siteId ?? null,
        p_camera: v.cameraId ?? null,
        p_event_ids: v.eventIds?.length ? v.eventIds : null,
        p_alert_ids: v.alertIds?.length ? v.alertIds : null,
        p_source: v.source ?? "manual",
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["incidents"] }),
  });
}

export type IncidentActInput =
  | { action: "status"; status: IncidentStatus; note?: string }
  | { action: "assign"; assignee: string | null }
  | { action: "priority"; priority: IncidentPriority }
  | { action: "edit"; title: string; description: string }
  | { action: "comment"; note: string };

/** Status, assignment, priority, title and description, or a comment. */
export function useIncidentAct(incidentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: IncidentActInput) =>
      rpc<Incident>("incident_act", {
        p_incident: incidentId,
        p_action: v.action,
        p_note: "note" in v ? v.note?.trim() || null : null,
        p_status: v.action === "status" ? v.status : null,
        p_assignee: v.action === "assign" ? v.assignee : null,
        p_priority: v.action === "priority" ? v.priority : null,
        p_title: v.action === "edit" ? v.title : null,
        p_description: v.action === "edit" ? v.description : null,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["incidents"] }),
  });
}

/** Take an event or an alert out of the incident. */
export function useIncidentUnlink(incidentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (link: Pick<IncidentLink, "event_id" | "alert_id">) =>
      rpc<number>("incident_link", { p_incident: incidentId, p_event: link.event_id, p_alert: link.alert_id, p_remove: true }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["incidents"] }),
  });
}

/** A person's verdict on a match: confirmed, rejected, unsure, or taken back (null). */
export function useEventReview() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { eventId: string; status: ReviewStatus | null; note?: string }) =>
      rpc<EventReview | null>("event_review_set", { p_event: v.eventId, p_status: v.status, p_note: v.note?.trim() || null }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["incidents", "reviews"] }),
  });
}

/**
 * Adds a file to the incident: its SHA-256 is taken here, from the bytes that
 * are then uploaded to the incident's own folder, and recorded with it. A
 * file that could not be recorded is not left behind in storage.
 */
export function useEvidenceUpload(incident: Pick<Incident, "id" | "tenant_id">) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (file: File) => {
      const bytes = await file.arrayBuffer();
      const sha256 = await sha256Hex(bytes);
      const path = evidencePath(incident.tenant_id, incident.id, file.name);
      const bucket = supabase.storage.from(EVIDENCE_BUCKET);
      const up = await bucket.upload(path, bytes, { contentType: file.type || "application/octet-stream", upsert: false });
      if (up.error) throw new IncidentError(up.error.message);
      try {
        return await rpc<IncidentEvidence>("incident_add_evidence", {
          p_incident: incident.id,
          p_kind: evidenceKind(file.type),
          p_storage_path: path,
          p_file_name: file.name,
          p_mime_type: file.type || null,
          p_size_bytes: bytes.byteLength,
          p_sha256: sha256,
        });
      } catch (e) {
        await bucket.remove([path]).catch(() => {});
        throw e;
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["incidents"] }),
  });
}

/** Removes the record (which the history keeps, with the hash), then the stored file it names. */
export function useEvidenceRemove() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (evidenceId: string) => {
      const path = await rpc<string>("incident_remove_evidence", { p_evidence: evidenceId });
      if (path) await supabase.storage.from(EVIDENCE_BUCKET).remove([path]);
      return path;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["incidents"] }),
  });
}

/** A short-lived link that downloads the file under its own name. */
export async function evidenceDownloadUrl(e: Pick<IncidentEvidence, "storage_path" | "file_name">): Promise<string> {
  const { data, error } = await supabase.storage.from(EVIDENCE_BUCKET).createSignedUrl(e.storage_path, 60, { download: e.file_name });
  if (error || !data?.signedUrl) throw new IncidentError(error?.message ?? "no link");
  return data.signedUrl;
}

/** The whole case as one document. Taking it is recorded in the incident's history and the audit trail. */
export function useIncidentExport(incidentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (format: ExportFormat) => rpc<IncidentExportDoc>("incident_export", { p_incident: incidentId, p_format: format }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["incidents", "activity", incidentId] }),
  });
}

/** While the page is open: follow incidents as they change (the lists also refresh by themselves). */
export function useIncidentsLive(): void {
  const tenantId = useTenantId();
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!tenantId) return;
    const refresh = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => queryClient.invalidateQueries({ queryKey: ["incidents"] }), 300);
    };
    const channel = supabase
      .channel(`incidents-${tenantId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "incidents", filter: `tenant_id=eq.${tenantId}` }, refresh)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "incident_activity", filter: `tenant_id=eq.${tenantId}` }, refresh)
      .subscribe();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      supabase.removeChannel(channel);
    };
  }, [tenantId, queryClient]);
}
