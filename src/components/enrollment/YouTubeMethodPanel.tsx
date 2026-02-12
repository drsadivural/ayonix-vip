/**
 * YouTube method: shows blocking error since browser CORS prevents pixel capture from YouTube iframes.
 * Provides a fallback: user can upload a local video file and capture frames from it.
 */
import { useState, useRef, useCallback } from "react";
import { Youtube, Upload, AlertCircle, Loader2, Camera, Play, Pause, SkipForward, SkipBack, CheckSquare, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

interface Props {
  onAddFaces: (faces: EnrollmentFace[]) => void;
}

export default function YouTubeMethodPanel({ onAddFaces }: Props) {
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [mode, setMode] = useState<"youtube" | "file">("youtube");
  const [videoSrc, setVideoSrc] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectedFaces, setDetectedFaces] = useState<DetectedFace[]>([]);
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFileUpload = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    if (!file.type.startsWith("video/")) {
      setError("Please select a video file");
      return;
    }
    const url = URL.createObjectURL(file);
    setVideoSrc(url);
    setMode("file");
    setError(null);
    setDetectedFaces([]);
  }, []);

  const captureFrame = useCallback(async () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) {
      setError("Video not ready. Wait for it to load.");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")!.drawImage(video, 0, 0);

    setDetecting(true);
    setError(null);
    try {
      const detector = await getDetector();
      const result = detector.detect(canvas);

      if (result.detections.length === 0) {
        setError("No faces detected in this frame. Try a different timestamp.");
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
          id: `yt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          thumbnail: URL.createObjectURL(blob),
          blob,
          confidence: det.categories?.[0]?.score ?? 0.9,
          selected: false,
        });
      }

      setDetectedFaces(prev => [...prev, ...faces]);
    } catch (err) {
      console.error("Video frame detection error:", err);
      setError("Face detection failed");
    } finally {
      setDetecting(false);
    }
  }, []);

  const seek = useCallback((delta: number) => {
    if (videoRef.current) {
      videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime + delta);
    }
  }, []);

  const togglePlay = useCallback(() => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) videoRef.current.play();
    else videoRef.current.pause();
  }, []);

  const toggleFace = useCallback((id: string) => {
    setDetectedFaces(prev => prev.map(f => f.id === id ? { ...f, selected: !f.selected } : f));
  }, []);

  const addSelected = useCallback(() => {
    const selected = detectedFaces.filter(f => f.selected);
    if (selected.length === 0) return;
    onAddFaces(selected.map(f => ({
      id: f.id, thumbnail: f.thumbnail, blob: f.blob,
      embedding: null, confidence: f.confidence, source: "youtube" as const,
    })));
    setDetectedFaces(prev => prev.map(f => ({ ...f, selected: false })));
  }, [detectedFaces, onAddFaces]);

  const selectedCount = detectedFaces.filter(f => f.selected).length;

  return (
    <div className="space-y-4 border border-border rounded p-4 mt-2">
      {/* YouTube URL blocking notice */}
      <div className="flex items-start gap-2 p-3 bg-destructive/10 border border-destructive/20 rounded text-xs">
        <AlertCircle className="w-4 h-4 text-destructive flex-shrink-0 mt-0.5" />
        <div className="text-destructive">
          <p className="font-medium">YouTube frame capture blocked by browser security</p>
          <p className="mt-1 text-destructive/70">
            Browsers prevent reading pixels from cross-origin YouTube embeds (CORS policy).
            Backend frame extraction is required for YouTube URLs. Use the <strong>local video upload</strong> option below instead.
          </p>
        </div>
      </div>

      {/* YouTube URL input (informational — blocked) */}
      <div className="space-y-2 opacity-50 pointer-events-none">
        <div className="flex gap-2">
          <Input value={youtubeUrl} onChange={e => setYoutubeUrl(e.target.value)} placeholder="https://youtube.com/watch?v=…" className="flex-1" />
          <Button variant="outline" size="sm" disabled><Youtube className="w-4 h-4 mr-1" /> Load</Button>
        </div>
      </div>

      {/* Divider */}
      <div className="flex items-center gap-3">
        <div className="flex-1 h-px bg-border" />
        <span className="text-xs text-muted-foreground">OR upload a local video file</span>
        <div className="flex-1 h-px bg-border" />
      </div>

      {/* Local video upload */}
      <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} className="gap-2 text-xs">
        <Upload className="w-4 h-4" /> Upload Video File
      </Button>
      <input ref={fileRef} type="file" accept="video/*" className="hidden"
        onChange={e => { handleFileUpload(e.target.files); e.target.value = ""; }} />

      {/* Video player */}
      {videoSrc && (
        <div className="space-y-2">
          <div className="relative aspect-video bg-black rounded overflow-hidden">
            <video ref={videoRef} src={videoSrc} className="w-full h-full object-contain" playsInline />
          </div>

          {/* Player controls */}
          <div className="flex items-center justify-center gap-2">
            <Button variant="outline" size="sm" onClick={() => seek(-10)} className="h-8 text-xs px-2">
              <SkipBack className="w-3 h-3 mr-1" /> -10s
            </Button>
            <Button variant="outline" size="sm" onClick={() => seek(-5)} className="h-8 text-xs px-2">-5s</Button>
            <Button variant="outline" size="sm" onClick={togglePlay} className="h-8 text-xs px-3">
              <Play className="w-3 h-3 mr-1" /> Play/Pause
            </Button>
            <Button variant="outline" size="sm" onClick={() => seek(5)} className="h-8 text-xs px-2">+5s</Button>
            <Button variant="outline" size="sm" onClick={() => seek(10)} className="h-8 text-xs px-2">
              +10s <SkipForward className="w-3 h-3 ml-1" />
            </Button>
          </div>

          {/* Capture */}
          <Button size="sm" onClick={captureFrame} disabled={detecting} className="w-full gap-2 text-xs h-9">
            {detecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
            Capture Frame & Detect Faces
          </Button>
        </div>
      )}

      {error && !videoSrc && null}
      {error && videoSrc && (
        <div className="flex items-center gap-2 text-xs text-destructive p-2 bg-destructive/10 rounded">
          <AlertCircle className="w-4 h-4 flex-shrink-0" /> {error}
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
