/**
 * Batch enrolment: one person per photo, an optional duplicate check, and a
 * record of what happened to every photo, so the report can show it and the
 * user can change it afterwards.
 *
 * For each photo:
 *  1. the engine extracts the face template (no face: skipped);
 *  2. with the duplicate check on, a 1:N search against the people already
 *     enrolled, then against the people this batch has created so far;
 *  3. a match adds the photo and its template to that person ("merged");
 *     otherwise a new person is enrolled under the name the file gives.
 *
 * Each result keeps the ids of the template and the image row the photo
 * added, which is what lets a wrong merge be undone: the two rows are moved to
 * a new person, or to another existing one.
 */

import { supabase } from "@/integrations/supabase/client";
import { getAuthHeaders } from "@/lib/apiAuth";
import { safeUUID } from "@/lib/uuid";
import { functionUrl } from "@/lib/backend";
import { resolveEnrollmentImageUrl } from "@/lib/enrollmentImages";
import { prepareMaskedFacesSoon } from "@/hooks/useMaskedFaces";

const FUNC_URL = functionUrl("verification-api");

export type BatchItemStatus =
  | "pending"
  | "extracting"
  | "checking"
  | "enrolling"
  | "merged_to_existing"
  | "new_enrollment_created"
  | "skipped_no_face"
  | "failed_quality_check"
  | "failed_processing"
  | "not_processed";

export interface BatchItemResult {
  /** Position in the selected files: which photo, and its preview. */
  index: number;
  fileName: string;
  /** The name the file gives: a new person is enrolled under it. */
  personName: string;
  status: BatchItemStatus;
  /** Whether the engine found a face in the photo. */
  faceFound?: boolean;
  /** Who the photo is enrolled as now, and their name. */
  personId?: string;
  enrolledAs?: string;
  /** Merged: who it matched, how closely, and whether that person was already enrolled or came from this batch. */
  matchedPersonId?: string;
  matchedPersonName?: string;
  matchSource?: "gallery" | "batch";
  similarity?: number;
  /** What the photo added, so it can be moved. */
  embeddingId?: string;
  imageRowId?: string;
  error?: string;
  /** What was done to it after the batch. */
  change?: "made_new" | "moved" | "renamed" | "retried" | "enrolled_by_hand";
}

export interface BatchSummary {
  totalInput: number;
  totalFacesDetected: number;
  totalMerged: number;
  totalNewEnrollments: number;
  /** No face, or an unusable one. */
  totalSkipped: number;
  /** An error while enrolling. */
  totalFailed: number;
  /** The batch was stopped before these. */
  totalNotProcessed: number;
}

export interface BatchDedupeProgress {
  phase: "extracting" | "enrolling" | "done";
  current: number;
  total: number;
  results: BatchItemResult[];
  summary?: BatchSummary;
}

/**
 * Cosine at or above which the batch's duplicate check treats two faces as
 * the same person and adds the photo to them instead of enrolling someone new.
 *
 * 0.65, up from 0.6. In a 1,067-photo batch two pairs of identical twins
 * scored 0.606 and 0.636 against each other and were merged into one person
 * each, while the two real duplicates (one person under two spellings of the
 * name) scored 0.674 and 0.679. A missed duplicate leaves two entries for one
 * person; a wrong merge makes one person recognised as another.
 */
export const DUPLICATE_THRESHOLD = 0.65;

export interface BatchOptions {
  tenantId: string;
  tag: string;
  /** Cosine at or above which two faces count as the same person. */
  threshold: number;
  /** Check each photo against the people already enrolled, and earlier photos in the batch. */
  dedupe: boolean;
}

interface IntraBatchEntry {
  personId: string;
  personName: string;
  embedding: number[];
}

/** The categories the report filters by, as the summary counts them. */
export type BatchFilter = "all" | "faces" | "new" | "merged" | "problems";

export const PROBLEM_STATUSES: BatchItemStatus[] = ["skipped_no_face", "failed_quality_check", "failed_processing", "not_processed"];

export function inCategory(r: BatchItemResult, filter: BatchFilter): boolean {
  switch (filter) {
    case "all": return true;
    case "faces": return !!r.faceFound;
    case "new": return r.status === "new_enrollment_created";
    case "merged": return r.status === "merged_to_existing";
    case "problems": return PROBLEM_STATUSES.includes(r.status);
  }
}

