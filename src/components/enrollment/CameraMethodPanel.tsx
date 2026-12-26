/**
 * Camera method: live webcam preview, capture frames, detect faces.
 * Single <video> element (never conditionally unmounted) to prevent black preview.
 */
import { useState, useRef, useEffect, useCallback } from "react";
import { Camera, RefreshCw, ChevronDown, Loader2, AlertCircle, X, Info, RotateCcw, ScanFace, AlertTriangle, Move3d } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getOrCreateImageDetector } from "@/lib/preloader";
import type { EnrollmentFace } from "./CreatePersonDialog";
import FaceTileGrid, { type FaceTileItem } from "./FaceTileGrid";
// Live-overlay + duplicate-check: reuse the app's existing detection + overlay + embedding stack.
import { useMediaPipeFaceDetection } from "@/hooks/useMediaPipeFaceDetection";
import { drawFaceOverlays } from "@/lib/drawOverlay";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { getAuthHeaders } from "@/lib/apiAuth";
import { toast } from "sonner";
import { functionUrl } from "@/lib/backend";
import { GuidedCapture, STEP_PROMPT, type GuidedStep } from "@/lib/guidedCapture";

const FUNC_URL = functionUrl("verification-api");

interface DuplicateWarning { faceId: string; personId: string; name: string; score: number; }

const getDetector = () => getOrCreateImageDetector(0.3);

const VIEW_LABEL: Record<GuidedStep, string> = { front: "Front", left: "Left", right: "Right" };

interface DetectedFace {
  id: string;
  thumbnail: string;
  blob: Blob;
  confidence: number;
  selected: boolean;
  /** taken by a guided step: the front, or turned to the person's left or right */
  view?: GuidedStep;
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
  // Guided capture: the front, then each side, taken as the person turns.
  const guidedRef = useRef<GuidedCapture | null>(null);
  const [guided, setGuided] = useState<{ step: GuidedStep | null; at: number; of: number; noPose: boolean } | null>(null);
  const captureRef = useRef<(view?: GuidedStep) => Promise<boolean>>(async () => false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const startAbortRef = useRef<AbortController | null>(null);
  const lastPlayErrorRef = useRef("");
  const diagIntervalRef = useRef<number>(0);

  // ─── Live face-detection overlay (boxes + eye/nose/mouth landmarks + quality) ───
  const { currentTenant } = useTenant();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number>(0);
  const [liveFaceCount, setLiveFaceCount] = useState(0);
  const [liveQuality, setLiveQuality] = useState(0);
  const [dupWarnings, setDupWarnings] = useState<DuplicateWarning[]>([]);

  // Reuses the same MediaPipe detector + tracker the verification tiles use.
  const { facesRef } = useMediaPipeFaceDetection(videoRef, {
    enabled: streamReady,
    sourceType: "WEB_CAMERA",
    selectedDeviceId: selectedDevice,
  });

  // Overlay render loop: draws bounding boxes, eye/nose/mouth landmarks and a live
  // quality/confidence HUD onto a canvas layered over the (mirrored) video.
  const drawOverlay = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const video = videoRef.current;
    if (!canvas || !container) { rafRef.current = requestAnimationFrame(drawOverlay); return; }

    const rect = container.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) { rafRef.current = requestAnimationFrame(drawOverlay); return; }
    ctx.scale(dpr, dpr);

    const faces = facesRef.current || [];
    const videoW = video?.videoWidth || 0;
    const videoH = video?.videoHeight || 0;
    const overlayOpts = { showLandmarks: true, showBbox: true, showMesh: false, showLandmarkPoints: true };

    const g = guidedRef.current;
    if (g && !g.done) {
      const largest = faces.length
        ? faces.reduce((a, b) => (a.bbox.w * a.bbox.h >= b.bbox.w * b.bbox.h ? a : b))
        : null;
      if (g.update(largest?.pose, performance.now())) {
        const step = g.step;
        void captureRef.current(step ?? undefined).then((ok) => {
          g.captured(ok);
          setGuided({ step: g.step, ...g.position, noPose: false });
        });
      }
    }

