/**
 * Verify from a video file: the Verification console's "Video file" view.
 * Play a video from this computer and recognise the faces in it against the
 * enrolled gallery.
 *
 * Faces are found in the browser while the video plays (about one frame a
 * second) or on the frame shown (Capture Frame, which also looks closer, in
 * tiles, for faces far from the camera); the same face seen again is counted
 * rather than listed twice. Each distinct face is sent to the server to be
 * matched — the same detect→embed→identify pipeline as a camera, so a non-face
 * is dropped and a stranger reads as "no match" rather than a false high score.
 * Only the face crops leave the browser; the video itself is never uploaded.
 *
 * The console keeps this view mounted while the live cameras (or another page)
 * show, so the clip and its results are still there on coming back; `active`
 * is false meanwhile, and the video is paused so nobody's unseen clip keeps
 * playing or sending faces.
 */
import { useState, useRef, useCallback, useEffect, useMemo, type DragEvent } from "react";
import { AlertCircle, Loader2, Camera, Play, Pause, SkipForward, SkipBack, Upload, Video, Zap, ZapOff, UserCheck, UserX, ScanFace, FileVideo } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/contexts/I18nContext";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { useSettings } from "@/stores/settingsStore";
import { getOrCreateImageDetector, getOrCreateImageLandmarker, warmupRecognitionPipeline } from "@/lib/preloader";
import { detectFacesTiled, landmarksBox } from "@/lib/tiledFaceDetection";
import { identifyCrop, type VerifyOutcome } from "@/lib/videoVerify";

const getDetector = () => getOrCreateImageDetector(0.3);

/** How often faces are looked for while the video plays. */
const AUTO_DETECT_MS = 900;
/** Faces whose 8×8 hashes differ in fewer bits than this are the same face. */
const SAME_FACE_BITS = 12;

interface DetectionBox {
  originX: number;
  originY: number;
  width: number;
  height: number;
}

interface VerifiedFace {
  id: string;
  thumbnail: string;
  confidence: number;
  frameTimestamp: number;
  hash: string;
  seenCount: number;
  /** Recognition result, or null while it is still running. */
  outcome: VerifyOutcome | null;
}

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

/** Crop a padded square around a detection; returns the face canvas. */
function cropFaceCanvas(source: HTMLCanvasElement, bb: DetectionBox): HTMLCanvasElement {
  const pad = Math.max(bb.width, bb.height) * 0.5;
  const x = Math.max(0, bb.originX - pad);
  const y = Math.max(0, bb.originY - pad);
  const w = Math.min(source.width - x, bb.width + pad * 2);
  const h = Math.min(source.height - y, bb.height + pad * 2);
  const fc = document.createElement("canvas");
  fc.width = Math.max(32, Math.round(w));
  fc.height = Math.max(32, Math.round(h));
  fc.getContext("2d")!.drawImage(source, x, y, w, h, 0, 0, fc.width, fc.height);
  return fc;
}

export interface VideoVerificationPanelProps {
  /** False while the view is hidden (live cameras, or another page showing). */
  active?: boolean;
}

