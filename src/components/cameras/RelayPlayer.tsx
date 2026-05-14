import { useEffect, useRef, useState } from "react";
import { Loader2, WifiOff, AlertTriangle, Radio, Activity, RefreshCcw, Settings2 } from "lucide-react";
import {
  startViewer, stopViewer, fetchRelayState, openViewerSocket, decodeFrame,
  type RelayState,
} from "@/lib/relayClient";
import type { CameraRow } from "@/hooks/useCameras";

/**
 * RelayPlayer — Cloudflare cloud-relay viewer.
 *
 * Opens a binary WebSocket to the `ayonix-relay-edge` Worker which fans out
 * JPEG frames from the local gateway. Frames are rendered to a <canvas> via
 * `createImageBitmap` (off-main-thread decode). No Supabase Realtime is used.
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

  const sessionRef = useRef<{ id: string; cam: string } | null>(null);
  const frameCountRef = useRef(0);
  const tickRef = useRef(performance.now());
  const lastSeqRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let socket: WebSocket | null = null;
    let stateTimer: ReturnType<typeof setInterval> | null = null;
    let fpsTimer: ReturnType<typeof setInterval> | null = null;

    (async () => {
      try {
        setPhase("connecting");
        const r = await startViewer(cam.id, quality);
        if (cancelled) { stopViewer(r.viewer_session_id, cam.id); return; }
        sessionRef.current = { id: r.viewer_session_id, cam: cam.id };
        setPhase("waiting");

        socket = openViewerSocket(r.ws_path);
        socket.binaryType = "arraybuffer";

        socket.onmessage = async (ev) => {
          if (typeof ev.data === "string") {
            try {
              const msg = JSON.parse(ev.data);
              if (msg.type === "hello" && msg.state) setState(msg.state);
            } catch {}
            return;
          }
          const frame = decodeFrame(ev.data as ArrayBuffer);
          if (!frame) return;
          if (frame.seq !== lastSeqRef.current + 1 && lastSeqRef.current !== 0) {
            setDrops(d => d + (frame.seq - lastSeqRef.current - 1));
          }
          lastSeqRef.current = frame.seq;
          setLatencyMs(Math.max(0, Date.now() - frame.ts_ms));
          try {
            // Copy into a fresh ArrayBuffer-backed Uint8Array (TS lib.dom requires ArrayBuffer, not SharedArrayBuffer)
            const copy = new Uint8Array(frame.jpeg.byteLength);
            copy.set(frame.jpeg);
            const blob = new Blob([copy], { type: "image/jpeg" });
            const bmp = await createImageBitmap(blob);
            const canvas = canvasRef.current;
            if (!canvas) return;
            if (canvas.width !== bmp.width) canvas.width = bmp.width;
            if (canvas.height !== bmp.height) canvas.height = bmp.height;
            const ctx = canvas.getContext("2d");
            ctx?.drawImage(bmp, 0, 0);
            bmp.close?.();
            frameCountRef.current++;
            if (phase !== "live") setPhase("live");
          } catch { /* ignore decode errors */ }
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
        fpsTimer = setInterval(() => {
          const now = performance.now();
          const dt = (now - tickRef.current) / 1000;
          if (dt > 0) setBrowserFps(Math.round(frameCountRef.current / dt));
          frameCountRef.current = 0;
          tickRef.current = now;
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
      if (socket) try { socket.close(1000, "client_unmount"); } catch {}
      if (stateTimer) clearInterval(stateTimer);
      if (fpsTimer) clearInterval(fpsTimer);
      const s = sessionRef.current;
      if (s) stopViewer(s.id, s.cam);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cam.id, quality, reloadKey]);

  const live = phase === "live";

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
              <span className="text-xs text-muted-foreground">
                {phase === "connecting" ? "Authorising relay…" : "Waiting for first frame…"}
              </span>
            </>
          )}
        </div>
      )}

      {/* Live + FPS pill */}
      <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2 py-0.5 rounded bg-background/70 backdrop-blur">
        <Radio className={`w-3 h-3 ${live ? "text-success animate-pulse" : "text-muted-foreground"}`} strokeWidth={1.5} />
        <span className="text-[10px] text-foreground">RELAY · {browserFps} fps</span>
        {latencyMs != null && <span className="text-[10px] text-muted-foreground">· {latencyMs}ms</span>}
      </div>

      {/* Diagnostics toggle */}
      <div className="absolute top-2 right-2 flex items-center gap-1">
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
        <div className="absolute bottom-2 left-2 right-2 text-[10px] bg-background/85 backdrop-blur rounded p-2 grid grid-cols-2 gap-x-3 gap-y-0.5">
          <Row k="Gateway" v={state?.gateway_id ? "ONLINE" : "—"} ok={!!state?.gateway_id} />
          <Row k="Tunnel" v="cloudflare" ok />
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