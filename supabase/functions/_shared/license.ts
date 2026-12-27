/**
 * Licences, checked by the server. A licence key is
 *
 *   base64url(payload JSON) "." base64url(Ed25519 signature of those bytes)
 *
 * made with the vendor's private key by scripts/generate-license.mjs; only the
 * public key is here. Without a valid licence a company's console stops, no
 * face is detected or recognised for it (verification-api, the devices'
 * intake in gateway-api), and its devices are given no cameras to run. The
 * licence's maxCameras is how many cameras the company may have; the
 * database refuses more (migration 20261218120000_licence_enforcement.sql).
 *
 * Version 2 keys are bound to one machine: they carry the hashes of its
 * identifiers (its "machine code"), which only the engine can read
 * (inference-server/app/licence.py, /licence/*). The engine also keeps the
 * licence's clock: the latest time this server has been seen at, so setting
 * the date back gains nothing; the database keeps a copy as a witness
 * (migration 20261225100000_licence_clock.sql). A customer build
 * (_shared/edition.ts) takes only version 2 keys, gives no free test, and its
 * public key cannot be replaced.
 *
 * Only web-standard APIs (WebCrypto, TextDecoder, atob, fetch): Deno runs it,
 * and the console's tests import it too.
 */
import { STRICT_LICENCE } from "./edition.ts";

export { STRICT_LICENCE };

/** The vendor's public key (raw Ed25519, base64url): AYONIX_LICENSE_PUBLIC_KEY replaces it, except in a customer build. */
export const LICENSE_PUBLIC_KEY = "UESYk3VkzCIYeKIdrelQv5jBU_YcjcbyanTdHX3fXmI";

export const LICENSE_PRODUCT = "FRS";

/** The machine a version 2 licence is for: the hashes of its identifiers (app/licence.py). */
export interface MachineBinding {
  v?: number;
  platform?: string;
  parts: [string, string][];
  /** The share of its weight that must match (0.6 when left out). */
  need?: number;
}

export interface LicensePayload {
  /** 2: bound to a machine (machine); none: an earlier key. */
  v?: number;
  /** A clock reset is signed like a licence but only moves the licence's clock. */
  type?: "licence" | "clock-reset";
  licenseId: string;
  customerName?: string;
  product: string;
  edition?: string;
  seats?: number;
  expiryUtc: string;
  issuedUtc?: string;
  /** Version 1: bound to one installation (its server ID). */
  machineBinding?: { enabled: boolean; machineId?: string };
  machine?: MachineBinding;
  resetFrom?: string;
  resetTo?: string;
  features?: {
    maxCameras?: number;
    onvif?: boolean;
    rtsp?: boolean;
    faceRecognition?: boolean;
  };
  /**
   * What the edition does not say by itself: extra modules, limits, and how
   * long the licence keeps working after it runs out. A key without this
   * (every key issued before it existed) is its edition and nothing more.
   */
  entitlements?: LicenceEntitlements;
}

/** The modules a licence can add to its edition (edition_modules in the database). */
export const LICENCE_MODULES = [
  "live", "image_match", "video_match", "enrollment", "events", "alerts",
  "investigation", "watchlists_advanced", "alert_rules", "incidents", "reports", "mobile",
  "multi_site", "edge_fleet", "maps", "integrations_enterprise", "copilot", "audit",
] as const;

export const LICENCE_TYPES = ["perpetual", "subscription", "trial", "poc", "site", "enterprise"] as const;

export interface LicenceEntitlements {
  /** Modules on top of the edition's own. */
  addons?: string[];
  /** Instead of the edition's modules: exactly these (and the Standard ones, which every licence has). */
  modules?: string[];
  maxSites?: number;
  maxUsers?: number;
  maxEdgeDevices?: number;
  /** Days the licence keeps its modules after it expires (14 when left out, 90 at most). */
  graceDays?: number;
  licenceType?: string;
  /** Maintenance and updates end; the licence itself does not. */
  maintenanceUntil?: string;
}

