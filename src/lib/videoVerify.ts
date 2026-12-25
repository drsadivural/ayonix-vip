/**
 * Recognise a single face crop against the enrolled gallery.
 *
 * Two calls, the same ones the webcam path uses, so a photo, a webcam frame and
 * a video frame are all matched by the one server pipeline:
 *   1. /extract-embedding — the server detects the face in the crop (the same
 *      gated detector as every other path, so a non-face returns `no_face`) and
 *      returns its template.
 *   2. /identify — 1:N against the gallery, which enforces the engine's identity
 *      gate, so a stranger is reported as "no match" rather than a false
 *      high-confidence hit.
 *
 * Works in both modes: callApi routes to the on-prem inference server (offline)
 * or the verification-api edge function (online).
 */
import { callApi } from "@/lib/offlineMode";

export interface VerifyMatch {
  personId: string;
  name: string;
  /** Reported confidence, 0..1 (calibrated for the Ayonix engine). */
  confidence: number;
  /** Raw cosine when the server reports it, else null. */
  cosine: number | null;
  tags: string[];
}

export type VerifyStatus = "match" | "nomatch" | "noface" | "error";

export interface VerifyOutcome {
  status: VerifyStatus;
  match?: VerifyMatch;
  error?: string;
}

interface ExtractResponse {
  embedding?: number[] | null;
  no_face?: boolean;
}

interface IdentifyMatch {
  person_id?: string;
  display_name?: string;
  confidence?: number;
  cosine?: number | null;
  tags?: string[];
}

interface IdentifyResponse {
  top_match?: IdentifyMatch | null;
  matches?: IdentifyMatch[];
}

/**
 * Map the two server responses to an outcome. Pure, so the decision — a match
 * only when the server returned one past the gate — is unit-testable without
 * the network.
 */
export function outcomeFromIdentify(ex: ExtractResponse | null, idres: IdentifyResponse | null): VerifyOutcome {
  if (!ex || ex.no_face || !ex.embedding || ex.embedding.length === 0) {
    return { status: "noface" };
  }
  const top = idres?.top_match ?? null;
  if (!top || !top.person_id) {
    return { status: "nomatch" };
  }
  return {
    status: "match",
    match: {
      personId: top.person_id,
      name: top.display_name || "Unknown",
      confidence: Number(top.confidence) || 0,
      cosine: top.cosine == null ? null : Number(top.cosine),
      tags: Array.isArray(top.tags) ? top.tags : [],
    },
  };
}

/**
 * Recognise the face in a base64 image (data URL or raw base64) against the
 * gallery. `threshold` is left to the server default — the product's match bar
 * — unless given.
 */
export async function identifyCrop(
  image: string,
  tenantId: string,
  threshold?: number,
): Promise<VerifyOutcome> {
  try {
    const ex = (await callApi("/extract-embedding", {
      method: "POST",
      body: JSON.stringify({ image, tenant_id: tenantId, closeup_retry: true }),
    })) as ExtractResponse;
    if (!ex || ex.no_face || !ex.embedding || ex.embedding.length === 0) {
      return { status: "noface" };
    }
    const body: Record<string, unknown> = {
      tenant_id: tenantId,
      embedding: ex.embedding,
      limit: 3,
      // A verification run is not a sighting: it must not appear in Event History.
      log: false,
    };
    if (threshold != null) body.threshold = threshold;
    const idres = (await callApi("/identify", {
      method: "POST",
      body: JSON.stringify(body),
    })) as IdentifyResponse;
    return outcomeFromIdentify(ex, idres);
  } catch (err) {
    return { status: "error", error: err instanceof Error ? err.message : String(err) };
  }
}