export function summarize(results: BatchItemResult[], totalInput: number): BatchSummary {
  const count = (s: BatchItemStatus) => results.filter((r) => r.status === s).length;
  return {
    totalInput,
    totalFacesDetected: results.filter((r) => r.faceFound).length,
    totalMerged: count("merged_to_existing"),
    totalNewEnrollments: count("new_enrollment_created"),
    totalSkipped: count("skipped_no_face") + count("failed_quality_check"),
    totalFailed: count("failed_processing"),
    totalNotProcessed: count("not_processed"),
  };
}

/** What happened to a photo, in a sentence. */
export function describeResult(r: BatchItemResult): string {
  const pct = r.similarity !== undefined ? ` (${(r.similarity * 100).toFixed(1)}% similar)` : "";
  switch (r.status) {
    case "new_enrollment_created":
      return r.change === "made_new"
        ? `Enrolled as a new person, ${r.enrolledAs ?? r.personName}, instead of the merge.`
        : r.change === "enrolled_by_hand"
          ? `Enrolled by hand as ${r.enrolledAs ?? r.personName}.`
          : `Enrolled as a new person: ${r.enrolledAs ?? r.personName}.`;
    case "merged_to_existing":
      return r.change === "moved"
        ? `Moved to ${r.enrolledAs ?? r.matchedPersonName}.`
        : `Added to ${r.matchedPersonName ?? "an existing person"}${pct}, who ${r.matchSource === "batch" ? "was enrolled from an earlier photo in this batch" : "was already enrolled"}, instead of creating a new person.`;
    case "skipped_no_face":
      return "No face was found in this photo, so nobody was enrolled from it.";
    case "failed_quality_check":
      return `A face was found, but its template was unusable${r.error ? ` (${r.error.replace(/[.\s]+$/, "")})` : ""}.`;
    case "failed_processing":
      return `Failed: ${(r.error || "unknown error").replace(/[.\s]+$/, "")}.`;
    case "not_processed":
      return "The batch was stopped before this photo.";
    default:
      return "In progress…";
  }
}

async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("could not read the file"));
    reader.readAsDataURL(file);
  });
}

async function extractEmbedding(base64: string): Promise<{ embedding: number[] | null; modelVersion?: string }> {
  const res = await fetch(`${FUNC_URL}/extract-embedding`, {
    method: "POST",
    headers: await getAuthHeaders(),
    // closeup_retry: a face that fills the photo and runs off its edges is
    // looked for again with a margin added.
    body: JSON.stringify({ image: base64, closeup_retry: true }),
  });
  if (!res.ok) {
    const said = await res.json().then((d) => d?.error || d?.message).catch(() => null);
    throw new Error(said ? String(said) : `the engine could not read the photo (HTTP ${res.status})`);
  }
  const data = await res.json();
  if (data.no_face || !Array.isArray(data.embedding)) return { embedding: null };
  return { embedding: data.embedding, modelVersion: typeof data.model_version === "string" ? data.model_version : undefined };
}

async function identifyAgainstDB(
  tenantId: string,
  embedding: number[],
  threshold: number,
): Promise<{ personId: string; displayName: string; confidence: number } | null> {
  const res = await fetch(`${FUNC_URL}/identify`, {
    method: "POST",
    headers: await getAuthHeaders(),
    // log: false — a duplicate check is not a sighting; it must not appear in the event history.
    body: JSON.stringify({ tenant_id: tenantId, embedding, threshold, limit: 1, log: false }),
  });
  if (!res.ok) throw new Error(`the duplicate check failed (HTTP ${res.status})`);
  const data = await res.json();
  if (!data.top_match) return null;
  return {
    personId: data.top_match.person_id,
    displayName: data.top_match.display_name,
    confidence: data.top_match.confidence,
  };
}

export function cosineSim(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, nA = 0, nB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    nA += a[i] * a[i];
    nB += b[i] * b[i];
  }
  return nA > 0 && nB > 0 ? dot / (Math.sqrt(nA) * Math.sqrt(nB)) : 0;
}

function findIntraBatchMatch(embedding: number[], intraBatch: IntraBatchEntry[], threshold: number): IntraBatchEntry | null {
  let best: IntraBatchEntry | null = null;
  let bestSim = threshold;
  for (const entry of intraBatch) {
    const sim = cosineSim(embedding, entry.embedding);
    if (sim >= bestSim) {
      bestSim = sim;
      best = entry;
    }
  }
  return best;
}

