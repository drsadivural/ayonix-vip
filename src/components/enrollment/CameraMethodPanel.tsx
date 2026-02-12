/**
 * Camera method: live webcam preview, capture frames, detect faces.
 * Single <video> element (never conditionally unmounted) to prevent black preview.
 */
import { useState, useRef, useEffect, useCallback } from "react";
import { Camera, RefreshCw, ChevronDown, Loader2, AlertCircle, CheckSquare, Square, X, Info, RotateCcw } from "lucide-react";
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
        minDetectionConfidence: 0.3,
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
  isSecureContext: boolean;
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
  lastPlayError: string;
}

interface Props {
  onAddFaces: (faces: EnrollmentFace[]) => void;
}

export default function CameraMethodPanel({ onAddFaces }: Props) {
  const [devices, setDevices] = useState<{ deviceId: string; label: string }[]>([]);
  const [selectedDevice, setSelectedDevice] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamReady, setStreamReady] = useState(false);
  const [status, setStatus] = useState<"idle" | "starting" | "live" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectedFaces, setDetectedFaces] = useState<DetectedFace[]>([]);
  const [diagnostics, setDiagnostics] = useState<CameraDiagnostics | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [liveRes, setLiveRes] = useState("");

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const startAbortRef = useRef<AbortController | null>(null);
  const lastPlayErrorRef = useRef("");
  const diagIntervalRef = useRef<number>(0);

  // ─── Enumerate devices ───
  const enumerateDevices = useCallback(async () => {
    try {
      // Need a temp stream to get labels on first call
      let tempStream: MediaStream | null = null;
      const existing = await navigator.mediaDevices.enumerateDevices();
      const hasLabels = existing.some(d => d.kind === "videoinput" && d.label);
      if (!hasLabels) {
        try {
          tempStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } catch {
          // permission denied — we'll still try to list
        }
      }

      const all = await navigator.mediaDevices.enumerateDevices();
      const vids = all.filter(d => d.kind === "videoinput").map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `Camera ${i + 1}`,
      }));

      if (tempStream) tempStream.getTracks().forEach(t => t.stop());

      setDevices(vids);
      if (vids.length > 0 && !selectedDevice) setSelectedDevice(vids[0].deviceId);
      return vids;
    } catch {
      setError("Cannot enumerate camera devices");
      return [];
    }
  }, [selectedDevice]);

  useEffect(() => { enumerateDevices(); }, []);

  // ─── Cleanup on unmount ───
  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
      if (startAbortRef.current) startAbortRef.current.abort();
      if (diagIntervalRef.current) clearInterval(diagIntervalRef.current);
    };
  }, []);

  // ─── Collect diagnostics ───
  const collectDiagnostics = useCallback((): CameraDiagnostics => {
    const video = videoRef.current;
    const stream = streamRef.current;
    const track = stream?.getVideoTracks()[0];
    const device = devices.find(d => d.deviceId === selectedDevice);

    let settingsSummary = "N/A";
    if (track) {
      try {
        const s = track.getSettings();
        settingsSummary = `${s.width ?? "?"}×${s.height ?? "?"} @${s.frameRate ?? "?"}fps device=${s.deviceId?.slice(0, 8) ?? "?"}…`;
      } catch { settingsSummary = "Error reading settings"; }
    }

    return {
      isSecureContext: window.isSecureContext,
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
      lastPlayError: lastPlayErrorRef.current || "None",
    };
  }, [devices, selectedDevice, error]);

  // ─── Stop stream ───
  const stopStream = useCallback(() => {
    if (startAbortRef.current) startAbortRef.current.abort();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    if (diagIntervalRef.current) { clearInterval(diagIntervalRef.current); diagIntervalRef.current = 0; }
    setStreaming(false);
    setStreamReady(false);
    setStatus("idle");
    setLiveRes("");
    setDiagnostics(null);
  }, []);

  // ─── Start stream (single source of truth) ───
  const startStream = useCallback(async (deviceId: string) => {
    // Abort any in-flight start
    if (startAbortRef.current) startAbortRef.current.abort();
    const abort = new AbortController();
    startAbortRef.current = abort;

    // Check secure context
    if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
      setError("Camera requires HTTPS. Please access this page over HTTPS.");
      setStatus("error");
      return;
    }

    // A) Cleanup existing
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    const video = videoRef.current;
    if (!video) { setError("Video element not mounted"); setStatus("error"); return; }
    video.srcObject = null;

    // Wait a frame for DOM to settle
    await new Promise(r => requestAnimationFrame(r));
    if (abort.signal.aborted) return;

    setStatus("starting");
    setStreaming(true);
    setStreamReady(false);
    setError(null);
    setLiveRes("");
    lastPlayErrorRef.current = "";

    // B) Request stream with fallback chain
    let stream: MediaStream;
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: deviceId } },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
    } catch (e: any) {
      if (abort.signal.aborted) return;
      if (e.name === "NotAllowedError") setError("Camera access denied. Allow camera in browser settings and retry.");
      else if (e.name === "NotFoundError") setError("No camera found. Check connection and click Refresh.");
      else if (e.name === "NotReadableError" || e.name === "TrackStartError") setError("Camera in use by another app (Zoom, Teams, OBS). Close it and retry.");
      else if (e.name === "SecurityError") setError("Camera requires HTTPS.");
      else setError(`Camera error: ${e.message}`);
      setStatus("error");
      setShowDiagnostics(true);
      setDiagnostics(collectDiagnostics());
      return;
    }

    if (abort.signal.aborted) { stream.getTracks().forEach(t => t.stop()); return; }
    streamRef.current = stream;

    // C) Bind stream
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.setAttribute("playsinline", "true");
    video.srcObject = stream;

    // D) Start playback
    try {
      await video.play();
    } catch (playErr: any) {
      lastPlayErrorRef.current = playErr?.message || String(playErr);
      console.warn("[Camera] play() error (may still work via autoplay):", playErr);
    }

    if (abort.signal.aborted) return;

    // E) Wait for real frames
    const gotFrames = await new Promise<boolean>((resolve) => {
      const deadline = Date.now() + 2500;
      const check = () => {
        if (abort.signal.aborted) { resolve(false); return; }
        if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) { resolve(true); return; }
        if (Date.now() > deadline) { resolve(false); return; }
        requestAnimationFrame(check);
      };
      check();
    });

    if (abort.signal.aborted) return;

    if (gotFrames) {
      setStreamReady(true);
      setStatus("live");
      setLiveRes(`${video.videoWidth}×${video.videoHeight}`);
      setError(null);
    } else {
      // Low-res retry
      console.warn("[Camera] No frames, trying low-res retry…");
      stream.getTracks().forEach(t => t.stop());
      try {
        const retryStream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: deviceId }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
          audio: false,
        });
        if (abort.signal.aborted) { retryStream.getTracks().forEach(t => t.stop()); return; }
        streamRef.current = retryStream;
        video.srcObject = retryStream;
        try { await video.play(); } catch {}

        const retryOk = await new Promise<boolean>((resolve) => {
          const deadline = Date.now() + 2500;
          const check = () => {
            if (abort.signal.aborted) { resolve(false); return; }
            if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) { resolve(true); return; }
            if (Date.now() > deadline) { resolve(false); return; }
            requestAnimationFrame(check);
          };
          check();
        });

        if (abort.signal.aborted) return;

        if (retryOk) {
          setStreamReady(true);
          setStatus("live");
          setLiveRes(`${video.videoWidth}×${video.videoHeight}`);
          setError(null);
        } else {
          setError("Camera LED is on but no frames are rendering. The camera may be in use by another app.");
          setStatus("error");
          setShowDiagnostics(true);
          setDiagnostics(collectDiagnostics());
        }
      } catch {
        setError("Camera LED is on but low-res retry also failed.");
        setStatus("error");
        setShowDiagnostics(true);
        setDiagnostics(collectDiagnostics());
      }
    }

    // Start diagnostics polling while streaming
    if (diagIntervalRef.current) clearInterval(diagIntervalRef.current);
    diagIntervalRef.current = window.setInterval(() => {
      if (videoRef.current) {
        const w = videoRef.current.videoWidth;
        const h = videoRef.current.videoHeight;
        if (w > 0 && h > 0) setLiveRes(`${w}×${h}`);
      }
      if (showDiagnostics) setDiagnostics(collectDiagnostics());
    }, 1000);
  }, [collectDiagnostics, showDiagnostics]);

  // Auto-start when device is selected
  const handleDeviceChange = useCallback((newDeviceId: string) => {
    setSelectedDevice(newDeviceId);
    if (streaming) {
      startStream(newDeviceId);
    }
  }, [streaming, startStream]);

  const handleCapture = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !streamReady) {
      setError("Camera not ready — waiting for frames.");
      return;
    }
    if (video.videoWidth === 0 || video.videoHeight === 0) {
      setError("Cannot capture: video has zero dimensions.");
      setShowDiagnostics(true);
      setDiagnostics(collectDiagnostics());
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    // Verify not black
    const sample = ctx.getImageData(0, 0, Math.min(100, canvas.width), Math.min(100, canvas.height)).data;
    let nonBlack = 0;
    for (let i = 0; i < sample.length; i += 4) {
      if (sample[i] > 5 || sample[i + 1] > 5 || sample[i + 2] > 5) nonBlack++;
    }
    if (nonBlack < 10) {
      setError("Captured frame is black — video may not be rendering.");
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
        const pad = Math.max(bb.width, bb.height) * 0.5;
        const x = Math.max(0, bb.originX - pad);
        const y = Math.max(0, bb.originY - pad);
        const w = Math.min(canvas.width - x, bb.width + pad * 2);
        const h = Math.min(canvas.height - y, bb.height + pad * 2);

        const fc = document.createElement("canvas");
        fc.width = Math.max(1, Math.round(w));
        fc.height = Math.max(1, Math.round(h));
        fc.getContext("2d")!.drawImage(canvas, x, y, w, h, 0, 0, fc.width, fc.height);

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
    } catch (err) {
      console.error("Camera detection error:", err);
      setError("Face detection failed");
    } finally {
      setDetecting(false);
    }
  }, [streamReady, collectDiagnostics]);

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
          <select value={selectedDevice} onChange={e => handleDeviceChange(e.target.value)}
            className="appearance-none w-full bg-background border border-border rounded px-3 py-2 pr-8 text-xs text-foreground">
            <option value="">Select camera…</option>
            {devices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
          </select>
          <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
        </div>
        <button onClick={enumerateDevices} className="p-2 rounded border border-border hover:bg-accent/20 transition-colors" title="Refresh camera list">
          <RefreshCw className="w-3.5 h-3.5 text-muted-foreground" strokeWidth={1.5} />
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 text-xs text-destructive p-3 bg-destructive/10 border border-destructive/20 rounded">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-medium">{error}</p>
            {!showDiagnostics && (
              <button onClick={() => { setShowDiagnostics(true); setDiagnostics(collectDiagnostics()); }}
                className="mt-1 underline text-destructive/70 hover:text-destructive text-[10px]">
                Show diagnostics
              </button>
            )}
          </div>
        </div>
      )}

      {/* Start / Retry buttons */}
      {!streaming && selectedDevice && (
        <Button onClick={() => startStream(selectedDevice)} variant={error ? "outline" : "default"} className="w-full gap-2 text-xs">
          <Camera className="w-4 h-4" /> {error ? "Retry Camera" : "Start Camera"}
        </Button>
      )}

      {/* 
        CRITICAL: Single <video> element — NEVER conditionally unmount.
        Hidden via CSS when not streaming to prevent 0-size/missing ref bugs.
      */}
      <div
        className={`relative rounded overflow-hidden ${streaming ? "block" : "hidden"}`}
        style={{ minHeight: streaming ? "320px" : 0, background: "#000" }}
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
            minHeight: "320px",
            transform: "scaleX(-1)",
          }}
        />

        {/* Live indicator */}
        {streamReady && (
          <div className="absolute top-2 left-2 flex items-center gap-1 px-2 py-0.5 rounded bg-background/70 text-[10px] font-mono">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            <span className="text-emerald-500">LIVE</span>
            <span className="text-muted-foreground">{liveRes}</span>
          </div>
        )}

        {/* Starting overlay — pointer-events:none so video is not hidden */}
        {streaming && !streamReady && status === "starting" && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none" style={{ background: "rgba(0,0,0,0.4)" }}>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" /> Waiting for camera frames…
            </div>
          </div>
        )}

        {/* Controls */}
        {streaming && (
          <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex gap-2">
            <Button size="sm" onClick={handleCapture} disabled={detecting || !streamReady} className="text-xs h-8 gap-1">
              {detecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
              {streamReady ? "Capture" : "Not Ready"}
            </Button>
            <Button size="sm" variant="outline" onClick={stopStream} className="text-xs h-8 gap-1 bg-background/80">
              <X className="w-3 h-3" /> Stop
            </Button>
          </div>
        )}
      </div>

      {/* Diagnostics toggle */}
      {streaming && (
        <div className="flex items-center gap-2">
          <button onClick={() => { setShowDiagnostics(!showDiagnostics); if (!showDiagnostics) setDiagnostics(collectDiagnostics()); }}
            className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors">
            <Info className="w-3 h-3" /> {showDiagnostics ? "Hide" : "Show"} Camera Diagnostics
          </button>
          {status === "error" && (
            <Button variant="ghost" size="sm" className="h-5 text-[10px] gap-1 px-2" onClick={() => startStream(selectedDevice)}>
              <RotateCcw className="w-3 h-3" /> Force Restart
            </Button>
          )}
        </div>
      )}

      {/* Diagnostics Panel */}
      {showDiagnostics && diagnostics && (
        <div className="border border-border/30 rounded p-3 bg-muted/20 space-y-1 text-[10px] font-mono text-muted-foreground">
          <p className="text-xs font-sans font-medium text-foreground mb-2 flex items-center gap-1">
            <Info className="w-3 h-3" /> Camera Diagnostics
          </p>
          <p>isSecureContext: <span className="text-foreground">{String(diagnostics.isSecureContext)}</span> {diagnostics.isSecureContext ? "✓" : "⚠ HTTPS required"}</p>
          <p>readyState: <span className="text-foreground">{diagnostics.readyState}</span> {diagnostics.readyState >= 2 ? "✓" : "⚠"}</p>
          <p>paused: <span className="text-foreground">{String(diagnostics.paused)}</span> {diagnostics.paused ? "⚠" : "✓"}</p>
          <p>size: <span className="text-foreground">{diagnostics.videoWidth}×{diagnostics.videoHeight}</span> {diagnostics.videoWidth > 0 ? "✓" : "⚠ zero — no frames rendering"}</p>
          <p>tracks: <span className="text-foreground">{diagnostics.trackCount} video track(s)</span></p>
          <p>track.readyState: <span className="text-foreground">{diagnostics.trackReadyState}</span> {diagnostics.trackReadyState === "live" ? "✓" : "⚠"}</p>
          <p>track.enabled: <span className="text-foreground">{String(diagnostics.trackEnabled)}</span> {diagnostics.trackEnabled ? "✓" : "⚠"}</p>
          <p>track.muted: <span className="text-foreground">{String(diagnostics.trackMuted)}</span> {!diagnostics.trackMuted ? "✓" : "⚠"}</p>
          <p>settings: <span className="text-foreground">{diagnostics.trackSettings}</span></p>
          <p>device: <span className="text-foreground">{diagnostics.deviceLabel}</span></p>
          <p>getUserMedia error: <span className="text-foreground">{diagnostics.lastError}</span></p>
          <p>play() error: <span className="text-foreground">{diagnostics.lastPlayError}</span></p>
          <div className="mt-2 pt-2 border-t border-border/30">
            <Button variant="outline" size="sm" className="h-6 text-[10px] gap-1" onClick={() => startStream(selectedDevice)}>
              <RotateCcw className="w-3 h-3" /> Force Restart Camera
            </Button>
          </div>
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
