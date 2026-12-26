/**
 * Edge devices (AI boxes, NVRs, gateways): connection codes and keys, and the
 * match floor for the faces they send. No Deno APIs here, so the console's
 * tests can import this file too (src/test/edge-shared.test.ts).
 */

/** No 0/O, 1/I/L: codes are read off a screen and typed. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export const DEVICE_KINDS = ["aibox", "nvr", "gateway"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];
export const DEVICE_PLATFORMS = ["linux", "macos", "windows"] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];
export const EDGE_ROLES = ["detection", "extraction", "recognition"] as const;
export type EdgeRole = (typeof EDGE_ROLES)[number];

function randomIndex(n: number, bytes: Uint8Array, i: number): number {
  // 31 symbols: reject the top of the byte range so every symbol is as likely.
  return bytes[i] % n;
}

/** A random code from the alphabet, `length` symbols, from a secure source. */
export function randomCode(length: number, random: (n: number) => Uint8Array = secureBytes): string {
  const out: string[] = [];
  const limit = 256 - (256 % CODE_ALPHABET.length);
  while (out.length < length) {
    const bytes = random(length * 2);
    for (let i = 0; i < bytes.length && out.length < length; i++) {
      if (bytes[i] < limit) out.push(CODE_ALPHABET[randomIndex(CODE_ALPHABET.length, bytes, i)]);
    }
  }
  return out.join("");
}

export function secureBytes(n: number): Uint8Array {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return a;
}

/** "QKYWSGGR3UW7" -> "QKYW-SGGR-3UW7" */
export function formatCode(code: string): string {
  return (code.match(/.{1,4}/g) ?? [code]).join("-");
}

/** As typed: case, spaces and dashes do not matter (the gateway does the same). */
export function normalizeCode(code: unknown): string {
  return String(code ?? "").replace(/[\s-]+/g, "").toUpperCase();
}

/** The long key of the one-line install command: "ayx_" and 43 characters. */
export function generateDeviceKey(random: (n: number) => Uint8Array = secureBytes): string {
  return "ayx_" + base64url(random(32));
}

export const DEVICE_KEY_RE = /^ayx_[A-Za-z0-9_-]{32,64}$/;

export function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function pickKind(...candidates: unknown[]): DeviceKind | null {
  for (const c of candidates) if ((DEVICE_KINDS as readonly unknown[]).includes(c)) return c as DeviceKind;
  return null;
}

/** "Linux", "Darwin", "Windows", "macos", "win32"... -> one of DEVICE_PLATFORMS. */
export function pickPlatform(...candidates: unknown[]): DevicePlatform | null {
  for (const c of candidates) {
    const s = String(c ?? "").toLowerCase();
    if (!s) continue;
    if (s.startsWith("win")) return "windows";
    if (s === "darwin" || s.startsWith("mac") || s === "osx") return "macos";
    if (s.includes("linux")) return "linux";
  }
  return null;
}

export function pickRole(value: unknown): EdgeRole | null {
  return (EDGE_ROLES as readonly unknown[]).includes(value) ? (value as EdgeRole) : null;
}

// ── Matching ───────────────────────────────────────────────
// The same maths as the console's src/lib/calibration.ts: the engine's
// calibrated confidence of a raw cosine against one probe, and the cosine a
// match must reach (never below the engine's own 1:1 gate).