const wholeNumber = (v: unknown, max: number): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined;

/**
 * A licence's entitlements as the database keeps them: only what is known,
 * and only values that make sense, whatever the key holds. The key is
 * signed, so this is not about trust but about never storing a surprise.
 */
export function licenceEntitlements(payload: LicensePayload | null | undefined): LicenceEntitlements {
  const e = payload?.entitlements;
  if (!e || typeof e !== "object") return {};
  const out: LicenceEntitlements = {};
  for (const list of ["addons", "modules"] as const) {
    const given = e[list];
    if (!Array.isArray(given)) continue;
    const known = given.filter((m): m is string => typeof m === "string" && (LICENCE_MODULES as readonly string[]).includes(m));
    // An exact list is kept even when empty: it means "Standard only".
    if (known.length || list === "modules") out[list] = [...new Set(known)].sort();
  }
  const sites = wholeNumber(e.maxSites, 100_000);
  if (sites !== undefined) out.maxSites = sites;
  const users = wholeNumber(e.maxUsers, 1_000_000);
  if (users !== undefined) out.maxUsers = users;
  const edge = wholeNumber(e.maxEdgeDevices, 100_000);
  if (edge !== undefined) out.maxEdgeDevices = edge;
  const grace = wholeNumber(e.graceDays, 90);
  if (grace !== undefined) out.graceDays = grace;
  if (typeof e.licenceType === "string" && (LICENCE_TYPES as readonly string[]).includes(e.licenceType)) out.licenceType = e.licenceType;
  if (typeof e.maintenanceUntil === "string" && Number.isFinite(Date.parse(e.maintenanceUntil))) {
    out.maintenanceUntil = new Date(e.maintenanceUntil).toISOString();
  }
  return out;
}

export type LicenseProblem = "malformed" | "signature" | "product" | "expired" | "server" | "machine" | "clock" | "strict";

/** A version 2 licence: bound to one machine, which the engine checks. */
export function machineBound(p: LicensePayload | null | undefined): boolean {
  return !!p && p.v === 2 && Array.isArray(p.machine?.parts) && p.machine!.parts.length > 0;
}

export type LicenseVerdict =
  | { ok: true; payload: LicensePayload; maxCameras: number; expiresAt: string }
  | { ok: false; problem: LicenseProblem; error: string; payload?: LicensePayload };

