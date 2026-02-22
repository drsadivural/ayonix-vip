/**
 * Offline mode detection and API base URL helper.
 *
 * In offline/on-premise mode:
 *   - VITE_OFFLINE_MODE=true (set at build time)
 *   - VITE_API_BASE=http://localhost:8100 (the local inference server)
 *   - All API calls go to the local backend instead of Supabase Edge Functions
 *   - No external CDN, font, or telemetry calls
 */

export const isOfflineMode = import.meta.env.VITE_OFFLINE_MODE === "true";

/**
 * Base URL for the inference/matching API.
 * - Offline: http://localhost:8100 (local backend)
 * - Online:  Supabase Edge Function URL
 */
export const API_BASE = isOfflineMode
  ? (import.meta.env.VITE_API_BASE || "http://localhost:8100")
  : `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;

/**
 * Default headers for API calls.
 * - Online mode includes the Supabase anon key
 * - Offline mode needs no auth headers
 */
export function getApiHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (!isOfflineMode) {
    headers["apikey"] = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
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

  const res = await fetch(url, {
    ...options,
    headers: {
      ...getApiHeaders(),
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
  const base = import.meta.env.VITE_API_BASE || "http://localhost:8100";
  const wsBase = base.replace(/^http/, "ws");
  return `${wsBase}/ws/recognition/${cameraId}`;
}

/**
 * MJPEG stream URL for camera preview (offline only).
 */
export function getMjpegUrl(cameraId: string): string {
  return `${API_BASE}/api/cameras/${cameraId}/mjpeg`;
}
