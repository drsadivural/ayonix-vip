/**
 * Real webcam tile with browser-side MediaPipe face detection
 * and live recognition overlay.
 */
import { useRef, useEffect, useCallback, useState, memo, useMemo } from "react";
import { Video, VideoOff, Circle, Maximize2, Camera as CameraIcon, Bug, ChevronDown, RefreshCw, Play, Square } from "lucide-react";
import { useWebcamStream } from "@/hooks/useWebcamStream";
import { useMediaPipeFaceDetection } from "@/hooks/useMediaPipeFaceDetection";
import { useWebcamRecognition, type RecognitionState } from "@/hooks/useWebcamRecognition";
import { drawFaceOverlays, type OverlayDebugInfo } from "@/lib/drawOverlay";
import { getSettings } from "@/stores/settingsStore";
import { CATEGORY_COLORS } from "@/types/verification";
import type { LiveDetection } from "@/types/verification";
import type { UnknownRecord } from "@/lib/faceProcessing";
import { loadWebcam, saveWebcam } from "@/lib/verificationSession";

interface WebcamTileProps {
  tileId: string;
  label?: string;
  onFullscreen?: () => void;
  onSnapshot?: (canvas: HTMLCanvasElement) => void;
  onRecognitionUpdate?: (state: RecognitionState) => void;
  webcamDetectionsRef?: React.MutableRefObject<LiveDetection[]>;
  webcamUnknownRecordsRef?: React.MutableRefObject<UnknownRecord[]>;
  /** In a TileFrame, whose header names the camera: the tile does not name it again. */
  framed?: boolean;
}

