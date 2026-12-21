/**
 * Event History's rescan and search by photo (gateway-api /events/rescan and
 * /events/search): what a request asks for, where an event's photo is, how
 * alike a face must be, and what a rescan of one event found. Kept apart from
 * the function, with nothing of Deno's, so that the console's tests check it
 * (src/test/event-rescan.test.ts).
 */
import { cosineForConfidence, gateAt, isCalibration, matchFloor } from "./edge.ts";

export const RESCAN_SCOPES = ["unknown", "all", "unindexed"] as const;
/** unknown: the events that matched nobody; all; unindexed: those with no face template yet. */
export type RescanScope = (typeof RESCAN_SCOPES)[number];

/** The most events one rescan request takes: each may be a call to the engine. */
export const RESCAN_BATCH_MAX = 8;
/** The most events a search by photo returns. */
export const SEARCH_RESULTS_MAX = 100;
/** Where event photos are kept (match-captures/<company>/<day>/). */
export const PHOTO_BUCKET = "enrollment-images";
/** The largest event photo read back for a rescan. */
export const MAX_PHOTO_BYTES = 1_500_000;
/** "More results": the confidence a calibrated engine without a looser gate must reach. */
export const BROAD_CONFIDENCE = 0.25;

/** What Event History reads an event with, as the console does (src/hooks/useEventHistory.ts). */
export const EVENT_HISTORY_SELECT =
  "id, created_at, camera_id, confidence, matched, mode, thumbnail_url, metadata, person_id, persons(display_name, tags), " +
  "event_faces(rematch_person_id, rematch_confidence, rematched_at, missing, persons(display_name, tags))";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A timestamp as Postgres writes one (microseconds kept: a page's cursor must
// be exact, or events within the same millisecond would be skipped).
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)?$/;

/** A timestamp as given (null for none), or undefined when it is not one. */
function timestamp(x: unknown): string | null | undefined {
  if (x === undefined || x === null || x === "") return null;
  if (typeof x !== "string" || !TIMESTAMP_RE.test(x) || !Number.isFinite(Date.parse(x.replace(" ", "T")))) return undefined;
  return x;
}

export interface RescanCursor {
  created_at: string;
  id: string;
}

export interface Period {
  since: string | null;
  until: string | null;
}

export interface RescanRequest extends Period {
  tenantId: string;
  scope: RescanScope;
  /** The last event of the previous page. */
  after: RescanCursor | null;
  limit: number;
  /** Only how many events the rescan would take. */
  countOnly: boolean;
}

function period(b: Record<string, unknown>): Period | { error: string } {
  const since = timestamp(b.since);
  const until = timestamp(b.until);
  if (since === undefined || until === undefined) return { error: "since and until must be dates" };
  return { since, until };
}

export function parseRescanRequest(body: unknown): RescanRequest | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "JSON body required" };
  const b = body as Record<string, unknown>;
  const tenantId = typeof b.tenant_id === "string" ? b.tenant_id : "";
  if (!tenantId) return { error: "tenant_id required" };
  const scope = (b.scope ?? "unknown") as RescanScope;
  if (!RESCAN_SCOPES.includes(scope)) return { error: "scope must be unknown, all or unindexed" };
  const p = period(b);
  if ("error" in p) return p;
  let after: RescanCursor | null = null;
  if (b.after !== undefined && b.after !== null) {
    const a = b.after as Record<string, unknown>;
    const at = typeof a === "object" ? timestamp(a.created_at) : undefined;
    if (!at || typeof a.id !== "string" || !UUID_RE.test(a.id)) return { error: "after must be the last event's created_at and id" };
    after = { created_at: at, id: a.id };
  }
  const n = Number(b.limit ?? RESCAN_BATCH_MAX);
  const limit = Number.isFinite(n) ? Math.max(1, Math.min(RESCAN_BATCH_MAX, Math.floor(n))) : RESCAN_BATCH_MAX;
  return { tenantId, scope, ...p, after, limit, countOnly: b.count_only === true };
}

