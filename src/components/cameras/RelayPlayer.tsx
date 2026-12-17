import { useEffect, useRef, useState } from "react";
import { Loader2, WifiOff, AlertTriangle, Radio, Activity, RefreshCcw, Settings2, ScanFace } from "lucide-react";
import {
  startViewer, stopViewer, fetchRelayState, openViewerSocket, decodeFrame, frameLatency, parseFaces, drawFaces,
  getRelayWorkerUrl, type FrameFaces, type RelayState,
} from "@/lib/relayClient";
import type { CameraRow } from "@/hooks/useCameras";
import { LatestFrameRenderer } from "@/lib/frameRenderer";

/**
 * RelayPlayer — live view through the relay.
 *
 * Opens a binary WebSocket to the relay (the server's own, or the hosted
 * service's Cloudflare Worker), which fans out JPEG frames from the gateway
 * or AI box that reaches the camera. Frames are drawn on a <canvas> by a
 * LatestFrameRenderer: one decode at a time, always of the newest frame, on
 * the screen's refresh, so the picture keeps the camera's pace and never
 * falls behind. A camera on an AI box also sends the faces in each frame:
 * their boxes are drawn over it, with who each is once recognised.
 *
 * Per-frame numbers (fps, age, drops) are kept in refs and shown once a
 * second: setting React state for every frame re-rendered the player 25
 * times a second for nothing.
 */
