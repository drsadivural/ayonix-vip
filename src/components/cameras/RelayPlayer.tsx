import { useEffect, useRef, useState } from "react";
import { Loader2, WifiOff, AlertTriangle, Radio, Activity } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import {
  startViewer, stopViewer, fetchRelayStatus, jpegBase64ToBlobUrl,
  type RelayStatus,
} from "@/lib/relayClient";
import type { CameraRow } from "@/hooks/useCameras";

/**
 * RelayPlayer — pulls cloud-relayed JPEG frames from `cam:{id}` Realtime
 * channel and renders them onto an <img>. Owns the per-camera viewer session
 * lifecycle (start on mount, stop on unmount).
 *
 * The local gateway (paired to this tenant) is the only thing publishing
 * frames; the cloud cannot reach the LAN camera directly.
 */
export function RelayPlayer({ cam, quality = "sub", showStatusPanel = false }: {
  cam: CameraRow;
  quality?: "sub" | "main";
  showStatusPanel?: boolean;
}) {
  const [src, setSrc] = useState<string>("");
  const [phase, setPhase] = useState<"connecting" | "waiting" | "live" | "error">("connecting");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fps, setFps] = useState(0);
  const [status, setStatus] = useState<RelayStatus>({});
  const sessionRef = useRef<string | null>(null);
  const lastUrlRef = useRef<string>("");
  const frameCountRef = useRef(0);
  const lastTickRef = useRef(performance.now());

  useEffect(() => {
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let statusTimer: ReturnType<typeof setInterval> | null = null;
    let fpsTimer: ReturnType<typeof setInterval> | null = null;

    (async () => {
      try {
        const r = await startViewer(cam.id, quality);
        if (cancelled) { stopViewer(r.viewer_session_id); return; }
        sessionRef.current = r.viewer_session_id;
        setPhase("waiting");

        channel = supabase.channel(r.channel, {
          config: { broadcast: { self: false, ack: false } },
        });
        channel.on("broadcast", { event: "frame" }, ({ payload }) => {
          if (!payload?.jpeg_b64) return;
          const url = jpegBase64ToBlobUrl(payload.jpeg_b64);
          if (lastUrlRef.current) URL.revokeObjectURL(lastUrlRef.current);
          lastUrlRef.current = url;
          setSrc(url);
          setPhase("live");
          frameCountRef.current++;
        });
        channel.subscribe((s) => {
          if (s === "CHANNEL_ERROR" || s === "TIMED_OUT") {
            setPhase("error");
            setErrorMsg("Realtime channel error");
          }
        });

        // Poll status panel every 5s
        const refreshStatus = async () => {
          const st = await fetchRelayStatus(cam.id);
          if (!cancelled) setStatus(st);
        };
        refreshStatus();
        statusTimer = setInterval(refreshStatus, 5000);

        // FPS counter (reset every second)
        fpsTimer = setInterval(() => {
          const now = performance.now();
          const elapsed = (now - lastTickRef.current) / 1000;
          if (elapsed > 0) setFps(Math.round(frameCountRef.current / elapsed));
          frameCountRef.current = 0;
          lastTickRef.current = now;
        }, 1000);
      } catch (e) {
        if (!cancelled) {
          setPhase("error");
          setErrorMsg((e as Error).message || "Failed to start relay");
        }
      }
    })();

    return () => {
      cancelled = true;
      if (channel) supabase.removeChannel(channel);
      if (statusTimer) clearInterval(statusTimer);
      if (fpsTimer) clearInterval(fpsTimer);
      if (lastUrlRef.current) URL.revokeObjectURL(lastUrlRef.current);
      if (sessionRef.current) stopViewer(sessionRef.current);
    };
  }, [cam.id, quality]);

  return (
    <div className="relative w-full h-full bg-background overflow-hidden">
      {src ? (
        <img src={src} alt={cam.name} className="w-full h-full object-cover" />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center gap-2">
          {phase === "error" ? (
            <>
              <WifiOff className="w-8 h-8 text-destructive/60" strokeWidth={1.2} />
              <span className="text-xs text-destructive/80">{errorMsg || "Stream unavailable"}</span>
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

      {/* live badge */}
      <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2 py-0.5 rounded bg-background/70 backdrop-blur">
        <Radio className={`w-3 h-3 ${phase === "live" ? "text-success animate-pulse" : "text-muted-foreground"}`} strokeWidth={1.5} />
        <span className="text-[10px] text-foreground">RELAY · {fps} fps</span>
      </div>

      {showStatusPanel && (
        <div className="absolute bottom-2 left-2 right-2 text-[10px] bg-background/80 backdrop-blur rounded p-2 grid grid-cols-2 gap-x-3 gap-y-0.5">
          <Row k="Gateway" v={status.gateway?.status ?? "—"} ok={status.gateway?.status === "ONLINE"} />
          <Row k="RTSP" v={status.stream?.status ?? "—"} ok={status.stream?.status === "frames_decoded"} />
          <Row k="Codec" v={status.stream?.codec ?? "—"} />
          <Row k="Source FPS" v={String(status.stream?.fps ?? "—")} />
          <Row k="Browser FPS" v={String(fps)} ok={fps > 0} />
          <Row k="Stage" v={status.stream?.failover_stage ?? "main"} />
          {status.last_error && (
            <div className="col-span-2 flex items-start gap-1 text-destructive mt-1">
              <AlertTriangle className="w-3 h-3 flex-shrink-0 mt-0.5" strokeWidth={1.5} />
              <span className="truncate">{status.last_error.message}</span>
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