export interface Calibration {
  mu: number;
  sd: number;
  A: number;
  B: number;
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

export function calibratedConfidence(c: Calibration, cosine: number): number {
  const pts = gatePoints(c);
  if (pts) return 1 / (1 + 10 ** (SCALE_DECADES - decadesAt(pts, cosine)));
  const z = (cosine - c.mu) / c.sd;
  return 1 / (1 + Math.exp(-c.A * (z - c.B)));
}

export function cosineForConfidence(c: Calibration, confidence: number): number {
  const p = Math.min(0.999, Math.max(0.001, confidence));
  const pts = gatePoints(c);
  if (pts) return cosineAtDecades(pts, SCALE_DECADES + Math.log10(p / (1 - p)));
  return c.mu + c.sd * (c.B + Math.log(p / (1 - p)) / c.A);
}

/**
 * The raw cosine the matcher must find: for a calibrated engine the cosine of
 * `confidence` for this probe, but never below its gate; for one without a
 * calibration, `rawThreshold` as it is.
 */
export function matchFloor(cal: unknown, confidence: number, rawThreshold: number): number {
  if (!isCalibration(cal)) return rawThreshold;
  const floor = cosineForConfidence(cal, confidence);
  return typeof cal.gate === "number" && Number.isFinite(cal.gate) ? Math.max(floor, cal.gate) : floor;
}

/** The confidence to record for a cosine: calibrated when the engine calibrates. */
export function reportedConfidence(cal: unknown, cosine: number): number {
  return isCalibration(cal) ? calibratedConfidence(cal, cosine) : cosine;
}

// ── Occluded faces (a mask, a visor or cap across the eyes) ────
// The engine reports how occluded each face looks (`occlusion`) and the rule
// for such faces (`calibration.occ`); identify_face then also compares an
// occluded face with masked and visor-cut versions of enrolment photos, at
// the occluded gate for the same false-match rate as the plain floor
// (supabase/migrations/20261227100000_masked_faces.sql). The console's twin
// is src/lib/occludedFaces.ts; a test keeps the two in step.

export interface OccludedRule {
  gates: Record<string, number>;
  tau: number;
  delta: number;
}

function gateCurve(gates: unknown): Array<[number, number]> | null {
  if (!gates || typeof gates !== "object") return null;
  const points = Object.entries(gates as Record<string, unknown>)
    .map(([fmr, cos]) => [Number(cos), Math.log10(Number(fmr))] as [number, number])
    .filter(([cos, lf]) => Number.isFinite(cos) && Number.isFinite(lf) && cos > 0 && cos < 1)
    .sort((a, b) => a[0] - b[0]);
  if (points.length < 2) return null;
  for (let i = 1; i < points.length; i++) {
    if (!(points[i][0] > points[i - 1][0] && points[i][1] < points[i - 1][1])) return null;
  }
  return points;
}

function along(points: Array<[number, number]>, x: number): number {
  const n = points.length;
  let i = 0;
  let j = 1;
  if (x >= points[n - 1][0]) {
    i = n - 2;
    j = n - 1;
  } else if (x > points[0][0]) {
    j = 1;
    while (points[j][0] < x) j++;
    i = j - 1;
  }
  const [x0, y0] = points[i];
  const [x1, y1] = points[j];
  return y0 + ((x - x0) * (y1 - y0)) / (x1 - x0);
}

export function occludedRule(cal: unknown): OccludedRule | null {
  const occ = (cal as { occ?: { gates?: unknown; tau?: unknown; delta?: unknown } } | null)?.occ;
  if (!occ || !gateCurve(occ.gates)) return null;
  const tau = Number(occ.tau);
  const delta = occ.delta == null ? 0 : Number(occ.delta);
  if (!Number.isFinite(tau) || !Number.isFinite(delta) || delta < 0 || delta > 0.5) return null;
  const gates: Record<string, number> = {};
  for (const [fmr, cos] of Object.entries(occ.gates as Record<string, unknown>)) gates[fmr] = Number(cos);
  return { gates, tau, delta };
}

/** The occluded-face gate at the same false-match rate as `floor` on the plain gates (never below it). */
export function occludedFloor(cal: unknown, floor: number): number | null {
  const rule = occludedRule(cal);
  const plain = gateCurve((cal as { gates?: unknown } | null)?.gates);
  const occluded = rule ? gateCurve(rule.gates) : null;
  if (!plain || !occluded || !Number.isFinite(floor)) return null;
  const logFmr = along(plain, floor);
  const byRate = occluded.map(([cos, lf]) => [lf, cos] as [number, number]).sort((a, b) => a[0] - b[0]);
  return Math.max(floor, along(byRate, logFmr));
}

/** identify_face's occluded-face arguments for a face the engine found occluded; null otherwise. */
export function occludedSearch(cal: unknown, occlusion: unknown, floor: number):
  { p_occluded: true; p_threshold_occ: number; p_occ_delta: number } | null {
  if ((occlusion as { occluded?: unknown } | null)?.occluded !== true) return null;
  const rule = occludedRule(cal);
  const threshold = occludedFloor(cal, floor);
  if (!rule || threshold === null) return null;
  return { p_occluded: true, p_threshold_occ: threshold, p_occ_delta: rule.delta };
}

// ── Several views of one face ─────────────────────────────────
// A device sends a track's photo (`image`) and its other best views
// (`more_images`), and how it judged each (`views`, in the same order): the
// engine fuses them into one template (inference-server/app/fusion.py).

export const MAX_FACE_VIEWS = 4;
const VIEW_FIELDS = ["quality", "score", "yaw", "pitch", "eyes", "sharpness", "brightness", "clipped", "dark"] as const;

export interface FaceViews {
  /** base64 JPEGs, the photo first */
  images: string[];
  /** how good each is (the device's view quality), for the fused template's weights */
  weights: number[];
  /** what the device measured of each, for the event's record */
  meta: Record<string, number>[];
}

export function faceViews(body: Record<string, unknown>, imageB64: (x: unknown) => string | null): FaceViews {
  const sent = [body.image, ...(Array.isArray(body.more_images) ? body.more_images : [])];
  const judged = Array.isArray(body.views) ? body.views : [];
  const out: FaceViews = { images: [], weights: [], meta: [] };
  sent.forEach((x, i) => {
    if (out.images.length >= MAX_FACE_VIEWS) return;
    const b64 = imageB64(x);
    if (!b64) return;
    const v = (judged[i] && typeof judged[i] === "object" ? judged[i] : {}) as Record<string, unknown>;
    const meta: Record<string, number> = {};
    for (const k of VIEW_FIELDS) {
      const n = Number(v[k]);
      if (v[k] != null && Number.isFinite(n)) meta[k] = Math.round(n * 10000) / 10000;
    }
    const q = meta.quality;
    out.images.push(b64);
    out.weights.push(q !== undefined && q > 0 ? Math.max(0.05, Math.min(1, q)) : 1);
    out.meta.push(meta);
  });
  return out;
}

// ── Learning from sure matches (template updating) ─────────────
// The Ayonix SDK's rule, which its engine publishes with each calibration:
// keep the K latest sure camera faces of a template, fuse them with it, and
// score it `shift` lower (supabase/migrations/..._learned_faces.sql). The
// SDK learns from a 1:1 gate's accepted claims; a camera claims nobody, so a
// face is learned from only when its match is surer than that: past a
// stricter gate, calibrated as a true match, and clear of everyone else.

export interface UpdateRule {
  K: number;
  shift: number;
}

export function updateRule(cal: unknown): UpdateRule | null {
  const u = (cal as { update?: { K?: unknown; shift?: unknown } } | null)?.update;
  const K = Number(u?.K);
  const shift = Number(u?.shift);
  if (!u || !Number.isInteger(K) || K < 1 || K > 10 || !Number.isFinite(shift) || shift < 0 || shift > 0.5) return null;
  return { K, shift };
}

/** The engine's 1:1 threshold (cosine) at a false-match rate, e.g. "1e-6"; null if it has none. */
export function gateAt(cal: unknown, fmr: string): number | null {
  const v = Number((cal as { gates?: Record<string, unknown> } | null)?.gates?.[fmr]);
  return Number.isFinite(v) && v > 0 && v < 1 ? v : null;
}

/** Cosine of two templates (0 when either is empty or their sizes differ). */
export function cosineOf(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (!a.length || a.length !== b.length) return 0;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

/**
 * Whether a new enrolment face is the person it is being added to: its best
 * cosine against their enrolment photos (each template's photo, not what it
 * learned since) and whether that reaches the engine's 1:1 gate. Null when
 * there is nothing to compare with or the engine publishes no gate.
 */
export function enrolmentAgreement(
  cal: unknown, embedding: ArrayLike<number>, photos: ArrayLike<number>[],
): { best: number; gate: number; agrees: boolean } | null {
  const gate = gateAt(cal, "1e-5") ?? (isCalibration(cal) && typeof cal.gate === "number" ? cal.gate : null);
  const same = photos.filter((p) => p.length === embedding.length);
  if (gate === null || !same.length) return null;
  const best = Math.max(...same.map((p) => cosineOf(embedding, p)));
  return { best, gate, agrees: best >= gate };
}

export interface LearnPolicy {
  /** the stricter gate a learned face must pass, as a false-match rate */
  fmr: string;
  /** the calibrated confidence it must reach */
  confidence: number;
  /** how far (score) above the next person it must be */
  margin: number;
}

export type LearnDecision =
  | { learn: true; keep: number; shift: number; minCard: number }
  | { learn: false; reason: string };

/**
 * Whether a match is sure enough to learn the face from. `score` is what the
 * template matched with (its cosine less its shift), `runnerUp` the best
 * other person's score if anyone came within the margin.
 */
export function learnDecision(cal: unknown, score: number, runnerUp: number | null, policy: LearnPolicy): LearnDecision {
  const rule = updateRule(cal);
  if (!isCalibration(cal) || !rule) return { learn: false, reason: "the engine has no template-updating rule" };
  const strict = gateAt(cal, policy.fmr);
  if (strict === null) return { learn: false, reason: `the engine has no ${policy.fmr} gate` };
  if (!(score >= strict)) return { learn: false, reason: "not past the stricter gate" };
  if (calibratedConfidence(cal, score) < policy.confidence) return { learn: false, reason: "not sure enough" };
  if (runnerUp !== null && score - runnerUp < policy.margin) return { learn: false, reason: "another person is too close" };
  // Each learned face must also look like the enrolment photo itself, at the
  // same strict gate: not merely like the template as it has learned so far,
  // or a few look-alike faces in a row walk the template to someone else
  // (seen: a child learned into another child's template at the 1e-3 gate).
  return { learn: true, keep: rule.K, shift: rule.shift, minCard: strict };
}

/**
 * How a template divides between an engine's networks, as each network's
 * weight (its parts are equal); [1] for one network. From what the engine
 * published (`segments`: [size, weight] each). An engine that published none
 * is fused as one whole (the mean of unit templates): close to the per-network
 * rule for faces alike, and never a guess at weights an engine version might
 * have changed.
 */
export function networkWeights(segments: unknown, _modelVersion: string | null, dim: number): number[] | null {
  if (Array.isArray(segments) && segments.length) {
    const ok = segments.every((s) => Array.isArray(s) && s.length === 2 && Number(s[0]) > 0 && Number(s[1]) > 0);
    const sizes = ok ? segments.map((s) => Number(s[0])) : [];
    if (ok && sizes.every((n) => n === sizes[0]) && sizes.reduce((a, b) => a + b, 0) === dim) {
      return segments.map((s) => Number(s[1]));
    }
    return null;
  }
  return dim > 0 ? [1] : null;
}

// ── Templates on the wire ──────────────────────────────────
// A 1536-float template is ~16 KB as JSON numbers and 6 KB as base64 of its
// float32 bytes: a recognition device copies the whole gallery this way.

export function float32ToBase64(values: ArrayLike<number>): string {
  const f = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) f[i] = values[i];
  const bytes = new Uint8Array(f.buffer);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToFloat32(b64: string): Float32Array {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4));
}

