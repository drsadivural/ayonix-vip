/**
 * An investigation's data (supabase/migrations/20270103100000_overview_investigation.sql,
 * 20261231100000_incidents.sql): where a known person was seen, the same
 * facts for events found by photo, a person's verdict on a match, and cases.
 *
 * A search is an audited act: the server writes it into the audit trail each
 * time it runs. So searches are run when asked for, never refetched on their
 * own, and reading the results again after a review says so ('refresh').
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { ApiError } from "@/hooks/useGateways";
import { searchByPhoto, type PeriodKey } from "@/hooks/useEventRescan";

export type ReviewStatus = "confirmed" | "rejected" | "unsure";
export type Via = "event" | "rescan" | "photo";

/** One result, as investigation_person_events / investigation_events return it. */
export interface InvestigationRow {
  event_id: string;
  created_at: string;
  matched: boolean;
  /** A measure of likeness (0 to 1), not a probability that it is the person. */
  similarity: number | null;
  person_id: string | null;
  person_name: string | null;
  on_watchlist: boolean;
  camera_id: string | null;
  camera_name: string | null;
  site_id: string | null;
  site_name: string | null;
  floor_id: string | null;
  floor_name: string | null;
  thumbnail_url: string | null;
  quality: number | null;
  review_status: ReviewStatus | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  incident_ids: string[];
  /** How it was found: the event named the person, a later rescan did, or a photo search. */
  via: Via;
}

export interface PersonOption {
  id: string;
  name: string;
  tags: string[];
}

export interface Named {
  id: string;
  name: string;
}

export interface CameraOption extends Named {
  site_id: string | null;
}

export interface IncidentOption {
  id: string;
  number: string;
  title: string;
  status: string;
  priority: string;
  events: number;
}

export interface IdentitySearch {
  personId: string;
  since: string | null;
  until: string | null;
  cameraIds: string[];
  siteId: string | null;
  groupId: string | null;
  minSimilarity: number | null;
}

/** An error from the server, with its code (42501 not allowed, PT402 not in the licence, 22023, P0002). */
export class ServerError extends Error {
  constructor(message: string, public code: string | null = null) {
    super(message);
  }
}

interface Answer {
  data: unknown;
  error: { message: string; code?: string } | null;
}
// The investigation functions and tables are newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

async function settle<T>(call: PromiseLike<Answer>): Promise<T> {
  const { data, error } = await call;
  if (error) throw new ServerError(error.message, error.code ?? null);
  return data as T;
}

function rpc<T>(fn: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const call = db.rpc(fn, args);
  return settle<T>(signal && typeof call.abortSignal === "function" ? call.abortSignal(signal) : call);
}

const asRow = (r: Record<string, unknown>, via: Via): InvestigationRow => ({
  ...(r as unknown as InvestigationRow),
  similarity: typeof r.similarity === "number" ? r.similarity : null,
  quality: typeof r.quality === "number" ? r.quality : null,
  incident_ids: Array.isArray(r.incident_ids) ? (r.incident_ids as string[]) : [],
  via: r.via === "rescan" ? "rescan" : via,
});

/** Where and when an enrolled person was seen. Recorded in the audit trail by the server. */
export async function searchIdentity(tenantId: string, s: IdentitySearch, signal?: AbortSignal): Promise<InvestigationRow[]> {
  const rows = await rpc<Record<string, unknown>[]>("investigation_person_events", {
    p_tenant: tenantId,
    p_person: s.personId,
    p_since: s.since,
    p_until: s.until,
    p_cameras: s.cameraIds.length ? s.cameraIds : null,
    p_site: s.siteId,
    p_group: s.groupId,
    p_min_similarity: s.minSimilarity,
  }, signal);
  return (rows ?? []).map((r) => asRow(r, "event"));
}

/** Why a photo search gave nothing to show. */
export type PhotoProblem = "engine" | "no_face";
export class PhotoSearchError extends Error {
  constructor(public problem: PhotoProblem, message: string) {
    super(message);
  }
}

/** A failure that means the face engine (or the service in front of it) did not answer. */
export function isEngineUnavailable(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 502 || e.status === 503 || e.status === 504;
  // The request never got an answer at all.
  return e instanceof TypeError;
}

