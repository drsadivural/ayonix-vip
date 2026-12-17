/**
 * Live view through this server: the relay between the devices that reach
 * the cameras (gateways, AI boxes, NVRs) and the browsers that watch them.
 *
 * Nothing reaches a device from outside. Each keeps one socket open to the
 * relay (control); when somebody wants to watch one of its cameras it is
 * asked over that socket to send the camera's frames, which it does on a
 * socket of their own (ingest). The browser asks with its sign-in (viewer
 * start), then takes the frames on a third socket (viewer). When the last
 * viewer has gone, the device is asked to stop.
 *
 * It speaks the protocol the agent already speaks (gateway/service/relay,
 * cloudflare/relay-edge/README.md). A relay elsewhere cannot check a
 * self-hosted server's devices or sign-ins; this one checks them against
 * this server's own database. A frame, as the device sends it and the
 * browser takes it:
 *
 *     [u32 ts_ms LE][u32 seq LE][u16 fps LE][u16 codec_len LE][codec][JPEG]
 *
 * This file is the relay, with no I/O of its own: main.ts gives it sockets
 * and the database. Tested in src/test/relay.test.ts.
 */

/** WebSocket.OPEN */
export const OPEN = 1;

/** A WebSocket, as far as the relay uses one. */
export interface Sock {
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  readonly readyState: number;
  readonly bufferedAmount: number;
}

/** A device, from its token. */
export interface Device {
  gateway_id: string;
  tenant_id: string;
}

/** A signed-in user, from their access token. */
export interface User {
  user_id: string;
  tenant_id: string | null;
  platform_admin: boolean;
}

/** A camera, and the device that reaches it. */
export interface Camera {
  id: string;
  tenant_id: string;
  gateway_id: string | null;
}

export interface RelayDeps {
  /** The device a token belongs to; null for an unknown or revoked one. */
  device(token: string): Promise<Device | null>;
  /** The user an access token belongs to; null when it is not valid. */
  user(token: string): Promise<User | null>;
  camera(id: string): Promise<Camera | null>;
  /** Signs viewer tokens. Random per process: after a restart, viewers ask again. */
  secret: Uint8Array<ArrayBuffer>;
  now?: () => number;
  log?: (line: string) => void;
}

export type Status =
  | "idle" //             nobody is watching
  | "waiting_device" //   the device that reaches the camera is not connected
  | "starting" //         the device was asked; nothing from it yet
  | "rtsp_connected" //   the device has the camera's stream
  | "frames_decoded" //   frames are coming
  | "failed"; //          the device could not start it

export interface RelayError {
  code: string;
  message: string;
  at: number;
}

/** What the console shows (src/lib/relayClient.ts, RelayState). */
export interface Snapshot {
  camera_id: string;
  tenant_id: string | null;
  gateway_id: string | null;
  stream_session_id: string | null;
  status: Status;
  failover_stage: string;
  source_fps: number;
  last_frame_at: number;
  last_error: RelayError | null;
  viewers: number;
  device_connected: boolean;
}

/** What an HTTP route answers. */
export interface Reply {
  status: number;
  body: unknown;
}

/** A viewer token's contents. */
export interface Claims {
  camera_id: string;
  viewer_id: string;
  tenant_id: string;
  user_id: string;
  exp: number; // unix seconds
}

/** What a socket's owner calls with what arrives on it. */
export interface Handlers {
  message(data: string | ArrayBuffer | Uint8Array): void;
  close(): void;
}

