import { useRef, useEffect, useCallback, useState, memo } from "react";
import {
  Maximize2, Camera, Image as ImageIcon, Circle,
} from "lucide-react";
import type { AnalyticsFrame } from "@/types/verification";
import { drawFaceOverlays } from "@/lib/drawOverlay";
import { getSettings } from "@/stores/settingsStore";
import { isOfflineMode, getMjpegUrl } from "@/lib/offlineMode";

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
}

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
}: CameraTileProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number>(0);
  const flashRef = useRef(false);
  const [faceCount, setFaceCount] = useState(0);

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
    if (frame) {
      // CameraTile uses mock/simulated data — pass container dims as video dims
      // so the 1:1 mapping produces the same result as before.
      const s = getSettings();
      drawFaceOverlays(ctx, frame.faces, rect.width, rect.height, rect.width, rect.height, flashRef.current, undefined, null, { showLandmarks: s.showLandmarks, showBbox: s.showBbox });
      // Update face count sparingly (every ~30 frames)
      if (frame.frameId % 30 === 0) {
        setFaceCount(frame.faces.length);
      }
    } else {
      ctx.clearRect(0, 0, rect.width, rect.height);
    }

    rafRef.current = requestAnimationFrame(draw);
  }, [cameraId, framesRef]);

  useEffect(() => {
    rafRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafRef.current);
  }, [draw]);

  const isOnline = status === "ONLINE";

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full bg-[hsl(0,0%,6%)] rounded overflow-hidden group border border-border/30"
    >
      {/* Video feed background */}
      {isOfflineMode && isOnline ? (
        <img
          src={getMjpegUrl(cameraId)}
          alt={`${cameraName} live`}
          className="absolute inset-0 w-full h-full object-contain bg-black"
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

      {/* Canvas overlay for face detection */}
      <canvas ref={canvasRef} className="absolute inset-0 z-10 pointer-events-none" />

      {/* Top info bar */}
      <div className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between px-3 py-2 bg-gradient-to-b from-black/60 to-transparent">
        <div className="flex items-center gap-2">
          <Circle
            className={`w-2 h-2 ${isOnline ? "text-[hsl(var(--success))] fill-[hsl(var(--success))]" : "text-muted-foreground fill-muted-foreground"}`}
          />
          <span className="text-[11px] text-white/90 font-medium tracking-wide">{cameraName}</span>
          {location && <span className="text-[9px] text-white/40 tracking-wider uppercase">{location}</span>}
        </div>
        <div className="flex items-center gap-3 text-[9px] text-white/40 tracking-wider uppercase">
          {isOnline && <span>{fps} FPS</span>}
          <span>{resolution}</span>
        </div>
      </div>

      {/* Bottom bar */}
      <div className="absolute bottom-0 left-0 right-0 z-20 flex items-center justify-between px-3 py-2 bg-gradient-to-t from-black/60 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300">
        <div className="flex items-center gap-2">
          {faceCount > 0 && (
            <span className="text-[10px] text-white/70 bg-white/10 px-2 py-0.5 rounded">
              {faceCount} face{faceCount !== 1 ? "s" : ""}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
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
      </div>

      {/* Offline overlay */}
      {!isOnline && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/50">
          <Camera className="w-8 h-8 text-muted-foreground/30" strokeWidth={1} />
          <span className="text-[10px] text-muted-foreground tracking-widest uppercase">Offline</span>
        </div>
      )}

      {/* Live indicator */}
      {isOnline && (
        <div className="absolute top-2 right-2 z-20 flex items-center gap-1.5 bg-[hsl(0,60%,45%)]/80 px-2 py-0.5 rounded text-[9px] text-white font-semibold tracking-wider uppercase">
          <div className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
          LIVE
        </div>
      )}
    </div>
  );
});

export default CameraTile;
