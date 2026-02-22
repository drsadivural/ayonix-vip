/**
 * License verification & enforcement system.
 * Uses Ed25519 signatures — the app embeds only the PUBLIC key.
 * License format: base64url(payloadJSON) . base64url(signature)
 */

import nacl from "tweetnacl";
import { decodeBase64, encodeBase64 } from "tweetnacl-util";

// ─── Ed25519 PUBLIC KEY (replace with your real one from the CLI tool) ──────
// This is the verification-only key. The private key stays with the admin.
const PUBLIC_KEY_B64 = "REPLACE_WITH_YOUR_ED25519_PUBLIC_KEY_BASE64";

// ─── Config ─────────────────────────────────────────────────────────────────
const REQUIRE_LICENSE = true;
const CLOCK_ROLLBACK_TOLERANCE_MIN = 5;
const LICENSE_GRACE_PERIOD_HOURS = 0;

// ─── Storage keys ───────────────────────────────────────────────────────────
const LS_LICENSE_KEY = "ayonix_license_key";
const LS_LICENSE_DATA = "ayonix_license_data";
const LS_LAST_SEEN_UTC = "ayonix_last_seen_utc";
const LS_MACHINE_ID = "ayonix_machine_id";

// ─── Types ──────────────────────────────────────────────────────────────────
export interface LicensePayload {
  licenseId: string;
  customerName?: string;
  product: string;
  edition: "Local" | "Enterprise" | "Trial";
  seats?: number;
  expiryUtc: string;
  issuedUtc: string;
  machineBinding?: {
    enabled: boolean;
    machineId?: string;
  };
  features?: {
    maxCameras?: number;
    onvif?: boolean;
    rtsp?: boolean;
    faceRecognition?: boolean;
  };
}

export type LicenseStatus = "active" | "expired" | "invalid" | "not_activated" | "clock_error" | "machine_mismatch";

export interface LicenseState {
  status: LicenseStatus;
  payload: LicensePayload | null;
  daysRemaining: number;
  expiryDate: string | null;
  machineId: string;
  errorMessage?: string;
}

// ─── Base64url helpers ──────────────────────────────────────────────────────
function base64urlToBase64(s: string): string {
  let b = s.replace(/-/g, "+").replace(/_/g, "/");
  while (b.length % 4) b += "=";
  return b;
}

function base64ToBase64url(s: string): string {
  return s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64url(s: string): Uint8Array {
  return decodeBase64(base64urlToBase64(s));
}

// ─── Machine fingerprint ────────────────────────────────────────────────────
async function computeMachineId(): Promise<string> {
  const components: string[] = [];

  // Screen
  components.push(`${screen.width}x${screen.height}x${screen.colorDepth}`);
  // Timezone
  components.push(Intl.DateTimeFormat().resolvedOptions().timeZone);
  // Platform + language
  components.push(navigator.platform || "");
  components.push(navigator.language || "");
  components.push(String(navigator.hardwareConcurrency || 0));

  // Canvas fingerprint
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 50;
    const ctx = canvas.getContext("2d")!;
    ctx.textBaseline = "top";
    ctx.font = "14px Arial";
    ctx.fillStyle = "#f60";
    ctx.fillRect(125, 1, 62, 20);
    ctx.fillStyle = "#069";
    ctx.fillText("AyonixFRS", 2, 15);
    components.push(canvas.toDataURL());
  } catch {
    components.push("no-canvas");
  }

  // WebGL renderer
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    if (gl) {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      if (dbg) components.push(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "");
    }
  } catch {
    components.push("no-webgl");
  }

  const raw = components.join("|");
  const encoded = new TextEncoder().encode(raw);
  const hash = await crypto.subtle.digest("SHA-256", encoded);
  const arr = new Uint8Array(hash);
  return Array.from(arr).map(b => b.toString(16).padStart(2, "0")).join("");
}

let _machineIdCache: string | null = null;

export async function getMachineId(): Promise<string> {
  if (_machineIdCache) return _machineIdCache;
  const stored = localStorage.getItem(LS_MACHINE_ID);
  if (stored) {
    _machineIdCache = stored;
    return stored;
  }
  const id = await computeMachineId();
  localStorage.setItem(LS_MACHINE_ID, id);
  _machineIdCache = id;
  return id;
}

// ─── Signature verification ─────────────────────────────────────────────────
function verifyLicenseSignature(licenseKey: string): LicensePayload | null {
  try {
    const parts = licenseKey.trim().split(".");
    if (parts.length !== 2) return null;

    const payloadBytes = decodeBase64url(parts[0]);
    const signatureBytes = decodeBase64url(parts[1]);
    const publicKeyBytes = decodeBase64(base64urlToBase64(PUBLIC_KEY_B64));

    const valid = nacl.sign.detached.verify(payloadBytes, signatureBytes, publicKeyBytes);
    if (!valid) return null;

    const payloadStr = new TextDecoder().decode(payloadBytes);
    return JSON.parse(payloadStr) as LicensePayload;
  } catch {
    return null;
  }
}