async function uploadImageToPerson(tenantId: string, personId: string, file: File): Promise<string> {
  const ext = file.name.split(".").pop() || "jpg";
  const path = `${tenantId}/${personId}/${safeUUID()}.${ext}`;
  const { error: uploadError } = await supabase.storage
    .from("enrollment-images")
    .upload(path, file, { contentType: file.type });
  if (uploadError) throw new Error(`the photo could not be stored: ${uploadError.message}`);

  const qualityScore = Math.min(100, Math.round((file.size / 500000) * 80 + 20));
  const { data, error } = await supabase
    .from("enrollment_images")
    .insert({ tenant_id: tenantId, person_id: personId, source: "UPLOAD" as const, image_url: path, quality_score: qualityScore })
    .select("id")
    .single();
  if (error) throw new Error(`the photo could not be recorded: ${error.message}`);
  return data.id as string;
}

/** Save a template, linked to the photo it was made from: deleting that photo deletes it. */
async function registerEmbedding(
  tenantId: string,
  personId: string,
  embedding: number[],
  modelVersion: string | undefined,
  enrollmentImageId: string,
): Promise<string | undefined> {
  const res = await fetch(`${FUNC_URL}/register`, {
    method: "POST",
    headers: await getAuthHeaders(),
    body: JSON.stringify({
      tenant_id: tenantId,
      person_id: personId,
      embedding,
      model_version: modelVersion || undefined, // left out, the server records its default
      enrollment_image_id: enrollmentImageId,
    }),
  });
  if (!res.ok) throw new Error(`the face template could not be saved (HTTP ${res.status})`);
  const data = await res.json().catch(() => ({}));
  return typeof data.embedding_id === "string" ? data.embedding_id : undefined;
}

async function createPerson(tenantId: string, displayName: string, tag: string): Promise<string> {
  const { data, error } = await supabase
    .from("persons")
    .insert([{
      tenant_id: tenantId,
      display_name: displayName,
      surname: "",
      tags: [tag as "Employee" | "VIP" | "Visitor" | "Blacklist"],
      status: "enrolled",
    }])
    .select("id")
    .single();
  if (error) throw new Error(`the person could not be created: ${error.message}`);
  return data.id as string;
}

/**
 * Enrol one photo. Never throws: a failure is the result's status.
 * `intraBatch` collects the people the batch creates, for the in-batch check.
 */
export async function processBatchPhoto(
  options: BatchOptions,
  file: File,
  personName: string,
  index: number,
  intraBatch: IntraBatchEntry[] = [],
  onStep: (r: BatchItemResult) => void = () => {},
): Promise<BatchItemResult> {
  const { tenantId, tag, threshold, dedupe } = options;
  const result: BatchItemResult = { index, fileName: file.name, personName, status: "extracting" };
  onStep({ ...result });
  try {
    const { embedding, modelVersion } = await extractEmbedding(await fileToBase64(file));
    if (!embedding) {
      result.status = "skipped_no_face";
      return result;
    }
    result.faceFound = true;
    const norm = Math.sqrt(embedding.reduce((s, v) => s + v * v, 0));
    if (embedding.some((v) => !Number.isFinite(v)) || norm === 0) {
      result.status = "failed_quality_check";
      result.error = `invalid template (norm ${norm.toFixed(3)})`;
      return result;
    }

    let match: { personId: string; name: string; similarity: number; source: "gallery" | "batch" } | null = null;
    if (dedupe) {
      result.status = "checking";
      onStep({ ...result });
      const db = await identifyAgainstDB(tenantId, embedding, threshold);
      if (db) {
        match = { personId: db.personId, name: db.displayName, similarity: db.confidence, source: "gallery" };
        // A person this batch created is in the database too; say so.
        if (intraBatch.some((e) => e.personId === db.personId)) match.source = "batch";
      } else {
        const own = findIntraBatchMatch(embedding, intraBatch, threshold);
        if (own) match = { personId: own.personId, name: own.personName, similarity: cosineSim(embedding, own.embedding), source: "batch" };
      }
    }

    result.status = "enrolling";
    onStep({ ...result });
    if (match) {
      result.imageRowId = await uploadImageToPerson(tenantId, match.personId, file);
      result.embeddingId = await registerEmbedding(tenantId, match.personId, embedding, modelVersion, result.imageRowId);
      result.status = "merged_to_existing";
      result.personId = match.personId;
      result.enrolledAs = match.name;
      result.matchedPersonId = match.personId;
      result.matchedPersonName = match.name;
      result.matchSource = match.source;
      result.similarity = match.similarity;
    } else {
      const personId = await createPerson(tenantId, personName, tag);
      result.personId = personId;
      result.enrolledAs = personName;
      result.imageRowId = await uploadImageToPerson(tenantId, personId, file);
      result.embeddingId = await registerEmbedding(tenantId, personId, embedding, modelVersion, result.imageRowId);
      result.status = "new_enrollment_created";
      intraBatch.push({ personId, personName, embedding });
    }
    return result;
  } catch (err) {
    result.status = "failed_processing";
    result.error = err instanceof Error ? err.message : String(err);
    return result;
  }
}

