/**
 * Before a new person is enrolled: is this someone already enrolled? Asked
 * two ways: the face (a 1:N search of the gallery, at the engine's own
 * same-person threshold) and the name (the same full name, in any case). The
 * person enrolling then chooses: add the photos to that record, enrol a new
 * person anyway, or go back (CreatePersonDialog, DuplicatePersonDialog).
 */
import { supabase } from "@/integrations/supabase/client";
import { API_BASE } from "@/lib/offlineMode";
import { calibratedConfidence, type Calibration } from "@/lib/calibration";

/** Someone already enrolled who may be the person being enrolled. */
export interface DuplicateCandidate {
  personId: string;
  displayName: string;
  /** How sure the face match is (0..1, calibrated where the engine says how); null: the face did not match. */
  faceConfidence: number | null;
  /** The same full name. */
  sameName: boolean;
  tags: string[];
  createdAt: string | null;
  email: string | null;
  phone: string | null;
  notes: string | null;
  externalId: string | null;
}

export type DuplicateDecision = { action: "merge"; personId: string } | { action: "new" } | { action: "cancel" };

/** A face being enrolled: its template, and the engine's calibration for it when it publishes one. */
export interface DuplicateProbe {
  embedding: number[];
  calibration?: Calibration | null;
}

export interface DuplicateQuery {
  tenantId: string;
  displayName: string;
  /** The faces to look for (a few of the best); none: only the name is checked. */
  probes: DuplicateProbe[];
  /** The raw cosine at which two faces are the same person (sameFaceThreshold). */
  threshold: number;
  /** verification-api's address, or the offline server's /api. */
  funcUrl: string;
  headers: Record<string, string>;
  offline: boolean;
}

/** The most face matches shown. */
const FACE_LIMIT = 3;

/** A name as compared: spaces collapsed, any case. */
export function sameNameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** This text in an ilike pattern, its %, _ and \ taken literally. */
export function likeExact(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * An ilike pattern for a name in any spacing: its words in order, anything
 * between and around them. It finds more than the same name ("Adam Laner"
 * for "Ada Lane"); sameNameKey then keeps only the same name.
 */
export function namePattern(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean).map(likeExact);
  return words.length ? `%${words.join("%")}%` : "";
}

interface PersonDetails {
  id: string;
  display_name: string;
  tags?: string[] | string | null;
  created_at?: string | null;
  email?: string | null;
  phone?: string | null;
  notes?: string | null;
  external_id?: string | null;
}

const tagsOf = (t: PersonDetails["tags"]): string[] => {
  if (Array.isArray(t)) return t;
  if (typeof t === "string") {
    try {
      const parsed = JSON.parse(t);
      return Array.isArray(parsed) ? parsed : [t];
    } catch {
      return t ? [t] : [];
    }
  }
  return [];
};

function candidateOf(p: PersonDetails, faceConfidence: number | null, sameName: boolean): DuplicateCandidate {
  return {
    personId: p.id,
    displayName: p.display_name,
    faceConfidence,
    sameName,
    tags: tagsOf(p.tags),
    createdAt: p.created_at ?? null,
    email: p.email ?? null,
    phone: p.phone ?? null,
    notes: p.notes ?? null,
    externalId: p.external_id ?? null,
  };
}

/** One face's matches in the gallery as alike as the same person's: person id, and how sure (0..1). */
async function faceMatches(q: DuplicateQuery, probe: DuplicateProbe): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  // The offline server compares its calibrated confidence where the engine
  // publishes calibration; the online one, the raw cosine.
  const cal = probe.calibration ?? null;
  const threshold = q.offline && cal ? calibratedConfidence(cal, q.threshold) : q.threshold;
  const res = await fetch(`${q.funcUrl}/identify`, {
    method: "POST",
    headers: q.headers,
    // log: false: a duplicate check is not a sighting; it must not appear in the event history.
    body: JSON.stringify({ tenant_id: q.offline ? "default" : q.tenantId, embedding: probe.embedding, threshold, limit: FACE_LIMIT, log: false }),
  });
  if (!res.ok) throw new Error(`the face check failed (HTTP ${res.status})`);
  const data = await res.json();
  for (const m of (data?.matches ?? []) as { person_id?: string; confidence?: number }[]) {
    if (!m?.person_id || out.has(m.person_id)) continue;
    const score = Number(m.confidence) || 0;
    out.set(m.person_id, !q.offline && cal ? calibratedConfidence(cal, score) : score);
  }
  return out;
}