/** An embedding as the devices send it: an array of numbers, or base64 float32. */
export function parseEmbedding(x: unknown): number[] | null {
  let v: ArrayLike<number> | null = null;
  if (Array.isArray(x)) v = x as number[];
  else if (typeof x === "string" && x.length > 0 && x.length < 200_000) {
    try { v = base64ToFloat32(x); } catch { return null; }
  }
  if (!v || v.length < 64 || v.length > 8192) return null;
  const out = Array.from(v, Number);
  return out.every(Number.isFinite) ? out : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The status of a device's cameras, from the per-camera stats its heartbeat
 * carries (gateway/service/edge/manager.py, stats()): reading the stream is
 * ONLINE, an error is ERROR. Connecting and the like say nothing either way,
 * so a camera that reconnects does not flicker.
 */
export function edgeCameraStatuses(stats: unknown): { online: string[]; error: string[] } {
  const out = { online: [] as string[], error: [] as string[] };
  const cams = (stats as { cameras?: unknown } | null)?.cameras;
  if (!cams || typeof cams !== "object" || Array.isArray(cams)) return out;
  for (const [id, s] of Object.entries(cams as Record<string, unknown>).slice(0, 500)) {
    if (!UUID_RE.test(id) || !s || typeof s !== "object") continue;
    const state = (s as { state?: unknown }).state;
    if (state === "running") out.online.push(id);
    else if (state === "error") out.error.push(id);
  }
  return out;
}

/**
 * A command's parameters without what must not stay in the database once the
 * device has used them (gateway_commands): passwords and tokens go, and a
 * stream address keeps its host and path but not its login.
 */
export function scrubSecrets(params: unknown): unknown {
  if (!params || typeof params !== "object" || Array.isArray(params)) return params;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (/pass(word)?|secret|token|^key$/i.test(k)) continue;
    out[k] = typeof v === "string" ? v.replace(/:\/\/([^:/@\s]+):([^@\s]*)@/, "://***:***@") : v;
  }
  return out;
}

