/**
 * Offline mode detection and API base URL helper.
 *
 * In offline/on-premise mode:
 *   - VITE_OFFLINE_MODE=true (set at build time)
 *   - VITE_API_BASE empty by default, so browser API calls use the UI nginx proxy
 *   - All API calls go to the local backend instead of Supabase Edge Functions
 *   - No external CDN, font, or telemetry calls
 */

import { supabase } from "@/integrations/supabase/client";

export const isOfflineMode = import.meta.env.VITE_OFFLINE_MODE === "true";

/**
 * Base URL for the inference/matching API.
 * - Offline: same-origin nginx proxy by default
 * - Online:  Supabase Edge Function URL
 */
export const API_BASE = isOfflineMode
  ? (import.meta.env.VITE_API_BASE ?? "")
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
  const base = import.meta.env.VITE_API_BASE ?? "";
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
 * - Online mode (cloud): ALWAYS returns null. The browser must never load a
 *   LAN HTTP URL when the app is served from HTTPS — it would trigger Mixed
 *   Content blocking and expose the LAN topology. Use the Cloudflare relay
 *   (`RelayPlayer`) instead. We keep this function around so callers that
 *   still ask for an MJPEG URL get a clean `null` and fall through to the
 *   relay code path.
 */
export function getStreamMjpegUrl(cameraId: string, quality: "sub" | "main" = "main"): string | null {
  if (isOfflineMode) {
    return `${API_BASE}/api/cameras/${cameraId}/mjpeg?quality=${quality}`;
  }
  // Cloud mode: never expose LAN/HTTP URLs to the browser. Streams must go
  // through the Cloudflare relay (HTTPS/WSS).
  return null;
}

/**
 * Build the URL for a single-frame thumbnail (JPEG) from the latest decoded
 * RTSP frame. Returns `null` in cloud mode — there is no relay equivalent
 * yet and we must never load a LAN HTTP URL on an HTTPS page.
 */
export function getCameraThumbnailUrl(
  cameraId: string,
  opts: { width?: number; quality?: number; cacheBust?: number | string } = {},
): string | null {
  if (!isOfflineMode) return null;
  const params = new URLSearchParams();
  if (opts.width) params.set("w", String(opts.width));
  if (opts.quality) params.set("q", String(opts.quality));
  if (opts.cacheBust !== undefined) params.set("t", String(opts.cacheBust));
  const qs = params.toString();
  return `${API_BASE}/api/cameras/${cameraId}/thumbnail${qs ? `?${qs}` : ""}`;
}

/**
 * Hard guard for any URL we are about to hand to the browser as a media
 * source. Refuses `http://` URLs whenever the page itself is loaded over
 * HTTPS — those would either be blocked by Mixed Content or silently leak
 * the LAN address. Returns `null` if the URL must not be used.
 */
export function assertSecureMediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (typeof window === "undefined") return url;
  const pageHttps = window.location.protocol === "https:";
  if (pageHttps && /^http:\/\//i.test(url)) {
    // eslint-disable-next-line no-console
    console.error("[ayonix] refusing insecure LAN media URL on HTTPS page:", url);
    return null;
  }
  return url;
}