/**
 * The people already enrolled who may be this person: face matches first
 * (surest first), then the same name. Empty: no one. When the face check
 * cannot run (the server busy, say), the name is still checked and
 * faceChecked says the face was not.
 */
export async function findDuplicates(q: DuplicateQuery): Promise<{ candidates: DuplicateCandidate[]; faceChecked: boolean }> {
  // Each face looked for; a person keeps their surest match.
  const faces = new Map<string, number>();
  const asked = await Promise.allSettled(q.probes.map((p) => faceMatches(q, p)));
  for (const r of asked) {
    if (r.status === "rejected") {
      console.warn("[Enrollment] duplicate face check:", (r.reason as Error)?.message);
      continue;
    }
    for (const [id, conf] of r.value) faces.set(id, Math.max(conf, faces.get(id) ?? 0));
  }
  const faceChecked = asked.some((r) => r.status === "fulfilled");
  const key = sameNameKey(q.displayName);
  let people: PersonDetails[] = [];

  if (q.offline) {
    const res = await fetch(`${API_BASE}/api/persons?tenant_id=default`);
    const all = (await res.json().catch(() => [])) as PersonDetails[];
    people = (Array.isArray(all) ? all : []).filter((p) => faces.has(p.id) || sameNameKey(p.display_name ?? "") === key);
  } else {
    const columns = "id, display_name, tags, created_at, email, phone, notes, external_id";
    const [byName, byFace] = await Promise.all([
      key
        ? supabase.from("persons").select(columns).eq("tenant_id", q.tenantId).ilike("display_name", namePattern(q.displayName)).limit(50)
        : Promise.resolve({ data: [], error: null }),
      faces.size
        ? supabase.from("persons").select(columns).eq("tenant_id", q.tenantId).in("id", [...faces.keys()])
        : Promise.resolve({ data: [], error: null }),
    ]);
    const seen = new Set<string>();
    const named = ((byName.data ?? []) as PersonDetails[]).filter((p) => sameNameKey(p.display_name ?? "") === key);
    for (const p of [...((byFace.data ?? []) as PersonDetails[]), ...named]) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      people.push(p);
    }
  }

  const candidates = people.map((p) => candidateOf(p, faces.get(p.id) ?? null, sameNameKey(p.display_name ?? "") === key));
  candidates.sort((a, b) => (b.faceConfidence ?? -1) - (a.faceConfidence ?? -1) || Number(b.sameName) - Number(a.sameName));
  return { candidates, faceChecked };
}

/**
 * Merging into an existing record: the details it lacks are filled in from
 * the form; its name, category and the details it has stay.
 */
export function detailsToFill(
  existing: Pick<DuplicateCandidate, "email" | "phone" | "notes" | "externalId">,
  form: { email: string; phone: string; notes: string; externalId: string },
): Partial<{ email: string; phone: string; notes: string; external_id: string }> {
  const fill: Partial<{ email: string; phone: string; notes: string; external_id: string }> = {};
  const empty = (v: string | null) => !v || !v.trim();
  if (empty(existing.email) && form.email.trim()) fill.email = form.email.trim();
  if (empty(existing.phone) && form.phone.trim()) fill.phone = form.phone.trim();
  if (empty(existing.notes) && form.notes.trim()) fill.notes = form.notes.trim();
  if (empty(existing.externalId) && form.externalId.trim()) fill.external_id = form.externalId.trim();
  return fill;
}

/** Fill in an existing record's missing details (merging into it): online, or on the offline server. */
export async function fillPersonDetails(
  personId: string,
  tenantId: string,
  fill: ReturnType<typeof detailsToFill>,
  offline: boolean,
): Promise<void> {
  if (Object.keys(fill).length === 0) return;
  if (offline) {
    const res = await fetch(`${API_BASE}/api/persons/${personId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenant_id: "default", ...fill }),
    });
    if (!res.ok) throw new Error(`the record's details could not be saved (HTTP ${res.status})`);
    return;
  }
  const { error } = await supabase.from("persons").update(fill).eq("id", personId).eq("tenant_id", tenantId);
  if (error) throw new Error(error.message);
}
