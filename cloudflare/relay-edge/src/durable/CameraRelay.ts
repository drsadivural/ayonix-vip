/**
 * CameraRelay Durable Object — one instance per camera_id. Holds:
 *   - a single ingest WebSocket from the gateway (binary JPEG frames)
 *   - N viewer WebSockets (browsers)
 *   - a control hook back to the Worker so it can route STREAM_START/STOP
 *     commands to the gateway over its own control WS (kept by Worker).
 *
 * Frame format pushed by the gateway is a single binary message:
 *   [u32 ts_ms LE][u32 seq LE][u16 fps LE][u16 codec_len LE][codec utf8][JPEG bytes]
 * Viewers receive it byte-for-byte; the browser parses the same header.
 */
import { dbUpdate, audit, type DbEnv } from "../db";

export interface RelayEnv extends DbEnv {
  RELAY_JWT_SECRET: string;
}

interface ViewerEntry {
  ws: WebSocket;
  viewer_session_id: string;
  user_id: string;
  started_at: number;
  bytes_sent: number;
  frames_sent: number;
}

export class CameraRelay {
  state: DurableObjectState;
  env: RelayEnv;
  ingest: WebSocket | null = null;
  ingestGatewayId: string | null = null;
  cameraId: string | null = null;
  tenantId: string | null = null;
  streamSessionId: string | null = null;
  status: "idle" | "starting" | "rtsp_connected" | "frames_decoded" | "failed" | "stopping" = "idle";
  failoverStage: string = "main";
  sourceFps = 0;
  lastFrameAt = 0;
  lastError: { code: string; message: string; at: number } | null = null;
  viewers = new Map<string, ViewerEntry>();

  constructor(state: DurableObjectState, env: RelayEnv) {
    this.state = state; this.env = env;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const upgrade = req.headers.get("upgrade");
    if (upgrade !== "websocket") {
      if (url.pathname === "/state") return Response.json(this.snapshot());
      return new Response("expected websocket", { status: 426 });
    }
    if (url.pathname.startsWith("/ingest")) return this.handleIngest(req, url);
    if (url.pathname.startsWith("/viewer")) return this.handleViewer(req, url);
    return new Response("not found", { status: 404 });
  }

  snapshot() {
    return {
      camera_id: this.cameraId, tenant_id: this.tenantId, gateway_id: this.ingestGatewayId,
      stream_session_id: this.streamSessionId, status: this.status,
      failover_stage: this.failoverStage, source_fps: this.sourceFps,
      last_frame_at: this.lastFrameAt, last_error: this.lastError,
      viewers: this.viewers.size,
    };
  }

