/**
 * Video management systems (VMS): sign in to a VMS server and read its
 * cameras, so that they can be added in one step. Each camera then streams
 * from the VMS itself, so only the VMS needs to be reachable:
 *
 * - Network Optix Nx Witness: REST v2 (/rest/v2/login/sessions, /devices);
 *   video from the server, rtsp://host:7001/<camera id>.
 * - Hikvision HikCentral Professional: its OpenAPI (/artemis/api/...), every
 *   request signed with a partner key and secret; HikCentral gives each
 *   camera's RTSP address (previewURLs), which stays valid.
 * - Milestone XProtect: the API Gateway's REST API with a basic user's token;
 *   video from the Open Network Bridge, rtsp://host:554/live/<camera id>.
 * - Genetec Security Center: the Web SDK role (port 4590) with a user and an
 *   application ID; video from the Media Gateway role,
 *   rtsp://host:654/<camera id>/live.
 *
 * A VMS usually has a certificate of its own, which the functions' runtime
 * refuses: gateway-api passes a fetch that asks the installer service then.
 */

export const VMS_PLATFORMS = ["nx", "hikcentral", "milestone", "genetec"] as const;
export type VmsPlatform = (typeof VMS_PLATFORMS)[number];

export const VMS_NAMES: Record<VmsPlatform, { vendor: string; product: string }> = {
  nx: { vendor: "Network Optix", product: "Nx Witness" },
  hikcentral: { vendor: "HikCentral", product: "HikCentral Professional" },
  milestone: { vendor: "Milestone", product: "Milestone XProtect" },
  genetec: { vendor: "Genetec", product: "Genetec Security Center" },
};

export interface VmsRequest {
  tenantId: string;
  gatewayId: string;
  platform: VmsPlatform;
  host: string;
  /** HikCentral: the partner key (AppKey). */
  username: string;
  /** HikCentral: the partner secret (AppSecret). */
  password: string;
  /** Genetec: the application ID of the SDK certificate. HikCentral: the user the key acts for. */
  appId: string;
  /** Milestone and Genetec: where the video comes from, when not the VMS's own address and usual port. */
  videoHost: string;
  /** Only check the login and count the cameras: add nothing. */
  test: boolean;
}

export interface VmsCamera {
  /** The VMS's own id for the camera (a GUID without braces, or HikCentral's number). */
  id: string;
  name: string;
  ip: string | null;
  /** null: the VMS did not say. */
  online: boolean | null;
  vendor: string | null;
  model: string | null;
}

/** A VMS server that was signed in to. */
export interface VmsRead {
  /** The address that answered. */
  base: string;
  cameras: VmsCamera[];
  /** Something the administrator should know (its video service is off, say). */
  note?: string;
  /** The camera's RTSP address, with its login where it needs one. */
  stream(camera: VmsCamera): Promise<string>;
  /** The streams take the VMS login (kept with each camera); HikCentral's do not. */
  streamLogin: boolean;
}

const NX_PORT = 7001;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function parseVmsRequest(body: unknown): VmsRequest | { error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const platform = text(b.platform, 20) as VmsPlatform;
  if (!VMS_PLATFORMS.includes(platform)) return { error: "platform must be nx, hikcentral, milestone or genetec" };
  const host = text(b.host, 300);
  if (!host) return { error: "host required: the VMS server's IP address or name" };
  if (/[\s<>"'`]/.test(host)) return { error: "host is not an address" };
  const username = text(b.username, 200);
  if (!username) return { error: platform === "hikcentral" ? "partner key required" : "username required" };
  const password = typeof b.password === "string" ? b.password.slice(0, 200) : "";
  const appId = text(b.app_id, 300);
  if (platform === "genetec" && !appId) return { error: "application ID required: it comes with the Genetec SDK certificate" };
  const videoHost = text(b.video_host, 300);
  if (videoHost && !/^[A-Za-z0-9._-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:]+\](:\d{1,5})?$/.test(videoHost)) return { error: "video address must be an address, with :port when it is not the usual one" };
  return {
    tenantId: text(b.tenant_id, 64),
    gatewayId: text(b.gateway_id, 64),
    platform,
    host,
    username,
    password,
    appId,
    videoHost,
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

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** A time limit for a request, where the runtime has one (Deno does). */
const within = (ms: number) => (typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined);

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Two cameras of one name become "Name" and "Name (2)": a camera is found again by its name. */
export function namedApart(cameras: VmsCamera[]): VmsCamera[] {
  const seen = new Map<string, number>();
  return cameras.map((c) => {
    const n = (seen.get(c.name) ?? 0) + 1;
    seen.set(c.name, n);
    return n === 1 ? c : { ...c, name: `${c.name} (${n})` };
  });
}

/** `work` on every item, a few at a time. */
async function each<T, R>(items: T[], atOnce: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  }));
  return out;
}

