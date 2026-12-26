/**
 * Faces in a mask, or with a visor, cap or window edge across the eyes.
 *
 * The engine tells, with every face it embeds, how occluded the face looks
 * (`occlusion`: its occlusion index against reference ID photos, and whether
 * that is past the profile's line), and publishes the rule for such faces in
 * the calibration (`calibration.occ`): the 1:1 gates for a face scored as the
 * best of an enrolment photo and its masked and visor-cut versions, fitted so
 * occluded faces keep the false-match rate the plain rule gives them, and
 * what a version's score is lowered by.
 *
 * The hosted matcher (identify_face) then also compares an occluded face with
 * those versions of every enrolment photo that has them, at the occluded gate
 * for the same false-match rate as the plain floor the caller asks for: the
 * same false-match rate, never a looser one (supabase/migrations/
 * 20261227100000_masked_faces.sql). Mirrored for the edge functions in
 * supabase/functions/_shared/edge.ts (a test keeps the two in step).
 */

export interface OccludedRule {
  /** false-match rate ("1e-5") -> cosine, for occluded faces */
  gates: Record<string, number>;
  /** occlusion index above which a face counts as occluded */
  tau: number;
  /** what a masked or visor-cut version's score is lowered by */
  delta: number;
}

/** [cosine, log10 false-match rate] through an engine's gates, cosine rising; null when unusable. */
function gateCurve(gates: unknown): Array<[number, number]> | null {
  if (!gates || typeof gates !== "object") return null;
  const points = Object.entries(gates as Record<string, unknown>)
    .map(([fmr, cos]) => [Number(cos), Math.log10(Number(fmr))] as [number, number])
    .filter(([cos, lf]) => Number.isFinite(cos) && Number.isFinite(lf) && cos > 0 && cos < 1)
    .sort((a, b) => a[0] - b[0]);
  if (points.length < 2) return null;
  for (let i = 1; i < points.length; i++) {
    // A stricter gate is a higher cosine at a lower false-match rate.
    if (!(points[i][0] > points[i - 1][0] && points[i][1] < points[i - 1][1])) return null;
  }
  return points;
}

/** y at x through points sorted by x, straight on past either end (as the SDK's 1:1 confidence). */
function along(points: Array<[number, number]>, x: number): number {
  const n = points.length;
  const [i, j] = x <= points[0][0] ? [0, 1] : x >= points[n - 1][0] ? [n - 2, n - 1]
    : (() => {
      let k = 1;
      while (points[k][0] < x) k++;
      return [k - 1, k];
    })();
  const [x0, y0] = points[i];
  const [x1, y1] = points[j];
  return y0 + ((x - x0) * (y1 - y0)) / (x1 - x0);
}

/** The engine's rule for occluded faces, when it published a usable one. */
export function occludedRule(calibration: unknown): OccludedRule | null {
  const occ = (calibration as { occ?: { gates?: unknown; tau?: unknown; delta?: unknown } } | null)?.occ;
  if (!occ || !gateCurve(occ.gates)) return null;
  const tau = Number(occ.tau);
  const delta = occ.delta == null ? 0 : Number(occ.delta);
  if (!Number.isFinite(tau) || !Number.isFinite(delta) || delta < 0 || delta > 0.5) return null;
  const gates: Record<string, number> = {};
  for (const [fmr, cos] of Object.entries(occ.gates as Record<string, unknown>)) gates[fmr] = Number(cos);
  return { gates, tau, delta };
}

/**
 * The occluded-face gate (a cosine) at the same false-match rate as `floor`
 * on the plain gates: both are read along their gates, piecewise linear in
 * the log of the false-match rate. Never below `floor` itself. null when the
 * engine published no plain or occluded gates.
 */
export function occludedFloor(calibration: unknown, floor: number): number | null {
  const rule = occludedRule(calibration);
  const plain = gateCurve((calibration as { gates?: unknown } | null)?.gates);
  const occluded = rule ? gateCurve(rule.gates) : null;
  if (!plain || !occluded || !Number.isFinite(floor)) return null;
  const logFmr = along(plain, floor);
  const byRate = occluded.map(([cos, lf]) => [lf, cos] as [number, number]).sort((a, b) => a[0] - b[0]);
  return Math.max(floor, along(byRate, logFmr));
}

export interface OccludedSearch {
  occluded: true;
  /** the occluded-face gate, a cosine */
  threshold_occ: number;
  occ_delta: number;
}

/**
 * What /identify needs for a face the engine found occluded (`occlusion`
 * from its extract response), matched at `floor`: null for a face that is
 * not occluded, or an engine without the rule (then nothing changes).
 */
export function occludedSearch(calibration: unknown, occlusion: unknown, floor: number): OccludedSearch | null {
  if ((occlusion as { occluded?: unknown } | null)?.occluded !== true) return null;
  const rule = occludedRule(calibration);
  const threshold = occludedFloor(calibration, floor);
  if (!rule || threshold === null) return null;
  return { occluded: true, threshold_occ: threshold, occ_delta: rule.delta };
}

/** What a match was found through, as identify_face reports it. */
export type MatchReference = "photo" | "learned" | "mask" | "visor";

/** True when the match came through a masked or visor-cut version of the photo. */
export function matchedOccluded(reference: unknown): boolean {
  return reference === "mask" || reference === "visor";
}
