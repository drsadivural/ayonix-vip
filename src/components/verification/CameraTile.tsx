import { useRef, useEffect, useCallback, useState, memo } from "react";
import {
  Maximize2, Camera, Image as ImageIcon, Circle,
  RefreshCw, AlertTriangle, Wifi, WifiOff, Bug,
} from "lucide-react";
import type { AnalyticsFrame } from "@/types/verification";
import type { CameraStreamHealth, OfflineWsDebug } from "@/hooks/useOfflineRecognition";
import { drawFaceOverlays } from "@/lib/drawOverlay";
import { getSettings } from "@/stores/settingsStore";
import { isOfflineMode, getMjpegUrl, getStreamMjpegUrl, getCameraThumbnailUrl } from "@/lib/offlineMode";
import { STILL_REFRESH_MS, type StreamMode, type TileDensity } from "@/lib/liveLayout";

interface CameraTileProps {
  cameraId: string;
  cameraName: string;
  resolution: string;
  fps: number;
  status: "ONLINE" | "OFFLINE";
  location?: string;
  framesRef: React.MutableRefObject<Map<string, AnalyticsFrame>>;
  onFullscreen?: (cameraId: string) => void;
  onSnapshot?: (cameraId: string) => void;
  /** In a TileFrame, whose header names the camera: the tile does not name it again. */
  framed?: boolean;
  streamHealth?: CameraStreamHealth;
  wsDebug?: OfflineWsDebug;
  /**
   * How much picture the tile may ask for (lib/liveLayout streamPlan): the
   * full stream, the camera's smaller second stream, a still that refreshes,
   * or nothing. A big grid never decodes a full stream per tile.
   */
  stream?: StreamMode;
  /** Small tiles show the picture and its state, and none of the readouts. */
  density?: TileDensity;
}

const STATE_CONFIG: Record<string, { color: string; label: string; icon: typeof Wifi }> = {
  CONNECTING: { color: "hsl(45, 80%, 55%)", label: "Connecting", icon: Wifi },
  ONLINE: { color: "hsl(142, 70%, 45%)", label: "Live", icon: Wifi },
  DEGRADED: { color: "hsl(35, 90%, 55%)", label: "Degraded", icon: AlertTriangle },
  RECONNECTING: { color: "hsl(45, 80%, 55%)", label: "Reconnecting", icon: RefreshCw },
  OFFLINE: { color: "hsl(0, 0%, 45%)", label: "Offline", icon: WifiOff },
};