export interface PhotoHits {
  rows: InvestigationRow[];
  /** The period's events, and how many of them a photo search can see. */
  total: number;
  indexed: number;
}

/**
 * Search by photo, through Event History's own search (the face engine), then
 * the investigation's facts for the events found. The score kept is the
 * photo's likeness to each event's face.
 */
export async function searchPhoto(tenantId: string, image: string, period: PeriodKey, isCancelled: () => boolean): Promise<PhotoHits> {
  let found;
  try {
    found = await searchByPhoto(tenantId, image, { period, closeness: "broad" });
  } catch (e) {
    if (isEngineUnavailable(e)) throw new PhotoSearchError("engine", e instanceof Error ? e.message : String(e));
    throw e;
  }
  if (!found.face) throw new PhotoSearchError("no_face", "no face");
  // Cancelled while the engine was looking: nothing more is read.
  if (isCancelled()) return { rows: [], total: found.total, indexed: found.indexed };
  const scores = new Map<string, number>();
  for (const e of found.events) {
    if (typeof e.id === "string" && typeof e.similarity === "number") scores.set(e.id, e.similarity);
  }
  const ids = found.events.map((e) => e.id).filter((id): id is string => typeof id === "string");
  // The search itself is recorded by the server that ran it (gateway-api /events/search),
  // so reading the facts of what it found is a 'refresh', not a second search.
  const rows = await rpc<Record<string, unknown>[]>("investigation_events", { p_tenant: tenantId, p_events: ids, p_by: "refresh" });
  return {
    rows: (rows ?? [])
      .map((r) => asRow({ ...r, similarity: scores.get(String(r.event_id)) ?? null }, "photo"))
      .sort((a, b) => (b.similarity ?? 0) - (a.similarity ?? 0)),
    total: found.total,
    indexed: found.indexed,
  };
}

/**
 * The same results read again (after a review, or a case): not a new search,
 * so not recorded as one. How each was found, and a photo's score, are kept.
 */
export async function refreshRows(tenantId: string, current: InvestigationRow[]): Promise<InvestigationRow[]> {
  if (!current.length) return current;
  const rows = await rpc<Record<string, unknown>[]>("investigation_events", {
    p_tenant: tenantId,
    p_events: current.map((r) => r.event_id),
    p_by: "refresh",
  });
  const fresh = new Map((rows ?? []).map((r) => [String(r.event_id), r]));
  return current.map((old) => {
    const r = fresh.get(old.event_id);
    if (!r) return old;
    const next = asRow(r, old.via);
    return { ...next, via: old.via, similarity: old.via === "event" ? next.similarity : old.similarity };
  });
}

/** A person's verdict on a match; null takes it back. Needs review_matches. */
export async function setReview(eventIds: string[], status: ReviewStatus | null, note: string): Promise<{ done: number; failed: string[] }> {
  const failed: string[] = [];
  let done = 0;
  for (const id of eventIds) {
    try {
      await rpc("event_review_set", { p_event: id, p_status: status, p_note: note.trim() || null });
      done += 1;
    } catch (e) {
      failed.push(e instanceof Error ? e.message : String(e));
    }
  }
  return { done, failed };
}

export async function createIncident(tenantId: string, v: { title: string; description: string; priority: string; eventIds: string[] }): Promise<IncidentOption> {
  const i = await rpc<Record<string, unknown>>("incident_create", {
    p_tenant: tenantId,
    p_title: v.title.trim(),
    p_description: v.description.trim(),
    p_priority: v.priority,
    p_event_ids: v.eventIds,
  });
  return { id: String(i.id), number: String(i.number), title: String(i.title), status: String(i.status), priority: String(i.priority), events: v.eventIds.length };
}

export async function linkToIncident(incidentId: string, eventIds: string[]): Promise<void> {
  for (const id of eventIds) await rpc("incident_link", { p_incident: incidentId, p_event: id });
}

/** The statuses of a case that is still being worked on. */
export const OPEN_INCIDENT_STATUSES = ["new", "pending_review", "under_investigation", "confirmed", "escalated"];