function bytesOf(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64url.length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const PART = /^[A-Za-z0-9_-]+$/;

/**
 * This server's ID, for a licence bound to one server: from a secret only
 * this installation has (the functions pass their service key), so it stays
 * the same across deploys and differs between servers. Shown on the License
 * page; the generator's --server puts it in a licence.
 */
export async function serverIdFrom(secret: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ayonix-server-id:${secret}`)));
  const hex = Array.from(digest.subarray(0, 10), (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return hex.match(/.{5}/g)!.join("-");
}

/** How many cameras a licence allows: a whole number from its features, else none. */
export function licensedCameras(payload: LicensePayload): number {
  const n = payload.features?.maxCameras;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : 0;
}

/**
 * Checks a licence key: its signature, that it is for this product, and that
 * it has not expired. Spaces and line breaks, as a pasted key may carry, are
 * ignored.
 */
export async function checkLicenseKey(
  key: string,
  opts: {
    publicKey?: string;
    now?: Date;
    serverId?: string;
    /** The licence's clock (the latest time this server has been seen at): expiry is judged against the later of the two. */
    trustedNow?: Date | null;
    /** A customer build's rules (default: this build's). */
    strict?: boolean;
    /** Take a clock reset too (license-api's activation). */
    allowReset?: boolean;
  } = {},
): Promise<LicenseVerdict> {
  const strict = opts.strict ?? STRICT_LICENCE;
  const compact = String(key ?? "").replace(/\s+/g, "");
  const parts = compact.split(".");
  if (parts.length !== 2 || !PART.test(parts[0]) || !PART.test(parts[1]) || compact.length > 8192) {
    return { ok: false, problem: "malformed", error: "That is not a licence key: paste the whole key, two parts with a dot between them." };
  }
  let payloadBytes: Uint8Array<ArrayBuffer>;
  let signature: Uint8Array<ArrayBuffer>;
  let publicKey: Uint8Array<ArrayBuffer>;
  try {
    payloadBytes = bytesOf(parts[0]);
    signature = bytesOf(parts[1]);
    publicKey = bytesOf((!strict && opts.publicKey) || LICENSE_PUBLIC_KEY);
  } catch {
    return { ok: false, problem: "malformed", error: "That is not a licence key: it has characters a key cannot have." };
  }
  if (signature.length !== 64 || publicKey.length !== 32) {
    return { ok: false, problem: "signature", error: "This licence key was not issued by Ayonix: its signature does not check." };
  }
  let valid = false;
  try {
    const verifier = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    valid = await crypto.subtle.verify({ name: "Ed25519" }, verifier, signature, payloadBytes);
  } catch {
    valid = false;
  }
  if (!valid) {
    return { ok: false, problem: "signature", error: "This licence key was not issued by Ayonix: its signature does not check." };
  }
  let payload: LicensePayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return { ok: false, problem: "malformed", error: "This licence key's contents cannot be read." };
  }
  if (!payload || typeof payload !== "object" || payload.product !== LICENSE_PRODUCT) {
    return { ok: false, problem: "product", error: "This licence is not for Ayonix FRS.", payload };
  }
  if (payload.type === "clock-reset" && !opts.allowReset) {
    return { ok: false, problem: "malformed", error: "That is a clock reset, not a licence: paste it in the licence box once, as it is.", payload };
  }
  if (payload.type === "clock-reset") {
    return { ok: true, payload, maxCameras: 0, expiresAt: new Date(Date.parse(payload.expiryUtc) || Date.now()).toISOString() };
  }
  // A customer build: only a licence made for this machine.
  if (strict && !machineBound(payload)) {
    return {
      ok: false,
      problem: "strict",
      error: "This licence is not bound to a machine. This server takes only a licence made for it: send the machine code from its License page to Ayonix.",
      payload,
    };
  }
  // A licence bound to one server works there only.
  const bound = payload.machineBinding;
  if (!machineBound(payload) && bound?.enabled && bound.machineId && opts.serverId && bound.machineId.toUpperCase() !== opts.serverId.toUpperCase()) {
    return {
      ok: false,
      problem: "server",
      error: `This licence is for another server (${bound.machineId}); this server's ID is ${opts.serverId}.`,
      payload,
    };
  }
  const expires = Date.parse(payload.expiryUtc);
  if (!Number.isFinite(expires)) {
    return { ok: false, problem: "malformed", error: "This licence has no expiry date.", payload };
  }
  const now = Math.max((opts.now ?? new Date()).getTime(), opts.trustedNow?.getTime() ?? 0);
  if (expires <= now) {
    const day = new Date(expires).toISOString().slice(0, 10);
    return { ok: false, problem: "expired", error: `This licence expired on ${day}: renew it to carry on.`, payload };
  }
  return { ok: true, payload, maxCameras: licensedCameras(payload), expiresAt: new Date(expires).toISOString() };
}

// ── the engine's side (inference-server/app/licence.py) ─────────────────────

/** Which machine this is, as the engine reads it: hashes only. */
export interface EngineMachine {
  code: string;
  platform: string;
  kinds: string[];
  weight: number;
  /** Enough identifiers to bind a licence to. */
  enough: boolean;
  note: string | null;
  strict?: boolean;
}

export interface MachineMatch {
  ok: boolean;
  score: number;
  total: number;
  need: number;
  matched: string[];
  missing: string[];
}