    if (faces.length > 0 && videoW > 0) {
      drawFaceOverlays(ctx, faces, rect.width, rect.height, videoW, videoH, false, undefined, null, overlayOpts);
      const avgQ = faces.reduce((s, f) => s + (f.quality ?? 0), 0) / faces.length;
      if (liveFaceCount !== faces.length) setLiveFaceCount(faces.length);
      const qPct = Math.round(avgQ * 100);
      if (Math.abs(liveQuality - qPct) >= 3) setLiveQuality(qPct);
    } else {
      ctx.clearRect(0, 0, rect.width, rect.height);
      if (liveFaceCount !== 0) setLiveFaceCount(0);
    }
    rafRef.current = requestAnimationFrame(drawOverlay);
  }, [facesRef, liveFaceCount, liveQuality]);

  useEffect(() => {
    if (streamReady) {
      rafRef.current = requestAnimationFrame(drawOverlay);
      return () => cancelAnimationFrame(rafRef.current);
    }
  }, [streamReady, drawOverlay]);

  // ─── Duplicate check: embed a captured face and search enrolled identities ───
  const blobToBase64 = (blob: Blob) => new Promise<string>((resolve) => {
    const r = new FileReader(); r.onloadend = () => resolve(r.result as string); r.readAsDataURL(blob);
  });

  const checkDuplicate = useCallback(async (faceId: string, blob: Blob) => {
    try {
      const base64 = await blobToBase64(blob);
      const headers = await getAuthHeaders();
      const res = await fetch(`${FUNC_URL}/extract-embedding`, {
        method: "POST", headers, body: JSON.stringify({ image: base64 }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.no_face || !data.embedding) return;
      const { data: matches } = await supabase.rpc("identify_face", {
        p_embedding: data.embedding,
        p_tenant_id: currentTenant?.id ?? "",
        p_threshold: 0.45,
        p_limit: 1,
      });
      const top = (matches ?? [])[0] as any;
      if (top && top.person_id) {
        const name = top.name || top.full_name || "an enrolled person";
        setDupWarnings((prev) => [...prev.filter((w) => w.faceId !== faceId),
          { faceId, personId: top.person_id, name, score: top.similarity ?? top.score ?? 0 }]);
        toast.warning(`Possible duplicate: "${name}" is already enrolled`);
      }
    } catch { /* duplicate check is best-effort; never blocks enrollment */ }
  }, [currentTenant?.id]);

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

  /** Take a photo of the faces in the frame now; `view`: a guided step's (its largest face only). */
  const captureFrame = useCallback(async (view?: GuidedStep): Promise<boolean> => {
    const video = videoRef.current;
    if (!video || !streamReady) {
      setError("Camera not ready — waiting for frames.");
      return false;
    }
    if (video.videoWidth === 0 || video.videoHeight === 0) {
      setError("Cannot capture: video has zero dimensions.");
      setShowDiagnostics(true);
      setDiagnostics(collectDiagnostics());
      return false;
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
      return false;
    }

    setDetecting(true);
    setError(null);
    try {
      const detector = await getDetector();
      const result = detector.detect(canvas);

      if (result.detections.length === 0) {
        // A guided step simply waits for the next good moment.
        if (!view) setError("No faces detected. Adjust position and try again.");
        setDetecting(false);
        return false;
      }

      // A guided step is of the person enrolling: the largest face.
      const detections = view
        ? [result.detections.reduce((a, b) =>
          ((a.boundingBox?.width ?? 0) * (a.boundingBox?.height ?? 0) >= (b.boundingBox?.width ?? 0) * (b.boundingBox?.height ?? 0) ? a : b))]
        : result.detections;
      const faces: DetectedFace[] = [];
      for (const det of detections) {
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
        const faceId = `cam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        faces.push({
          id: faceId,
          thumbnail: URL.createObjectURL(blob),
          blob,
          confidence: det.categories?.[0]?.score ?? 0.9,
          selected: false,
          view,
        });
        // Warn if this face is already enrolled (best-effort, non-blocking).
        void checkDuplicate(faceId, blob);
      }

      setDetectedFaces(prev => [...prev, ...faces]);
      return true;
    } catch (err) {
      console.error("Camera detection error:", err);
      setError("Face detection failed");
      return false;
    } finally {
      setDetecting(false);
    }
  }, [streamReady, collectDiagnostics]);

  useEffect(() => {
    captureRef.current = captureFrame;
  }, [captureFrame]);

  const handleCapture = useCallback(() => {
    void captureFrame();
  }, [captureFrame]);

  const startGuided = useCallback(() => {
    const g = new GuidedCapture();
    guidedRef.current = g;
    // The steps need each face's head pose, from the face-mesh model.
    const noPose = !facesRef.current.some((f) => f.pose);
    setGuided({ step: g.step, ...g.position, noPose });
  }, [facesRef]);

  const stopGuided = useCallback(() => {
    guidedRef.current = null;
    setGuided(null);
  }, []);

  // Until the mesh model reports a pose, say so; drop the note once one comes.
  useEffect(() => {
    if (!guided?.noPose) return;
    const iv = setInterval(() => {
      if (facesRef.current.some((f) => f.pose)) setGuided((g) => (g ? { ...g, noPose: false } : g));
    }, 500);
    return () => clearInterval(iv);
  }, [guided?.noPose, facesRef]);

  const handleAddSelected = useCallback((selectedIds: string[]) => {
    const idSet = new Set(selectedIds);
    const selected = detectedFaces.filter(f => idSet.has(f.id));
    if (selected.length === 0) return;
    onAddFaces(selected.map(f => ({
      id: f.id,
      // Mint a separate URL for the same blob rather than handing over this
      // panel's. The parent revokes what it receives (see
      // CreatePersonDialog.clearEnrollmentSet), and this panel keeps showing
      // the face in its own grid afterwards — sharing one URL means whichever
      // side clears first breaks the other's thumbnails.
      thumbnail: URL.createObjectURL(f.blob),
      blob: f.blob,
      embedding: null, confidence: f.confidence, source: "camera" as const,
    })));
  }, [detectedFaces, onAddFaces]);

  // Detected faces each hold an object URL, and nothing released them: they
  // accumulated for the lifetime of the page, one per detected face per
  // detection pass. Give the grid a clear control and release everything on
  // unmount.
  const clearFaces = useCallback(() => {
    detectedFaces.forEach(f => URL.revokeObjectURL(f.thumbnail));
    setDetectedFaces([]);
    setDupWarnings([]);
  }, [detectedFaces]);

  // A ref mirror so the unmount cleanup sees the final list rather than the
  // one captured when the effect first ran.
  const detectedFacesRef = useRef<DetectedFace[]>([]);
  useEffect(() => {
    detectedFacesRef.current = detectedFaces;
  }, [detectedFaces]);

  useEffect(() => {
    return () => {
      detectedFacesRef.current.forEach(f => URL.revokeObjectURL(f.thumbnail));
      detectedFacesRef.current = [];
    };
  }, []);

  const faceTileItems: FaceTileItem[] = detectedFaces.map(f => ({
    id: f.id,
    thumbnail: f.thumbnail,
    confidence: f.confidence,
    label: f.view ? VIEW_LABEL[f.view] : undefined,
  }));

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
                className="mt-1 underline text-destructive/70 hover:text-destructive text-10">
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
        ref={containerRef}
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

        {/* Real-time detection overlay (mirrored to match the video): bbox + eye/nose/mouth landmarks */}
        <canvas
          ref={canvasRef}
          className="absolute inset-0 pointer-events-none"
          style={{ transform: "scaleX(-1)" }}
        />

        {/* Live indicator */}
        {streamReady && (
          <div className="absolute top-2 left-2 flex items-center gap-1 px-2 py-0.5 rounded bg-background/70 text-10 font-mono">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            <span className="text-emerald-500">LIVE</span>
            <span className="text-muted-foreground">{liveRes}</span>
          </div>
        )}

        {/* Live detection HUD: face count + quality */}
        {streamReady && (
          <div className="absolute top-2 right-2 flex items-center gap-2 px-2 py-0.5 rounded bg-background/70 text-10 font-mono">
            <ScanFace className="w-3 h-3 text-primary" />
            <span className={liveFaceCount > 0 ? "text-emerald-500" : "text-muted-foreground"}>
              {liveFaceCount} face{liveFaceCount === 1 ? "" : "s"}
            </span>
            {liveFaceCount > 0 && (
              <span className={liveQuality >= 60 ? "text-emerald-500" : liveQuality >= 35 ? "text-amber-500" : "text-destructive"}>
                Q {liveQuality}%
              </span>
            )}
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

        {/* Guided capture: what to do now */}
        {streaming && guided && (
          <div
            className="absolute top-9 left-1/2 -translate-x-1/2 max-w-[90%] rounded bg-background/85 px-3 py-1.5 text-center text-xs text-foreground"
            data-testid="guided-prompt"
            aria-live="polite"
          >
            {guided.step
              ? <>
                <span className="font-mono text-muted-foreground">{guided.at}/{guided.of} </span>
                {STEP_PROMPT[guided.step]}
                {guided.noPose && <span className="block text-10 text-muted-foreground">Waiting for the face model to see your head's angle…</span>}
              </>
              : "Done: the front and both sides are captured. Add them below."}
          </div>
        )}

        {/* Controls */}
        {streaming && (
          <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex gap-2">
            <Button size="sm" onClick={handleCapture} disabled={detecting || !streamReady} className="text-xs h-8 gap-1">
              {detecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
              {streamReady ? "Capture" : "Not Ready"}
            </Button>
            {guided?.step
              ? (
                <Button size="sm" variant="outline" onClick={stopGuided} className="text-xs h-8 gap-1 bg-background/80">
                  <X className="w-3 h-3" /> Stop guide
                </Button>
              )
              : (
                <Button
                  size="sm" variant="outline" onClick={startGuided} disabled={!streamReady}
                  className="text-xs h-8 gap-1 bg-background/80"
                  title="Captures the face from the front and turned a little to each side, which helps recognise the person when they turn"
                >
                  <Move3d className="w-3 h-3" /> Guided capture
                </Button>
              )}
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
            className="flex items-center gap-1 text-10 text-muted-foreground hover:text-foreground transition-colors">
            <Info className="w-3 h-3" /> {showDiagnostics ? "Hide" : "Show"} Camera Diagnostics
          </button>
          {status === "error" && (
            <Button variant="ghost" size="sm" className="h-5 text-10 gap-1 px-2" onClick={() => startStream(selectedDevice)}>
              <RotateCcw className="w-3 h-3" /> Force Restart
            </Button>
          )}
        </div>
      )}

      {/* Diagnostics Panel */}
      {showDiagnostics && diagnostics && (
        <div className="border border-border/30 rounded p-3 bg-muted/20 space-y-1 text-10 font-mono text-muted-foreground">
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
            <Button variant="outline" size="sm" className="h-6 text-10 gap-1" onClick={() => startStream(selectedDevice)}>
              <RotateCcw className="w-3 h-3" /> Force Restart Camera
            </Button>
          </div>
        </div>
      )}

      {/* Duplicate-match warnings for captured faces */}
      {dupWarnings.length > 0 && (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 space-y-1">
          {dupWarnings.map((w) => (
            <div key={w.faceId} className="flex items-center gap-2 text-11 text-amber-500">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                A captured face already matches <span className="font-semibold">{w.name}</span>
                {w.score ? ` (${(w.score * 100).toFixed(0)}%)` : ""} — enrolling will add another template.
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Detected faces */}
      <FaceTileGrid
        faces={faceTileItems}
        onAddSelected={handleAddSelected}
        onClearAll={clearFaces}
      />
    </div>
  );
}