export function useOpenIncidents(query: string, enabled: boolean) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["investigation", "incidents", tenantId, query],
    queryFn: async () => {
      const rows = await rpc<Record<string, unknown>[]>("incident_list", {
        p_tenant: tenantId,
        p_status: OPEN_INCIDENT_STATUSES,
        p_query: query.trim() || null,
        p_limit: 30,
      });
      return (rows ?? []).map((i): IncidentOption => ({
        id: String(i.id), number: String(i.number), title: String(i.title), status: String(i.status),
        priority: String(i.priority), events: Number(i.events ?? 0),
      }));
    },
    enabled: enabled && !!tenantId,
  });
}

/** The case numbers of the cases results are in, for the "in a case" badge. */
export function useIncidentNumbers(ids: string[]) {
  const key = [...ids].sort().join(",");
  return useQuery({
    queryKey: ["investigation", "incident-numbers", key],
    queryFn: async () => {
      const rows = await settle<{ id: string; number: string }[]>(db.from("incidents").select("id, number").in("id", ids));
      return Object.fromEntries((rows ?? []).map((r) => [r.id, r.number])) as Record<string, string>;
    },
    enabled: ids.length > 0,
    staleTime: 5 * 60_000,
  });
}

/** That the list was taken out as a file. The export waits for this: one that is not recorded is not made. */
export function recordExport(tenantId: string, v: { personId: string | null; summary: string; details: Record<string, unknown> }): Promise<number> {
  return rpc<number>("audit_log_action", {
    p_tenant: tenantId,
    p_action: "events.exported",
    p_entity_type: v.personId ? "person" : "search",
    p_entity_id: v.personId,
    p_summary: v.summary,
    p_details: v.details,
  });
}

export function useTenantId(): string {
  const { currentTenant } = useTenant();
  return currentTenant?.id ?? "";
}

/** What a typed name may hold in a filter: the characters the filter syntax uses are dropped. */
export const cleanQuery = (q: string) => q.replace(/[,()%*\\"]/g, " ").trim();

/** People to search for, by name. */
export function usePeople(query: string) {
  const tenantId = useTenantId();
  const q = cleanQuery(query);
  return useQuery({
    queryKey: ["investigation", "people", tenantId, q],
    queryFn: async () => {
      let call = db.from("persons").select("id, display_name, surname, tags").eq("tenant_id", tenantId);
      if (q) call = call.or(`display_name.ilike.%${q}%,surname.ilike.%${q}%`);
      const rows = await settle<{ id: string; display_name: string; surname: string | null; tags: string[] | null }[]>(
        call.order("display_name", { ascending: true }).limit(20),
      );
      return (rows ?? []).map((p): PersonOption => ({
        id: p.id,
        name: [p.display_name, p.surname].filter(Boolean).join(" ").trim(),
        tags: p.tags ?? [],
      }));
    },
    enabled: !!tenantId,
    staleTime: 30_000,
  });
}

/** Where a search can be narrowed to: the sites, camera groups (with their cameras) and cameras the caller sees. */
export function usePlaces() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["investigation", "places", tenantId],
    queryFn: async () => {
      const [sites, groups, members, cameras] = await Promise.all([
        settle<Named[]>(db.from("sites").select("id, name").eq("tenant_id", tenantId).order("name", { ascending: true })),
        settle<Named[]>(db.from("camera_groups").select("id, name").eq("tenant_id", tenantId).order("name", { ascending: true })),
        settle<{ group_id: string; camera_id: string }[]>(db.from("camera_group_members").select("group_id, camera_id")),
        settle<CameraOption[]>(db.from("cameras").select("id, name, site_id").eq("tenant_id", tenantId).order("name", { ascending: true })),
      ]);
      const groupCameras: Record<string, string[]> = {};
      for (const m of members ?? []) (groupCameras[m.group_id] ??= []).push(m.camera_id);
      return { sites: sites ?? [], groups: groups ?? [], cameras: cameras ?? [], groupCameras };
    },
    enabled: !!tenantId,
    staleTime: 5 * 60_000,
  });
}