/** The addresses to try: as typed when it names a scheme, else https then http, on `port` unless one is typed (null: the scheme's own). */
export function vmsBases(host: string, port: number | null): string[] {
  const h = host.trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(h)) return [new URL(h).origin];
  const typed = /^[^:]+:\d+$|^\[.*\]:\d+$/.test(h);
  const at = typed || port === null ? h : `${h}:${port}`;
  return [`https://${at}`, `http://${at}`];
}

/** An RTSP address on the VMS's host, or on the one given for its video. */
function rtspUrl(base: string, videoHost: string, port: number, path: string, username: string, password: string, scheme = "rtsp"): string {
  const at = videoHost ? (/:\d+$/.test(videoHost) ? videoHost : `${videoHost}:${port}`) : `${new URL(base).hostname}:${port}`;
  return `${scheme}://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${at}${path}`;
}

/** Sign in to an Nx server and list its cameras. Throws a sentence for the user. */
export async function readNx(host: string, username: string, password: string, fetchFn: Fetch = fetch): Promise<VmsRead> {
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
    // Nx 6 answers 404 "User not found." to a username it does not know.
    const unknown = login.status === 404 && (await login.clone().json().catch(() => null))?.errorId === "notFound";
    if (login.status === 401 || login.status === 403 || unknown) throw new Error("The Nx server refused the username or password");
    if (!login.ok) throw new Error(`The Nx server answered ${login.status} to the sign-in`);
    const token = (await login.json().catch(() => ({})))?.token;
    if (typeof token !== "string" || !token) throw new Error("The Nx server gave no sign-in token: is it an Nx Witness 5 or later server?");
    const res = await fetchFn(`${base}/rest/v2/devices`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: within(15_000),
    });
    if (!res.ok) throw new Error(`The Nx server answered ${res.status} for its cameras`);
    return {
      base,
      cameras: namedApart(nxCamerasOf(await res.json().catch(() => []))),
      stream: (cam) => Promise.resolve(nxStreamUrl(base, cam.id, username, password)),
      streamLogin: true,
    };
  }
  throw new Error(lastError || `Could not reach ${host}`);
}

// ── Hikvision HikCentral Professional ───────────────────────

const HIK_ACCEPT = "application/json";
const HIK_TYPE = "application/json;charset=UTF-8";

/** The headers of a signed OpenAPI request (AK/SK: HMAC-SHA256 with the partner secret). */
export async function hikHeaders(path: string, key: string, secret: string, userId: string, now = Date.now(), nonce: string = crypto.randomUUID()): Promise<Record<string, string>> {
  const signed = `x-ca-key:${key}\nx-ca-nonce:${nonce}\nx-ca-timestamp:${now}\n`;
  const toSign = `POST\n${HIK_ACCEPT}\n${HIK_TYPE}\n${signed}${path}`;
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(toSign)));
  return {
    Accept: HIK_ACCEPT,
    "Content-Type": HIK_TYPE,
    "X-Ca-Key": key,
    "X-Ca-Nonce": nonce,
    "X-Ca-Timestamp": String(now),
    "X-Ca-Signature-Headers": "x-ca-key,x-ca-nonce,x-ca-timestamp",
    "X-Ca-Signature": btoa(String.fromCharCode(...mac)),
    userId,
  };
}

