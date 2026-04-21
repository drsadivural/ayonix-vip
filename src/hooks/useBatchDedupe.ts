/**
 * Batch enrollment with optional duplicate-check workflow.
 * 
 * When dedupe is ON, each image goes through:
 * 1. Embedding extraction via verification-api
 * 2. 1:N identification against existing DB
 * 3. Intra-batch dedup against already-processed items in this batch
 * 4. Merge (append image) or create new person accordingly
 */

import { supabase } from "@/integrations/supabase/client";

const FUNC_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

async function getAuthHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    apikey: ANON_KEY,
  };
  if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;
  return headers;
}

export type BatchItemStatus =
  | "pending"
  | "extracting"
  | "checking"
  | "enrolling"
  | "merged_to_existing"
  | "new_enrollment_created"
  | "skipped_no_face"
  | "failed_quality_check"
  | "failed_processing";

export interface BatchItemResult {
  fileName: string;
  personName: string;
  status: BatchItemStatus;
  personId?: string;
  matchedPersonName?: string;
  similarity?: number;
  error?: string;
}

export interface BatchSummary {
  totalInput: number;
  totalFacesDetected: number;
  totalMerged: number;
  totalNewEnrollments: number;
  totalSkipped: number;
  totalFailed: number;
}

export interface BatchDedupeProgress {
  phase: "extracting" | "enrolling" | "done";
  current: number;
  total: number;
  results: BatchItemResult[];
  summary?: BatchSummary;
}

interface IntraBatchEntry {
  personId: string;
  personName: string;
  embedding: number[];
}

async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.readAsDataURL(file);
  });
}

async function extractEmbedding(base64: string): Promise<{ embedding: number[] | null; noFace: boolean }> {
  const res = await fetch(`${FUNC_URL}/extract-embedding`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: ANON_KEY },
    body: JSON.stringify({ image: base64 }),
  });
  if (!res.ok) throw new Error(`Embedding extraction failed (${res.status})`);
  const data = await res.json();
  if (data.no_face || !data.embedding) return { embedding: null, noFace: true };
  return { embedding: data.embedding, noFace: false };
}

async function identifyAgainstDB(
  tenantId: string,
  embedding: number[],
  threshold: number,
): Promise<{ personId: string; displayName: string; confidence: number } | null> {
  const res = await fetch(`${FUNC_URL}/identify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: ANON_KEY },
    body: JSON.stringify({
      tenant_id: tenantId,
      embedding,
      threshold,
      limit: 1,
    }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (data.top_match) {
    return {
      personId: data.top_match.person_id,
      displayName: data.top_match.display_name,
      confidence: data.top_match.confidence,
    };
  }
  return null;
}

function cosineSim(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, nA = 0, nB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    nA += a[i] * a[i];
    nB += b[i] * b[i];
  }
  return nA > 0 && nB > 0 ? dot / (Math.sqrt(nA) * Math.sqrt(nB)) : 0;
}

function findIntraBatchMatch(
  embedding: number[],
  intraBatch: IntraBatchEntry[],
  threshold: number,
): IntraBatchEntry | null {
  let best: IntraBatchEntry | null = null;
  let bestSim = threshold;
  for (const entry of intraBatch) {
    const sim = cosineSim(embedding, entry.embedding);
    if (sim > bestSim) {
      bestSim = sim;
      best = entry;
    }
  }
  return best;
}

async function uploadImageToPerson(
  tenantId: string,
  personId: string,
  file: File,
): Promise<string> {
  const ext = file.name.split(".").pop() || "jpg";
  const path = `${tenantId}/${personId}/${crypto.randomUUID()}.${ext}`;

  const { error: uploadError } = await supabase.storage
    .from("enrollment-images")
    .upload(path, file, { contentType: file.type });
  if (uploadError) throw uploadError;

  // Store the storage path (not public URL) for private bucket
  const storagePath = path;

  const qualityScore = Math.min(100, Math.round((file.size / 500000) * 80 + 20));

  const { error } = await supabase
    .from("enrollment_images")
    .insert({
      tenant_id: tenantId,
      person_id: personId,
      source: "UPLOAD" as const,
      image_url: storagePath,
      quality_score: qualityScore,
    });
  if (error) throw error;

  return storagePath;
}

async function registerEmbedding(
  tenantId: string,
  personId: string,
  embedding: number[],
): Promise<void> {
  const res = await fetch(`${FUNC_URL}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: ANON_KEY },
    body: JSON.stringify({
      tenant_id: tenantId,
      person_id: personId,
      embedding,
      model_version: "arcface-v1.0",
    }),
  });
  if (!res.ok) throw new Error("Embedding registration failed");
}