export function RelayPlayer({ cam, quality = "main", showStatusPanel = false }: {
  cam: CameraRow;
  quality?: "sub" | "main";
  showStatusPanel?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [phase, setPhase] = useState<"connecting" | "waiting" | "live" | "error">("connecting");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [browserFps, setBrowserFps] = useState(0);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [drops, setDrops] = useState(0);
  const [reconnects, setReconnects] = useState(0);
  const [state, setState] = useState<RelayState | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [diagOpen, setDiagOpen] = useState(false);

  const [showFaces, setShowFaces] = useState(true);
  const [hasFaces, setHasFaces] = useState(false);

  const sessionRef = useRef<{ id: string; cam: string } | null>(null);
  const facesRef = useRef<FrameFaces | null>(null);
  const showFacesRef = useRef(true);
  showFacesRef.current = showFaces;
  const lastSeqRef = useRef(0);
  const latencyRef = useRef<number | null>(null);
  const dropsRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let socket: WebSocket | null = null;
    let stateTimer: ReturnType<typeof setInterval> | null = null;
    let fpsTimer: ReturnType<typeof setInterval> | null = null;
    let isLive = false;
    let sawFaces = false;
    lastSeqRef.current = 0;
    latencyRef.current = null;
    dropsRef.current = 0;
    const renderer = new LatestFrameRenderer((bmp, frame) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (canvas.width !== bmp.width) canvas.width = bmp.width;
      if (canvas.height !== bmp.height) canvas.height = bmp.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(bmp, 0, 0);
      if (frame.faces && showFacesRef.current) drawFaces(ctx, frame.faces, canvas.width, canvas.height);
      if (!isLive) {
        isLive = true;
        setPhase("live");
      }
    });
    const onVisible = () => renderer.resume();
    document.addEventListener("visibilitychange", onVisible);

    (async () => {
      try {
        setPhase("connecting");
        const r = await startViewer(cam.id, quality);
        if (cancelled) { stopViewer(r.viewer_session_id, cam.id); return; }
        sessionRef.current = { id: r.viewer_session_id, cam: cam.id };
        setPhase("waiting");

        socket = openViewerSocket(r.ws_path);
        socket.binaryType = "arraybuffer";

        socket.onmessage = (ev) => {
          if (typeof ev.data === "string") {
            try {
              const msg = JSON.parse(ev.data);
              if ((msg.type === "hello" || msg.type === "state") && msg.state) setState(msg.state);
              else if (msg.type === "faces") {
                facesRef.current = parseFaces(msg);
                if (facesRef.current && !sawFaces) {
                  sawFaces = true;
                  setHasFaces(true);
                }
              }
            } catch {}
            return;
          }
          const frame = decodeFrame(ev.data as ArrayBuffer);
          if (!frame) return;
          const gap = frame.seq - lastSeqRef.current - 1;
          // Frames the relay or the network skipped (a restarted stream counts from 1 again).
          if (lastSeqRef.current !== 0 && gap > 0 && gap < 10_000) dropsRef.current += gap;
          lastSeqRef.current = frame.seq;
          latencyRef.current = frameLatency(frame.ts_ms);
          // The faces sent ahead of this frame (or of one just before it).
          const faces = facesRef.current;
          renderer.push({
            seq: frame.seq,
            tsMs: frame.ts_ms,
            jpeg: frame.jpeg,
            faces: faces && frame.seq - faces.seq >= 0 && frame.seq - faces.seq <= 2 ? faces : null,
          });
        };
        socket.onclose = (ev) => {
          if (cancelled) return;
          setReconnects(c => c + 1);
          setPhase("error");
          setErrorMsg(ev.reason || `WS closed (${ev.code})`);
          setTimeout(() => { if (!cancelled) setReloadKey(k => k + 1); }, 2000);
        };
        socket.onerror = () => {
          if (cancelled) return;
          setErrorMsg("Relay socket error");
        };

        const refresh = async () => {
          const st = await fetchRelayState(cam.id);
          if (!cancelled && st) setState(st);
        };
        refresh();
        stateTimer = setInterval(refresh, 5000);
        let drawnBefore = 0;
        let tick = performance.now();
        fpsTimer = setInterval(() => {
          const now = performance.now();
          const dt = (now - tick) / 1000;
          if (dt > 0) setBrowserFps(Math.round((renderer.drawn - drawnBefore) / dt));
          drawnBefore = renderer.drawn;
          tick = now;
          setLatencyMs(latencyRef.current);
          setDrops(dropsRef.current);
        }, 1000);
      } catch (e) {
        if (!cancelled) {
          setPhase("error");
          setErrorMsg((e as Error).message || "Relay unavailable");
        }
      }
    })();

    return () => {
      cancelled = true;
      renderer.close();
      document.removeEventListener("visibilitychange", onVisible);
      if (socket) try { socket.close(1000, "client_unmount"); } catch {}
      if (stateTimer) clearInterval(stateTimer);
      if (fpsTimer) clearInterval(fpsTimer);
      const s = sessionRef.current;
      if (s) stopViewer(s.id, s.cam);
    };
  }, [cam.id, quality, reloadKey]);

  const live = phase === "live";
  // What it is waiting for, as the relay tells it.
  const waitingFor =
    state?.status === "waiting_device" || state?.device_connected === false
      ? "The gateway or AI box that reaches this camera is not connected to the server"
      : state?.last_error?.message
        ? state.last_error.message
        : state?.status === "starting"
          ? "Starting the camera…"
          : "Waiting for first frame…";
  const relayHost = (() => {
    try {
      const u = new URL(getRelayWorkerUrl());
      return u.host === window.location.host ? "this server" : u.host;
    } catch {
      return "relay";
    }
  })();

  return (
    <div className="relative w-full h-full bg-background overflow-hidden">
      <canvas ref={canvasRef} className="w-full h-full object-contain" />
      {!live && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 pointer-events-none">
          {phase === "error" ? (
            <>
              <WifiOff className="w-8 h-8 text-destructive/60" strokeWidth={1.2} />
              <span className="text-xs text-destructive/80 max-w-[80%] text-center">
                {errorMsg || "Stream unavailable"}
              </span>
            </>
          ) : (
            <>
              <Loader2 className="w-6 h-6 text-primary animate-spin" strokeWidth={1.2} />
              <span className="text-xs text-muted-foreground max-w-[80%] text-center">
                {phase === "connecting" ? "Authorising relay…" : waitingFor}
              </span>
            </>
          )}
        </div>
      )}

      {/* Live + FPS pill */}
      <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2 py-0.5 rounded bg-background/70 backdrop-blur">
        <Radio className={`w-3 h-3 ${live ? "text-success animate-pulse" : "text-muted-foreground"}`} strokeWidth={1.5} />
        <span className="text-10 text-foreground">RELAY · {browserFps} fps</span>
        {latencyMs != null && <span className="text-10 text-muted-foreground">· {latencyMs}ms</span>}
      </div>

      {/* Diagnostics toggle */}
      <div className="absolute top-2 right-2 flex items-center gap-1">
        {hasFaces && (
          <button
            type="button"
            onClick={() => setShowFaces((v) => !v)}
            className={`p-1 rounded bg-background/70 backdrop-blur hover:text-foreground ${showFaces ? "text-primary" : "text-muted-foreground"}`}
            title={showFaces ? "Hide face boxes" : "Show face boxes"}
            aria-pressed={showFaces}
          >
            <ScanFace className="w-3 h-3" strokeWidth={1.5} />
          </button>
        )}
        <button
          type="button"
          onClick={() => setReloadKey(k => k + 1)}
          className="p-1 rounded bg-background/70 backdrop-blur text-muted-foreground hover:text-foreground"
          title="Reconnect"
        >
          <RefreshCcw className="w-3 h-3" strokeWidth={1.5} />
        </button>
        <button
          type="button"
          onClick={() => setDiagOpen(o => !o)}
          className="p-1 rounded bg-background/70 backdrop-blur text-muted-foreground hover:text-foreground"
          title="Diagnostics"
        >
          <Settings2 className="w-3 h-3" strokeWidth={1.5} />
        </button>
      </div>

      {(showStatusPanel || diagOpen) && (
        <div className="absolute bottom-2 left-2 right-2 text-10 bg-background/85 backdrop-blur rounded p-2 grid grid-cols-2 gap-x-3 gap-y-0.5">
          <Row
            k="Device"
            v={state?.device_connected === undefined ? (state?.gateway_id ? "ONLINE" : "—") : state.device_connected ? "connected" : "not connected"}
            ok={state?.device_connected ?? !!state?.gateway_id}
          />
          <Row k="Relay" v={relayHost} ok />
          <Row k="Relay session" v={(state?.stream_session_id || "—").slice(0, 8)} />
          <Row k="Camera" v={cam.name} />
          <Row k="Codec" v={"mjpeg"} />
          <Row k="Stage" v={state?.failover_stage ?? "main"} />
          <Row k="Source FPS" v={String(state?.source_fps ?? "—")} />
          <Row k="Browser FPS" v={String(browserFps)} ok={browserFps > 0} />
          <Row k="Latency" v={latencyMs != null ? `${latencyMs} ms` : "—"} />
          <Row k="Dropped" v={String(drops)} ok={drops === 0} />
          <Row k="Reconnects" v={String(reconnects)} ok={reconnects === 0} />
          <Row k="Status" v={state?.status ?? phase} ok={state?.status === "frames_decoded"} />
          {state?.last_error && (
            <div className="col-span-2 flex items-start gap-1 text-destructive mt-1">
              <AlertTriangle className="w-3 h-3 flex-shrink-0 mt-0.5" strokeWidth={1.5} />
              <span className="truncate">[{state.last_error.code}] {state.last_error.message}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Row({ k, v, ok }: { k: string; v: string; ok?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{k}</span>
      <span className={ok === undefined ? "text-foreground" : ok ? "text-success" : "text-warning"}>{v}</span>
    </div>
  );
}

// keep Activity in scope (some bundlers tree-shake unused icon imports unfavorably)
void Activity;