/**
 * Video management systems (VMS): read the cameras a VMS server has, so that
 * they can be added in one step. Network Optix Nx Witness is read over its
 * REST API (v2: /rest/v2/login/sessions, /rest/v2/devices) and each camera
 * streams from the Nx server itself (rtsp://host:7001/<camera id>), so only
 * the Nx server needs to be reachable. Genetec Security Center and Milestone
 * XProtect are listed but not read yet.
 */

export const VMS_PLATFORMS = ["nx", "genetec", "milestone"] as const;
export type VmsPlatform = (typeof VMS_PLATFORMS)[number];
/** The platforms that can be read today. */
export const VMS_SUPPORTED: readonly VmsPlatform[] = ["nx"];

export interface VmsRequest {
  tenantId: string;
  gatewayId: string;
  platform: VmsPlatform;
  host: string;
  username: string;
  password: string;
  /** Only check the login and count the cameras: add nothing. */
  test: boolean;
}

export interface VmsCamera {
  /** The VMS's own id for the camera (Nx: its GUID, without braces). */
  id: string;
  name: string;
  ip: string | null;
  online: boolean;
  vendor: string | null;
  model: string | null;
}

const NX_PORT = 7001;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function parseVmsRequest(body: unknown): VmsRequest | { error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const platform = text(b.platform, 20) as VmsPlatform;
  if (!VMS_PLATFORMS.includes(platform)) return { error: "platform must be nx, genetec or milestone" };
  const host = text(b.host, 300);
  if (!host) return { error: "host required: the VMS server's IP address or name" };
  if (/[\s<>"'`]/.test(host)) return { error: "host is not an address" };
  const username = text(b.username, 200);
  if (!username) return { error: "username required" };
  const password = typeof b.password === "string" ? b.password.slice(0, 200) : "";
  return {
    tenantId: text(b.tenant_id, 64),
    gatewayId: text(b.gateway_id, 64),
    platform,
    host,
    username,
    password,
    test: b.test === true,
  };
}

/**
 * The addresses to try for an Nx server, in order: as typed when it names a
 * scheme, else https and then http on Nx's port (an Nx server's certificate
 * is its own, which a server may not trust; Nx answers both on one port).
 */
export function nxBases(host: string): string[] {
  const h = host.trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(h)) return [h];
  const withPort = /:\d+$/.test(h) || /^\[.*\]:\d+$/.test(h) ? h : `${h}:${NX_PORT}`;
  return [`https://${withPort}`, `http://${withPort}`];
}

/** "{abc-…}" → "abc-…". */
const bare = (id: string) => id.replace(/^\{|\}$/g, "");

/** The cameras of an Nx /rest/v2/devices answer: cameras and encoders, not I/O modules. */
export function nxCamerasOf(devices: unknown): VmsCamera[] {
  if (!Array.isArray(devices)) return [];
  const out: VmsCamera[] = [];
  for (const d of devices as Record<string, unknown>[]) {
    const id = text(d?.id, 100) || text(d?.physicalId, 100);
    if (!id) continue;
    const kind = text(d.deviceType, 40).toLowerCase();
    if (kind && kind !== "camera" && kind !== "encoder" && kind !== "multisensorcamera") continue;
    let ip: string | null = null;
    try {
      ip = text(d.url, 500) ? new URL(text(d.url, 500)).hostname || null : null;
    } catch {
      ip = null;
    }
    const status = text((d.status ?? (d.parameters as Record<string, unknown> | undefined)?.status), 40).toLowerCase();
    out.push({
      id: bare(id),
      name: text(d.name, 100) || text(d.model, 100) || "Nx camera",
      ip,
      online: status === "online" || status === "recording",
      vendor: text(d.vendor, 100) || null,
      model: text(d.model, 100) || null,
    });
  }
  return out;
}

/** The stream a camera of an Nx server plays: from the server, with its login. */
export function nxStreamUrl(base: string, cameraId: string, username: string, password: string): string {
  const u = new URL(base);
  const login = `${encodeURIComponent(username)}:${encodeURIComponent(password)}@`;
  return `rtsp://${login}${u.hostname.includes(":") ? `[${u.hostname}]` : u.hostname}:${u.port || NX_PORT}/${bare(cameraId)}`;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** A time limit for a request, where the runtime has one (Deno does). */
const within = (ms: number) => (typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined);

/** Sign in to an Nx server and list its cameras. Throws a sentence for the user. */
export async function readNx(host: string, username: string, password: string, fetchFn: Fetch = fetch): Promise<{ base: string; cameras: VmsCamera[] }> {
  let lastError = "";
  for (const base of nxBases(host)) {
    let login: Response;
    try {
      login = await fetchFn(`${base}/rest/v2/login/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, setCookie: false }),
        signal: within(10_000),
      });
    } catch (e) {
      lastError = `Could not reach ${base} (${(e as Error).message})`;
      continue;
    }
    if (login.status === 401 || login.status === 403) throw new Error("The Nx server refused the username or password");
    if (!login.ok) throw new Error(`The Nx server answered ${login.status} to the sign-in`);
    const token = (await login.json().catch(() => ({})))?.token;
    if (typeof token !== "string" || !token) throw new Error("The Nx server gave no sign-in token: is it an Nx Witness 5 or later server?");
    const res = await fetchFn(`${base}/rest/v2/devices`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: within(15_000),
    });
    if (!res.ok) throw new Error(`The Nx server answered ${res.status} for its cameras`);
    return { base, cameras: nxCamerasOf(await res.json().catch(() => [])) };
  }
  throw new Error(lastError || `Could not reach ${host}`);
}