export interface LicenceClock {
  /** The latest time this server has been seen at (ISO). */
  trusted: string | null;
  /** How many seconds the clock is behind it. */
  behind: number;
  ahead: boolean;
  problem: string | null;
  /** For a clock reset from the vendor (only /licence/clock gives it). */
  code?: string;
}

/** What the engine says of a key on this machine. */
export interface EngineVerdict {
  ok: boolean;
  problem: string | null;
  error: string | null;
  machine: MachineMatch | null;
  clock: LicenceClock | null;
}

export interface EngineLicence {
  /** null: the engine did not answer, or is one that does not check licences. */
  check(key: string, witness?: string | null): Promise<EngineVerdict | null>;
  machine(): Promise<EngineMachine | null>;
  clock(): Promise<LicenceClock | null>;
  reset(key: string): Promise<{ ok: boolean; message: string; trusted: string | null } | null>;
}

const CHECK_CACHE_MS = 60_000;
const MACHINE_CACHE_MS = 300_000;

/** The engine's licence routes, as the functions ask them (cached: a check a minute, the machine every five). */
export function engineLicence(
  url: string | undefined | null,
  token: string | undefined | null,
  fetchImpl: typeof fetch = fetch,
): EngineLicence {
  const base = (url ?? "").replace(/\/+$/, "");
  const checks = new Map<string, { at: number; value: EngineVerdict }>();
  let machineHit: { at: number; value: EngineMachine } | null = null;
  const headers = { "Content-Type": "application/json", ...(token ? { "X-Ayonix-Token": token } : {}) };
  async function ask<T>(path: string, init: RequestInit = {}): Promise<T | null> {
    if (!base) return null;
    try {
      const signal = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(15_000) : undefined;
      const res = await fetchImpl(`${base}${path}`, { ...init, headers, signal });
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      return (await res.json()) as T;
    } catch {
      return null;
    }
  }
  return {
    async check(key, witness) {
      const hit = checks.get(key);
      if (hit && Date.now() - hit.at < CHECK_CACHE_MS) return hit.value;
      const value = await ask<EngineVerdict>("/licence/check", { method: "POST", body: JSON.stringify({ key, witness: witness ?? null }) });
      if (value && typeof value.ok === "boolean") {
        if (checks.size > 64) checks.clear();
        checks.set(key, { at: Date.now(), value });
        return value;
      }
      return null;
    },
    async machine() {
      if (machineHit && Date.now() - machineHit.at < MACHINE_CACHE_MS) return machineHit.value;
      const value = await ask<EngineMachine>("/licence/machine");
      if (value && typeof value.code === "string") {
        machineHit = { at: Date.now(), value };
        return value;
      }
      return null;
    },
    clock: () => ask<LicenceClock>("/licence/clock"),
    async reset(key) {
      checks.clear();
      return ask<{ ok: boolean; message: string; trusted: string | null }>("/licence/clock-reset", { method: "POST", body: JSON.stringify({ key }) });
    },
  };
}

/** What the server knows of a company's licence. */
export type CompanyLicence =
  | {
    ok: true;
    trial: boolean;
    maxCameras: number | null;
    expiresAt: string | null;
    payload: LicensePayload | null;
    /** The key itself: the functions send it to the engine with each request (X-Ayonix-Licence). */
    key: string | null;
    /** The engine checked it on this machine (a version 2 licence's binding, the clock). */
    checked: boolean;
    machine?: MachineMatch | null;
    clock?: LicenceClock | null;
  }
  | { ok: false; problem: LicenseProblem | "none"; error: string; payload?: LicensePayload; machine?: MachineMatch | null; clock?: LicenceClock | null };

// The database client, as far as this needs it (the functions pass a
// supabase-js client; the tests a stand-in).
// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from(table: string): any; rpc?(fn: string, args?: Record<string, unknown>): any };

