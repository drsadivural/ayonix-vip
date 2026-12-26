/**
 * Calibrated match confidence for engines that publish it.
 *
 * The Ayonix FRS engine's raw cosine is not a probability (genuine pairs land
 * around 0.4–0.7, impostors around 0.2–0.35), so the inference server returns,
 * with every embedding, the parameters that turn any cosine against that probe
 * into its calibrated confidence:
 *
 *     z    = (cos − mu) / sd          mu, sd: the probe's scores against a fixed cohort
 *     conf = 1 / (1 + exp(−A · (z − B)))
 *
 * On that scale a true match reads ≥ 0.9 and the runner-up ≤ 0.5, whatever the
 * gallery size. The hosted matcher (Postgres `identify_face`) only knows
 * cosines, so the client converts both ways: the user's confidence threshold
 * into this probe's cosine floor for the query, and the returned cosines into
 * confidence for display and decisions.
 *
 * The formula is the SDK's own (see inference-server/app/ayonix_engine.py,
 * `calibration()`), checked against the server's numbers end to end.
 */
export interface Calibration {
  mu: number;
  sd: number;
  A: number;
  B: number;
  profile?: string;
  /**
   * The engine's 1:1 threshold at FMR 1e-5, as a raw cosine (0.3391 for the
   * general profile): below it, the SDK calls two faces different people.
   */
  gate?: number;
  /** The engine's 1:1 thresholds (false-match rate -> cosine): the scale a score is read on. */
  gates?: Record<string, number>;
}

export function isCalibration(x: unknown): x is Calibration {
  const c = x as Calibration | null;
  return !!c && [c.mu, c.sd, c.A, c.B].every((v) => typeof v === "number" && Number.isFinite(v)) && c.sd > 0 && c.A > 0;
}

// ── The 1:1 scale: what a score means ──────────────────────
// The engine's 1:N confidence above (z against a cohort) answers "is this the
// best of a crowd", not "is this the same person", and it saturates: a probe
// whose cohort scores spread little reads 99.5% at a cosine just past the
// 1-in-100,000 gate, where the SDK itself calls two faces barely alike. So
// when the engine publishes its 1:1 thresholds (`gates`: false-match rate ->
// cosine), a score is the SDK's 1:1 confidence instead:
//
//     conf = 1 / (1 + FMR(cos) / 1e-5)
//
// 50% exactly at the 1e-5 gate, ~91% ten times rarer (1e-6), ~99% at 1e-7,
// ~9% ten times commoner (1e-4). FMR(cos) is read off the gates: log10 FMR is
// linear in the cosine between two gates, and beyond the outermost ones it
// keeps the nearest pair's slope.

/** The point of the scale: the false-match rate that reads 50%, as tens (1e-5 -> 5). */
const SCALE_DECADES = 5;

/** The engine's 1:1 gates as [cosine, -log10 FMR] points, cosine ascending; null if fewer than two. */
function gatePoints(c: unknown): [number, number][] | null {
  const g = (c as { gates?: unknown } | null)?.gates;
  if (!g || typeof g !== "object") return null;
  const pts: [number, number][] = [];
  for (const [k, v] of Object.entries(g as Record<string, unknown>)) {
    const cos = Number(v);
    const d = -Math.log10(Number(k));
    if (Number.isFinite(cos) && cos > 0 && cos < 1 && Number.isFinite(d) && d > 0) pts.push([cos, d]);
  }
  pts.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < pts.length; i++) if (!(pts[i][0] > pts[i - 1][0] && pts[i][1] > pts[i - 1][1])) return null;
  return pts.length >= 2 ? pts : null;
}

/** -log10 of the false-match rate at `cos`. */
function decadesAt(pts: [number, number][], cos: number): number {
  let i = 1;
  while (i < pts.length - 1 && cos > pts[i][0]) i++;
  const [c0, d0] = pts[i - 1];
  const [c1, d1] = pts[i];
  return d0 + ((cos - c0) * (d1 - d0)) / (c1 - c0);
}

/** The cosine whose false-match rate is 10^-d. */
function cosineAtDecades(pts: [number, number][], d: number): number {
  let i = 1;
  while (i < pts.length - 1 && d > pts[i][1]) i++;
  const [c0, d0] = pts[i - 1];
  const [c1, d1] = pts[i];
  return c0 + ((d - d0) * (c1 - c0)) / (d1 - d0);
}

/** Calibrated confidence (0..1) of a raw cosine against the probe `c` describes. */
export function calibratedConfidence(c: Calibration, cosine: number): number {
  const pts = gatePoints(c);
  if (pts) return 1 / (1 + 10 ** (SCALE_DECADES - decadesAt(pts, cosine)));
  const z = (cosine - c.mu) / c.sd;
  return 1 / (1 + Math.exp(-c.A * (z - c.B)));
}

/**
 * The raw cosine at which this probe's calibrated confidence equals
 * `confidence` — the floor to send a cosine-only matcher. Everything it
 * returns above the floor reads at least `confidence`, since the mapping is
 * monotonic.
 */
export function cosineForConfidence(c: Calibration, confidence: number): number {
  const p = Math.min(0.999, Math.max(0.001, confidence));
  const pts = gatePoints(c);
  if (pts) return cosineAtDecades(pts, SCALE_DECADES + Math.log10(p / (1 - p)));
  const z = c.B + Math.log(p / (1 - p)) / c.A;
  return c.mu + c.sd * z;
}

/** The engine's 1:1 gate, when it published a usable one. */
function gateOf(c: Calibration | null | undefined): number | null {
  return c && typeof c.gate === "number" && Number.isFinite(c.gate) ? c.gate : null;
}

/**
 * The raw cosine a gallery match against this probe must reach: the cosine
 * of the user's confidence threshold, but never below the engine's 1:1 gate.
 *
 * The 1:N confidence saturates below that gate — for a typical probe 0.48
 * asks a cosine of ~0.24 and even 0.99 only ~0.28, where the engine's
 * 1-in-100,000 gate is 0.34 — so on a gallery of a thousand people a
 * confidence threshold alone let about one stranger in twenty match someone
 * (measured: 57 of 1,058 photos matched another person at 0.48; 10 at the gate).
 */
export function matchFloor(c: Calibration, confidence: number): number {
  const floor = cosineForConfidence(c, confidence);
  const gate = gateOf(c);
  return gate === null ? floor : Math.max(floor, gate);
}

/**
 * The cosine at which two faces count as the same person when checking an
 * enrolment set: the engine's 1:1 gate when every face carries one (all from
 * an engine that publishes it), otherwise `fallback`, the raw-cosine
 * threshold tuned for engines without calibration.
 */
export function sameFaceThreshold(calibrations: ReadonlyArray<Calibration | null | undefined>, fallback: number): number {
  const gates = calibrations.map(gateOf);
  if (gates.length === 0 || gates.some((g) => g === null)) return fallback;
  return Math.max(...(gates as number[]));
}