// ─── Anti-rollback check ────────────────────────────────────────────────────
function checkClockRollback(): boolean {
  const lastSeenStr = localStorage.getItem(LS_LAST_SEEN_UTC);
  if (!lastSeenStr) return true; // first run

  const lastSeen = new Date(lastSeenStr).getTime();
  const now = Date.now();
  const diffMin = (lastSeen - now) / 60000;

  return diffMin <= CLOCK_ROLLBACK_TOLERANCE_MIN;
}

function updateLastSeen(): void {
  const now = new Date().toISOString();
  const lastSeenStr = localStorage.getItem(LS_LAST_SEEN_UTC);
  if (lastSeenStr) {
    const lastSeen = new Date(lastSeenStr).getTime();
    const nowMs = Date.now();
    // Store max(lastSeen, now)
    if (nowMs >= lastSeen) {
      localStorage.setItem(LS_LAST_SEEN_UTC, now);
    }
    // else keep lastSeen (don't let rollback lower it)
  } else {
    localStorage.setItem(LS_LAST_SEEN_UTC, now);
  }
}

// ─── Main license check ─────────────────────────────────────────────────────
export async function checkLicense(): Promise<LicenseState> {
  const machineId = await getMachineId();

  if (!REQUIRE_LICENSE) {
    return { status: "active", payload: null, daysRemaining: Infinity, expiryDate: null, machineId };
  }

  const storedKey = localStorage.getItem(LS_LICENSE_KEY);
  if (!storedKey) {
    return { status: "not_activated", payload: null, daysRemaining: 0, expiryDate: null, machineId };
  }

  // Clock rollback check
  if (!checkClockRollback()) {
    return {
      status: "clock_error",
      payload: null,
      daysRemaining: 0,
      expiryDate: null,
      machineId,
      errorMessage: "System clock appears to have been rolled back. Please correct system time.",
    };
  }

  // Verify signature
  const payload = verifyLicenseSignature(storedKey);
  if (!payload) {
    return { status: "invalid", payload: null, daysRemaining: 0, expiryDate: null, machineId, errorMessage: "Invalid license key — signature verification failed." };
  }

  // Product check
  if (payload.product !== "FRS") {
    return { status: "invalid", payload, daysRemaining: 0, expiryDate: null, machineId, errorMessage: "License is not valid for this product." };
  }

  // Machine binding check
  if (payload.machineBinding?.enabled && payload.machineBinding.machineId) {
    if (payload.machineBinding.machineId !== machineId) {
      return {
        status: "machine_mismatch",
        payload,
        daysRemaining: 0,
        expiryDate: payload.expiryUtc,
        machineId,
        errorMessage: "License is bound to a different machine.",
      };
    }
  }

  // Expiry check
  const expiryMs = new Date(payload.expiryUtc).getTime();
  const graceMs = LICENSE_GRACE_PERIOD_HOURS * 3600000;
  const nowMs = Date.now();
  const msRemaining = (expiryMs + graceMs) - nowMs;
  const daysRemaining = Math.max(0, Math.ceil(msRemaining / 86400000));

  updateLastSeen();

  if (msRemaining <= 0) {
    return {
      status: "expired",
      payload,
      daysRemaining: 0,
      expiryDate: payload.expiryUtc,
      machineId,
      errorMessage: "License has expired. Please renew.",
    };
  }

  // Store parsed data for quick access
  localStorage.setItem(LS_LICENSE_DATA, JSON.stringify(payload));

  return { status: "active", payload, daysRemaining, expiryDate: payload.expiryUtc, machineId };
}

// ─── Activation ─────────────────────────────────────────────────────────────
export async function activateLicense(licenseKey: string): Promise<LicenseState> {
  const trimmed = licenseKey.trim();
  const machineId = await getMachineId();

  const payload = verifyLicenseSignature(trimmed);
  if (!payload) {
    return { status: "invalid", payload: null, daysRemaining: 0, expiryDate: null, machineId, errorMessage: "Invalid license key — signature verification failed." };
  }

  // Store the key
  localStorage.setItem(LS_LICENSE_KEY, trimmed);
  localStorage.setItem(LS_LAST_SEEN_UTC, new Date().toISOString());

  // Run full check (includes machine binding, expiry, etc.)
  return checkLicense();
}

// ─── Deactivation ───────────────────────────────────────────────────────────
export function deactivateLicense(): void {
  localStorage.removeItem(LS_LICENSE_KEY);
  localStorage.removeItem(LS_LICENSE_DATA);
  localStorage.removeItem(LS_LAST_SEEN_UTC);
}

// ─── Get stored key ─────────────────────────────────────────────────────────
export function getStoredLicenseKey(): string | null {
  return localStorage.getItem(LS_LICENSE_KEY);
}
