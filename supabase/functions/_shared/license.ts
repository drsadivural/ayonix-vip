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
 * Only web-standard APIs (WebCrypto, TextDecoder, atob): Deno runs it, and the
 * console's tests import it too.
 */

/** The vendor's public key (raw Ed25519, base64url): AYONIX_LICENSE_PUBLIC_KEY replaces it. */
export const LICENSE_PUBLIC_KEY = "UESYk3VkzCIYeKIdrelQv5jBU_YcjcbyanTdHX3fXmI";

export const LICENSE_PRODUCT = "FRS";

export interface LicensePayload {
  licenseId: string;
  customerName?: string;
  product: string;
  edition?: string;
  seats?: number;
  expiryUtc: string;
  issuedUtc?: string;
  machineBinding?: { enabled: boolean; machineId?: string };
  features?: {
    maxCameras?: number;
    onvif?: boolean;
    rtsp?: boolean;
    faceRecognition?: boolean;
  };
}

export type LicenseProblem = "malformed" | "signature" | "product" | "expired" | "server";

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
  opts: { publicKey?: string; now?: Date; serverId?: string } = {},
): Promise<LicenseVerdict> {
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
    publicKey = bytesOf(opts.publicKey || LICENSE_PUBLIC_KEY);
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
  // A licence bound to one server works there only.
  const bound = payload.machineBinding;
  if (bound?.enabled && bound.machineId && opts.serverId && bound.machineId.toUpperCase() !== opts.serverId.toUpperCase()) {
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
  const now = (opts.now ?? new Date()).getTime();
  if (expires <= now) {
    const day = new Date(expires).toISOString().slice(0, 10);
    return { ok: false, problem: "expired", error: `This licence expired on ${day}: renew it to carry on.`, payload };
  }
  return { ok: true, payload, maxCameras: licensedCameras(payload), expiresAt: new Date(expires).toISOString() };
}

/** What the server knows of a company's licence. */
export type CompanyLicence =
  | { ok: true; trial: boolean; maxCameras: number | null; expiresAt: string | null; payload: LicensePayload | null }
  | { ok: false; problem: LicenseProblem | "none"; error: string; payload?: LicensePayload };

// The database client, as far as this needs it (the functions pass a
// supabase-js client; the tests a stand-in).
// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from(table: string): any };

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
export async function companyLicence(
  sb: Db,
  tenantId: string,
  opts: { publicKey?: string; now?: Date; fresh?: boolean; serverId?: string } = {},
): Promise<CompanyLicence> {
  const hit = cache.get(tenantId);
  if (!opts.fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await readCompanyLicence(sb, tenantId, opts);
  cache.set(tenantId, { at: Date.now(), value });
  return value;
}

async function readCompanyLicence(sb: Db, tenantId: string, opts: { publicKey?: string; now?: Date; serverId?: string }): Promise<CompanyLicence> {
  const { data: tenant } = await sb.from("tenants").select("is_trial").eq("id", tenantId).maybeSingle();
  if (tenant?.is_trial) return { ok: true, trial: true, maxCameras: null, expiresAt: null, payload: null };
  const { data: row } = await sb.from("tenant_licenses").select("license_key").eq("tenant_id", tenantId).maybeSingle();
  if (!row?.license_key) {
    return { ok: false, problem: "none", error: "This company has no licence: an administrator activates one under License." };
  }
  const verdict = await checkLicenseKey(row.license_key, opts);
  if (!verdict.ok) return { ok: false, problem: verdict.problem, error: verdict.error, payload: verdict.payload };
  return { ok: true, trial: false, maxCameras: verdict.maxCameras, expiresAt: verdict.expiresAt, payload: verdict.payload };
}

/** The answer a function gives when a company's licence does not let it go on. */
export function licenceRefusal(lic: Extract<CompanyLicence, { ok: false }>): { error: string; licence: string } {
  return {
    error: `${lic.error} Until then, faces are neither detected nor recognised.`,
    licence: lic.problem,
  };
}
