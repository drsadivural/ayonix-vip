/**
 * Gateway local REST API client.
 * In dev, Vite proxies /api → http://127.0.0.1:17610
 * In production, the FastAPI backend serves the built UI + API on the same port.
 */

const BASE = "/api";

async function request<T = any>(path: string, opts: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...opts.headers },
    ...opts,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(body.detail || body.error || res.statusText);
  }
  return res.json();
}

// Health & Status
export const getHealth = () => request("/health");
export const getStatus = () => request<{
  version: string;
  paired: boolean;
  gateway_id: string | null;
  tenant_name: string | null;
  cloud_api_base: string | null;
}>("/status");

// Pairing
export const pair = (pairing_code: string) =>
  request("/pair", { method: "POST", body: JSON.stringify({ pairing_code }) });

export const unpair = () =>
  request("/unpair", { method: "POST" });

// ONVIF Discovery
export const startDiscovery = (timeoutSec = 10) =>
  request<{ jobId: string }>("/v1/onvif/discover", {
    method: "POST",
    body: JSON.stringify({ timeoutSec }),
  });

export const getDiscoveryResult = (jobId: string) =>
  request<{ status: string; result: any }>(`/v1/onvif/discover/${jobId}`);

// ONVIF Profiles
export const getOnvifProfiles = (xaddr: string, username: string, password: string) =>
  request("/v1/onvif/profiles", {
    method: "POST",
    body: JSON.stringify({ xaddr, username, password }),
  });

// ONVIF Stream URI
export const getOnvifStreamUri = (xaddr: string, username: string, password: string, profileToken: string) =>
  request("/v1/onvif/stream-uri", {
    method: "POST",
    body: JSON.stringify({ xaddr, username, password, profileToken }),
  });

// RTSP Test
export const testRtsp = (rtspUrl: string, timeoutSec = 8) =>
  request("/v1/rtsp/test", {
    method: "POST",
    body: JSON.stringify({ rtspUrl, timeoutSec }),
  });

// RTSP Snapshot
export const getSnapshot = (rtspUrl: string, width = 1280) =>
  request("/v1/rtsp/snapshot", {
    method: "POST",
    body: JSON.stringify({ rtspUrl, width }),
  });

// Camera Registry (local SQLite via gateway backend)
export const getCameras = () => request<any[]>("/v1/cameras");
export const addCamera = (cam: any) =>
  request("/v1/cameras", { method: "POST", body: JSON.stringify(cam) });
export const updateCamera = (id: string, cam: any) =>
  request(`/v1/cameras/${id}`, { method: "PATCH", body: JSON.stringify(cam) });
export const deleteCamera = (id: string) =>
  request(`/v1/cameras/${id}`, { method: "DELETE" });
export const syncCameras = () =>
  request("/v1/cameras/sync", { method: "POST" });

// Logs
export const getLogs = (lines = 200) => request<string[]>(`/v1/logs?lines=${lines}`);
