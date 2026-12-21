/**
 * Video enrolment: play a video file from this computer and pick the person's
 * faces from it. Faces are detected in the browser while the video plays
 * (about one frame a second) or on the frame shown (Capture Frame, which also
 * looks closer, in tiles, for faces far from the camera); the same face seen
 * again is counted rather than listed twice. Nothing leaves the browser until
 * the chosen faces are enrolled.
 */
import { useState, useRef, useCallback, useEffect, type DragEvent } from "react";
import { AlertCircle, Loader2, Camera, Play, Pause, SkipForward, SkipBack, Upload, Video, Zap, ZapOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getOrCreateImageDetector, getOrCreateImageLandmarker } from "@/lib/preloader";
import { detectFacesTiled, landmarksBox } from "@/lib/tiledFaceDetection";
import type { EnrollmentFace } from "./CreatePersonDialog";
import FaceTileGrid, { type FaceTileItem } from "./FaceTileGrid";

const getDetector = () => getOrCreateImageDetector(0.3);

/** How often faces are looked for while the video plays. */
const AUTO_DETECT_MS = 800;
/** Faces whose 8×8 hashes differ in fewer bits than this are the same face. */
const SAME_FACE_BITS = 12;

interface DetectedFace {
  id: string;
  thumbnail: string;
  blob: Blob;
  confidence: number;
  frameTimestamp?: number;
  /** A small perceptual hash, to tell a face already found. */
  hash: string;
  seenCount: number;
}

interface Props {
  onAddFaces: (faces: EnrollmentFace[]) => void;
}

/** A video file the panel can play: by its type, or its name where the browser gives no type. */
function isVideoFile(file: Pick<File, "type" | "name">): boolean {
  if (file.type) return file.type.startsWith("video/");
  return /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i.test(file.name);
}

/** Simple perceptual hash: the face at 8×8, each pixel brighter than the mean or not. */
function computeFaceHash(canvas: HTMLCanvasElement): string {
  const small = document.createElement("canvas");
  small.width = 8;
  small.height = 8;
  const ctx = small.getContext("2d")!;
  ctx.drawImage(canvas, 0, 0, 8, 8);
  const d = ctx.getImageData(0, 0, 8, 8).data;
  let avg = 0;
  for (let i = 0; i < d.length; i += 4) avg += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  avg /= 64;
  let hash = "";
  for (let i = 0; i < d.length; i += 4) {
    hash += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] >= avg ? "1" : "0";
  }
  return hash;
}

function hammingDistance(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) d++;
  return d;
}