/** The last viewer gone: the device is asked to stop after this. */
export const GRACE_MS = 10_000;
/** A viewer that was let in has this long to open its socket. */
export const RESERVE_MS = 30_000;
/** The device was asked and nothing came: ask again after this. */
export const ASK_AGAIN_MS = 15_000;
export const TOKEN_TTL_S = 60;
export const MAX_VIEWERS = 32;
/** A viewer this far behind misses frames until it catches up. */
export const MAX_BUFFERED = 1_000_000;
/** A new viewer is sent the camera's last frame if it is this fresh. */
export const FIRST_FRAME_MS = 3_000;
export const MAX_FRAME = 4 * 1024 * 1024;
/** Close codes the agent takes as final: it does not reconnect. */
export const CLOSE_REPLACED = 4000;
export const CLOSE_NO_VIEWERS = 4001;
export const CLOSE_REVOKED = 4003;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_RE = /^[A-Za-z0-9-]{1,64}$/;

/** Why a device could not start a camera, as the console says it. */
const START_ERRORS: Record<string, string> = {
  camera_not_found: "The device does not know this camera. Check that the camera is assigned to it.",
  no_rtsp_url: "The device has no stream address for this camera.",
  not_running: "The device is not reading this camera's stream yet.",
};

interface Control {
  sock: Sock;
  device: Device;
  token: string;
}

interface Viewer {
  sock: Sock;
  user_id: string;
  dropped: number;
}

interface Cam {
  camera_id: string;
  tenant_id: string | null;
  gateway_id: string | null;
  session: string | null;
  quality: "sub" | "main";
  status: Status;
  last_error: RelayError | null;
  asked_at: number;
  ingest: Sock | null;
  fps: number;
  frames: number;
  fps_since: number;
  last_frame_at: number;
  /** The newest frame, and the faces sent with it: a viewer who arrives
   *  while the camera is live sees it at once rather than at the next one. */
  last_frame: ArrayBuffer | Uint8Array | null;
  last_faces: string | null;
  viewers: Map<string, Viewer>;
  /** Viewers let in that have not opened their socket yet: id → until, user. */
  pending: Map<string, { until: number; user_id: string }>;
  stop_at: number | null;
}

const NOOP: Handlers = { message() {}, close() {} };

function safeClose(sock: Sock, code: number, reason: string): void {
  try {
    sock.close(code, reason);
  } catch {
    // already closed
  }
}

