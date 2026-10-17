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
}

export function isCalibration(x: unknown): x is Calibration {
  const c = x as Calibration | null;
  return !!c && [c.mu, c.sd, c.A, c.B].every((v) => typeof v === "number" && Number.isFinite(v)) && c.sd > 0 && c.A > 0;
}

/** Calibrated confidence (0..1) of a raw cosine against the probe `c` describes. */
export function calibratedConfidence(c: Calibration, cosine: number): number {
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
  const z = c.B + Math.log(p / (1 - p)) / c.A;
  return c.mu + c.sd * z;
}
