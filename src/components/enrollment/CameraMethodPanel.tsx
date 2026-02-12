/**
 * Camera method: live webcam preview, capture frames, detect faces, select for enrollment.
 * Includes robust stream attachment, frame verification, and diagnostics.
 */
import { useState, useRef, useEffect, useCallback } from "react";
import { Camera, RefreshCw, ChevronDown, Loader2, AlertCircle, CheckSquare, Square, X, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FaceDetector, FilesetResolver } from "@mediapipe/tasks-vision";
import type { EnrollmentFace } from "./CreatePersonDialog";

let detectorPromise: Promise<FaceDetector> | null = null;
function getDetector(): Promise<FaceDetector> {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm"
      );
      return FaceDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
          delegate: "GPU",
        },
        runningMode: "IMAGE",
        minDetectionConfidence: 0.5,
      });
    })();
  }
  return detectorPromise;
}

interface DetectedFace {
  id: string;
  thumbnail: string;
  blob: Blob;
  confidence: number;
  selected: boolean;
}

interface CameraDiagnostics {
  readyState: number;
  paused: boolean;
  videoWidth: number;
  videoHeight: number;
  trackCount: number;
  trackReadyState: string;
  trackEnabled: boolean;
  trackMuted: boolean;
  trackSettings: string;
  deviceLabel: string;
  lastError: string;
}

interface Props {
  onAddFaces: (faces: EnrollmentFace[]) => void;
}