/** The database's copy of the licence's clock (licence_clock_mark): null when it has none, or cannot say. */
export async function clockMark(sb: Db): Promise<Date | null> {
  if (typeof sb.rpc !== "function") return null;
  try {
    const { data, error } = await sb.rpc("licence_clock_mark");
    const t = !error && typeof data === "string" ? Date.parse(data) : NaN;
    return Number.isFinite(t) ? new Date(t) : null;
  } catch {
    return null;
  }
}

/** The engine's clock, kept in the database too (a later time only). */
export async function observeClock(sb: Db, trusted: string | null | undefined): Promise<void> {
  if (!trusted || typeof sb.rpc !== "function" || !Number.isFinite(Date.parse(trusted))) return;
  try {
    await sb.rpc("licence_clock_observe", { p_at: trusted });
  } catch {
    // Kept next time.
  }
}

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; value: CompanyLicence }>();

/** Forgets what was read for a company (after its licence changes here). */
export function forgetLicence(tenantId?: string): void {
  if (tenantId) cache.delete(tenantId);
  else cache.clear();
}

/**
 * A company's licence, checked from its key (not from columns anyone with the
 * database could edit). A free-test company runs without one, as before.
 * Read again at most every 30 seconds per worker.
 */
type CompanyOpts = {
  publicKey?: string;
  now?: Date;
  fresh?: boolean;
  serverId?: string;
  /** The engine, which checks a version 2 licence on this machine and keeps the clock. */
  engine?: EngineLicence | null;
  strict?: boolean;
};

export async function companyLicence(sb: Db, tenantId: string, opts: CompanyOpts = {}): Promise<CompanyLicence> {
  const hit = cache.get(tenantId);
  if (!opts.fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await readCompanyLicence(sb, tenantId, opts);
  cache.set(tenantId, { at: Date.now(), value });
  return value;
}

async function readCompanyLicence(sb: Db, tenantId: string, opts: CompanyOpts): Promise<CompanyLicence> {
  const strict = opts.strict ?? STRICT_LICENCE;
  // A free test runs without a licence, except on a customer's own server.
  if (!strict) {
    const { data: tenant } = await sb.from("tenants").select("is_trial").eq("id", tenantId).maybeSingle();
    if (tenant?.is_trial) return { ok: true, trial: true, maxCameras: null, expiresAt: null, payload: null, key: null, checked: false };
  }
  const { data: row } = await sb.from("tenant_licenses").select("license_key").eq("tenant_id", tenantId).maybeSingle();
  if (!row?.license_key) {
    return { ok: false, problem: "none", error: "This company has no licence: an administrator activates one under License." };
  }
  const key = String(row.license_key).replace(/\s+/g, "");
  const mark = await clockMark(sb);
  const verdict = await checkLicenseKey(key, { ...opts, strict, trustedNow: mark });
  if (!verdict.ok) return { ok: false, problem: verdict.problem, error: verdict.error, payload: verdict.payload };
  // The engine: this machine, and its clock. Not answering, it is not asked
  // again here: it refuses to work for a licence it does not take, by itself.
  const said = opts.engine ? await opts.engine.check(key, mark?.toISOString() ?? null) : null;
  if (said) {
    await observeClock(sb, said.clock?.trusted);
    if (!said.ok) {
      return {
        ok: false,
        problem: (said.problem as LicenseProblem) || "malformed",
        error: said.error || "The engine does not take this licence on this machine.",
        payload: verdict.payload,
        machine: said.machine,
        clock: said.clock,
      };
    }
  }
  return {
    ok: true, trial: false, maxCameras: verdict.maxCameras, expiresAt: verdict.expiresAt, payload: verdict.payload,
    key, checked: !!said, machine: said?.machine ?? null, clock: said?.clock ?? null,
  };
}

/** The answer a function gives when a company's licence does not let it go on. */
export function licenceRefusal(lic: Extract<CompanyLicence, { ok: false }>): { error: string; licence: string } {
  return {
    error: `${lic.error} Until then, faces are neither detected nor recognised.`,
    licence: lic.problem,
  };
}