const CameraTile = memo(function CameraTile({
  cameraId,
  cameraName,
  resolution,
  fps,
  status,
  location,
  framesRef,
  onFullscreen,
  onSnapshot,
  framed = false,
  streamHealth,
  wsDebug,
  stream = "main",
  density = "full",
}: CameraTileProps) {
  const moving = stream === "main" || stream === "sub";
  const full = density === "full";
  // A still is asked for again every few seconds.
  const [stillTick, setStillTick] = useState(0);
  useEffect(() => {
    if (stream !== "still") return;
    const iv = setInterval(() => setStillTick((n) => n + 1), STILL_REFRESH_MS);
    return () => clearInterval(iv);
  }, [stream]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const rafRef = useRef<number>(0);
  const flashRef = useRef(false);
  const [faceCount, setFaceCount] = useState(0);
  const [showDebug, setShowDebug] = useState(isOfflineMode); // auto-show in offline mode

  // Flash toggle for blacklist alerts
  useEffect(() => {
    const iv = setInterval(() => {
      flashRef.current = !flashRef.current;
    }, 500);
    return () => clearInterval(iv);
  }, []);

  // rAF drawing loop — no React state per frame
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) {
      rafRef.current = requestAnimationFrame(draw);
      return;
    }

    const rect = container.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      rafRef.current = requestAnimationFrame(draw);
      return;
    }
    ctx.scale(dpr, dpr);

    const frame = framesRef.current.get(cameraId);
    if (frame && frame.faces.length > 0) {
      // Prefer backend frame dimensions from WS payload for precise overlay scaling
      const wsFrameW = wsDebug?.frameWidth || 0;
      const wsFrameH = wsDebug?.frameHeight || 0;
      const img = imgRef.current;
      const videoW = wsFrameW || img?.naturalWidth || rect.width;
      const videoH = wsFrameH || img?.naturalHeight || rect.height;

      // Log first draw for debugging
      if (frame.frameId % 50 === 1) {
        console.log(`[CameraTile] Drawing ${frame.faces.length} faces on ${cameraId.slice(0,8)} — videoW=${videoW} videoH=${videoH} containerW=${Math.round(rect.width)} containerH=${Math.round(rect.height)} bbox0=`, frame.faces[0]?.bbox);
      }

      const s = getSettings();
      drawFaceOverlays(
        ctx, frame.faces, rect.width, rect.height, videoW, videoH,
        flashRef.current, undefined, null,
        { showLandmarks: s.showLandmarks, showBbox: s.showBbox }
      );
      // Update face count on every frame with faces
      setFaceCount(frame.faces.length);
    } else if (frame) {
      ctx.clearRect(0, 0, rect.width, rect.height);
      if (faceCount !== 0) setFaceCount(0);
    } else {
      ctx.clearRect(0, 0, rect.width, rect.height);
    }

    rafRef.current = requestAnimationFrame(draw);
  }, [cameraId, framesRef, wsDebug]);

  // Overlays are drawn only over a moving picture.
  useEffect(() => {
    if (!moving) {
      const canvas = canvasRef.current;
      canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    rafRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafRef.current);
  }, [draw, moving]);

  const isOnline = status === "ONLINE";
  const streamState = streamHealth?.state || (isOnline ? "ONLINE" : "OFFLINE");
  const stateInfo = STATE_CONFIG[streamState] || STATE_CONFIG.OFFLINE;
  const isReconnecting = streamState === "RECONNECTING";
  const isDegraded = streamState === "DEGRADED";
  const StateIcon = stateInfo.icon;
  const liveResolution = streamHealth?.resolution && streamHealth.resolution !== "unknown"
    ? streamHealth.resolution
    : wsDebug?.frameWidth && wsDebug?.frameHeight
      ? `${wsDebug.frameWidth}×${wsDebug.frameHeight}`
      : resolution;

  return (
    <div
      ref={containerRef}
      // A screen in both themes: `dark` scopes the dark palette to the tile, so
      // its overlays (drawn over footage) and theme-token text stay legible
      // when the console around it is light.
      className={`dark relative w-full h-full bg-[hsl(0,0%,6%)] text-foreground overflow-hidden group ${framed ? "" : "rounded border border-border/30"}`}
    >
      {/* Video feed background — use object-cover to match computeCoverMapping */}
      {isOfflineMode && (isOnline || isReconnecting) && stream !== "none" ? (
        <img
          ref={imgRef}
          src={
            stream === "still" ? getCameraThumbnailUrl(cameraId, { width: 320, cacheBust: stillTick }) ?? undefined
            : stream === "sub" ? getStreamMjpegUrl(cameraId, "sub") ?? getMjpegUrl(cameraId)
            : getMjpegUrl(cameraId)
          }
          data-stream={stream}
          alt={`${cameraName} live`}
          className={`absolute inset-0 w-full h-full object-cover bg-black ${isReconnecting ? "opacity-60" : ""}`}
        />
      ) : (
        <div className="absolute inset-0 bg-gradient-to-br from-[hsl(0,0%,8%)] to-[hsl(0,0%,4%)]">
          <div className="absolute inset-0 opacity-[0.03]" style={{
            backgroundImage: `url("data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")`,
            backgroundSize: "128px 128px",
          }} />
          <div className="absolute inset-0 opacity-[0.04]" style={{
            backgroundImage: "repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(255,255,255,0.03) 2px, rgba(255,255,255,0.03) 4px)",
          }} />
        </div>
      )}

      {/* Canvas overlay for face detection — z-10 above video */}
      <canvas ref={canvasRef} className="absolute inset-0 z-10 pointer-events-none" />

      {/* Top info bar */}
      {full && <div className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between px-3 py-2 bg-gradient-to-b from-black/60 to-transparent">
        {framed ? <span /> : (
          <div className="flex items-center gap-2">
            <Circle
              className="w-2 h-2"
              style={{ color: stateInfo.color, fill: stateInfo.color }}
            />
            <span className="text-11 text-white/90 font-medium tracking-wide">{cameraName}</span>
            {location && <span className="text-9 text-white/40 tracking-wider uppercase">{location}</span>}
          </div>
        )}
        {/* Room on the right for the status pill, which sits over this corner. */}
        <div className={`flex items-center gap-3 text-9 text-white/40 tracking-wider uppercase ${framed ? "pe-20" : ""}`}>
          {streamHealth?.fpsIn ? (
            <span>{streamHealth.fpsIn.toFixed(0)} FPS</span>
          ) : isOnline ? (
            <span>{fps} FPS</span>
          ) : null}
          <span>{liveResolution}</span>
        </div>
      </div>}

      {/* Bottom bar */}
      {full && <div className="absolute bottom-0 left-0 right-0 z-20 pointer-events-auto flex items-center justify-between px-3 py-2 bg-gradient-to-t from-black/60 to-transparent opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity duration-300">
        <div className="flex items-center gap-2">
          {faceCount > 0 && (
            <span className="text-10 text-white/70 bg-white/10 px-2 py-0.5 rounded">
              {faceCount} face{faceCount !== 1 ? "s" : ""}
            </span>
          )}
          {streamHealth && streamHealth.reconnectCount > 0 && (
            <span className="text-10 text-amber-400/80 bg-amber-500/10 px-2 py-0.5 rounded">
              ↻ {streamHealth.reconnectCount}
            </span>
          )}
          {streamHealth?.decodeErrors ? (
            <span className="text-10 text-red-400/70 bg-red-500/10 px-2 py-0.5 rounded">
              {streamHealth.decodeErrors} err
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          {isOfflineMode && (
            <button
              onClick={() => setShowDebug((d) => !d)}
              className={`p-1.5 rounded hover:bg-white/10 transition-colors pointer-events-auto ${showDebug ? "text-green-400" : "text-white/60 hover:text-white"}`}
              title="Toggle debug overlay"
            >
              <Bug className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          )}
          <button
            onClick={() => onSnapshot?.(cameraId)}
            className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/60 hover:text-white"
            title="Snapshot"
          >
            <ImageIcon className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
          <button
            onClick={() => onFullscreen?.(cameraId)}
            className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/60 hover:text-white"
            title="Fullscreen"
          >
            <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      </div>}

      {/* Debug HUD overlay */}
      {full && showDebug && isOfflineMode && (
        <DebugHUD cameraId={cameraId} wsDebug={wsDebug} containerRef={containerRef} imgRef={imgRef} />
      )}

      {/* Offline overlay */}
      {!isOnline && !isReconnecting && streamState === "OFFLINE" && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/50">
          <Camera className={density === "micro" ? "w-4 h-4 text-muted-foreground/30" : "w-8 h-8 text-muted-foreground/30"} strokeWidth={1} />
          {density !== "micro" && <span className="text-10 text-muted-foreground tracking-widest uppercase">Offline</span>}
        </div>
      )}

      {/* Reconnecting overlay — keeps last frame visible underneath */}
      {isReconnecting && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/40">
          <RefreshCw className={`${full ? "w-6 h-6" : "w-4 h-4"} text-amber-400 animate-spin`} strokeWidth={1.5} />
          {full && <span className="text-10 text-amber-400 tracking-widest uppercase font-medium">
            Reconnecting…
          </span>}
          {full && streamHealth?.lastFrameAgeMs != null && (
            <span className="text-9 text-white/40">
              Last frame {(streamHealth.lastFrameAgeMs / 1000).toFixed(1)}s ago
            </span>
          )}
        </div>
      )}

      {/* Status pill (top-right) */}
      {full && isOfflineMode && (
        <div
          className="absolute top-2 right-2 z-20 flex items-center gap-1.5 px-2 py-0.5 rounded text-9 text-white font-semibold tracking-wider uppercase"
          style={{
            backgroundColor: `${stateInfo.color}cc`,
          }}
        >
          {isReconnecting ? (
            <RefreshCw className="w-2.5 h-2.5 animate-spin" />
          ) : isDegraded ? (
            <AlertTriangle className="w-2.5 h-2.5" />
          ) : streamState === "ONLINE" ? (
            <div className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
          ) : (
            <StateIcon className="w-2.5 h-2.5" />
          )}
          {stateInfo.label}
        </div>
      )}

      {/* Non-offline live indicator (original behavior) */}
      {full && !isOfflineMode && isOnline && (
        <div className="absolute top-2 right-2 z-20 flex items-center gap-1.5 bg-[hsl(0,60%,45%)]/80 px-2 py-0.5 rounded text-9 text-white font-semibold tracking-wider uppercase">
          <div className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
          LIVE
        </div>
      )}
    </div>
  );
});