function utf8(s: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(s));
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Uint8Array<ArrayBuffer> {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

function byteLength(data: ArrayBuffer | Uint8Array): number {
  return data.byteLength;
}

export function canSee(user: User, camera: Camera): boolean {
  return user.platform_admin || (!!user.tenant_id && user.tenant_id === camera.tenant_id);
}

export class Relay {
  private controls = new Map<string, Control>();
  private cams = new Map<string, Cam>();
  private key: Promise<CryptoKey> | null = null;

  constructor(private deps: RelayDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private log(line: string): void {
    this.deps.log?.(line);
  }

  // ── devices ───────────────────────────────────────────────

  async authorizeDevice(token: string | null | undefined): Promise<Device | null> {
    if (!token || token.length > 512) return null;
    return await this.deps.device(token);
  }

  /** A device's control socket, open: it is asked for its cameras over this one. */
  attachControl(sock: Sock, device: Device, token: string): Handlers {
    const prev = this.controls.get(device.gateway_id);
    if (prev && prev.sock !== sock) safeClose(prev.sock, CLOSE_REPLACED, "replaced");
    this.controls.set(device.gateway_id, { sock, device, token });
    this.log(`device ${device.gateway_id}: connected`);
    // Somebody is already waiting on one of its cameras: it reconnected, or
    // this relay restarted under them.
    for (const cam of this.cams.values()) {
      if (cam.gateway_id === device.gateway_id && this.wanted(cam) && !cam.ingest) this.ask(cam, false);
    }
    return {
      message: (data) => this.controlMessage(device.gateway_id, sock, data),
      close: () => this.detachControl(device.gateway_id, sock),
    };
  }

  private controlMessage(gatewayId: string, sock: Sock, data: string | ArrayBuffer | Uint8Array): void {
    const control = this.controls.get(gatewayId);
    if (!control || control.sock !== sock || typeof data !== "string" || data.length > 65_536) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    // The answer to STREAM_START: a camera it could not start.
    if (msg?.type === "STREAM_RESULT" && typeof msg.camera_id === "string" && msg.ok === false) {
      const cam = this.cams.get(msg.camera_id);
      if (!cam || cam.gateway_id !== gatewayId || (msg.session_id && msg.session_id !== cam.session)) return;
      const code = String(msg.error || "start_failed").slice(0, 64);
      const message = String(msg.message || START_ERRORS[code] || "The device could not start this camera.").slice(
        0,
        300,
      );
      this.setStatus(cam, "failed", { code, message });
    }
  }

  private detachControl(gatewayId: string, sock: Sock): void {
    const control = this.controls.get(gatewayId);
    if (!control || control.sock !== sock) return;
    this.controls.delete(gatewayId);
    this.log(`device ${gatewayId}: disconnected`);
    for (const cam of this.cams.values()) {
      if (cam.gateway_id === gatewayId && this.wanted(cam) && !cam.ingest) {
        this.setStatus(cam, "waiting_device", this.offline());
      }
    }
  }

  /** May this device send this camera's frames? Only the one that hosts it. */
  async authorizeIngest(
    token: string | null | undefined,
    cameraId: string,
    sessionId: string,
  ): Promise<{ device: Device; camera: Camera } | Reply> {
    if (!UUID_RE.test(cameraId) || !SESSION_RE.test(sessionId)) {
      return { status: 400, body: { error: "camera_id and session_id required" } };
    }
    const device = await this.authorizeDevice(token);
    if (!device) return { status: 401, body: { error: "unauthorized" } };
    const camera = await this.deps.camera(cameraId);
    if (!camera || camera.tenant_id !== device.tenant_id || camera.gateway_id !== device.gateway_id) {
      return { status: 403, body: { error: "This device does not host that camera" } };
    }
    return { device, camera };
  }

  /** A camera's frames, from the device that hosts it. */
  attachIngest(sock: Sock, camera: Camera, sessionId: string): Handlers {
    const cam = this.state(camera);
    if (!this.wanted(cam)) {
      // Everybody left while it was starting.
      safeClose(sock, CLOSE_NO_VIEWERS, "no viewers");
      if (cam.gateway_id) {
        this.send(cam.gateway_id, { type: "STREAM_STOP", camera_id: cam.camera_id, session_id: sessionId });
      }
      return NOOP;
    }
    if (cam.ingest && cam.ingest !== sock) safeClose(cam.ingest, CLOSE_REPLACED, "replaced");
    cam.ingest = sock;
    cam.session = sessionId;
    cam.frames = 0;
    cam.fps_since = this.now();
    if (cam.status !== "frames_decoded" && cam.status !== "rtsp_connected") this.setStatus(cam, "starting", null);
    return {
      message: (data) => this.ingestMessage(cam, sock, data),
      close: () => this.detachIngest(cam, sock),
    };
  }

  private ingestMessage(cam: Cam, sock: Sock, data: string | ArrayBuffer | Uint8Array): void {
    if (cam.ingest !== sock) return;
    if (typeof data === "string") {
      if (data.length > 65_536) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg?.type === "status" && (msg.status === "rtsp_connected" || msg.status === "frames_decoded")) {
        if (cam.status !== "frames_decoded") this.setStatus(cam, msg.status, null);
      } else if (msg?.type === "error") {
        this.setStatus(cam, cam.status, {
          code: String(msg.code || "error").slice(0, 64),
          message: String(msg.message || "").slice(0, 300),
        });
      } else if (msg?.type === "faces") {
        // The faces in the frame that follows (an AI box's camera): passed
        // on as they came, to whoever gets that frame.
        cam.last_faces = data;
        this.fanOut(cam, data);
      }
      return;
    }
    const size = byteLength(data);
    if (size < 12 || size > MAX_FRAME) return;
    const now = this.now();
    cam.last_frame_at = now;
    cam.last_frame = data;
    cam.frames++;
    if (now - cam.fps_since >= 1000) {
      cam.fps = Math.round((cam.frames * 1000) / (now - cam.fps_since));
      cam.frames = 0;
      cam.fps_since = now;
    }
    if (cam.status !== "frames_decoded") this.setStatus(cam, "frames_decoded", null);
    this.fanOut(cam, data);
  }

  /** To every viewer that keeps up; one too far behind misses this one. */
  private fanOut(cam: Cam, data: string | ArrayBuffer | Uint8Array): void {
    for (const v of cam.viewers.values()) {
      if (v.sock.readyState !== OPEN) continue;
      if (v.sock.bufferedAmount > MAX_BUFFERED) {
        if (typeof data !== "string") v.dropped++;
        continue;
      }
      try {
        v.sock.send(data);
      } catch {
        // its close event removes it
      }
    }
  }

  private detachIngest(cam: Cam, sock: Sock): void {
    if (cam.ingest !== sock) return;
    cam.ingest = null;
    cam.fps = 0;
    cam.last_frame = null;
    cam.last_faces = null;
    if (!this.wanted(cam)) {
      this.setStatus(cam, "idle", null);
      return;
    }
    // The device reconnects it by itself; ask again only if it does not.
    cam.asked_at = this.now();
    const connected = !!cam.gateway_id && this.controls.has(cam.gateway_id);
    this.setStatus(cam, connected ? "starting" : "waiting_device", connected ? undefined : this.offline());
  }

  // ── viewers ───────────────────────────────────────────────

  private async signedIn(bearer: string | null | undefined): Promise<User | null> {
    const token = (bearer ?? "").replace(/^Bearer\s+/i, "");
    if (!token || token.length > 8192) return null;
    return await this.deps.user(token);
  }

  /** POST /v1/viewer/start {camera_id, quality}: let a viewer in, and start the camera if it is the first. */
  async startViewer(bearer: string | null | undefined, body: unknown): Promise<Reply> {
    const user = await this.signedIn(bearer);
    if (!user) return { status: 401, body: { error: "unauthorized" } };
    const b = (body ?? {}) as Record<string, unknown>;
    const cameraId = typeof b.camera_id === "string" ? b.camera_id : "";
    if (!UUID_RE.test(cameraId)) return { status: 400, body: { error: "camera_id required" } };
    const camera = await this.deps.camera(cameraId);
    if (!camera) return { status: 404, body: { error: "camera_not_found" } };
    if (!canSee(user, camera)) return { status: 403, body: { error: "forbidden" } };
    if (!camera.gateway_id) {
      return {
        status: 409,
        body: {
          error: "This camera is not on a gateway or AI box: live view comes through the device that reaches it",
        },
      };
    }
    const cam = this.state(camera);
    if (cam.viewers.size + cam.pending.size >= MAX_VIEWERS) {
      return { status: 429, body: { error: "Too many people are watching this camera" } };
    }
    const first = !this.wanted(cam);
    const now = this.now();
    const viewerId = crypto.randomUUID();
    if (first) cam.quality = b.quality === "sub" ? "sub" : "main";
    cam.pending.set(viewerId, { until: now + RESERVE_MS, user_id: user.user_id });
    cam.stop_at = null;
    if (!cam.ingest && (first || cam.status === "idle" || cam.status === "failed" || cam.status === "waiting_device")) {
      this.ask(cam, true);
    }
    const token = await this.sign({
      camera_id: cameraId,
      viewer_id: viewerId,
      tenant_id: camera.tenant_id,
      user_id: user.user_id,
      exp: Math.floor(now / 1000) + TOKEN_TTL_S,
    });
    return {
      status: 200,
      body: {
        viewer_session_id: viewerId,
        stream_session_id: cam.session,
        stream_token: token,
        ws_path: `/v1/viewer/stream?camera_id=${cameraId}&token=${encodeURIComponent(token)}`,
        first_viewer: first,
      },
    };
  }

  /** The viewer socket's token: for this camera, unexpired, and let in by startViewer. */
  async authorizeViewer(token: string | null | undefined, cameraId: string): Promise<Claims | null> {
    const claims = await this.verify(token ?? "");
    if (!claims || claims.camera_id !== cameraId) return null;
    const cam = this.cams.get(cameraId);
    if (!cam || !cam.pending.has(claims.viewer_id)) return null;
    return claims;
  }

  attachViewer(sock: Sock, claims: Claims): Handlers {
    const cam = this.cams.get(claims.camera_id);
    if (!cam || !cam.pending.delete(claims.viewer_id)) {
      safeClose(sock, 1008, "not let in");
      return NOOP;
    }
    cam.viewers.set(claims.viewer_id, { sock, user_id: claims.user_id, dropped: 0 });
    cam.stop_at = null;
    try {
      sock.send(JSON.stringify({ type: "hello", state: this.snapshot(cam) }));
      // Already live: the newest frame now, not at the camera's next one.
      if (cam.ingest && cam.last_frame && this.now() - cam.last_frame_at <= FIRST_FRAME_MS) {
        if (cam.last_faces) sock.send(cam.last_faces);
        sock.send(cam.last_frame);
      }
    } catch {
      // its close event removes it
    }
    if (!cam.ingest && (cam.status === "idle" || cam.status === "failed")) this.ask(cam, true);
    return {
      message() {},
      close: () => this.removeViewer(cam, claims.viewer_id, sock),
    };
  }

  private removeViewer(cam: Cam, viewerId: string, sock: Sock): void {
    const v = cam.viewers.get(viewerId);
    if (v && v.sock === sock) cam.viewers.delete(viewerId);
  }

  /** POST /v1/viewer/stop {viewer_session_id, camera_id}: one of the caller's own viewers. */
  async stopViewer(bearer: string | null | undefined, body: unknown): Promise<Reply> {
    const user = await this.signedIn(bearer);
    if (!user) return { status: 401, body: { error: "unauthorized" } };
    const b = (body ?? {}) as Record<string, unknown>;
    const viewerId = typeof b.viewer_session_id === "string" ? b.viewer_session_id : "";
    const cameraId = typeof b.camera_id === "string" ? b.camera_id : "";
    const cams = cameraId ? [this.cams.get(cameraId)] : [...this.cams.values()];
    for (const cam of cams) {
      if (!cam) continue;
      const pending = cam.pending.get(viewerId);
      if (pending && pending.user_id === user.user_id) cam.pending.delete(viewerId);
      const v = cam.viewers.get(viewerId);
      if (v && v.user_id === user.user_id) {
        cam.viewers.delete(viewerId);
        safeClose(v.sock, 1000, "stopped");
      }
    }
    return { status: 200, body: { ok: true } };
  }

  /** GET /v1/viewer/status?camera_id= */
  async status(bearer: string | null | undefined, cameraId: string): Promise<Reply> {
    const user = await this.signedIn(bearer);
    if (!user) return { status: 401, body: { error: "unauthorized" } };
    if (!UUID_RE.test(cameraId)) return { status: 400, body: { error: "camera_id required" } };
    const camera = await this.deps.camera(cameraId);
    if (!camera) return { status: 404, body: { error: "camera_not_found" } };
    if (!canSee(user, camera)) return { status: 403, body: { error: "forbidden" } };
    const cam = this.cams.get(cameraId);
    if (cam) return { status: 200, body: this.snapshot(cam) };
    return {
      status: 200,
      body: {
        camera_id: camera.id,
        tenant_id: camera.tenant_id,
        gateway_id: camera.gateway_id,
        stream_session_id: null,
        status: "idle",
        failover_stage: "main",
        source_fps: 0,
        last_frame_at: 0,
        last_error: null,
        viewers: 0,
        device_connected: !!camera.gateway_id && this.controls.has(camera.gateway_id),
      } satisfies Snapshot,
    };
  }

  // ── housekeeping ──────────────────────────────────────────

  /** Every second: viewers that never came, stops after the grace, starts nobody answered. */
  tick(): void {
    const now = this.now();
    for (const cam of [...this.cams.values()]) {
      for (const [id, p] of cam.pending) if (p.until <= now) cam.pending.delete(id);
      if (this.wanted(cam)) {
        cam.stop_at = null;
        // Nothing came: the device may have missed the request, or could not
        // start the camera yet (it was only just given it, say).
        if (!cam.ingest && cam.gateway_id && this.controls.has(cam.gateway_id) && now - cam.asked_at >= ASK_AGAIN_MS) {
          this.ask(cam, false);
        }
        continue;
      }
      if (cam.ingest || (cam.status !== "idle" && cam.session)) {
        if (cam.stop_at === null) cam.stop_at = now + GRACE_MS;
        else if (now >= cam.stop_at) this.stop(cam);
        continue;
      }
      this.cams.delete(cam.camera_id);
    }
  }

  /** Every minute: a device revoked since it connected loses its sockets. */
  async recheckDevices(): Promise<void> {
    for (const [gatewayId, control] of [...this.controls]) {
      let still: Device | null;
      try {
        still = await this.deps.device(control.token);
      } catch {
        continue; // the database is unreachable: no verdict
      }
      if (still && still.gateway_id === gatewayId) continue;
      this.log(`device ${gatewayId}: revoked; closing its sockets`);
      safeClose(control.sock, CLOSE_REVOKED, "revoked");
      this.detachControl(gatewayId, control.sock);
      for (const cam of this.cams.values()) {
        if (cam.gateway_id === gatewayId && cam.ingest) {
          const ingest = cam.ingest;
          safeClose(ingest, CLOSE_REVOKED, "revoked");
          this.detachIngest(cam, ingest);
        }
      }
    }
  }

  counts(): { devices: number; cameras: number; viewers: number } {
    let viewers = 0;
    for (const cam of this.cams.values()) viewers += cam.viewers.size;
    return { devices: this.controls.size, cameras: this.cams.size, viewers };
  }

  // ── helpers ───────────────────────────────────────────────

  private wanted(cam: Cam): boolean {
    return cam.viewers.size > 0 || cam.pending.size > 0;
  }

  private offline(): { code: string; message: string } {
    return { code: "device_offline", message: "The device that reaches this camera is not connected to the server." };
  }

  /** The camera's state, with the device and company the database has now. */
  private state(camera: Camera): Cam {
    let cam = this.cams.get(camera.id);
    if (!cam) {
      cam = {
        camera_id: camera.id,
        tenant_id: camera.tenant_id,
        gateway_id: camera.gateway_id,
        session: null,
        quality: "main",
        status: "idle",
        last_error: null,
        asked_at: 0,
        ingest: null,
        fps: 0,
        frames: 0,
        fps_since: 0,
        last_frame_at: 0,
        last_frame: null,
        last_faces: null,
        viewers: new Map(),
        pending: new Map(),
        stop_at: null,
      };
      this.cams.set(camera.id, cam);
    } else if (cam.gateway_id !== camera.gateway_id) {
      // Moved to another device: what the old one sends is no longer wanted.
      if (cam.gateway_id && cam.session) {
        this.send(cam.gateway_id, { type: "STREAM_STOP", camera_id: cam.camera_id, session_id: cam.session });
      }
      if (cam.ingest) safeClose(cam.ingest, CLOSE_REPLACED, "moved");
      cam.ingest = null;
      cam.session = null;
      cam.status = "idle";
    }
    cam.gateway_id = camera.gateway_id;
    cam.tenant_id = camera.tenant_id;
    return cam;
  }

  /** Ask the device for the camera's frames: on a new session, or again on the same one. */
  private ask(cam: Cam, fresh: boolean): void {
    if (fresh && cam.session && cam.gateway_id) {
      this.send(cam.gateway_id, { type: "STREAM_STOP", camera_id: cam.camera_id, session_id: cam.session });
    }
    if (fresh || !cam.session) cam.session = crypto.randomUUID();
    cam.asked_at = this.now();
    const sent = !!cam.gateway_id && this.send(cam.gateway_id, {
      type: "STREAM_START",
      camera_id: cam.camera_id,
      session_id: cam.session,
      quality: cam.quality,
    });
    // Asking again keeps what the device said went wrong on show until it
    // works; that it was not connected is over once it is asked.
    if (sent) this.setStatus(cam, "starting", fresh || cam.last_error?.code === "device_offline" ? null : undefined);
    else this.setStatus(cam, "waiting_device", this.offline());
  }

  private stop(cam: Cam): void {
    if (cam.gateway_id && cam.session) {
      this.send(cam.gateway_id, { type: "STREAM_STOP", camera_id: cam.camera_id, session_id: cam.session });
    }
    if (cam.ingest) safeClose(cam.ingest, CLOSE_NO_VIEWERS, "no viewers");
    cam.ingest = null;
    cam.session = null;
    cam.stop_at = null;
    cam.fps = 0;
    this.setStatus(cam, "idle", null);
  }

  private send(gatewayId: string, msg: Record<string, unknown>): boolean {
    const control = this.controls.get(gatewayId);
    if (!control || control.sock.readyState !== OPEN) return false;
    try {
      control.sock.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  /** `error`: undefined keeps the last one, null clears it. Viewers hear of any change. */
  private setStatus(cam: Cam, status: Status, error: { code: string; message: string } | null | undefined): void {
    const before = JSON.stringify([cam.status, cam.last_error?.code, cam.last_error?.message]);
    cam.status = status;
    if (error !== undefined) cam.last_error = error ? { ...error, at: this.now() } : null;
    if (before === JSON.stringify([cam.status, cam.last_error?.code, cam.last_error?.message])) return;
    const msg = JSON.stringify({ type: "state", state: this.snapshot(cam) });
    for (const v of cam.viewers.values()) {
      try {
        if (v.sock.readyState === OPEN) v.sock.send(msg);
      } catch {
        // its close event removes it
      }
    }
  }

  snapshot(cam: Cam): Snapshot {
    return {
      camera_id: cam.camera_id,
      tenant_id: cam.tenant_id,
      gateway_id: cam.gateway_id,
      stream_session_id: cam.session,
      status: cam.status,
      failover_stage: "main",
      source_fps: cam.fps,
      last_frame_at: cam.last_frame_at,
      last_error: cam.last_error,
      viewers: cam.viewers.size,
      device_connected: !!cam.gateway_id && this.controls.has(cam.gateway_id),
    };
  }

  // ── viewer tokens ─────────────────────────────────────────

  private hmac(): Promise<CryptoKey> {
    this.key ??= crypto.subtle.importKey("raw", this.deps.secret, { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
      "verify",
    ]);
    return this.key;
  }

  async sign(claims: Claims): Promise<string> {
    const body = b64url(utf8(JSON.stringify(claims)));
    const sig = await crypto.subtle.sign("HMAC", await this.hmac(), utf8(body));
    return `${body}.${b64url(new Uint8Array(sig))}`;
  }

  async verify(token: string): Promise<Claims | null> {
    const parts = token.split(".");
    if (parts.length !== 2 || token.length > 2048) return null;
    try {
      const ok = await crypto.subtle.verify("HMAC", await this.hmac(), unb64url(parts[1]), utf8(parts[0]));
      if (!ok) return null;
      const claims = JSON.parse(new TextDecoder().decode(unb64url(parts[0]))) as Claims;
      if (typeof claims?.exp !== "number" || claims.exp * 1000 <= this.now()) return null;
      return claims;
    } catch {
      return null;
    }
  }
}