/** A person's category, as the database's person_tag. */
export const PERSON_TAGS = ["Employee", "VIP", "Visitor", "Blacklist"] as const;
export type PersonTag = (typeof PERSON_TAGS)[number];

/** A new person enrolled from a face: who they are. */
export interface NewPerson {
  display_name: string;
  surname: string;
  tags: PersonTag[];
}

/** Enrol the face of one event (the Cameras page): into a person enrolled already, or a new one. */
export interface EnrolRequest {
  tenantId: string;
  eventId: string;
  personId: string | null;
  person: NewPerson | null;
}

const NAME_MAX = 200;
const oneLine = (x: unknown) => (typeof x === "string" ? x.trim().replace(/\s+/g, " ") : "");

export function parseEnrolRequest(body: unknown): EnrolRequest | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "JSON body required" };
  const b = body as Record<string, unknown>;
  const tenantId = typeof b.tenant_id === "string" ? b.tenant_id : "";
  if (!tenantId) return { error: "tenant_id required" };
  if (typeof b.event_id !== "string" || !UUID_RE.test(b.event_id)) return { error: "event_id must be an event's id" };
  const existing = b.person_id !== undefined && b.person_id !== null;
  const fresh = b.person !== undefined && b.person !== null;
  if (existing === fresh) return { error: "Give either person_id (someone enrolled) or person (a new person), not both" };
  if (existing) {
    if (typeof b.person_id !== "string" || !UUID_RE.test(b.person_id)) return { error: "person_id must be a person's id" };
    return { tenantId, eventId: b.event_id, personId: b.person_id, person: null };
  }
  const p = b.person as Record<string, unknown>;
  if (typeof p !== "object" || Array.isArray(p)) return { error: "person must say who the new person is" };
  const name = oneLine(p.display_name);
  if (!name) return { error: "The new person needs a name" };
  const surname = oneLine(p.surname);
  if (name.length > NAME_MAX || surname.length > NAME_MAX) return { error: `A name is at most ${NAME_MAX} characters` };
  const category = p.category === undefined || p.category === null ? "Employee" : p.category;
  if (!PERSON_TAGS.includes(category as PersonTag)) return { error: `category must be one of ${PERSON_TAGS.join(", ")}` };
  return { tenantId, eventId: b.event_id, personId: null, person: { display_name: name, surname, tags: [category as PersonTag] } };
}

/** Where a face enrolled from an event is kept: with the person's other enrolment photos. */
export function enrolledPhotoPath(tenantId: string, personId: string, id: string): string {
  return `${tenantId}/${personId}/${id}.jpg`;
}

/** Base64 (an event's photo) as bytes, to store. */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * The quality an enrolment photo is listed with: the face's own (0..1) where
 * the device measured it, else from the photo's size, as an upload's is.
 */
export function enrolledQuality(metadata: unknown, bytes: number): number {
  const q = (metadata as { quality?: unknown } | null)?.quality;
  if (typeof q === "number" && Number.isFinite(q) && q >= 0 && q <= 1) return Math.round(q * 100);
  return Math.min(100, Math.round((bytes / 500_000) * 80 + 20));
}

/** "close": as sure as a live match. "broad": more of the events that may be the same person. */
export type Closeness = "close" | "broad";

export interface SearchRequest extends Period {
  tenantId: string;
  closeness: Closeness;
  limit: number;
}

export function parseSearchRequest(body: unknown): SearchRequest | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "JSON body required" };
  const b = body as Record<string, unknown>;
  const tenantId = typeof b.tenant_id === "string" ? b.tenant_id : "";
  if (!tenantId) return { error: "tenant_id required" };
  const closeness = (b.closeness ?? "close") as Closeness;
  if (closeness !== "close" && closeness !== "broad") return { error: "closeness must be close or broad" };
  const p = period(b);
  if ("error" in p) return p;
  const n = Number(b.limit ?? SEARCH_RESULTS_MAX);
  const limit = Number.isFinite(n) ? Math.max(1, Math.min(SEARCH_RESULTS_MAX, Math.floor(n))) : SEARCH_RESULTS_MAX;
  return { tenantId, closeness, ...p, limit };
}