export async function runBatchWithDedupe(params: {
  files: { file: File; personName: string }[];
  tenantId: string;
  tag: string;
  threshold: number;
  dedupe?: boolean;
  onProgress: (p: BatchDedupeProgress) => void;
  stopRef: { current: boolean };
}): Promise<BatchDedupeProgress> {
  const { files, tenantId, tag, threshold, onProgress, stopRef } = params;
  const options: BatchOptions = { tenantId, tag, threshold, dedupe: params.dedupe ?? true };
  const results: BatchItemResult[] = [];
  const intraBatch: IntraBatchEntry[] = [];
  const progress: BatchDedupeProgress = { phase: "extracting", current: 0, total: files.length, results };

  let i = 0;
  for (; i < files.length; i++) {
    if (stopRef.current) break;
    const { file, personName } = files[i];
    progress.current = i + 1;
    results.push({ index: i, fileName: file.name, personName, status: "extracting" });
    const report = (r: BatchItemResult) => {
      results[i] = r;
      onProgress({ ...progress, results: [...results] });
    };
    report(await processBatchPhoto(options, file, personName, i, intraBatch, report));
  }
  // Stopped: the photos never looked at are part of the report too.
  for (; i < files.length; i++) {
    results.push({ index: i, fileName: files[i].file.name, personName: files[i].personName, status: "not_processed" });
  }

  progress.phase = "done";
  progress.summary = summarize(results, files.length);
  onProgress({ ...progress, results: [...results] });
  // The newest photos' masked and visor-cut versions, in the background;
  // Settings → Masked faces prepares the rest.
  prepareMaskedFacesSoon(tenantId, 8);
  return { ...progress, results: [...results] };
}

// ── Changing a result afterwards ─────────────────────────────

/**
 * Move a photo (its template and its image row) to another person. The new
 * rows are written before the old ones are deleted, so a failure halfway
 * leaves the photo on both people, never on neither.
 */
export async function moveBatchPhoto(
  tenantId: string,
  item: BatchItemResult,
  toPersonId: string,
): Promise<{ embeddingId?: string; imageRowId?: string }> {
  if (!item.embeddingId && !item.imageRowId) {
    throw new Error("this photo's template is not known; enrol it by hand instead");
  }
  // Rows are copied, not updated: the row-level security on both tables
  // allows insert and delete but no update. The photo goes first so that
  // the template's copy can point at it; deleting the original photo then
  // takes the original template with it (the link cascades).
  const out: { embeddingId?: string; imageRowId?: string } = {};
  if (item.imageRowId) {
    const { data: img, error } = await supabase
      .from("enrollment_images")
      .select("image_url, source, quality_score, camera_id")
      .eq("id", item.imageRowId)
      .eq("tenant_id", tenantId)
      .single();
    if (error || !img) throw new Error(`the photo record could not be read: ${error?.message ?? "not found"}`);
    const { data: copy, error: insErr } = await supabase
      .from("enrollment_images")
      .insert({ tenant_id: tenantId, person_id: toPersonId, image_url: img.image_url, source: img.source, quality_score: img.quality_score, camera_id: img.camera_id })
      .select("id")
      .single();
    if (insErr || !copy) throw new Error(`the photo could not be moved: ${insErr?.message ?? "no row"}`);
    out.imageRowId = copy.id as string;
  }
  if (item.embeddingId) {
    const { data: emb, error } = await supabase
      .from("face_embeddings")
      .select("embedding, model_version")
      .eq("id", item.embeddingId)
      .eq("tenant_id", tenantId)
      .single();
    const { data: copy, error: insErr } = error || !emb
      ? { data: null, error }
      : await supabase
          .from("face_embeddings")
          .insert({
            tenant_id: tenantId,
            person_id: toPersonId,
            embedding: emb.embedding,
            model_version: emb.model_version,
            enrollment_image_id: out.imageRowId ?? null,
          })
          .select("id")
          .single();
    if (insErr || !copy) {
      // Leave things as they were: no copy of the photo without its template.
      if (out.imageRowId) await supabase.from("enrollment_images").delete().eq("id", out.imageRowId).eq("tenant_id", tenantId);
      throw new Error(`the face template could not be moved: ${insErr?.message ?? "not found"}`);
    }
    out.embeddingId = copy.id as string;
  }
  if (item.imageRowId) await supabase.from("enrollment_images").delete().eq("id", item.imageRowId).eq("tenant_id", tenantId);
  // Usually gone with its photo already; a template made before the link existed is not.
  if (item.embeddingId) await supabase.from("face_embeddings").delete().eq("id", item.embeddingId).eq("tenant_id", tenantId);
  return out;
}

