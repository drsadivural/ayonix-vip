/**
 * The company's licence, as the server sees it (supabase/functions/license-api).
 *
 * The server checks each licence key's Ed25519 signature (the vendor signs
 * them with scripts/generate-license.mjs; only the public key is on the
 * server), and without a valid licence it detects and recognises no faces and
 * accepts no cameras. The console only shows the licence, stops when there is
 * none, and passes a pasted key on to the server.
 */
import { supabase } from "@/integrations/supabase/client";
import { SUPABASE_ANON_KEY, functionUrl } from "@/lib/backend";

const API_BASE = functionUrl("license-api");

// ─── Types ──────────────────────────────────────────────────────────────────
export interface LicensePayload {
  licenseId: string;
  customerName?: string | null;
  edition?: string | null;
  issuedUtc?: string | null;
  expiryUtc: string;
  maxCameras?: number | null;
  /** The server this licence is bound to, if it is (an earlier key). */
  serverId?: string | null;
  /** machine: this machine (version 2); server: one installation; none: any server. */
  binding?: "machine" | "server" | null;
  features?: {
    maxCameras?: number;
    onvif?: boolean;
    rtsp?: boolean;
    faceRecognition?: boolean;
  } | null;
}

export type LicenseStatus = "active" | "trial" | "expired" | "invalid" | "not_activated" | "unreachable";

/** Which machine this server is, as its engine reads it: the code a licence for it is made from. */
export interface MachineInfo {
  code: string;
  platform: string;
  /** Enough of its hardware can be read to bind a licence to it. */
  enough: boolean;
  note: string | null;
}

/** How much of the licensed machine this one is. */
export interface MachineMatch {
  ok: boolean;
  score: number;
  total: number;
  need: number;
  matched: string[];
  missing: string[];
}

/** The licence's clock: the latest time this server has been seen at. */
export interface LicenceClock {
  trusted: string | null;
  behind: number;
  problem: string | null;
  /** For a clock reset from Ayonix, when the clock was set far ahead once. */
  code?: string | null;
}

export interface LicenseState {
  status: LicenseStatus;
  payload: LicensePayload | null;
  daysRemaining: number;
  expiryDate: string | null;
  /** Cameras the company has, and how many its licence allows (null: no limit, a free test). */
  cameras: { used: number; max: number | null };
  /** This server's ID: a licence bound to it names it (generate-license.mjs --server). */
  serverId: string | null;
  /** This machine, for a licence bound to it (generate-license.mjs --machine). */
  machine?: MachineInfo | null;
  match?: MachineMatch | null;
  clock?: LicenceClock | null;
  /** Why the licence does not hold: expired, machine, clock... */
  problem?: string | null;
  /** A customer's own server: only a licence for this machine. */
  strict?: boolean;
  errorMessage?: string;
  /** After an activation: something to know, such as more cameras than the licence allows. */
  warning?: string;
  /** After a clock reset: what it did. */
  message?: string;
}

export const NO_LICENSE: LicenseState = {
  status: "not_activated",
  payload: null,
  daysRemaining: 0,
  expiryDate: null,
  cameras: { used: 0, max: 0 },
  serverId: null,
};

/** A licence the console runs with: a valid one, or a free test. */
export const isRunnable = (s: LicenseState) => s.status === "active" || s.status === "trial";

// ─── The server ─────────────────────────────────────────────────────────────
interface StatusReply {
  status: Exclude<LicenseStatus, "unreachable">;
  error?: string;
  warning?: string;
  license: LicensePayload | null;
  days_remaining: number | null;
  cameras: { used: number; max: number | null };
  server_id?: string;
  machine?: MachineInfo | null;
  match?: MachineMatch | null;
  clock?: LicenceClock | null;
  problem?: string | null;
  strict?: boolean;
  message?: string;
}

/** How long a call to the licence service may take before it counts as not answered. */
export const LICENCE_CALL_TIMEOUT_MS = 20_000;

async function send(path: string, init: RequestInit, token: string | undefined): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), LICENCE_CALL_TIMEOUT_MS);
  try {
    return await fetch(`${API_BASE}${path}`, {
      ...init,
      signal: abort.signal,
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token ?? SUPABASE_ANON_KEY}`,
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function call(path: string, init: RequestInit = {}): Promise<StatusReply> {
  const { data: { session } } = await supabase.auth.getSession();
  let res = await send(path, init, session?.access_token);
  // A sign-in that ran out while the computer slept or the page waited in the
  // background (its renewal timer slowed): renewed, and asked once more.
  if (res.status === 401 && session) {
    const { data: renewed } = await supabase.auth.refreshSession();
    if (renewed.session?.access_token) res = await send(path, init, renewed.session.access_token);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `The licence service answered ${res.status}`);
  return data as StatusReply;
}

function stateOf(reply: StatusReply): LicenseState {
  return {
    status: reply.status,
    payload: reply.license,
    daysRemaining: reply.days_remaining ?? 0,
    expiryDate: reply.license?.expiryUtc ?? null,
    cameras: reply.cameras ?? { used: 0, max: 0 },
    serverId: reply.server_id ?? null,
    machine: reply.machine ?? null,
    match: reply.match ?? null,
    clock: reply.clock ?? null,
    problem: reply.problem ?? null,
    strict: reply.strict === true,
    errorMessage: reply.error,
    warning: reply.warning,
    message: reply.message,
  };
}

/** The company's licence. A server that cannot be asked reads as "unreachable", not as unlicensed. */
export async function fetchLicense(tenantId: string): Promise<LicenseState> {
  try {
    return stateOf(await call(`/status?tenant_id=${encodeURIComponent(tenantId)}`));
  } catch (e) {
    return { ...NO_LICENSE, status: "unreachable", errorMessage: (e as Error).message };
  }
}

/** Activates a licence key: the server checks it, and says why if it will not take it. */
export async function activateLicense(tenantId: string, licenseKey: string): Promise<LicenseState> {
  try {
    return stateOf(await call("/activate", { method: "POST", body: JSON.stringify({ tenant_id: tenantId, license_key: licenseKey }) }));
  } catch (e) {
    return { ...NO_LICENSE, status: "invalid", errorMessage: (e as Error).message };
  }
}

export async function deactivateLicense(tenantId: string): Promise<LicenseState> {
  return stateOf(await call("/deactivate", { method: "POST", body: JSON.stringify({ tenant_id: tenantId }) }));
}