/**
 * The cosine an event's face must reach to be listed: "close" as a live match
 * must (the engine's 1:1 gate as well), "broad" the engine's looser gate.
 */
export function searchFloor(cal: unknown, closeness: Closeness, matchConfidence: number, rawThreshold: number): number {
  if (closeness === "close") return matchFloor(cal, matchConfidence, rawThreshold);
  const loose = gateAt(cal, "1e-3") ?? gateAt(cal, "1e-4");
  if (loose !== null) return loose;
  if (isCalibration(cal)) return cosineForConfidence(cal, BROAD_CONFIDENCE);
  return Math.max(0.2, rawThreshold - 0.1);
}

/** An event's photo: in storage at `path`, or (older webcam events) inline as base64. */
export type EventPhoto = { path: string } | { b64: string };

const LINK_MARKERS = ["sign", "public", "authenticated"].map((kind) => `/storage/v1/object/${kind}/${PHOTO_BUCKET}/`);

function safePath(path: string, prefix: string): boolean {
  const parts = path.split("/");
  return path.length <= 512 && path.startsWith(prefix) && parts.every((p) => p && p !== "." && p !== "..");
}

/**
 * Where an event's photo is: its metadata's thumbnail_path, or the path in its
 * stored link; only among its own company's event photos.
 */
export function eventPhoto(tenantId: string, link: unknown, metadata: unknown): EventPhoto | null {
  const prefix = `match-captures/${tenantId}/`;
  const stored = (metadata as { thumbnail_path?: unknown } | null)?.thumbnail_path;
  if (typeof stored === "string" && safePath(stored, prefix)) return { path: stored };
  if (typeof link !== "string" || !link) return null;
  if (link.startsWith("data:image/")) {
    const b64 = link.slice(link.indexOf(",") + 1);
    return b64.length > 0 && b64.length <= MAX_PHOTO_BYTES * 1.4 && /^[A-Za-z0-9+/=\s]+$/.test(b64)
      ? { b64: b64.replace(/\s+/g, "") }
      : null;
  }
  for (const marker of LINK_MARKERS) {
    const at = link.indexOf(marker);
    if (at < 0) continue;
    try {
      const path = link.slice(at + marker.length).split(/[?#]/)[0].split("/").map(decodeURIComponent).join("/");
      if (safePath(path, prefix)) return { path };
    } catch {
      // A malformed link: no photo.
    }
  }
  return null;
}

/** Bytes as base64 (a photo read back from storage), in chunks the call stack takes. */
export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export interface FoundPerson {
  id: string;
  display_name: string;
  tags: string[];
}

/** What a rescan found for one event, as the console shows it. */
export interface RescanResult {
  id: string;
  /** The event's own person (null: it matched nobody). */
  before: string | null;
  person: FoundPerson | null;
  confidence: number | null;
  /** Why the face could not be matched again. */
  missing: "no_photo" | "no_face" | null;
  /** It found someone the event did not say: a new match, or another person. */
  changed: boolean;
  error?: string;
}

export function rescanResult(
  id: string,
  before: string | null,
  found: { person: FoundPerson | null; confidence: number | null } | { missing: "no_photo" | "no_face" },
): RescanResult {
  if ("missing" in found) return { id, before, person: null, confidence: null, missing: found.missing, changed: false };
  const person = found.person;
  return {
    id,
    before,
    person,
    confidence: person ? found.confidence : null,
    missing: null,
    changed: !!person && person.id !== before,
  };
}

/** How many of a page found someone new, could not be read, or failed. */
export function tally(results: RescanResult[]): { rescanned: number; changed: number; missing: number; failed: number } {
  return {
    rescanned: results.filter((r) => !r.error).length,
    changed: results.filter((r) => r.changed).length,
    missing: results.filter((r) => !r.error && r.missing).length,
    failed: results.filter((r) => !!r.error).length,
  };
}
