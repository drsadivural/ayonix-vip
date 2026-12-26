/**
 * Recognise a single face crop against the enrolled gallery.
 *
 * Two calls, the same ones the webcam path uses, so a photo, a webcam frame and
 * a video frame are all matched by the one server pipeline:
 *   1. /extract-embedding — the server detects the face in the crop (the same
 *      gated detector as every other path, so a non-face returns `no_face`) and
 *      returns its template, with the engine's calibration for that probe.
 *   2. /identify — 1:N against the gallery.
 *
 * The two matchers speak different scales, as the webcam path handles:
 *   - offline (the on-prem inference server's /api/identify) takes a calibrated
 *     confidence and applies the engine's identity gate itself, and reports
 *     calibrated confidence plus the raw cosine;
 *   - online (verification-api → Postgres identify_face) compares raw cosines
 *     only, so the client sends this probe's cosine floor — never below the
 *     engine's 1:1 gate (matchFloor) — and turns the returned cosine back into
 *     calibrated confidence for display.
 * Either way a stranger reads as "no match" rather than a false high score.
 */
import { callApi, isOfflineMode } from "@/lib/offlineMode";
import { calibratedConfidence, isCalibration, matchFloor, type Calibration } from "@/lib/calibration";
import { occludedSearch } from "@/lib/occludedFaces";
import { engineReadThisFace, type PixelBox } from "@/lib/faceAgreement";

/** The default match bar, as a calibrated confidence: the console's own default. */
export const DEFAULT_MATCH_CONFIDENCE = 0.48;

export interface VerifyMatch {
  personId: string;
  name: string;
  /** Reported confidence, 0..1 (calibrated for an engine that publishes calibration). */
  confidence: number;
  /** Raw cosine when known, else null. */
  cosine: number | null;
  tags: string[];
}

export type VerifyStatus = "match" | "nomatch" | "noface" | "error";

export interface VerifyOutcome {
  status: VerifyStatus;
  match?: VerifyMatch;
  error?: string;
  /**
   * The face's template and the engine's calibration for it, when the server
   * read one: lets the video check tell whether two faces are one person.
   */
  probe?: { embedding: number[]; calibration: Calibration | null; modelVersion?: string | null };
  /**
   * "noface" because the face the engine read in the picture is beside the
   * box asked about, not in it (see faceAgreement): the box is not on a face.
   */
  elsewhere?: boolean;
}

/** Where the face asked about is in the picture sent: its box and the picture's size, in pixels. */
export interface CropFace {
  box: PixelBox;
  width: number;
  height: number;
}

/**
 * A face smaller than this is enlarged to it before it is sent. The engine's
 * detector sees nothing in a small picture: of 12 enrolled faces drawn 24 or
 * 32 pixels wide it read 0 and 2 as they were, and all 12 enlarged (and none
 * of them came near someone else's template).
 */
export const FACE_SIDE = 112;

/**
 * The picture of a face the video check sends (`bb`, in the frame's pixels):
 * the face with a margin of half its size on each side, cut to the frame,
 * and a small face enlarged to FACE_SIDE. The frame's part to draw (x, y, w,
 * h), and where the face is in the picture.
 */
export function pictureOf(frameW: number, frameH: number, bb: PixelBox): { x: number; y: number; w: number; h: number; face: CropFace } {
  const pad = Math.max(bb.width, bb.height) * 0.5;
  const x = Math.max(0, bb.x - pad);
  const y = Math.max(0, bb.y - pad);
  const w = Math.min(frameW - x, bb.width + pad * 2);
  const h = Math.min(frameH - y, bb.height + pad * 2);
  const enlarge = Math.max(1, FACE_SIDE / Math.max(1, bb.width, bb.height));
  const width = Math.max(1, Math.round(w * enlarge));
  const height = Math.max(1, Math.round(h * enlarge));
  const kx = width / Math.max(1, w);
  const ky = height / Math.max(1, h);
  const box = { x: (bb.x - x) * kx, y: (bb.y - y) * ky, width: bb.width * kx, height: bb.height * ky };
  return { x, y, w, h, face: { box, width, height } };
}