/** The RTSP address in a previewURLs answer: without its "[sms:...]" prefix, and never the VMS's own loopback. */
export function hikStreamUrl(url: unknown, base: string): string | null {
  const u = text(url, 1000).replace(/^\[[^\]]*\]/, "");
  if (!/^rtsps?:\/\//i.test(u)) return null;
  return u.replace(/^(rtsps?:\/\/)(127\.0\.0\.1|localhost)(?=[:/])/i, `$1${new URL(base).hostname}`);
}

/** HikCentral's web address is https or http on their own ports, or http on 8080 beside another web server. */
function hikBases(host: string): string[] {
  const bases = vmsBases(host, null);
  return bases.length === 2 && !/:\d+$/.test(host.trim()) ? [...bases, `${bases[1]}:8080`] : bases;
}

export async function readHikCentral(host: string, key: string, secret: string, userId: string, fetchFn: Fetch = fetch): Promise<VmsRead> {
  const user = userId || "admin";
  let reached = false;
  let lastError = "";
  const post = async (base: string, path: string, body: unknown) =>
    await fetchFn(`${base}${path}`, {
      method: "POST",
      headers: await hikHeaders(path, key, secret, user),
      body: JSON.stringify(body),
      signal: within(20_000),
    });
  const LIST = "/artemis/api/resource/v1/cameras";
  const PAGE = 500;
  for (const base of hikBases(host)) {
    const rows: Record<string, unknown>[] = [];
    let answered = false;
    for (let pageNo = 1; pageNo <= 40; pageNo++) {
      let res: Response;
      try {
        res = await post(base, LIST, { pageNo, pageSize: PAGE, bRecordSetting: 0 });
      } catch (e) {
        lastError = `Could not reach ${base} (${message(e)})`;
        break;
      }
      reached = true;
      const body = (await res.json().catch(() => null)) as { code?: unknown; msg?: unknown; data?: { total?: unknown; list?: unknown } } | null;
      // Not JSON: another web server, or HikCentral with its OpenAPI off.
      if (!body || typeof body !== "object" || body.code === undefined) break;
      answered = true;
      if (String(body.code) !== "0") {
        const why = text(body.msg, 200) || `code ${String(body.code)}`;
        throw new Error(res.status === 401 || res.status === 403 || /sign|key|auth/i.test(why)
          ? `HikCentral refused the partner key or secret (${why})`
          : `HikCentral answered: ${why}`);
      }
      const list = Array.isArray(body.data?.list) ? (body.data!.list as Record<string, unknown>[]) : [];
      rows.push(...list);
      if (list.length < PAGE || rows.length >= Number(body.data?.total ?? 0)) break;
    }
    if (!answered) continue;
    const cameras: VmsCamera[] = [];
    for (const r of rows) {
      const id = text(typeof r.cameraIndexCode === "number" ? String(r.cameraIndexCode) : r.cameraIndexCode, 64);
      if (!id) continue;
      const status = Number(r.status);
      cameras.push({
        id, name: text(r.cameraName, 100) || `Camera ${id}`, ip: null,
        online: status === 1 ? true : status === 2 ? false : null, vendor: "Hikvision", model: null,
      });
    }
    return {
      base,
      cameras: namedApart(cameras),
      streamLogin: false,
      stream: async (cam) => {
        const path = "/artemis/api/video/v1/cameras/previewURLs";
        // rtsp_s: an address any RTSP reader opens ("rtsp" is for Hikvision's own player).
        const res = await post(base, path, { cameraIndexCode: cam.id, streamType: 0, protocol: "rtsp_s", transmode: 1 });
        const body = (await res.json().catch(() => null)) as { code?: unknown; msg?: unknown; data?: { url?: unknown } } | null;
        const url = hikStreamUrl(body?.data?.url, base);
        if (!url) throw new Error(`HikCentral gave no video address (${text(body?.msg, 200) || `HTTP ${res.status}`})`);
        return url;
      },
    };
  }
  throw new Error(reached
    ? "HikCentral's OpenAPI does not answer there: turn it on in HikCentral (System, Third-Party Integration, Integrate via OpenAPI Gateway), or give its address with the port"
    : lastError || `Could not reach ${host}`);
}

