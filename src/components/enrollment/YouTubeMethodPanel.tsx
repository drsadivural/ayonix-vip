/**
 * YouTube method: Authorization popup for backend extraction + local video upload fallback.
 * Never silently calls backend — requires explicit user consent.
 */
import { useState, useRef, useCallback } from "react";
import { Youtube, Upload, AlertCircle, Loader2, Camera, Play, Pause, SkipForward, SkipBack, CheckSquare, Square, ShieldAlert, ExternalLink, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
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
  frameTimestamp?: number;
}

interface Props {
  onAddFaces: (faces: EnrollmentFace[]) => void;
}

const FUNC_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export default function YouTubeMethodPanel({ onAddFaces }: Props) {
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [videoSrc, setVideoSrc] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectedFaces, setDetectedFaces] = useState<DetectedFace[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Authorization popup state
  const [showAuthPopup, setShowAuthPopup] = useState(false);
  const [consentChecked, setConsentChecked] = useState(false);
  const [backendAvailable, setBackendAvailable] = useState<boolean | null>(null);
  const [checkingBackend, setCheckingBackend] = useState(false);

  // Backend extraction state
  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState("");
  const [extractedFrames, setExtractedFrames] = useState<{ dataUrl: string; timestamp: number }[]>([]);

  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // ─── Check if backend extraction is available ───
  const checkBackendAvailability = useCallback(async () => {
    setCheckingBackend(true);
    try {
      const res = await fetch(`${FUNC_URL}/youtube-extract-status`, {
        headers: { apikey: ANON_KEY },
      });
      if (res.ok) {
        const data = await res.json();
        setBackendAvailable(data.available === true);
      } else {
        setBackendAvailable(false);
      }
    } catch {
      setBackendAvailable(false);
    } finally {
      setCheckingBackend(false);
    }
  }, []);

  // ─── Trigger authorization popup when YouTube URL is entered ───
  const handleLoadYoutube = useCallback(() => {
    const trimmed = youtubeUrl.trim();
    if (!trimmed) { setError("Enter a YouTube URL"); return; }
    if (!trimmed.match(/youtube\.com|youtu\.be/i)) { setError("Invalid YouTube URL"); return; }
    setError(null);
    setConsentChecked(false);
    setBackendAvailable(null);
    setShowAuthPopup(true);
    checkBackendAvailability();
  }, [youtubeUrl, checkBackendAvailability]);

  // ─── Backend extraction (only after user consent) ───
  const handleApproveBackendExtraction = useCallback(async () => {
    if (!consentChecked) return;
    setShowAuthPopup(false);
    setExtracting(true);
    setExtractedFrames([]);
    setDetectedFaces([]);
    setError(null);

    try {
      setExtractProgress("Sending request to backend…");
      const res = await fetch(`${FUNC_URL}/youtube-extract-frames`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: ANON_KEY },
        body: JSON.stringify({
          youtube_url: youtubeUrl.trim(),
          max_frames: 10,
          interval_seconds: 2,
        }),
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Backend extraction failed (${res.status}): ${text}`);
      }

      const data = await res.json();
      if (!data.frames || !Array.isArray(data.frames) || data.frames.length === 0) {
        throw new Error("Backend returned no frames");
      }

      setExtractProgress(`Received ${data.frames.length} frames. Detecting faces…`);
      setExtractedFrames(data.frames.map((f: any) => ({ dataUrl: f.image, timestamp: f.timestamp })));

      // Run face detection on each frame
      const detector = await getDetector();
      const allFaces: DetectedFace[] = [];

      for (let i = 0; i < data.frames.length; i++) {
        setExtractProgress(`Detecting faces in frame ${i + 1}/${data.frames.length}…`);
        const frame = data.frames[i];
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = reject;
          img.src = frame.image;
        });

        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext("2d")!.drawImage(img, 0, 0);

        const result = detector.detect(canvas);
        for (const det of result.detections) {
          const bb = det.boundingBox!;
          const pad = Math.max(bb.width, bb.height) * 0.3;
          const x = Math.max(0, bb.originX - pad);
          const y = Math.max(0, bb.originY - pad);
          const w = Math.min(canvas.width - x, bb.width + pad * 2);
          const h = Math.min(canvas.height - y, bb.height + pad * 2);

          const fc = document.createElement("canvas");
          fc.width = Math.max(1, Math.round(w));
          fc.height = Math.max(1, Math.round(h));
          fc.getContext("2d")!.drawImage(canvas, x, y, w, h, 0, 0, fc.width, fc.height);

          const blob = await new Promise<Blob>(r => fc.toBlob(b => r(b!), "image/jpeg", 0.92));
          allFaces.push({
            id: `yt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            thumbnail: URL.createObjectURL(blob),
            blob,
            confidence: det.categories?.[0]?.score ?? 0.9,
            selected: false,
            frameTimestamp: frame.timestamp,
          });
        }
      }

      if (allFaces.length === 0) {
        setError("No faces detected in any extracted frames.");
      } else {
        setExtractProgress(`Found ${allFaces.length} face(s) across ${data.frames.length} frames.`);
      }
      setDetectedFaces(allFaces);
    } catch (err: any) {
      setError(err.message || "Backend extraction failed");
    } finally {
      setExtracting(false);
    }
  }, [consentChecked, youtubeUrl]);

  // ─── Local video upload ───
  const handleFileUpload = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    if (!file.type.startsWith("video/")) {
      setError("Please select a video file (mp4, mov, webm)");
      return;
    }
    const url = URL.createObjectURL(file);
    setVideoSrc(url);
    setError(null);
    setDetectedFaces([]);
    setShowAuthPopup(false);
  }, []);

  const switchToLocalUpload = useCallback(() => {
    setShowAuthPopup(false);
    fileRef.current?.click();
  }, []);

  // ─── Frame capture from local video ───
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
        fc.width = Math.max(1, Math.round(w));
        fc.height = Math.max(1, Math.round(h));
        fc.getContext("2d")!.drawImage(canvas, x, y, w, h, 0, 0, fc.width, fc.height);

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
      {/* Authorization Popup */}
      <Dialog open={showAuthPopup} onOpenChange={setShowAuthPopup}>
        <DialogContent className="bg-card border-border max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <ShieldAlert className="w-5 h-5 text-amber-500" />
              Authorization Required: YouTube Frame Extraction
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 text-sm">
            {/* Explanation */}
            <div className="p-3 bg-muted/30 rounded border border-border text-muted-foreground">
              <p className="font-medium text-foreground mb-1">Why is this needed?</p>
              <p>Browsers block reading pixels from YouTube embeds due to cross-origin security (CORS policy). To extract faces from a YouTube video, frames must be processed on our backend server.</p>
            </div>

            {/* What happens */}
            <div className="space-y-1">
              <p className="font-medium text-foreground text-xs uppercase tracking-widest">What will happen</p>
              <ul className="text-xs text-muted-foreground space-y-1 list-disc list-inside">
                <li>The YouTube URL and selected timestamps will be sent to our backend server</li>
                <li>The server will extract video frames at regular intervals</li>
                <li>Extracted frames are returned to your browser for face detection</li>
                <li>You choose which detected faces to add to the enrollment set</li>
              </ul>
            </div>

            {/* Privacy */}
            <div className="p-3 bg-muted/20 rounded border border-border/50 text-xs text-muted-foreground">
              <p className="font-medium text-foreground mb-1">Privacy</p>
              <p>We only process frames needed for enrollment. The full video is not stored. Extracted frames are temporary and discarded after your session.</p>
            </div>

            {/* Backend availability */}
            {checkingBackend && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="w-3 h-3 animate-spin" /> Checking backend availability…
              </div>
            )}
            {backendAvailable === false && (
              <div className="flex items-start gap-2 text-xs text-destructive p-2 bg-destructive/10 rounded border border-destructive/20">
                <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium">Backend extraction is not configured</p>
                  <p className="text-destructive/70 mt-0.5">The YouTube frame extraction endpoint is not available. Please use Local Video Upload instead.</p>
                </div>
              </div>
            )}

            {/* Consent checkbox */}
            <div className="flex items-start gap-3 p-3 border border-border rounded">
              <Checkbox
                id="yt-consent"
                checked={consentChecked}
                onCheckedChange={(checked) => setConsentChecked(checked === true)}
                className="mt-0.5"
              />
              <label htmlFor="yt-consent" className="text-xs text-foreground cursor-pointer leading-relaxed">
                I authorize processing this YouTube video on the server for frame extraction and face detection enrollment purposes.
              </label>
            </div>
          </div>

          <DialogFooter className="flex-col gap-2 sm:flex-col">
            <Button
              onClick={handleApproveBackendExtraction}
              disabled={!consentChecked || backendAvailable === false}
              className="w-full gap-2 text-xs"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Approve & Continue (Backend Extraction)
            </Button>
            <Button
              variant="outline"
              onClick={switchToLocalUpload}
              className="w-full gap-2 text-xs"
            >
              <Upload className="w-3.5 h-3.5" />
              Use Local Video Upload Instead
            </Button>
            <Button
              variant="ghost"
              onClick={() => setShowAuthPopup(false)}
              className="w-full text-xs text-muted-foreground"
            >
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* YouTube URL input */}
      <div className="space-y-2">
        <div className="flex gap-2">
          <Input
            value={youtubeUrl}
            onChange={e => setYoutubeUrl(e.target.value)}
            placeholder="https://youtube.com/watch?v=…"
            className="flex-1"
            onKeyDown={e => e.key === "Enter" && handleLoadYoutube()}
          />
          <Button variant="outline" size="sm" onClick={handleLoadYoutube} className="gap-1">
            <Youtube className="w-4 h-4" /> Load
          </Button>
        </div>
        <p className="text-[10px] text-muted-foreground">
          Paste a YouTube URL. You'll be asked for authorization before any server processing begins.
        </p>
      </div>

      {/* Backend extraction progress */}
      {extracting && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground p-3 bg-muted/20 border border-border rounded">
          <Loader2 className="w-4 h-4 animate-spin text-primary" />
          <span>{extractProgress}</span>
        </div>
      )}

      {/* Divider */}
      <div className="flex items-center gap-3">
        <div className="flex-1 h-px bg-border" />
        <span className="text-xs text-muted-foreground">OR upload a local video file</span>
        <div className="flex-1 h-px bg-border" />
      </div>

      {/* Local video upload */}
      <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} className="gap-2 text-xs">
        <Video className="w-4 h-4" /> Upload Video File (mp4, mov, webm)
      </Button>
      <input ref={fileRef} type="file" accept="video/mp4,video/quicktime,video/webm,video/*" className="hidden"
        onChange={e => { handleFileUpload(e.target.files); e.target.value = ""; }} />

      {/* Video player (local file) */}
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
            <Button variant="outline" size="sm" onClick={togglePlay} className="h-8 text-xs px-3 gap-1">
              <Play className="w-3 h-3" /> / <Pause className="w-3 h-3" />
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

      {error && (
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
                {face.frameTimestamp !== undefined && (
                  <div className="absolute bottom-0.5 left-0.5 text-[7px] bg-background/80 px-1 rounded text-muted-foreground">
                    {face.frameTimestamp.toFixed(1)}s
                  </div>
                )}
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