export default function VideoMethodPanel({ onAddFaces }: Props) {
  const [video, setVideo] = useState<{ url: string; name: string } | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectedFaces, setDetectedFaces] = useState<DetectedFace[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [autoCapture, setAutoCapture] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [stats, setStats] = useState({ framesProcessed: 0, facesDetected: 0 });

  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const autoCaptureRef = useRef(autoCapture);
  const facesRef = useRef<DetectedFace[]>([]);
  const videoUrlRef = useRef<string | null>(null);

  useEffect(() => { autoCaptureRef.current = autoCapture; }, [autoCapture]);
  useEffect(() => { facesRef.current = detectedFaces; }, [detectedFaces]);

  // The panel's own object URLs (the video, the faces it shows) go with it.
  useEffect(() => {
    return () => {
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
      facesRef.current.forEach((f) => URL.revokeObjectURL(f.thumbnail));
      facesRef.current = [];
    };
  }, []);

  const clearFaces = useCallback(() => {
    facesRef.current.forEach((f) => URL.revokeObjectURL(f.thumbnail));
    facesRef.current = [];
    setDetectedFaces([]);
    setStats({ framesProcessed: 0, facesDetected: 0 });
  }, []);

  // ─── The video file ───
  const openFile = useCallback((files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!isVideoFile(file)) {
      setError("Choose a video file (mp4, mov or webm).");
      return;
    }
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    const url = URL.createObjectURL(file);
    videoUrlRef.current = url;
    setVideo({ url, name: file.name });
    setError(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    clearFaces();
  }, [clearFaces]);

  const onDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    openFile(e.dataTransfer.files);
  }, [openFile]);

  // ─── A face from a detection ───
  const cropDetection = useCallback((canvas: HTMLCanvasElement, det: { boundingBox?: { originX: number; originY: number; width: number; height: number }; categories?: { score: number }[] }, timestamp?: number): DetectedFace | null => {
    const bb = det.boundingBox;
    if (!bb) return null;
    const pad = Math.max(bb.width, bb.height) * 0.5;
    const x = Math.max(0, bb.originX - pad);
    const y = Math.max(0, bb.originY - pad);
    const w = Math.min(canvas.width - x, bb.width + pad * 2);
    const h = Math.min(canvas.height - y, bb.height + pad * 2);

    const fc = document.createElement("canvas");
    fc.width = Math.max(32, Math.round(w));
    fc.height = Math.max(32, Math.round(h));
    fc.getContext("2d")!.drawImage(canvas, x, y, w, h, 0, 0, fc.width, fc.height);

    const hash = computeFaceHash(fc);
    const existing = facesRef.current.find((f) => hammingDistance(f.hash, hash) < SAME_FACE_BITS);
    if (existing) {
      // The same face again: counted, not listed twice.
      setDetectedFaces((prev) =>
        prev.map((f) => (f.id === existing.id ? { ...f, seenCount: f.seenCount + 1, frameTimestamp: timestamp ?? f.frameTimestamp } : f)),
      );
      return null;
    }

    const dataUrl = fc.toDataURL("image/jpeg", 0.92);
    const binary = atob(dataUrl.split(",")[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: "image/jpeg" });

    const face: DetectedFace = {
      id: `video_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      thumbnail: URL.createObjectURL(blob),
      blob,
      confidence: det.categories?.[0]?.score ?? 0.9,
      frameTimestamp: timestamp,
      hash,
      seenCount: 1,
    };
    // Known at once, so a second detection in the same frame is not listed again.
    facesRef.current = [...facesRef.current, face];
    return face;
  }, []);

  // ─── The frame shown: at a glance while playing, or closely when asked ───
  const captureFrame = useCallback(async (thorough = false) => {
    const el = videoRef.current;
    if (!el || el.readyState < 2) {
      setError("The video is not ready yet: wait for it to load.");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = el.videoWidth;
    canvas.height = el.videoHeight;
    canvas.getContext("2d")!.drawImage(el, 0, 0);

    setDetecting(true);
    setError(null);
    try {
      const detector = await getDetector();
      let detections: { boundingBox?: { originX: number; originY: number; width: number; height: number }; categories?: { score: number }[] }[];
      if (thorough) {
        // The whole frame and tiles of it, as for a photo: faces far from the camera too.
        const landmarker = await getOrCreateImageLandmarker().catch(() => null);
        const findFace = landmarker ? (crop: HTMLCanvasElement) => landmarksBox(landmarker.detect(crop).faceLandmarks[0]) : undefined;
        detections = detectFacesTiled(canvas, detector, { findFace }).faces.map((f) => ({
          boundingBox: { originX: f.x, originY: f.y, width: f.width, height: f.height },
          categories: [{ score: f.score }],
        }));
      } else {
        detections = detector.detect(canvas).detections;
      }
      setStats((s) => ({ framesProcessed: s.framesProcessed + 1, facesDetected: s.facesDetected + detections.length }));
      if (detections.length === 0) {
        if (thorough) setError("No face in this frame. Try another moment of the video.");
        return;
      }
      const found: DetectedFace[] = [];
      for (const det of detections) {
        const face = cropDetection(canvas, det, el.currentTime);
        if (face) found.push(face);
      }
      if (found.length) setDetectedFaces((prev) => [...prev, ...found]);
    } catch (err) {
      console.error("Video frame detection error:", err);
      setError("Face detection failed on this frame.");
    } finally {
      setDetecting(false);
    }
  }, [cropDetection]);

  // ─── Playback ───
  useEffect(() => {
    const el = videoRef.current;
    if (!video || !el) return;
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onTime = () => {
      setCurrentTime(el.currentTime);
      setDuration(el.duration || 0);
    };
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onPause);
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("loadedmetadata", onTime);
    return () => {
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onPause);
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("loadedmetadata", onTime);
    };
  }, [video]);

  useEffect(() => {
    if (!isPlaying || !autoCapture) return;
    const iv = window.setInterval(() => {
      if (autoCaptureRef.current) void captureFrame();
    }, AUTO_DETECT_MS);
    return () => clearInterval(iv);
  }, [isPlaying, autoCapture, captureFrame]);

  const seek = useCallback((delta: number) => {
    if (videoRef.current) videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime + delta);
  }, []);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) void el.play();
    else el.pause();
  }, []);

  // The enrolment set gets its own copies of the pictures: it releases them
  // when it is cleared, while this panel still shows its own.
  const handleAddSelected = useCallback((selectedIds: string[]) => {
    const idSet = new Set(selectedIds);
    const selected = detectedFaces.filter((f) => idSet.has(f.id));
    if (selected.length === 0) return;
    onAddFaces(selected.map((f) => ({
      id: f.id,
      thumbnail: URL.createObjectURL(f.blob),
      blob: f.blob,
      embedding: null,
      confidence: f.confidence,
      source: "video" as const,
    })));
  }, [detectedFaces, onAddFaces]);

  const faceTileItems: FaceTileItem[] = detectedFaces.map((f) => ({
    id: f.id,
    thumbnail: f.thumbnail,
    confidence: f.confidence,
    frameTimestamp: f.frameTimestamp,
    seenCount: f.seenCount,
  }));

  return (
    <div className="space-y-4 border border-border rounded p-4 mt-2" data-testid="video-method-panel">
      <div
        role="button"
        tabIndex={0}
        onClick={() => fileRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            fileRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex flex-col items-center justify-center gap-2 rounded border-2 border-dashed px-4 py-6 text-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          dragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/50"
        }`}
        data-testid="video-drop"
      >
        {video ? <Video className="w-6 h-6 text-primary" /> : <Upload className="w-6 h-6 text-muted-foreground" />}
        <p className="text-sm text-foreground">
          {video ? <span className="font-medium">{video.name}</span> : "Drop a video here, or click to choose one"}
        </p>
        <p className="text-xs text-muted-foreground">
          {video ? "Click or drop another to replace it." : "mp4, mov or webm. Faces are found as it plays."}
        </p>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="video/mp4,video/quicktime,video/webm,video/*"
        className="hidden"
        data-testid="video-file"
        onChange={(e) => {
          openFile(e.target.files);
          e.target.value = "";
        }}
      />

      {video && (
        <div className="space-y-3">
          <div className="relative aspect-video bg-black rounded overflow-hidden">
            <video ref={videoRef} src={video.url} className="w-full h-full object-contain" playsInline />
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <Button variant="outline" size="sm" onClick={() => seek(-10)} className="h-7 text-10 px-1.5" aria-label="Back 10 seconds"><SkipBack className="w-3 h-3" /></Button>
              <Button variant="outline" size="sm" onClick={() => seek(-5)} className="h-7 text-10 px-1.5">-5s</Button>
              <Button variant="outline" size="sm" onClick={togglePlay} className="h-7 text-10 px-2 gap-1" aria-label={isPlaying ? "Pause" : "Play"}>
                {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              </Button>
              <Button variant="outline" size="sm" onClick={() => seek(5)} className="h-7 text-10 px-1.5">+5s</Button>
              <Button variant="outline" size="sm" onClick={() => seek(10)} className="h-7 text-10 px-1.5" aria-label="Forward 10 seconds"><SkipForward className="w-3 h-3" /></Button>
            </div>
            <span className="text-10 text-muted-foreground font-mono">
              {currentTime.toFixed(1)}s / {duration.toFixed(1)}s
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant={autoCapture ? "default" : "outline"}
              size="sm"
              onClick={() => setAutoCapture(!autoCapture)}
              className="gap-1.5 text-10 h-8"
            >
              {autoCapture ? <Zap className="w-3 h-3" /> : <ZapOff className="w-3 h-3" />}
              Auto-Detect {autoCapture ? "ON" : "OFF"}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void captureFrame(true)} disabled={detecting} className="gap-1.5 text-10 h-8 flex-1">
              {detecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
              Capture Frame
            </Button>
          </div>

          {autoCapture && isPlaying && (
            <div className="flex items-center gap-2 text-10 text-primary/70 bg-primary/5 px-3 py-1.5 rounded border border-primary/10">
              <Zap className="w-3 h-3 animate-pulse" />
              Finding faces while it plays (about one frame a second)
            </div>
          )}

          <div className="flex items-center gap-4 text-9 text-muted-foreground/60 px-1">
            <span>Frames: {stats.framesProcessed}</span>
            <span>Faces seen: {stats.facesDetected}</span>
            <span>Different faces: {detectedFaces.length}</span>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-center gap-2 text-xs text-destructive p-2 bg-destructive/10 rounded">
          <AlertCircle className="w-4 h-4 flex-shrink-0" /> {error}
        </div>
      )}

      <FaceTileGrid
        faces={faceTileItems}
        onAddSelected={handleAddSelected}
        onClearAll={clearFaces}
        showTimestamp
        showSeenCount
      />
    </div>
  );
}
