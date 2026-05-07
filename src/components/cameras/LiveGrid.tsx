import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Maximize2, Minimize2, X, Loader2, WifiOff, Camera as CameraIcon } from "lucide-react";
import type { CameraRow } from "@/hooks/useCameras";
import { getStreamMjpegUrl, isOfflineMode, getGatewayLanBase, setGatewayLanBase } from "@/lib/offlineMode";

type Layout = 1 | 4 | 9 | 16;
const LAYOUTS: Layout[] = [1, 4, 9, 16];
const GRID_COLS: Record<Layout, string> = {
  1: "grid-cols-1",
  4: "grid-cols-2",
  9: "grid-cols-3",
  16: "grid-cols-4",
};

interface LiveGridProps {
  cameras: CameraRow[];
  onClose: () => void;
}

/** One MJPEG cell. Uses an <img> tag so the browser handles the multipart stream
 *  natively. Includes a watchdog: if no `load` event fires for 10s, we tear it
 *  down and retry with exponential backoff. Keeps a single connection per cell. */
const StreamCell = ({
  cam,
  active,
  quality,
  onMaximize,
}: {
  cam: CameraRow;
  active: boolean;
  quality: "sub" | "main";
  onMaximize: () => void;
}) => {
  const [status, setStatus] = useState<"connecting" | "live" | "error" | "idle">(active ? "connecting" : "idle");
  const [attempt, setAttempt] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const baseUrl = useMemo(() => getStreamMjpegUrl(cam.id, quality), [cam.id, quality]);
  // Cache-buster forces a fresh GET on each retry/quality change
  const src = useMemo(
    () => (active && baseUrl ? `${baseUrl}&_=${attempt}_${Date.now()}` : ""),
    [active, baseUrl, attempt],
  );

  useEffect(() => {
    if (!active) {
      setStatus("idle");
      return;
    }
    if (!baseUrl) {
      setStatus("error");
      setErrorMsg("Configure gateway LAN URL");
      return;
    }
    setStatus("connecting");
    return () => {
      if (watchdogRef.current) clearTimeout(watchdogRef.current);
    };
  }, [active, baseUrl, attempt]);

  const armWatchdog = useCallback(() => {
    if (watchdogRef.current) clearTimeout(watchdogRef.current);
    watchdogRef.current = setTimeout(() => {
      setStatus("error");
      setErrorMsg("Stream stalled — reconnecting…");
      // Exponential backoff capped at 10s
      const backoff = Math.min(1000 * Math.pow(1.5, attempt), 10_000);
      setTimeout(() => setAttempt(a => a + 1), backoff);
    }, 10_000);
  }, [attempt]);

  return (
    <div className="relative bg-background border border-border/30 rounded overflow-hidden group">
      {active && src ? (
        <img
          key={src}
          src={src}
          alt={cam.name}
          className="w-full h-full object-cover"
          onLoad={() => {
            setStatus("live");
            setErrorMsg(null);
            armWatchdog();
          }}
          onError={() => {
            setStatus("error");
            setErrorMsg("Connection failed");
            const backoff = Math.min(1000 * Math.pow(1.5, attempt), 10_000);
            setTimeout(() => setAttempt(a => a + 1), backoff);
          }}
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center">
          <CameraIcon className="w-8 h-8 text-muted-foreground/20" strokeWidth={1} />
        </div>
      )}

      {/* Top overlay bar */}
      <div className="absolute top-0 left-0 right-0 flex items-center justify-between px-2 py-1.5 bg-gradient-to-b from-background/90 to-transparent">
        <div className="flex items-center gap-1.5 min-w-0">
          {status === "live" && <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse flex-shrink-0" />}
          {status === "connecting" && <Loader2 className="w-3 h-3 text-primary animate-spin flex-shrink-0" />}
          {status === "error" && <WifiOff className="w-3 h-3 text-destructive flex-shrink-0" />}
          <span className="text-[10px] text-foreground truncate">{cam.name}</span>
          {(cam as any).channel_number != null && (
            <span className="text-[9px] text-muted-foreground flex-shrink-0">CH{(cam as any).channel_number}</span>
          )}
        </div>
        <button
          type="button"
          onClick={onMaximize}
          className="opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-foreground"
          title="Maximize"
        >
          <Maximize2 className="w-3 h-3" strokeWidth={1.5} />
        </button>
      </div>

      {status === "error" && errorMsg && (
        <div className="absolute bottom-2 left-2 right-2 text-[10px] text-destructive bg-background/80 rounded px-2 py-1 truncate">
          {errorMsg}
        </div>
      )}
    </div>
  );
};

export const LiveGrid = ({ cameras, onClose }: LiveGridProps) => {
  const [layout, setLayout] = useState<Layout>(4);
  const [page, setPage] = useState(0);
  const [maximizedId, setMaximizedId] = useState<string | null>(null);
  const [lanBaseInput, setLanBaseInput] = useState(getGatewayLanBase());

  // Streamable cameras only (need RTSP)
  const streamable = useMemo(
    () => cameras.filter(c => (c.rtsp_url || (c as any).substream_url) && (c as any).kind !== "NVR"),
    [cameras],
  );

  const totalPages = Math.max(1, Math.ceil(streamable.length / layout));
  useEffect(() => {
    if (page >= totalPages) setPage(0);
  }, [page, totalPages]);

  const visible = streamable.slice(page * layout, page * layout + layout);
  // Pad with nulls so the grid keeps shape
  const cells: (CameraRow | null)[] = [...visible];
  while (cells.length < layout) cells.push(null);

  const needsLanConfig = !isOfflineMode && !getGatewayLanBase();

  return (
    <div className="fixed inset-0 z-50 bg-background/95 backdrop-blur-md flex flex-col">
      {/* Toolbar */}
      <div className="flex items-center justify-between px-6 py-3 border-b border-border/30">
        <div className="flex items-center gap-3">
          <h3 className="font-display text-lg text-foreground">Live View</h3>
          <span className="text-xs text-muted-foreground">
            {streamable.length} stream{streamable.length === 1 ? "" : "s"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {LAYOUTS.map(n => (
            <button
              key={n}
              onClick={() => { setLayout(n); setMaximizedId(null); }}
              className={`px-3 py-1.5 text-xs rounded border transition-all ${
                layout === n
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:border-primary/30"
              }`}
            >
              {n === 1 ? "1×1" : n === 4 ? "2×2" : n === 9 ? "3×3" : "4×4"}
            </button>
          ))}
          {totalPages > 1 && (
            <div className="flex items-center gap-2 ml-3">
              <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}
                className="px-2 py-1 text-xs border border-border rounded disabled:opacity-30">‹</button>
              <span className="text-xs text-muted-foreground">{page + 1} / {totalPages}</span>
              <button onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page === totalPages - 1}
                className="px-2 py-1 text-xs border border-border rounded disabled:opacity-30">›</button>
            </div>
          )}
          <button onClick={onClose} className="ml-3 text-muted-foreground hover:text-foreground">
            <X className="w-5 h-5" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {needsLanConfig && (
        <div className="px-6 py-3 border-b border-warning/30 bg-warning/5 flex items-center gap-3">
          <p className="text-xs text-foreground flex-1">
            Live MJPEG streams are pulled directly from your Camera Gateway on the LAN.
            Enter the gateway's local URL (e.g. <code className="text-warning">http://192.168.1.50:17610</code>):
          </p>
          <input
            value={lanBaseInput}
            onChange={e => setLanBaseInput(e.target.value)}
            placeholder="http://192.168.1.50:17610"
            className="bg-background border border-border rounded px-3 py-1.5 text-xs font-mono w-72 focus:border-primary/50 focus:outline-none"
          />
          <button
            onClick={() => { setGatewayLanBase(lanBaseInput); window.location.reload(); }}
            className="px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded hover:opacity-90"
          >
            Save
          </button>
        </div>
      )}

      {/* Maximized single view */}
      {maximizedId ? (
        (() => {
          const cam = streamable.find(c => c.id === maximizedId);
          if (!cam) return null;
          return (
            <div className="flex-1 p-6 relative">
              <button
                onClick={() => setMaximizedId(null)}
                className="absolute top-8 right-8 z-10 px-3 py-1.5 text-xs border border-border rounded bg-background/80 backdrop-blur hover:bg-accent flex items-center gap-1.5"
              >
                <Minimize2 className="w-3 h-3" strokeWidth={1.5} /> Restore
              </button>
              <div className="w-full h-full">
                <StreamCell cam={cam} active quality="main" onMaximize={() => setMaximizedId(null)} />
              </div>
            </div>
          );
        })()
      ) : (
        <div className="flex-1 p-4 overflow-hidden">
          {streamable.length === 0 ? (
            <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
              No streamable cameras. Add an RTSP camera or enroll an NVR to begin.
            </div>
          ) : (
            <div className={`h-full grid ${GRID_COLS[layout]} gap-2 auto-rows-fr`}>
              {cells.map((cam, idx) =>
                cam ? (
                  <StreamCell
                    key={cam.id}
                    cam={cam}
                    active
                    quality="sub"
                    onMaximize={() => setMaximizedId(cam.id)}
                  />
                ) : (
                  <div key={`empty-${idx}`} className="bg-background/40 border border-border/20 rounded" />
                ),
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};