const WebcamTile = memo(function WebcamTile({ tileId, label, onFullscreen, onSnapshot, onRecognitionUpdate, webcamDetectionsRef, webcamUnknownRecordsRef, framed = false }: WebcamTileProps) {
  // Whether the webcam was on last time, and which camera (lib/verificationSession).
  const [remembered] = useState(loadWebcam);
  const {
    videoRef, active, error, health, permissionStatus, videoReady, fps: streamFps, resolution,
    start, stop, reconnect, captureFrame,
    devices, refreshDevices, activeDeviceId, selectDevice,
  } = useWebcamStream({ deviceId: remembered.deviceId });

  // A camera that was on comes back on by itself — after a reload, a new
  // sign-in or reopening the browser — instead of waiting for Start Webcam.
  // (Moving between menus never stops it: the page is kept alive.) A failure
  // shows the usual Retry; nothing loops.
  useEffect(() => {
    if (remembered.on) void start();
    // Once, when the tile first mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (active) saveWebcam({ on: true, deviceId: activeDeviceId });
  }, [active, activeDeviceId]);
  // Only the operator's Stop forgets it; errors and leaving the page do not.
  const stopByOperator = useCallback(() => {
    saveWebcam({ on: false, deviceId: activeDeviceId });
    stop();
  }, [stop, activeDeviceId]);
  const { facesRef, rawFacesRef, identities, ready: mpReady, error: mpError, inferenceTimeRef, fpsRef, diagnostics, runFaceDetectionOnce } =
    useMediaPipeFaceDetection(videoRef, { enabled: active && videoReady, sourceType: "WEB_CAMERA", selectedDeviceId: activeDeviceId });
  const { recognitionState, detectionsRef: recDetectionsRef, unknownRecordsRef } = useWebcamRecognition(videoRef, facesRef, { enabled: active, identities });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number>(0);
  const flashRef = useRef(false);
  const [faceCount, setFaceCount] = useState(0);
  const [debugMode, setDebugMode] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const frameCounter = useRef(0);

  const activeDeviceLabel = useMemo(() => {
    const idx = devices.findIndex((d) => d.deviceId === activeDeviceId);
    return idx >= 0 ? (devices[idx].label || `Camera ${idx + 1}`) : (label || "Local Webcam");
  }, [devices, activeDeviceId, label]);

  // Sync recognition detections + unknown records to parent
  useEffect(() => {
    if (webcamDetectionsRef || webcamUnknownRecordsRef) {
      const iv = setInterval(() => {
        if (webcamDetectionsRef) webcamDetectionsRef.current = recDetectionsRef.current;
        if (webcamUnknownRecordsRef) webcamUnknownRecordsRef.current = unknownRecordsRef.current;
      }, 100);
      return () => clearInterval(iv);
    }
  }, [webcamDetectionsRef, webcamUnknownRecordsRef, recDetectionsRef, unknownRecordsRef]);

  // Report recognition state to parent
  useEffect(() => {
    onRecognitionUpdate?.(recognitionState);
  }, [recognitionState, onRecognitionUpdate]);

  const handleRefreshDevices = useCallback(() => {
    refreshDevices({ requestPermission: true });
  }, [refreshDevices]);

  const handleDebugFace = useCallback(() => {
    runFaceDetectionOnce();
  }, [runFaceDetectionOnce]);

  // Flash toggle for blacklist alerts
  useEffect(() => {
    const iv = setInterval(() => { flashRef.current = !flashRef.current; }, 500);
    return () => clearInterval(iv);
  }, []);

  // Canvas overlay drawing loop
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const video = videoRef.current;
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

    const faces = facesRef.current;
    const videoW = video?.videoWidth || 0;
    const videoH = video?.videoHeight || 0;

    let debugInfo: OverlayDebugInfo | null = null;
    if (debugMode) {
      debugInfo = {
        videoWidth: videoW,
        videoHeight: videoH,
        containerWidth: rect.width,
        containerHeight: rect.height,
        mirrored: true,
        fps: fpsRef.current.fps,
        inferenceMs: inferenceTimeRef.current,
      };
    }

    const s = getSettings();
    const overlayOpts = { showLandmarks: true, showBbox: s.showBbox, showMesh: true, showLandmarkPoints: true };
    // Only show raw/rejected detections when the user explicitly toggles the
    // debug bug button on this tile. The global `showRejectedDetections`
    // setting is intentionally ignored here so the live webcam matches the
    // IP camera production overlay (green bbox + landmarks/mesh) by default.
    const showRaw = debugMode;

    if (faces.length > 0) {
      drawFaceOverlays(
        ctx, faces, rect.width, rect.height, videoW, videoH,
        flashRef.current,
        showRaw ? rawFacesRef.current : undefined,
        debugInfo,
        overlayOpts
      );
      frameCounter.current++;
      if (frameCounter.current % 15 === 0) setFaceCount(faces.length);
    } else {
      if (debugInfo || showRaw) {
        drawFaceOverlays(ctx, [], rect.width, rect.height, videoW, videoH, false, showRaw ? rawFacesRef.current : undefined, debugInfo, overlayOpts);
      } else {
        ctx.clearRect(0, 0, rect.width, rect.height);
      }
      if (frameCounter.current % 15 === 0) setFaceCount(0);
      frameCounter.current++;
    }

    rafRef.current = requestAnimationFrame(draw);
  }, [facesRef, rawFacesRef, videoRef, debugMode, fpsRef, inferenceTimeRef]);

  useEffect(() => {
    if (active) {
      rafRef.current = requestAnimationFrame(draw);
      return () => cancelAnimationFrame(rafRef.current);
    }
  }, [active, draw]);

  const handleSnapshot = useCallback(() => {
    const canvas = captureFrame();
    if (canvas) onSnapshot?.(canvas);
  }, [captureFrame, onSnapshot]);

  const match = recognitionState.currentMatch;
  const matchColor = match ? CATEGORY_COLORS[match.category] : undefined;

  return (
    <div
      ref={containerRef}
      // A screen in both themes: `dark` scopes the dark palette to the tile, so
      // its overlays (drawn over footage) and theme-token text stay legible
      // when the console around it is light.
      className={`dark relative w-full h-full bg-[hsl(0,0%,6%)] text-foreground overflow-hidden group ${framed ? "" : "rounded border border-border/30"}`}
    >
      <video
        ref={videoRef}
        className="absolute inset-0 w-full h-full object-cover"
        playsInline
        muted
        style={{ transform: "scaleX(-1)" }}
      />

      {active && (
        <canvas
          ref={canvasRef}
          className="absolute inset-0 z-10 pointer-events-none"
          style={{ transform: "scaleX(-1)" }}
        />
      )}

      {/* Health / metrics chip */}
      {active && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 px-2 py-0.5 rounded bg-black/50 backdrop-blur text-9 tracking-wider uppercase text-white/80">
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              health === "ok" ? "bg-emerald-400" :
              health === "reconnecting" ? "bg-amber-400 animate-pulse" :
              health === "black" ? "bg-rose-500 animate-pulse" :
              health === "starting" ? "bg-sky-400 animate-pulse" :
              "bg-zinc-500"
            }`}
          />
          <span>{health}</span>
          {resolution && <span className="text-white/50">· {resolution.label}</span>}
          {streamFps > 0 && <span className="text-white/50">· {streamFps}fps</span>}
          {(health === "black" || health === "reconnecting" || health === "error") && (
            <button
              onClick={reconnect}
              className="ml-1 p-0.5 rounded hover:bg-white/10 text-white/70"
              title="Reconnect"
            >
              <RefreshCw className="w-2.5 h-2.5" strokeWidth={1.5} />
            </button>
          )}
        </div>
      )}

      {/* Recognition banner at top */}
      {active && match && (
        <div
          className="absolute top-11 left-0 right-0 z-20 flex items-center justify-center px-4 py-2.5"
          style={{ background: `linear-gradient(to right, ${matchColor}40, ${matchColor}15, ${matchColor}40)`, borderBottom: `2px solid ${matchColor}60` }}
        >
          {/* The name is white: the banner behind it is tinted with the
              category colour, so a name drawn in that colour too (Guest's
              grey-green) was barely legible. The colour stays on the banner,
              its border and this dot. */}
          <span className="w-2 h-2 rounded-full mr-2 shrink-0" style={{ background: matchColor }} aria-hidden />
          <span className="text-base font-bold tracking-wide text-white drop-shadow-lg">
            {match.name}
          </span>
          <span className="text-xs text-white/70 ml-3 font-medium">
            {match.category} · {(match.confidence * 100).toFixed(1)}%
          </span>
        </div>
      )}
      {active && !match && recognitionState.status === "unknown" && (
        <div className="absolute top-11 left-0 right-0 z-20 flex items-center justify-center px-3 py-2 bg-white/5">
          <span className="text-xs text-muted-foreground/60 tracking-wide">Unknown</span>
        </div>
      )}
      {active && recognitionState.status === "no_enrolled" && faceCount > 0 && (
        <div className="absolute top-11 left-0 right-0 z-20 flex items-center justify-center px-3 py-2 bg-accent/10 border-b border-accent/20">
          <span className="text-11 text-accent tracking-wide font-medium">Detection only — no enrollments in database</span>
        </div>
      )}

      {/* Top info bar */}
      <div className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between px-3 py-2 bg-gradient-to-b from-black/60 to-transparent">
        {framed ? <span /> : (
          <div className="flex items-center gap-2">
            <Circle
              className={`w-2 h-2 ${active ? "text-[hsl(var(--success))] fill-[hsl(var(--success))]" : "text-muted-foreground fill-muted-foreground"}`}
            />
            <span className="text-11 text-white/90 font-medium tracking-wide">
              {activeDeviceLabel}
            </span>
            {mpReady && active && (
              <span className="text-9 text-white/40 tracking-wider uppercase">MP</span>
            )}
          </div>
        )}
        <div className="flex items-center gap-1.5">
          {active && devices.length > 0 && (
            <div className="relative">
              <button
                onClick={() => setPickerOpen((o) => !o)}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white/80 text-9 tracking-wider uppercase transition-colors"
                title="Switch camera"
              >
                <Video className="w-3 h-3" strokeWidth={1.5} />
                <ChevronDown className="w-2.5 h-2.5" strokeWidth={1.5} />
              </button>
              {pickerOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setPickerOpen(false)}
                  />
                  <div className="absolute right-0 top-full mt-1 z-50 min-w-[200px] max-w-[280px] bg-[hsl(0,0%,8%)] border border-border/40 rounded shadow-xl py-1">
                    <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border/20">
                      <span className="text-9 text-muted-foreground/60 tracking-widest uppercase">Select Camera</span>
                      <button onClick={handleRefreshDevices} className="text-muted-foreground hover:text-foreground" title="Refresh devices">
                        <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
                      </button>
                    </div>
                    {devices.map((d, i) => {
                      const isActive = d.deviceId === activeDeviceId;
                      return (
                        <button
                          key={d.deviceId || i}
                          onClick={() => {
                            setPickerOpen(false);
                            if (!isActive) selectDevice(d.deviceId);
                          }}
                          className={`w-full text-left px-3 py-1.5 text-11 truncate transition-colors ${
                            isActive
                              ? "bg-primary/10 text-primary"
                              : "text-foreground/80 hover:bg-accent/30"
                          }`}
                          title={d.label || `Camera ${i + 1}`}
                        >
                          {isActive && "✓ "}
                          {d.label || `Camera ${i + 1}`}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}
          {active && (
            <div className="flex items-center gap-1.5 bg-[hsl(0,60%,45%)]/80 px-2 py-0.5 rounded text-9 text-white font-semibold tracking-wider uppercase">
              <div className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
              LIVE
            </div>
          )}
        </div>
      </div>

      {/* Bottom bar */}
      <div className="absolute bottom-0 left-0 right-0 z-20 flex items-center justify-between px-3 py-2 bg-gradient-to-t from-black/60 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300">
        <div className="flex items-center gap-2 flex-wrap">
          {faceCount > 0 && (
            <span className="text-10 text-white/70 bg-white/10 px-2 py-0.5 rounded">
              {faceCount} face{faceCount !== 1 ? "s" : ""}
            </span>
          )}
          {active && (
            <span className="text-10 text-white/70 bg-white/10 px-2 py-0.5 rounded">
              Detection {diagnostics.detectionLoopRunning ? "running" : "idle"}
            </span>
          )}
          {active && (
            <span className="text-10 text-white/70 bg-white/10 px-2 py-0.5 rounded">
              Recognition {recognitionState.status}
            </span>
          )}
          {mpError && (
            <span className="text-10 text-destructive/70 bg-destructive/10 px-2 py-0.5 rounded">
              Detection unavailable
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {active && (
            <button
              onClick={() => setDebugMode((d) => !d)}
              className={`p-1.5 rounded transition-colors ${debugMode ? "bg-primary/30 text-primary" : "hover:bg-white/10 text-white/60 hover:text-white"}`}
              title={debugMode ? "Hide debug overlay" : "Show debug overlay"}
            >
              <Bug className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          )}
          {debugMode && active && (
            <button onClick={handleDebugFace} className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/60 hover:text-white" title="Run one-shot detection">
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          )}
          <button onClick={handleRefreshDevices} className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/60 hover:text-white" title="Refresh webcam devices">
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
          <button onClick={active ? reconnect : start} className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/60 hover:text-white" title={active ? "Reconnect webcam" : "Start webcam"}>
            {active ? <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} /> : <Play className="w-3.5 h-3.5" strokeWidth={1.5} />}
          </button>
          {active && (
            <button onClick={stopByOperator} className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/60 hover:text-white" title="Stop webcam">
              <Square className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          )}
          <button onClick={handleSnapshot} className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/60 hover:text-white" title="Snapshot">
            <CameraIcon className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
          <button onClick={onFullscreen} className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/60 hover:text-white" title="Fullscreen">
            <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Always-visible real-time debug HUD */}
      {active && (
        <div className="absolute top-2 right-2 z-30 flex flex-col items-end gap-1 pointer-events-none">
          <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-black/60 backdrop-blur text-10 font-mono text-white/90 border border-white/10">
            <span className="text-white/50 uppercase tracking-wider text-8">Faces</span>
            <span className="font-semibold tabular-nums">{faceCount}</span>
            <span className="text-white/20">·</span>
            <span className="text-white/50 uppercase tracking-wider text-8">Thr</span>
            <span className="font-semibold tabular-nums">{(recognitionState.threshold ?? 0).toFixed(2)}</span>
            <span className="text-white/20">·</span>
            <span className="text-white/50 uppercase tracking-wider text-8">Conf</span>
            <span
              className="font-semibold tabular-nums"
              style={{ color: match ? matchColor : "rgba(255,255,255,0.4)" }}
            >
              {match ? `${(match.confidence * 100).toFixed(1)}%` : "—"}
            </span>
          </div>
        </div>
      )}

      {debugMode && active && (
        <div className="absolute left-2 top-16 z-30 w-[280px] max-w-[calc(100%-1rem)] rounded border border-border/40 bg-background/90 p-3 text-10 text-muted-foreground shadow-xl backdrop-blur">
          <div className="mb-2 text-9 uppercase tracking-widest text-foreground/70">Webcam Debug</div>
          <div className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1">
            <span>faceCount</span><span className="tabular-nums">{faceCount}</span>
            <span>threshold</span><span className="tabular-nums">{(recognitionState.threshold ?? 0).toFixed(3)}</span>
            <span>matchConfidence</span><span className="tabular-nums" style={{ color: match ? matchColor : undefined }}>{match ? `${(match.confidence * 100).toFixed(2)}%` : "—"}</span>
            <span>matchName</span><span className="truncate">{match?.name || "—"}</span>
            <span>matchCategory</span><span>{match?.category || "—"}</span>
            <span>fps</span><span className="tabular-nums">{fpsRef.current.fps?.toFixed?.(1) ?? "—"}</span>
            <span>inferenceMs</span><span className="tabular-nums">{inferenceTimeRef.current?.toFixed?.(1) ?? "—"}</span>
            <span>devices</span><span className="truncate">{devices.length}</span>
            <span>selectedDeviceId</span><span className="truncate">{activeDeviceId || "default"}</span>
            <span>videoReady</span><span>{String(videoReady)}</span>
            <span>detectionLoop</span><span>{diagnostics.detectionLoopRunning ? "running" : "stopped"}</span>
            <span>lastDetection</span><span>{diagnostics.lastDetectionTime ? new Date(diagnostics.lastDetectionTime).toLocaleTimeString() : "none"}</span>
            <span>detectionCount</span><span>{diagnostics.detectionCount}</span>
            <span>recognition</span><span>{recognitionState.status}</span>
            <span>enrollments</span><span>{recognitionState.enrolledCount}</span>
            <span>lastResult</span><span className="truncate">{recognitionState.lastRecognitionResult || recognitionState.currentMatch?.name || "none"}</span>
            <span>permission</span><span>{permissionStatus}</span>
            <span>lastError</span><span className="truncate">{diagnostics.lastError || recognitionState.error || error || "none"}</span>
          </div>
          <div className="mt-2 max-h-20 overflow-y-auto border-t border-border/20 pt-2">
            {devices.map((d, i) => (
              <div key={d.deviceId || i} className="truncate">{i + 1}. {d.label || `Camera ${i + 1}`} · {d.deviceId || "pending"}</div>
            ))}
          </div>
        </div>
      )}

      {/* Error / Loading overlay */}
      {!active && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/50">
          {error ? (
            <>
              <VideoOff className="w-8 h-8 text-destructive/50" strokeWidth={1} />
              <span className="text-11 text-destructive/70 max-w-[200px] text-center">{error}</span>
              <button onClick={start} className="px-4 py-2 text-11 bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity tracking-wider uppercase">
                Retry
              </button>
              <button onClick={handleRefreshDevices} className="text-10 text-muted-foreground hover:text-foreground">Refresh Devices</button>
            </>
          ) : (
            <>
              <Video className="w-8 h-8 text-muted-foreground/30" strokeWidth={1} />
              {devices.length > 0 && (
                <select
                  value={activeDeviceId || ""}
                  onChange={(e) => e.target.value && selectDevice(e.target.value)}
                  className="max-w-[240px] rounded border border-border/40 bg-background px-2 py-1 text-xs text-foreground"
                >
                  <option value="">Default camera</option>
                  {devices.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>
                  ))}
                </select>
              )}
              <button onClick={start} className="px-4 py-2 text-11 bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity tracking-wider uppercase">
                Start Webcam
              </button>
              <button onClick={handleRefreshDevices} className="text-10 text-muted-foreground hover:text-foreground">Refresh Devices</button>
              <span className="text-10 text-muted-foreground/50">Permission: {permissionStatus}</span>
            </>
          )}
        </div>
      )}

      {active && (
        <button
          onClick={stopByOperator}
          className="absolute bottom-2 left-2 z-30 p-1.5 rounded bg-destructive/20 text-destructive hover:bg-destructive/30 transition-colors opacity-0 group-hover:opacity-100"
          title="Stop webcam"
        >
          <VideoOff className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      )}
    </div>
  );
});

export default WebcamTile;