interface ExtractResponse {
  embedding?: number[] | null;
  no_face?: boolean;
  /** where in the picture the face it read is: x1, y1, x2, y2 */
  bbox?: unknown;
  /** the engine's template version */
  model_version?: string;
  calibration?: unknown;
  /** how occluded the face looks (a mask, a visor), from engines that measure it */
  occlusion?: unknown;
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

export interface MatcherContext {
  /** True for the cosine-only hosted matcher (verification-api → identify_face). */
  online: boolean;
  /** The probe's calibration, when the engine publishes one. */
  cal: Calibration | null;
}

/**
 * The threshold to send /identify for this probe.
 *
 * Offline the matcher takes the confidence itself and gates on the server.
 * Online it compares raw cosines: with a calibration, the cosine this probe
 * needs to reach `confidence` but never below the engine's 1:1 gate — the
 * floor whose absence let a stranger read 99% — and without one (an engine
 * that reports raw cosine) the threshold as it is, as the webcam path does.
 */
export function matcherThreshold(ctx: MatcherContext, confidence: number): number {
  if (!ctx.online) return confidence;
  return ctx.cal ? matchFloor(ctx.cal, confidence) : confidence;
}

/**
 * Map the two server responses to an outcome. Pure, so the decision — a match
 * only when the server returned one past the floor — and the score shown are
 * unit-testable without the network.
 */
export function outcomeFromIdentify(
  ex: ExtractResponse | null,
  idres: IdentifyResponse | null,
  ctx: MatcherContext = { online: false, cal: null },
): VerifyOutcome {
  if (!ex || ex.no_face || !ex.embedding || ex.embedding.length === 0) {
    return { status: "noface" };
  }
  const top = idres?.top_match ?? null;
  if (!top || !top.person_id) {
    return { status: "nomatch" };
  }
  let confidence: number;
  let cosine: number | null;
  if (ctx.online) {
    // identify_face's `confidence` is the raw cosine.
    cosine = Number(top.confidence) || 0;
    confidence = ctx.cal ? calibratedConfidence(ctx.cal, cosine) : cosine;
  } else {
    confidence = Number(top.confidence) || 0;
    cosine = top.cosine == null ? null : Number(top.cosine);
  }
  return {
    status: "match",
    match: {
      personId: top.person_id,
      name: top.display_name || "Unknown",
      confidence,
      cosine,
      tags: Array.isArray(top.tags) ? top.tags : [],
    },
  };
}

/**
 * Recognise the face in a base64 image (data URL or raw base64) against the
 * gallery, at `confidence` — the configured match bar (Settings → match
 * threshold), as for live recognition.
 */
/**
 * Recognise the face in `image`. With `face` (where in the picture the face
 * asked about is), a face the engine reads beside that box rather than in it
 * is no face: the box is not on one, and the name of the person beside it
 * must not come back for it. The engine is told where the face is as well
 * (`face_box`), so one that can (this server's, from the version that reads
 * it) picks that face out of a picture with two in it.
 */
export async function identifyCrop(
  image: string,
  tenantId: string,
  confidence: number = DEFAULT_MATCH_CONFIDENCE,
  face?: CropFace,
): Promise<VerifyOutcome> {
  try {
    const faceBox = face
      ? [face.box.x, face.box.y, face.box.x + face.box.width, face.box.y + face.box.height].map((v) => Math.round(v * 10) / 10)
      : null;
    const ex = (await callApi("/extract-embedding", {
      method: "POST",
      body: JSON.stringify({ image, tenant_id: tenantId, closeup_retry: true, ...(faceBox ? { face_box: faceBox } : {}) }),
    })) as ExtractResponse;
    if (!ex || ex.no_face || !ex.embedding || ex.embedding.length === 0) {
      return { status: "noface" };
    }
    if (face && !engineReadThisFace(face.box, ex.bbox, face)) {
      return { status: "noface", elsewhere: true };
    }
    const ctx: MatcherContext = {
      online: !isOfflineMode,
      cal: isCalibration(ex.calibration) ? ex.calibration : null,
    };
    const threshold = matcherThreshold(ctx, confidence);
    // A masked face is also matched against masked and visor-cut versions of
    // the enrolment photos (online, with an engine that has the rule).
    const occluded = ctx.online && ctx.cal ? occludedSearch(ctx.cal, ex.occlusion, threshold) : null;
    const idres = (await callApi("/identify", {
      method: "POST",
      body: JSON.stringify({
        tenant_id: tenantId,
        embedding: ex.embedding,
        threshold,
        limit: 3,
        // A verification run is not a sighting: it must not appear in Event History.
        log: false,
        ...(occluded ?? {}),
      }),
    })) as IdentifyResponse;
    const outcome = outcomeFromIdentify(ex, idres, ctx);
    return outcome.status === "noface" ? outcome : { ...outcome, probe: { embedding: ex.embedding, calibration: ctx.cal, modelVersion: ex.model_version ?? null } };
  } catch (err) {
    return { status: "error", error: err instanceof Error ? err.message : String(err) };
  }
}