// ── The devices' built-in face engine ──────────────────────────────────────

/** The template version of the face engine every device has built in
 * (gateway/service/edge/arcface.py): ArcFace, as the server's own makes it. */
export const DEVICE_ENGINE_VERSION = "arcface-v1.0";

/** The most faces a device keeps a copy of, for the face recognition mode. */
export const EDGE_RECOGNITION_LIMIT_DEFAULT = 1_000_000;

export interface DeviceEngineOffer {
  name: string;
  model_version: string;
  /** Where its files are on this server (Caddy serves them, each with a .sha256 beside it). */
  path: string;
  files: string[];
}

/**
 * What GET /config offers a device with no engine of its own: the built-in
 * engine's model files. Only when this server keeps that engine's template of
 * every enrolment photo (AYONIX_DEVICE_ENGINE, set by server.sh when the
 * files are installed and its ayonix-device-templates service runs).
 */
export function deviceEngineOffer(configured: string | null | undefined): DeviceEngineOffer | null {
  if ((configured ?? "").trim() !== DEVICE_ENGINE_VERSION) return null;
  return { name: "arcface", model_version: DEVICE_ENGINE_VERSION, path: "/edge/models/arcface/", files: ["det_10g.onnx", "w600k_r50.onnx"] };
}

/** The engines whose templates the server keeps for every face: its own, and the devices' when it offers that. */
export function galleryEngines(serverModel: string | null | undefined, device: DeviceEngineOffer | null): string[] {
  const out: string[] = [];
  for (const v of [serverModel, device?.model_version]) if (v && !out.includes(v)) out.push(v);
  return out;
}

/** Whether a device may keep a copy of a gallery of `faces` faces, and if not, why (for the device and the console). */
export function recognitionAllowed(faces: number, limit: number): { allowed: boolean; reason: string | null } {
  if (faces > limit) {
    return {
      allowed: false,
      reason: `the face database has ${faces.toLocaleString("en-US")} faces, more than the ${limit.toLocaleString("en-US")} a device can hold; the server matches them instead`,
    };
  }
  return { allowed: true, reason: null };
}
