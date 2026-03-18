/**
 * License verification & enforcement system.
 * Uses Ed25519 signatures — the app embeds only the PUBLIC key.
 * License format: base64url(payloadJSON) . base64url(signature)
 * 
 * License keys are stored per-tenant in the database (tenant_licenses table)
 * so they persist across devices/browsers.
 */

import nacl from "tweetnacl";
import { decodeBase64 } from "tweetnacl-util";
import { supabase } from "@/integrations/supabase/client";

// ─── Ed25519 PUBLIC KEY (replace with your real one from the CLI tool) ──────
const PUBLIC_KEY_B64 = "UWs3xTm4xiNAmCBHfH-bYZxOg2_FrQwKjnO9j_UQRco";

// ─── Config ─────────────────────────────────────────────────────────────────
const REQUIRE_LICENSE = true;
const CLOCK_ROLLBACK_TOLERANCE_MIN = 5;
const LICENSE_GRACE_PERIOD_HOURS = 0;

// ─── Storage keys (only for clock anti-rollback, not license key) ───────────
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

function decodeBase64url(s: string): Uint8Array {
  return decodeBase64(base64urlToBase64(s));
}

// ─── Machine fingerprint ────────────────────────────────────────────────────
async function computeMachineId(): Promise<string> {
  const components: string[] = [];
  components.push(`${screen.width}x${screen.height}x${screen.colorDepth}`);
  components.push(Intl.DateTimeFormat().resolvedOptions().timeZone);
  components.push(navigator.platform || "");
  components.push(navigator.language || "");
  components.push(String(navigator.hardwareConcurrency || 0));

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
  if (!lastSeenStr) return true;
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
    if (nowMs >= lastSeen) {
      localStorage.setItem(LS_LAST_SEEN_UTC, now);
    }
  } else {
    localStorage.setItem(LS_LAST_SEEN_UTC, now);
  }
}

// ─── DB helpers for license key ─────────────────────────────────────────────
async function getStoredLicenseKeyFromDB(tenantId: string): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from("tenant_licenses")
      .select("license_key")
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (error || !data) return null;
    return data.license_key;
  } catch {
    return null;
  }
}

async function saveLicenseKeyToDB(tenantId: string, licenseKey: string): Promise<void> {
  // Upsert: insert or update if tenant already has a license
  const { error } = await supabase
    .from("tenant_licenses")
    .upsert(
      { tenant_id: tenantId, license_key: licenseKey, updated_at: new Date().toISOString() },
      { onConflict: "tenant_id" }
    );
  if (error) {
    console.error("Failed to save license to DB:", error.message);
  }
}

async function removeLicenseKeyFromDB(tenantId: string): Promise<void> {
  await supabase
    .from("tenant_licenses")
    .delete()
    .eq("tenant_id", tenantId);
}

// ─── Get current user's tenant ID ───────────────────────────────────────────
async function getCurrentTenantId(): Promise<string | null> {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return null;
    const { data } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", user.id)
      .maybeSingle();
    return data?.tenant_id ?? null;
  } catch {
    return null;
  }
}

// ─── Main license check ─────────────────────────────────────────────────────
export async function checkLicense(): Promise<LicenseState> {
  const machineId = await getMachineId();

  if (!REQUIRE_LICENSE) {
    return { status: "active", payload: null, daysRemaining: Infinity, expiryDate: null, machineId };
  }

  const tenantId = await getCurrentTenantId();
  if (!tenantId) {
    // No tenant context — can't check license, treat as not activated
    // Also check localStorage as fallback for backwards compat
    const legacyKey = localStorage.getItem("ayonix_license_key");
    if (!legacyKey) {
      return { status: "not_activated", payload: null, daysRemaining: 0, expiryDate: null, machineId };
    }
    // Validate the legacy key
    return validateLicenseKey(legacyKey, machineId);
  }

  const storedKey = await getStoredLicenseKeyFromDB(tenantId);
  
  // Also check localStorage for migration
  if (!storedKey) {
    const legacyKey = localStorage.getItem("ayonix_license_key");
    if (legacyKey) {
      // Migrate legacy localStorage key to DB
      await saveLicenseKeyToDB(tenantId, legacyKey);
      localStorage.removeItem("ayonix_license_key");
      localStorage.removeItem("ayonix_license_data");
      return validateLicenseKey(legacyKey, machineId);
    }
    return { status: "not_activated", payload: null, daysRemaining: 0, expiryDate: null, machineId };
  }

  return validateLicenseKey(storedKey, machineId);
}

function validateLicenseKey(storedKey: string, machineId: string): LicenseState {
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

  const payload = verifyLicenseSignature(storedKey);
  if (!payload) {
    return { status: "invalid", payload: null, daysRemaining: 0, expiryDate: null, machineId, errorMessage: "Invalid license key — signature verification failed." };
  }

  if (payload.product !== "FRS") {
    return { status: "invalid", payload, daysRemaining: 0, expiryDate: null, machineId, errorMessage: "License is not valid for this product." };
  }

  // Skip machine binding check — license is now account-based
  // Machine binding is kept in the payload for display purposes only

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

  // Save to DB
  const tenantId = await getCurrentTenantId();
  if (tenantId) {
    await saveLicenseKeyToDB(tenantId, trimmed);
  } else {
    // Fallback to localStorage if no tenant context
    localStorage.setItem("ayonix_license_key", trimmed);
  }
  
  localStorage.setItem(LS_LAST_SEEN_UTC, new Date().toISOString());

  return checkLicense();
}

// ─── Deactivation ───────────────────────────────────────────────────────────
export async function deactivateLicense(): Promise<void> {
  const tenantId = await getCurrentTenantId();
  if (tenantId) {
    await removeLicenseKeyFromDB(tenantId);
  }
  // Also clean up any legacy localStorage
  localStorage.removeItem("ayonix_license_key");
  localStorage.removeItem("ayonix_license_data");
  localStorage.removeItem(LS_LAST_SEEN_UTC);
}

// ─── Get stored key ─────────────────────────────────────────────────────────
export async function getStoredLicenseKey(): Promise<string | null> {
  const tenantId = await getCurrentTenantId();
  if (tenantId) {
    return getStoredLicenseKeyFromDB(tenantId);
  }
  return localStorage.getItem("ayonix_license_key");
}