  // ───── Ingest (gateway → DO) ─────
  async handleIngest(req: Request, url: URL): Promise<Response> {
    const camera_id = url.searchParams.get("camera_id");
    const gateway_id = url.searchParams.get("gateway_id");
    const tenant_id = url.searchParams.get("tenant_id");
    const session_id = url.searchParams.get("session_id");
    if (!camera_id || !gateway_id || !tenant_id || !session_id) {
      return new Response("missing params", { status: 400 });
    }
    if (this.ingest) {
      try { this.ingest.close(1000, "replaced"); } catch {}
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    server.accept();
    this.ingest = server;
    this.ingestGatewayId = gateway_id;
    this.cameraId = camera_id;
    this.tenantId = tenant_id;
    this.streamSessionId = session_id;
    this.status = "starting";

    let frameCount = 0;
    let lastFpsTick = Date.now();

    server.addEventListener("message", (ev) => {
      const data = ev.data;
      if (typeof data === "string") {
        // Control message from gateway: status updates, errors.
        try {
          const msg = JSON.parse(data);
          if (msg.type === "status") this.handleStatus(msg);
          if (msg.type === "error") this.handleError(msg);
        } catch {}
        return;
      }
      // Binary JPEG frame — fan out.
      const buf = data as ArrayBuffer;
      this.lastFrameAt = Date.now();
      if (this.status !== "frames_decoded") this.status = "frames_decoded";
      frameCount++;
      const now = Date.now();
      if (now - lastFpsTick >= 1000) {
        this.sourceFps = Math.round(frameCount * 1000 / (now - lastFpsTick));
        frameCount = 0; lastFpsTick = now;
      }
      for (const [vid, v] of this.viewers) {
        try {
          if (v.ws.readyState === 1) {
            // bufferedAmount backpressure — drop frame for this viewer if behind.
            // @ts-ignore Cloudflare WS supports bufferedAmount
            if ((v.ws as any).bufferedAmount && (v.ws as any).bufferedAmount > 1_000_000) continue;
            v.ws.send(buf);
            v.bytes_sent += buf.byteLength;
            v.frames_sent++;
          }
        } catch { this.removeViewer(vid); }
      }
    });

    server.addEventListener("close", async () => {
      if (this.ingest === server) {
        this.ingest = null;
        this.status = "idle";
        await dbUpdate(this.env, "camera_stream_sessions",
          `id=eq.${session_id}`, { status: "stopped", ended_at: new Date().toISOString() });
      }
    });
    server.addEventListener("error", () => { /* close will fire */ });

    await dbUpdate(this.env, "camera_stream_sessions",
      `id=eq.${session_id}`, { status: "starting", do_id: this.state.id.toString(), transport: "mjpeg-ws" });
    return new Response(null, { status: 101, webSocket: client });
  }

  async handleStatus(msg: any) {
    if (msg.status) this.status = msg.status;
    if (msg.failover_stage) this.failoverStage = msg.failover_stage;
    if (this.streamSessionId) {
      const patch: any = { status: msg.status };
      if (msg.codec) patch.codec = msg.codec;
      if (msg.fps != null) patch.fps = msg.fps;
      if (msg.bitrate_kbps != null) patch.bitrate_kbps = msg.bitrate_kbps;
      if (msg.failover_stage) patch.failover_stage = msg.failover_stage;
      await dbUpdate(this.env, "camera_stream_sessions", `id=eq.${this.streamSessionId}`, patch);
    }
  }
  async handleError(msg: any) {
    this.lastError = { code: msg.code || "unknown", message: msg.message || "", at: Date.now() };
    if (this.tenantId && this.cameraId) {
      await audit(this.env, {
        tenant_id: this.tenantId, gateway_id: this.ingestGatewayId,
        camera_id: this.cameraId, action: "stream_error", outcome: "error",
        metadata: { code: msg.code, message: msg.message },
      });
    }
  }

  // ───── Viewer (browser → DO) ─────
  async handleViewer(req: Request, url: URL): Promise<Response> {
    const viewer_session_id = url.searchParams.get("session") || crypto.randomUUID();
    const user_id = url.searchParams.get("user") || "";
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    server.accept();

    const entry: ViewerEntry = {
      ws: server, viewer_session_id, user_id,
      started_at: Date.now(), bytes_sent: 0, frames_sent: 0,
    };
    this.viewers.set(viewer_session_id, entry);

    // Send hello with current state so client can render diagnostics immediately.
    try { server.send(JSON.stringify({ type: "hello", state: this.snapshot() })); } catch {}

    server.addEventListener("close", () => this.removeViewer(viewer_session_id));
    server.addEventListener("error", () => this.removeViewer(viewer_session_id));

    return new Response(null, { status: 101, webSocket: client });
  }

  removeViewer(id: string) {
    const v = this.viewers.get(id);
    if (!v) return;
    this.viewers.delete(id);
    // Persist final usage.
    void dbUpdate(this.env, "relay_viewer_sessions", `id=eq.${id}`, {
      ended_at: new Date().toISOString(),
      bytes_sent: v.bytes_sent, frames_sent: v.frames_sent,
    });
  }

  /** Called by Worker via fetch when a viewer joins/leaves so we can decide
   * whether to ask the gateway to STREAM_START / STREAM_STOP. */
  get viewerCount(): number { return this.viewers.size; }
}