export async function runBatchWithDedupe(params: {
  files: { file: File; personName: string }[];
  tenantId: string;
  tag: string;
  threshold: number;
  onProgress: (p: BatchDedupeProgress) => void;
  stopRef: { current: boolean };
}): Promise<BatchDedupeProgress> {
  const { files, tenantId, tag, threshold, onProgress, stopRef } = params;
  const results: BatchItemResult[] = [];
  const intraBatch: IntraBatchEntry[] = [];

  const progress: BatchDedupeProgress = {
    phase: "extracting",
    current: 0,
    total: files.length,
    results,
  };

  for (let i = 0; i < files.length; i++) {
    if (stopRef.current) break;

    const { file, personName } = files[i];
    const result: BatchItemResult = {
      fileName: file.name,
      personName,
      status: "extracting",
    };
    results.push(result);
    progress.current = i + 1;
    progress.phase = "extracting";
    onProgress({ ...progress, results: [...results] });

    try {
      // 1. Extract embedding
      const base64 = await fileToBase64(file);
      const { embedding, noFace } = await extractEmbedding(base64);

      if (noFace || !embedding) {
        result.status = "skipped_no_face";
        onProgress({ ...progress, results: [...results] });
        continue;
      }

      // Validate embedding quality
      const hasInvalid = embedding.some((v) => !isFinite(v));
      const norm = Math.sqrt(embedding.reduce((s, v) => s + v * v, 0));
      if (hasInvalid || norm === 0) {
        result.status = "failed_quality_check";
        result.error = `Invalid embedding (norm=${norm.toFixed(3)})`;
        onProgress({ ...progress, results: [...results] });
        continue;
      }

      // 2. Check for duplicate in existing DB
      result.status = "checking";
      onProgress({ ...progress, results: [...results] });

      let matchedPersonId: string | null = null;
      let matchedPersonName: string | null = null;
      let matchSimilarity: number | null = null;

      const dbMatch = await identifyAgainstDB(tenantId, embedding, threshold);
      if (dbMatch) {
        matchedPersonId = dbMatch.personId;
        matchedPersonName = dbMatch.displayName;
        matchSimilarity = dbMatch.confidence;
      }

      // 3. Check intra-batch if no DB match
      if (!matchedPersonId) {
        const intraBatchMatch = findIntraBatchMatch(embedding, intraBatch, threshold);
        if (intraBatchMatch) {
          matchedPersonId = intraBatchMatch.personId;
          matchedPersonName = intraBatchMatch.personName;
          matchSimilarity = cosineSim(embedding, intraBatchMatch.embedding);
        }
      }

      // 4. Merge or create
      result.status = "enrolling";
      onProgress({ ...progress, results: [...results] });

      if (matchedPersonId) {
        // MERGE: append image to existing person
        await uploadImageToPerson(tenantId, matchedPersonId, file);
        // Also register additional embedding
        await registerEmbedding(tenantId, matchedPersonId, embedding);

        result.status = "merged_to_existing";
        result.personId = matchedPersonId;
        result.matchedPersonName = matchedPersonName || undefined;
        result.similarity = matchSimilarity || undefined;
      } else {
        // NEW: create person + upload + register
        const { data: person, error: createErr } = await supabase
          .from("persons")
          .insert([{
            tenant_id: tenantId,
            display_name: personName,
            surname: "",
            tags: [tag as "Employee" | "VIP" | "Visitor" | "Blacklist"],
            status: "enrolled",
          }])
          .select()
          .single();
        if (createErr) throw createErr;

        await uploadImageToPerson(tenantId, person.id, file);
        await registerEmbedding(tenantId, person.id, embedding);

        result.status = "new_enrollment_created";
        result.personId = person.id;

        // Track for intra-batch dedup
        intraBatch.push({
          personId: person.id,
          personName,
          embedding,
        });
      }
    } catch (err: any) {
      result.status = "failed_processing";
      result.error = err.message || "Unknown error";
    }

    onProgress({ ...progress, results: [...results] });
  }

  // Build summary
  const summary: BatchSummary = {
    totalInput: files.length,
    totalFacesDetected: results.filter((r) =>
      !["skipped_no_face", "pending", "extracting", "checking", "enrolling"].includes(r.status)
    ).length,
    totalMerged: results.filter((r) => r.status === "merged_to_existing").length,
    totalNewEnrollments: results.filter((r) => r.status === "new_enrollment_created").length,
    totalSkipped: results.filter((r) => r.status === "skipped_no_face" || r.status === "failed_quality_check").length,
    totalFailed: results.filter((r) => r.status === "failed_processing").length,
  };

  progress.phase = "done";
  progress.summary = summary;
  onProgress({ ...progress, results: [...results] });

  return progress;
}