/** Enrol a merged photo as a new person instead. */
export async function makeNewPersonFromPhoto(
  tenantId: string,
  tag: string,
  item: BatchItemResult,
  displayName: string,
): Promise<{ personId: string; embeddingId?: string; imageRowId?: string }> {
  const personId = await createPerson(tenantId, displayName, tag);
  try {
    return { personId, ...(await moveBatchPhoto(tenantId, item, personId)) };
  } catch (err) {
    await supabase.from("persons").delete().eq("id", personId).eq("tenant_id", tenantId);
    throw err;
  }
}

/** Remove a person who no longer has a photo or a template (a batch-made person whose photo was moved away). */
export async function removePersonIfEmpty(tenantId: string, personId: string): Promise<boolean> {
  const [{ count: templates }, { count: photos }] = await Promise.all([
    supabase.from("face_embeddings").select("id", { count: "exact", head: true }).eq("person_id", personId).eq("tenant_id", tenantId),
    supabase.from("enrollment_images").select("id", { count: "exact", head: true }).eq("person_id", personId).eq("tenant_id", tenantId),
  ]);
  if ((templates ?? 1) > 0 || (photos ?? 1) > 0) return false;
  const { error } = await supabase.from("persons").delete().eq("id", personId).eq("tenant_id", tenantId);
  return !error;
}

export async function renamePerson(tenantId: string, personId: string, displayName: string): Promise<void> {
  const { error } = await supabase.from("persons").update({ display_name: displayName }).eq("id", personId).eq("tenant_id", tenantId);
  if (error) throw new Error(`the name could not be changed: ${error.message}`);
}

/**
 * A person's earliest enrolment photo other than `excludeImageRowId`: for a
 * merged photo, the face it was matched against rather than itself.
 */
export async function otherPhotoOf(tenantId: string, personId: string, excludeImageRowId?: string): Promise<string | null> {
  let req = supabase
    .from("enrollment_images")
    .select("image_url")
    .eq("tenant_id", tenantId)
    .eq("person_id", personId)
    .order("created_at", { ascending: true })
    .limit(1);
  if (excludeImageRowId) req = req.neq("id", excludeImageRowId);
  const { data } = await req;
  const raw = data?.[0]?.image_url;
  return raw ? resolveEnrollmentImageUrl(raw) : null;
}

/** People whose name contains `query`, for "move to another person". */
export async function searchPeople(tenantId: string, query: string, excludeId?: string): Promise<{ id: string; display_name: string }[]> {
  const q = query.trim().replace(/[%_\\]/g, (c) => `\\${c}`);
  let req = supabase
    .from("persons")
    .select("id, display_name")
    .eq("tenant_id", tenantId)
    .order("display_name")
    .limit(12);
  if (q) req = req.ilike("display_name", `%${q}%`);
  const { data, error } = await req;
  if (error) throw new Error(error.message);
  return (data ?? []).filter((p) => p.id !== excludeId) as { id: string; display_name: string }[];
}

// ── The report as a file ─────────────────────────────────────

const OUTCOME: Record<BatchItemStatus, string> = {
  pending: "pending",
  extracting: "in progress",
  checking: "in progress",
  enrolling: "in progress",
  merged_to_existing: "merged",
  new_enrollment_created: "new person",
  skipped_no_face: "no face",
  failed_quality_check: "unusable face",
  failed_processing: "failed",
  not_processed: "not processed",
};

function csvCell(v: unknown): string {
  const s = v === undefined || v === null ? "" : String(v);
  // A cell starting with = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function batchReportCsv(results: BatchItemResult[]): string {
  const rows = [["file", "outcome", "enrolled_as", "person_id", "matched_to", "similarity", "matched_person_was", "detail"]];
  for (const r of results) {
    rows.push([
      r.fileName,
      OUTCOME[r.status],
      r.enrolledAs ?? "",
      r.personId ?? "",
      r.matchedPersonName ?? "",
      r.similarity !== undefined ? r.similarity.toFixed(4) : "",
      r.matchSource === "batch" ? "from this batch" : r.matchSource === "gallery" ? "already enrolled" : "",
      describeResult(r),
    ]);
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