export default function VideoVerificationPanel({ active = true }: VideoVerificationPanelProps) {
  const { t } = useI18n();
  const { currentTenant } = useTenant();
  const tenantId = isOfflineMode ? "default" : (currentTenant?.id ?? "");
  // The same match bar as live recognition (Settings → match threshold).
  const { settings } = useSettings();
  const matchThreshold = settings.matchThreshold;

  const [video, setVideo] = useState<{ url: string; name: string } | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [faces, setFaces] = useState<VerifiedFace[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [autoCapture, setAutoCapture] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [stats, setStats] = useState({ framesProcessed: 0, facesSeen: 0 });

  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const autoCaptureRef = useRef(autoCapture);
  const facesRef = useRef<VerifiedFace[]>([]);
  const videoUrlRef = useRef<string | null>(null);

  useEffect(() => { autoCaptureRef.current = autoCapture; }, [autoCapture]);
  useEffect(() => { facesRef.current = faces; }, [faces]);

  // Warm the recognition backend as soon as the page opens, so the first
  // match does not wait out a cold model load.
  useEffect(() => { warmupRecognitionPipeline(tenantId); }, [tenantId]);

  // Our object URLs go with the page.
  useEffect(() => {
    return () => {
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
      facesRef.current.forEach((f) => URL.revokeObjectURL(f.thumbnail));
      facesRef.current = [];
    };
  }, []);

  // Hidden (Live cameras chosen, or another page open): pause, so a clip
  // nobody is watching does not keep playing, or keep sending faces.
  useEffect(() => {
    if (!active) videoRef.current?.pause();
  }, [active]);

  const clearFaces = useCallback(() => {
    facesRef.current.forEach((f) => URL.revokeObjectURL(f.thumbnail));
    facesRef.current = [];
    setFaces([]);
    setStats({ framesProcessed: 0, facesSeen: 0 });
  }, []);

  const openFile = useCallback((files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!isVideoFile(file)) {
      setError(t("verifyVideo.chooseVideo"));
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
  }, [clearFaces, t]);

  const onDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    openFile(e.dataTransfer.files);
  }, [openFile]);

  // Recognise one distinct face against the gallery, then store the result.
  const verifyFace = useCallback(async (id: string, dataUrl: string) => {
    const outcome = await identifyCrop(dataUrl, tenantId, matchThreshold);
    setFaces((prev) => prev.map((f) => (f.id === id ? { ...f, outcome } : f)));
  }, [tenantId, matchThreshold]);

  // Turn a detection into a new distinct face (or count an existing one).
  const takeDetection = useCallback((source: HTMLCanvasElement, bb: DetectionBox, score: number, timestamp: number): VerifiedFace | null => {
    const fc = cropFaceCanvas(source, bb);
    const hash = computeFaceHash(fc);
    const existing = facesRef.current.find((f) => hammingDistance(f.hash, hash) < SAME_FACE_BITS);
    if (existing) {
      setFaces((prev) => prev.map((f) => (f.id === existing.id ? { ...f, seenCount: f.seenCount + 1, frameTimestamp: timestamp } : f)));
      return null;
    }
    const dataUrl = fc.toDataURL("image/jpeg", 0.92);
    const binary = atob(dataUrl.split(",")[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: "image/jpeg" });
    const face: VerifiedFace = {
      id: `vv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      thumbnail: URL.createObjectURL(blob),
      confidence: score,
      frameTimestamp: timestamp,
      hash,
      seenCount: 1,
      outcome: null,
    };
    facesRef.current = [...facesRef.current, face];
    // Fire the recognition off; the data URL carries the pixels, not the object URL.
    void verifyFace(face.id, dataUrl);
    return face;
  }, [verifyFace]);

  const captureFrame = useCallback(async (thorough = false) => {
    const el = videoRef.current;
    if (!el || el.readyState < 2) {
      setError(t("verifyVideo.notReady"));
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
      let dets: { boundingBox?: DetectionBox; categories?: { score: number }[] }[];
      if (thorough) {
        const landmarker = await getOrCreateImageLandmarker().catch(() => null);
        const findFace = landmarker ? (crop: HTMLCanvasElement) => landmarksBox(landmarker.detect(crop).faceLandmarks[0]) : undefined;
        dets = detectFacesTiled(canvas, detector, { findFace }).faces.map((f) => ({
          boundingBox: { originX: f.x, originY: f.y, width: f.width, height: f.height },
          categories: [{ score: f.score }],
        }));
      } else {
        dets = detector.detect(canvas).detections;
      }
      setStats((s) => ({ framesProcessed: s.framesProcessed + 1, facesSeen: s.facesSeen + dets.length }));
      if (dets.length === 0) {
        if (thorough) setError(t("verifyVideo.noFaceFrame"));
        return;
      }
      const found: VerifiedFace[] = [];
      for (const det of dets) {
        if (!det.boundingBox) continue;
        const face = takeDetection(canvas, det.boundingBox, det.categories?.[0]?.score ?? 0.9, el.currentTime);
        if (face) found.push(face);
      }
      if (found.length) setFaces((prev) => [...prev, ...found]);
    } catch (err) {
      console.error("Video verification detection error:", err);
      setError(t("verifyVideo.detectFailed"));
    } finally {
      setDetecting(false);
    }
  }, [takeDetection, t]);

  // ─── Playback wiring ───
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

  const summary = useMemo(() => {
    let matched = 0, none = 0, pending = 0;
    for (const f of faces) {
      if (!f.outcome) pending++;
      else if (f.outcome.status === "match") matched++;
      else none++;
    }
    return { matched, none, pending, total: faces.length };
  }, [faces]);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-display tracking-wide text-foreground flex items-center gap-2">
          <FileVideo className="w-5 h-5 text-primary" strokeWidth={1.5} />
          {t("verifyVideo.title")}
        </h2>
        <p className="text-muted-foreground text-sm mt-1 tracking-wide">{t("verifyVideo.subtitle")}</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: upload + player */}
        <div className="space-y-4">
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
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={`flex flex-col items-center justify-center gap-2 rounded border-2 border-dashed px-4 py-6 text-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              dragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/50"
            }`}
            data-testid="verify-video-drop"
          >
            {video ? <Video className="w-6 h-6 text-primary" /> : <Upload className="w-6 h-6 text-muted-foreground" />}
            <p className="text-sm text-foreground">
              {video ? <span className="font-medium">{video.name}</span> : t("verifyVideo.dropHere")}
            </p>
            <p className="text-xs text-muted-foreground">
              {video ? t("verifyVideo.replaceHint") : t("verifyVideo.formatHint")}
            </p>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="video/mp4,video/quicktime,video/webm,video/*"
            className="hidden"
            data-testid="verify-video-file"
            onChange={(e) => { openFile(e.target.files); e.target.value = ""; }}
          />

          {video && (
            <div className="space-y-3">
              <div className="relative aspect-video bg-black rounded overflow-hidden">
                <video ref={videoRef} src={video.url} className="w-full h-full object-contain" playsInline />
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <Button variant="outline" size="sm" onClick={() => seek(-10)} className="h-7 px-1.5" aria-label="Back 10 seconds"><SkipBack className="w-3 h-3" /></Button>
                  <Button variant="outline" size="sm" onClick={() => seek(-5)} className="h-7 px-1.5 text-xs">-5s</Button>
                  <Button variant="outline" size="sm" onClick={togglePlay} className="h-7 px-2 gap-1" aria-label={isPlaying ? "Pause" : "Play"}>
                    {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => seek(5)} className="h-7 px-1.5 text-xs">+5s</Button>
                  <Button variant="outline" size="sm" onClick={() => seek(10)} className="h-7 px-1.5" aria-label="Forward 10 seconds"><SkipForward className="w-3 h-3" /></Button>
                </div>
                <span className="text-xs text-muted-foreground font-mono">
                  {currentTime.toFixed(1)}s / {duration.toFixed(1)}s
                </span>
              </div>

              <div className="flex items-center gap-2">
                <Button variant={autoCapture ? "default" : "outline"} size="sm" onClick={() => setAutoCapture(!autoCapture)} className="gap-1.5 text-xs h-8">
                  {autoCapture ? <Zap className="w-3 h-3" /> : <ZapOff className="w-3 h-3" />}
                  {t("verifyVideo.autoDetect")} {autoCapture ? t("verifyVideo.on") : t("verifyVideo.off")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void captureFrame(true)} disabled={detecting} className="gap-1.5 text-xs h-8 flex-1">
                  {detecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
                  {t("verifyVideo.captureFrame")}
                </Button>
              </div>

              {autoCapture && isPlaying && (
                <div className="flex items-center gap-2 text-xs text-primary/70 bg-primary/5 px-3 py-1.5 rounded border border-primary/10">
                  <Zap className="w-3 h-3 animate-pulse" />
                  {t("verifyVideo.findingWhilePlaying")}
                </div>
              )}

              <div className="flex items-center gap-4 text-xs text-muted-foreground/70 px-1">
                <span>{t("verifyVideo.frames")}: {stats.framesProcessed}</span>
                <span>{t("verifyVideo.facesSeen")}: {stats.facesSeen}</span>
                <span>{t("verifyVideo.distinctFaces")}: {faces.length}</span>
              </div>
            </div>
          )}

          {error && (
            <div role="alert" className="flex items-center gap-2 text-xs text-destructive p-2 bg-destructive/10 rounded">
              <AlertCircle className="w-4 h-4 flex-shrink-0" /> {error}
            </div>
          )}
        </div>

        {/* Right: recognition results */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-foreground flex items-center gap-2">
              <ScanFace className="w-4 h-4 text-primary" strokeWidth={1.5} />
              {t("verifyVideo.results")}
            </h2>
            {faces.length > 0 && (
              <div className="flex items-center gap-3 text-xs">
                <span className="text-success flex items-center gap-1"><UserCheck className="w-3.5 h-3.5" /> {summary.matched}</span>
                <span className="text-muted-foreground flex items-center gap-1"><UserX className="w-3.5 h-3.5" /> {summary.none}</span>
                {summary.pending > 0 && <span className="text-primary flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" /> {summary.pending}</span>}
                <button onClick={clearFaces} className="text-muted-foreground hover:text-foreground underline underline-offset-2">{t("verifyVideo.clear")}</button>
              </div>
            )}
          </div>

          {faces.length === 0 ? (
            <div className="rounded border border-dashed border-border px-4 py-12 text-center text-sm text-muted-foreground">
              {t("verifyVideo.noResultsYet")}
            </div>
          ) : (
            <ul className="space-y-2 max-h-[70vh] overflow-y-auto pr-1" data-testid="verify-results">
              {faces.map((f) => (
                <ResultRow key={f.id} face={f} t={t} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function ResultRow({ face, t }: { face: VerifiedFace; t: (k: string) => string }) {
  const o = face.outcome;
  const conf = o?.match ? Math.round(o.match.confidence * 100) : 0;
  const confClass = conf >= 70 ? "text-success" : conf >= 50 ? "text-primary" : "text-muted-foreground";

  let label: React.ReactNode;
  if (!o) {
    label = <span className="flex items-center gap-1.5 text-xs text-primary"><Loader2 className="w-3.5 h-3.5 animate-spin" /> {t("verifyVideo.verifying")}</span>;
  } else if (o.status === "match" && o.match) {
    label = (
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-sm font-medium text-foreground truncate">
          <UserCheck className="w-4 h-4 text-success flex-shrink-0" /> <span className="truncate">{o.match.name}</span>
        </div>
        <div className="text-xs text-muted-foreground">
          <span className={confClass}>{conf}% {t("verifyVideo.confidence")}</span>
          {o.match.cosine != null && <span className="ml-2 font-mono">cos {o.match.cosine.toFixed(3)}</span>}
        </div>
      </div>
    );
  } else if (o.status === "nomatch") {
    label = <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><UserX className="w-4 h-4" /> {t("verifyVideo.noMatch")}</span>;
  } else if (o.status === "noface") {
    label = <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><ScanFace className="w-4 h-4" /> {t("verifyVideo.noFace")}</span>;
  } else {
    label = <span className="flex items-center gap-1.5 text-sm text-destructive"><AlertCircle className="w-4 h-4" /> {t("verifyVideo.error")}</span>;
  }

  return (
    <li className="flex items-center gap-3 rounded border border-border p-2 bg-card/40">
      <img src={face.thumbnail} alt="" className="w-14 h-14 rounded object-cover flex-shrink-0 bg-black" />
      <div className="flex-1 min-w-0">{label}</div>
      <div className="text-right text-xs text-muted-foreground/70 flex-shrink-0">
        <div className="font-mono">{face.frameTimestamp.toFixed(1)}s</div>
        {face.seenCount > 1 && <div>×{face.seenCount}</div>}
      </div>
    </li>
  );
}