export default function CameraMethodPanel({ onAddFaces }: Props) {
  const [devices, setDevices] = useState<{ deviceId: string; label: string }[]>([]);
  const [selectedDevice, setSelectedDevice] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamReady, setStreamReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectedFaces, setDetectedFaces] = useState<DetectedFace[]>([]);
  const [diagnostics, setDiagnostics] = useState<CameraDiagnostics | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const startingRef = useRef(false); // prevent concurrent starts
  const diagnosticsIntervalRef = useRef<number | null>(null);

  const enumerateDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const vids = all.filter(d => d.kind === "videoinput").map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `Camera ${i + 1}`,
      }));
      setDevices(vids);
      if (vids.length > 0 && !selectedDevice) setSelectedDevice(vids[0].deviceId);
      setError(null);
    } catch {
      setError("Cannot enumerate camera devices");
    }
  }, [selectedDevice]);

  useEffect(() => { enumerateDevices(); }, [enumerateDevices]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopStreamInternal();
      if (diagnosticsIntervalRef.current) {
        clearInterval(diagnosticsIntervalRef.current);
        diagnosticsIntervalRef.current = null;
      }
    };
  }, []);

  const stopStreamInternal = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const collectDiagnostics = useCallback((): CameraDiagnostics => {
    const video = videoRef.current;
    const stream = streamRef.current;
    const track = stream?.getVideoTracks()[0];
    const device = devices.find(d => d.deviceId === selectedDevice);

    let settingsSummary = "N/A";
    if (track) {
      try {
        const s = track.getSettings();
        settingsSummary = `${s.width ?? "?"}x${s.height ?? "?"} @${s.frameRate ?? "?"}fps device=${s.deviceId?.slice(0, 8) ?? "?"}…`;
      } catch { settingsSummary = "Error reading settings"; }
    }

    return {
      readyState: video?.readyState ?? -1,
      paused: video?.paused ?? true,
      videoWidth: video?.videoWidth ?? 0,
      videoHeight: video?.videoHeight ?? 0,
      trackCount: stream?.getVideoTracks().length ?? 0,
      trackReadyState: track?.readyState ?? "N/A",
      trackEnabled: track?.enabled ?? false,
      trackMuted: track?.muted ?? true,
      trackSettings: settingsSummary,
      deviceLabel: device?.label ?? "Unknown",
      lastError: error ?? "None",
    };
  }, [devices, selectedDevice, error]);

  const startDiagnosticsPolling = useCallback(() => {
    if (diagnosticsIntervalRef.current) clearInterval(diagnosticsIntervalRef.current);
    diagnosticsIntervalRef.current = window.setInterval(() => {
      setDiagnostics(collectDiagnostics());
    }, 500);
  }, [collectDiagnostics]);

  const stopDiagnosticsPolling = useCallback(() => {
    if (diagnosticsIntervalRef.current) {
      clearInterval(diagnosticsIntervalRef.current);
      diagnosticsIntervalRef.current = null;
    }
  }, []);

  /**
   * Robust stream start: attach stream, play, verify real frames arrive.
   */
  const startStream = useCallback(async (deviceId: string) => {
    if (startingRef.current) return; // prevent concurrent
    startingRef.current = true;

    // Stop existing
    stopStreamInternal();
    setStreaming(false);
    setStreamReady(false);
    setError(null);
    setDetectedFaces([]);
    setDiagnostics(null);

    if (!deviceId) { startingRef.current = false; return; }

    const video = videoRef.current;
    if (!video) { startingRef.current = false; setError("Video element not found"); return; }

    try {
      console.log(`[CameraMethod] Starting stream for device: ${deviceId}`);

      // Try exact device first, then fallback
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch (e1) {
        console.warn("[CameraMethod] Exact device failed, trying fallback constraints:", e1);
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { deviceId: { exact: deviceId } },
            audio: false,
          });
        } catch (e2) {
          console.warn("[CameraMethod] Exact device basic failed, trying any camera:", e2);
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }
      }

      // Check if we got stale (component unmounted or new start triggered)
      streamRef.current = stream;

      // Log track info
      const track = stream.getVideoTracks()[0];
      if (track) {
        console.log(`[CameraMethod] Track: readyState=${track.readyState}, enabled=${track.enabled}, muted=${track.muted}`);
        try {
          console.log(`[CameraMethod] Settings:`, track.getSettings());
        } catch {}
      }

      // Re-enumerate to get labels
      enumerateDevices();

      // Attach stream
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;

      // Start playback
      try {
        await video.play();
      } catch (playErr) {
        console.error("[CameraMethod] play() failed:", playErr);
        // Don't bail — autoplay might still work
      }

      setStreaming(true);

      // Start diagnostics polling
      startDiagnosticsPolling();

      // Wait for real frames (up to 3 seconds)
      const startTime = Date.now();
      const waitForFrame = (): Promise<boolean> => {
        return new Promise((resolve) => {
          const check = () => {
            if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
              resolve(true);
              return;
            }
            if (Date.now() - startTime > 3000) {
              resolve(false);
              return;
            }
            requestAnimationFrame(check);
          };
          check();
        });
      };

      const gotFrames = await waitForFrame();

      if (gotFrames) {
        console.log(`[CameraMethod] Stream ready: ${video.videoWidth}x${video.videoHeight}, readyState=${video.readyState}`);
        setStreamReady(true);
        setError(null);
      } else {
        console.warn(`[CameraMethod] No frames after 3s. videoWidth=${video.videoWidth}, readyState=${video.readyState}, paused=${video.paused}`);
        setError("Camera stream started but no frames are rendering. Check diagnostics below.");
        setShowDiagnostics(true);
        setDiagnostics(collectDiagnostics());

        // Try lower resolution retry
        console.log("[CameraMethod] Attempting lower resolution retry...");
        stopStreamInternal();
        try {
          const retryStream = await navigator.mediaDevices.getUserMedia({
            video: { deviceId: { exact: deviceId }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
            audio: false,
          });
          streamRef.current = retryStream;
          video.srcObject = retryStream;
          video.muted = true;
          video.playsInline = true;
          video.autoplay = true;
          try { await video.play(); } catch {}

          const retryStartTime = Date.now();
          const retryGotFrames = await new Promise<boolean>((resolve) => {
            const check = () => {
              if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) { resolve(true); return; }
              if (Date.now() - retryStartTime > 3000) { resolve(false); return; }
              requestAnimationFrame(check);
            };
            check();
          });

          if (retryGotFrames) {
            console.log(`[CameraMethod] Low-res retry succeeded: ${video.videoWidth}x${video.videoHeight}`);
            setStreamReady(true);
            setError(null);
          } else {
            setError("Camera LED is on but no frames are rendering even at low resolution. The camera may be in use by another application.");
            setDiagnostics(collectDiagnostics());
          }
        } catch (retryErr) {
          console.error("[CameraMethod] Low-res retry failed:", retryErr);
          setDiagnostics(collectDiagnostics());
        }
      }
    } catch (e) {
      const err = e instanceof Error ? e : new Error("Camera failed");
      console.error("[CameraMethod] getUserMedia failed:", err);
      if (err.name === "NotAllowedError") {
        setError("Camera access denied. Allow camera in browser settings.");
      } else if (err.name === "NotFoundError") {
        setError("Camera device not found. It may be disconnected.");
      } else if (err.name === "NotReadableError") {
        setError("Camera is in use by another application.");
      } else {
        setError(err.message);
      }
      setDiagnostics(collectDiagnostics());
      setShowDiagnostics(true);
    } finally {
      startingRef.current = false;
    }
  }, [enumerateDevices, stopStreamInternal, collectDiagnostics, startDiagnosticsPolling]);

  const stopStream = useCallback(() => {
    stopStreamInternal();
    setStreaming(false);
    setStreamReady(false);
    stopDiagnosticsPolling();
    setDiagnostics(null);
  }, [stopStreamInternal, stopDiagnosticsPolling]);

  const handleCapture = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !streaming) return;

    if (video.videoWidth === 0 || video.videoHeight === 0) {
      setError("Cannot capture: video has zero dimensions. Check diagnostics.");
      setShowDiagnostics(true);
      setDiagnostics(collectDiagnostics());
      return;
    }

    if (video.readyState < 2) {
      setError("Cannot capture: video not ready yet.");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    // Check if captured frame is black
    const sampleData = ctx.getImageData(0, 0, Math.min(100, canvas.width), Math.min(100, canvas.height)).data;
    let nonBlackPixels = 0;
    for (let i = 0; i < sampleData.length; i += 4) {
      if (sampleData[i] > 5 || sampleData[i + 1] > 5 || sampleData[i + 2] > 5) nonBlackPixels++;
    }
    if (nonBlackPixels < 10) {
      setError("Captured frame is black — video may be paused or not rendering frames. Check diagnostics.");
      setShowDiagnostics(true);
      setDiagnostics(collectDiagnostics());
      return;
    }

    setDetecting(true);
    setError(null);
    try {
      const detector = await getDetector();
      const result = detector.detect(canvas);

      if (result.detections.length === 0) {
        setError("No faces detected. Adjust position and try again.");
        setDetecting(false);
        return;
      }

      const faces: DetectedFace[] = [];
      for (const det of result.detections) {
        const bb = det.boundingBox!;
        const pad = Math.max(bb.width, bb.height) * 0.3;
        const x = Math.max(0, bb.originX - pad);
        const y = Math.max(0, bb.originY - pad);
        const w = Math.min(canvas.width - x, bb.width + pad * 2);
        const h = Math.min(canvas.height - y, bb.height + pad * 2);

        const fc = document.createElement("canvas");
        fc.width = w; fc.height = h;
        fc.getContext("2d")!.drawImage(canvas, x, y, w, h, 0, 0, w, h);

        const blob = await new Promise<Blob>(r => fc.toBlob(b => r(b!), "image/jpeg", 0.92));
        faces.push({
          id: `cam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          thumbnail: URL.createObjectURL(blob),
          blob,
          confidence: det.categories?.[0]?.score ?? 0.9,
          selected: false,
        });
      }

      setDetectedFaces(prev => [...prev, ...faces]);
      setError(null);
    } catch (err) {
      console.error("Camera detection error:", err);
      setError("Face detection failed");
    } finally {
      setDetecting(false);
    }
  }, [streaming, collectDiagnostics]);

  const toggleFace = useCallback((id: string) => {
    setDetectedFaces(prev => prev.map(f => f.id === id ? { ...f, selected: !f.selected } : f));
  }, []);

  const addSelected = useCallback(() => {
    const selected = detectedFaces.filter(f => f.selected);
    if (selected.length === 0) return;
    onAddFaces(selected.map(f => ({
      id: f.id, thumbnail: f.thumbnail, blob: f.blob,
      embedding: null, confidence: f.confidence, source: "camera" as const,
    })));
    setDetectedFaces(prev => prev.map(f => ({ ...f, selected: false })));
  }, [detectedFaces, onAddFaces]);

  const selectedCount = detectedFaces.filter(f => f.selected).length;

  return (
    <div className="space-y-4 border border-border rounded p-4 mt-2">
      {/* Device selector */}
      <div className="flex gap-2 items-center">
        <div className="relative flex-1">
          <select value={selectedDevice} onChange={e => { setSelectedDevice(e.target.value); if (streaming) stopStream(); }}
            className="appearance-none w-full bg-background border border-border rounded px-3 py-2 pr-8 text-xs text-foreground">
            <option value="">Select camera…</option>
            {devices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
          </select>
          <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
        </div>
        <button onClick={enumerateDevices} className="p-2 rounded border border-border hover:bg-accent/20 transition-colors" title="Refresh">
          <RefreshCw className="w-3.5 h-3.5 text-muted-foreground" strokeWidth={1.5} />
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 text-xs text-destructive p-3 bg-destructive/10 border border-destructive/20 rounded">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-medium">{error}</p>
            {!showDiagnostics && streaming && (
              <button onClick={() => { setShowDiagnostics(true); setDiagnostics(collectDiagnostics()); }}
                className="mt-1 underline text-destructive/70 hover:text-destructive">
                Show diagnostics
              </button>
            )}
          </div>
        </div>
      )}

      {/* Start camera button */}
      {!streaming && selectedDevice && !error && (
        <Button onClick={() => startStream(selectedDevice)} className="w-full gap-2 text-xs">
          <Camera className="w-4 h-4" /> Start Camera
        </Button>
      )}
      {!streaming && selectedDevice && error && (
        <Button onClick={() => startStream(selectedDevice)} variant="outline" className="w-full gap-2 text-xs">
          <Camera className="w-4 h-4" /> Retry Camera
        </Button>
      )}

      {/* Live preview — explicit sizing, no overlapping elements */}
      {streaming && (
        <div className="space-y-2">
          <div
            className="relative bg-black rounded overflow-hidden"
            style={{ minHeight: "320px", aspectRatio: "16/9" }}
          >
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                display: "block",
                transform: "scaleX(-1)",
              }}
            />
            {/* Stream ready indicator */}
            {streamReady && (
              <div className="absolute top-2 left-2 flex items-center gap-1 px-2 py-0.5 rounded bg-background/70 text-[10px] text-[hsl(var(--success))]">
                <span className="w-1.5 h-1.5 rounded-full bg-[hsl(var(--success))] animate-pulse" />
                LIVE {diagnostics ? `${diagnostics.videoWidth}×${diagnostics.videoHeight}` : ""}
              </div>
            )}
            {!streamReady && streaming && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/50">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin" /> Waiting for camera frames…
                </div>
              </div>
            )}
            {/* Controls — pointer-events only on buttons */}
            <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex gap-2" style={{ pointerEvents: "auto" }}>
              <Button size="sm" onClick={handleCapture} disabled={detecting || !streamReady} className="text-xs h-8 gap-1">
                {detecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
                Capture
              </Button>
              <Button size="sm" variant="outline" onClick={stopStream} className="text-xs h-8 gap-1 bg-background/80">
                <X className="w-3 h-3" /> Stop
              </Button>
            </div>
          </div>

          {/* Diagnostics toggle */}
          <button onClick={() => { setShowDiagnostics(!showDiagnostics); if (!showDiagnostics) setDiagnostics(collectDiagnostics()); }}
            className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors">
            <Info className="w-3 h-3" /> {showDiagnostics ? "Hide" : "Show"} Camera Diagnostics
          </button>
        </div>
      )}

      {/* Hidden video ref when not streaming */}
      {!streaming && <video ref={videoRef} className="hidden" playsInline muted />}

      {/* Diagnostics Panel */}
      {showDiagnostics && diagnostics && (
        <div className="border border-border/30 rounded p-3 bg-background space-y-1 text-[10px] font-mono text-muted-foreground">
          <p className="text-xs font-sans font-medium text-foreground mb-2 flex items-center gap-1">
            <Info className="w-3 h-3" /> Camera Diagnostics
          </p>
          <p>readyState: <span className="text-foreground">{diagnostics.readyState}</span> {diagnostics.readyState >= 2 ? "✓" : "⚠"}</p>
          <p>paused: <span className="text-foreground">{String(diagnostics.paused)}</span> {diagnostics.paused ? "⚠" : "✓"}</p>
          <p>size: <span className="text-foreground">{diagnostics.videoWidth}×{diagnostics.videoHeight}</span> {diagnostics.videoWidth > 0 ? "✓" : "⚠ zero"}</p>
          <p>tracks: <span className="text-foreground">{diagnostics.trackCount} video track(s)</span></p>
          <p>track.readyState: <span className="text-foreground">{diagnostics.trackReadyState}</span> {diagnostics.trackReadyState === "live" ? "✓" : "⚠"}</p>
          <p>track.enabled: <span className="text-foreground">{String(diagnostics.trackEnabled)}</span> {diagnostics.trackEnabled ? "✓" : "⚠"}</p>
          <p>track.muted: <span className="text-foreground">{String(diagnostics.trackMuted)}</span> {!diagnostics.trackMuted ? "✓" : "⚠"}</p>
          <p>settings: <span className="text-foreground">{diagnostics.trackSettings}</span></p>
          <p>device: <span className="text-foreground">{diagnostics.deviceLabel}</span></p>
          <p>lastError: <span className="text-foreground">{diagnostics.lastError}</span></p>
        </div>
      )}

      {/* Detected faces */}
      {detectedFaces.length > 0 && (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            {detectedFaces.length} face{detectedFaces.length !== 1 ? "s" : ""} captured — select to add
          </p>
          <div className="flex flex-wrap gap-2">
            {detectedFaces.map(face => (
              <button key={face.id} onClick={() => toggleFace(face.id)}
                className={`relative w-20 h-20 rounded overflow-hidden border-2 transition-colors ${
                  face.selected ? "border-primary" : "border-border/30 hover:border-border"
                }`}>
                <img src={face.thumbnail} alt="" className="w-full h-full object-cover" />
                <div className="absolute top-0.5 right-0.5">
                  {face.selected ? <CheckSquare className="w-4 h-4 text-primary bg-background/80 rounded-sm" /> : <Square className="w-4 h-4 text-muted-foreground bg-background/80 rounded-sm" />}
                </div>
              </button>
            ))}
          </div>
          <Button size="sm" disabled={selectedCount === 0} onClick={addSelected} className="text-xs h-8">
            Add {selectedCount} Face{selectedCount !== 1 ? "s" : ""} to Enrollment Set
          </Button>
        </div>
      )}
    </div>
  );
}