/** Debug HUD — shows WS and rendering diagnostics */
function DebugHUD({
  cameraId,
  wsDebug,
  containerRef,
  imgRef,
}: {
  cameraId: string;
  wsDebug?: OfflineWsDebug;
  containerRef: React.RefObject<HTMLDivElement>;
  imgRef: React.RefObject<HTMLImageElement>;
}) {
  const [info, setInfo] = useState("");

  useEffect(() => {
    const iv = setInterval(() => {
      const container = containerRef.current;
      const img = imgRef.current;
      const cw = container ? Math.round(container.clientWidth) : 0;
      const ch = container ? Math.round(container.clientHeight) : 0;
      const nw = img?.naturalWidth || 0;
      const nh = img?.naturalHeight || 0;

      const age = wsDebug?.lastMessageTs
        ? `${((Date.now() - wsDebug.lastMessageTs) / 1000).toFixed(1)}s ago`
        : "never";

      const lines = [
        `cam: ${cameraId.slice(0, 8)}…`,
        `faces: ${wsDebug?.facesCount ?? "?"}`,
        `frame: ${wsDebug?.frameWidth ?? "?"}×${wsDebug?.frameHeight ?? "?"}`,
        `img natural: ${nw}×${nh}`,
        `canvas: ${cw}×${ch}`,
        `ws: ${wsDebug?.wsConnected ? "✓" : "✗"}`,
        `last msg: ${age}`,
      ];
      setInfo(lines.join("\n"));
    }, 500);
    return () => clearInterval(iv);
  }, [cameraId, wsDebug, containerRef, imgRef]);

  return (
    <div className="absolute bottom-10 left-2 z-30 pointer-events-none">
      <pre className="text-9 leading-[13px] text-green-400 bg-black/80 px-2 py-1.5 rounded font-mono whitespace-pre">
        {info}
      </pre>
    </div>
  );
}

export default CameraTile;
