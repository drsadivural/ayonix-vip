/**
 * Offline mode detection and API base URL helper.
 *
 * In offline/on-premise mode:
 *   - VITE_OFFLINE_MODE=true (set at build time)
 *   - VITE_API_BASE=http://localhost:8100 (the local inference server)
 *   - All API calls go to the local backend instead of Supabase Edge Functions
 *   - No external CDN, font, or telemetry calls
 */

import { supabase } from "@/integrations/supabase/client";

export const isOfflineMode = import.meta.env.VITE_OFFLINE_MODE === "true";

/**
 * Base URL for the inference/matching API.
 * - Offline: http://localhost:8100 (local backend)
 * - Online:  Supabase Edge Function URL
 */
export const API_BASE = isOfflineMode
  ? (import.meta.env.VITE_API_BASE ?? "http://localhost:8100")
  : `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;

/**
 * Default headers for API calls.
 * - Online mode includes the Supabase anon key and user's JWT
 * - Offline mode needs no auth headers
 */
export async function getApiHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (!isOfflineMode) {
    headers["apikey"] = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) {
      headers["Authorization"] = `Bearer ${session.access_token}`;
    }
  }
  return headers;
}

/**
 * Helper to call the appropriate API endpoint.
 */
export async function callApi(path: string, options: RequestInit = {}) {
  const url = isOfflineMode
    ? `${API_BASE}/api${path}`
    : `${API_BASE}${path}`;

  const apiHeaders = await getApiHeaders();
  const res = await fetch(url, {
    ...options,
    headers: {
      ...apiHeaders,
      ...options.headers,
    },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "API error");
  return data;
}

/**
 * WebSocket URL for realtime recognition results (offline only).
 */
export function getRecognitionWsUrl(cameraId: string): string {
  const base = import.meta.env.VITE_API_BASE ?? "http://localhost:8100";
  const wsBase = base.replace(/^http/, "ws");
  return `${wsBase}/ws/recognition/${cameraId}`;
}

/**
 * MJPEG stream URL for camera preview (offline only).
 */
export function getMjpegUrl(cameraId: string): string {
  return `${API_BASE}/api/cameras/${cameraId}/mjpeg`;
}

/**
 * Per-browser override for the LAN address of a Camera Gateway when running in
 * cloud (online) mode. Operators on the same LAN as their gateway set this once
 * so the multi-camera Live View can pull MJPEG directly from the gateway.
 */
const GATEWAY_LAN_BASE_KEY = "ayonix.gatewayLanBase";
export function getGatewayLanBase(): string {
  if (typeof window === "undefined") return "";
  return (
    localStorage.getItem(GATEWAY_LAN_BASE_KEY) ||
    (import.meta.env.VITE_GATEWAY_LAN_BASE as string | undefined) ||
    ""
  );
}
export function setGatewayLanBase(url: string) {
  if (typeof window === "undefined") return;
  const trimmed = url.replace(/\/+$/, "");
  if (trimmed) localStorage.setItem(GATEWAY_LAN_BASE_KEY, trimmed);
  else localStorage.removeItem(GATEWAY_LAN_BASE_KEY);
}

/**
 * Build the gateway MJPEG URL for the multi-camera live grid.
 * - Offline mode: hits the local gateway/inference server directly.
 * - Online mode: requires `getGatewayLanBase()` to be set (operator on LAN).
 */
export function getStreamMjpegUrl(cameraId: string, quality: "sub" | "main" = "sub"): string | null {
  if (isOfflineMode) {
    return `${API_BASE}/v1/stream/${cameraId}/mjpeg?quality=${quality}`;
  }
  const base = getGatewayLanBase();
  if (!base) return null;
  return `${base}/v1/stream/${cameraId}/mjpeg?quality=${quality}`;
}