// ── Milestone XProtect ──────────────────────────────────────

const MILESTONE_RTSP_PORT = 554;

export async function readMilestone(host: string, username: string, password: string, videoHost: string, fetchFn: Fetch = fetch): Promise<VmsRead> {
  let lastError = "";
  for (const base of vmsBases(host, null)) {
    let login: Response;
    try {
      login = await fetchFn(`${base}/API/IDP/connect/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "password", username, password, client_id: "GrantValidatorClient" }).toString(),
        signal: within(10_000),
      });
    } catch (e) {
      lastError = `Could not reach ${base} (${message(e)})`;
      continue;
    }
    const signed = (await login.json().catch(() => null)) as { access_token?: unknown; error?: unknown } | null;
    if (!login.ok) {
      // invalid_grant: a wrong login. Anything not JSON is not XProtect's sign-in.
      if (signed?.error) throw new Error("XProtect refused the username or password (use a basic user, not a Windows one)");
      lastError = `No XProtect sign-in at ${base} (it answered ${login.status}): is this the management server, with the API Gateway installed?`;
      continue;
    }
    const token = signed?.access_token;
    if (typeof token !== "string" || !token) throw new Error("XProtect gave no sign-in token");
    const res = await fetchFn(`${base}/api/rest/v1/cameras`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: within(20_000),
    });
    if (res.status === 401 || res.status === 403) throw new Error("That XProtect user may not read the cameras: give its role access to them");
    if (!res.ok) throw new Error(`XProtect answered ${res.status} for its cameras: is the API Gateway installed (2021 R2 or later)?`);
    const rows = ((await res.json().catch(() => null)) as { array?: unknown } | null)?.array;
    const cameras: VmsCamera[] = [];
    for (const r of Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []) {
      const id = bare(text(r.id, 100));
      if (!id || r.enabled === false) continue;
      cameras.push({ id, name: text(r.displayName, 100) || text(r.name, 100) || "XProtect camera", ip: null, online: null, vendor: "Milestone", model: null });
    }
    return {
      base,
      cameras: namedApart(cameras),
      streamLogin: true,
      stream: (cam) => Promise.resolve(rtspUrl(base, videoHost, MILESTONE_RTSP_PORT, `/live/${cam.id}`, username, password)),
    };
  }
  throw new Error(lastError || `Could not reach ${host}`);
}

// ── Genetec Security Center ─────────────────────────────────

const GENETEC_PORT = 4590;
const GENETEC_RTSP_PORT = 654;

interface GenetecAnswer {
  Rsp?: { Status?: unknown; Result?: unknown };
}

export async function readGenetec(host: string, username: string, password: string, appId: string, videoHost: string, fetchFn: Fetch = fetch): Promise<VmsRead> {
  // "user;application ID:password", in UTF-8.
  const login = btoa(String.fromCharCode(...new TextEncoder().encode(`${username};${appId}:${password}`)));
  const headers = { Authorization: `Basic ${login}`, Accept: "text/json" };
  const refused = "Security Center refused the login: check the user (a local one, allowed to log on using the SDK), the password and the application ID";
  let lastError = "";
  for (const root of vmsBases(host, GENETEC_PORT)) {
    const base = `${root}/WebSdk`;
    let hello: Response;
    try {
      hello = await fetchFn(`${base}/`, { headers, signal: within(15_000) });
    } catch (e) {
      lastError = `Could not reach ${root} (${message(e)})`;
      continue;
    }
    if (hello.status === 401 || hello.status === 403) throw new Error(refused);
    if (!hello.ok) {
      lastError = `No Web SDK at ${base} (it answered ${hello.status}): is the Web-based SDK role on?`;
      continue;
    }
    const ask = async (path: string): Promise<NonNullable<GenetecAnswer["Rsp"]>> => {
      const res = await fetchFn(`${base}${path}`, { headers, signal: within(20_000) });
      if (res.status === 401 || res.status === 403) throw new Error(refused);
      if (!res.ok) throw new Error(`Security Center answered ${res.status}`);
      return ((await res.json().catch(() => null)) as GenetecAnswer | null)?.Rsp ?? {};
    };
    const rowsOf = (r: { Result?: unknown }) => (Array.isArray(r.Result) ? (r.Result as Record<string, unknown>[]) : []);

    // A full page also carries the first row of the next one.
    const ids = new Map<string, string>();
    for (let page = 1; page <= 100; page++) {
      const r = await ask(`/report/EntityConfiguration?q=EntityTypes@Camera,Page=${page},PageSize=100,ReturnFields@Name`);
      for (const row of rowsOf(r)) {
        const id = bare(text(row.Guid, 100));
        if (id) ids.set(id, text(row.Name, 100) || ids.get(id) || "");
      }
      if (text(r.Status, 40) !== "TooManyResults") break;
    }
    const cameras = await each([...ids], 6, async ([id, name]): Promise<VmsCamera> => {
      // Older versions give no names in the list; none says which are online there.
      const r = await ask(`/entity?q=entity=${id},Name,IsOnline`).catch((): { Result?: unknown } => ({}));
      const one = (Array.isArray(r.Result) ? r.Result[0] : r.Result) as Record<string, unknown> | undefined;
      const on = one?.IsOnline;
      return {
        id, name: name || text(one?.Name, 100) || "Security Center camera", ip: null,
        online: on === true || on === "True" || on === "true" ? true : on === false || on === "False" || on === "false" ? false : null,
        vendor: "Genetec", model: null,
      };
    });

    // The Media Gateway role serves the video: its port, and whether it is there.
    let port = GENETEC_RTSP_PORT;
    let scheme = "rtsp";
    let note: string | undefined;
    if (!videoHost) {
      try {
        const roles = rowsOf(await ask("/report/EntityConfiguration?q=EntityTypeFilter.Add(Role,Fg==),ReturnFields@Name@Type,Page=1,PageSize=100"));
        const role = roles.map((r) => bare(text(r.Guid, 100))).find(Boolean);
        if (!role) note = "No Media Gateway role was found: add one with RTSP on in Config Tool, or the video cannot be read";
        else {
          const r = await ask(`/entity?q=entity=${role},ListenPort,UseRtsps`);
          const one = ((Array.isArray(r.Result) ? r.Result[0] : r.Result) ?? {}) as Record<string, unknown>;
          const p = Number(one.ListenPort);
          if (Number.isInteger(p) && p > 0 && p < 65536) port = p;
          if (one.UseRtsps === true || /^true$/i.test(String(one.UseRtsps))) scheme = "rtsps";
        }
      } catch {
        note = "The Media Gateway's settings could not be read: its usual port (654) is used";
      }
    }
    return {
      base: root,
      cameras: namedApart(cameras),
      note,
      streamLogin: true,
      stream: (cam) => Promise.resolve(rtspUrl(root, videoHost, port, `/${cam.id}/live`, username, password, scheme)),
    };
  }
  throw new Error(lastError || `Could not reach ${host}`);
}

/** Sign in to the VMS asked for and list its cameras. Throws a sentence for the user. */
export function readVms(ask: Pick<VmsRequest, "platform" | "host" | "username" | "password" | "appId" | "videoHost">, fetchFn: Fetch = fetch): Promise<VmsRead> {
  switch (ask.platform) {
    case "nx":
      return readNx(ask.host, ask.username, ask.password, fetchFn);
    case "hikcentral":
      return readHikCentral(ask.host, ask.username, ask.password, ask.appId, fetchFn);
    case "milestone":
      return readMilestone(ask.host, ask.username, ask.password, ask.videoHost, fetchFn);
    case "genetec":
      return readGenetec(ask.host, ask.username, ask.password, ask.appId, ask.videoHost, fetchFn);
  }
}
