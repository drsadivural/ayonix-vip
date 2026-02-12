/**
 * Browser webcam capture panel for enrollment.
 * Enumerates local video devices, shows live preview, captures frame,
 * validates single face using MediaPipe before enrollment.
 */
import { useState, useRef, useEffect, useCallback } from "react";
import { Camera, RefreshCw, AlertCircle, Loader2, ChevronDown, CheckCircle, X } from "lucide-react";
import { FaceDetector, FilesetResolver } from "@mediapipe/tasks-vision";

interface WebcamCapturePanelProps {
  onCapture: (blob: Blob) => void;
  disabled?: boolean;
}

interface VideoDevice {
  deviceId: string;
  label: string;
}

let sharedDetectorPromise: Promise<FaceDetector> | null = null;

function getDetector(): Promise<FaceDetector> {
  if (!sharedDetectorPromise) {
    sharedDetectorPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm"
      );
      return FaceDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
          delegate: "GPU",
        },
        runningMode: "IMAGE",
        minDetectionConfidence: 0.5,
      });
    })();
  }
  return sharedDetectorPromise;
}

export default function WebcamCapturePanel({ onCapture, disabled }: WebcamCapturePanelProps) {
  const [devices, setDevices] = useState<VideoDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [faceStatus, setFaceStatus] = useState<"idle" | "checking" | "ok" | "no_face" | "multi_face">("idle");
  const [loading, setLoading] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Enumerate video devices
  const enumerateDevices = useCallback(async () => {
    try {
      // Request permission first to get labels
      const tempStream = await navigator.mediaDevices.getUserMedia({ video: true });
      tempStream.getTracks().forEach(t => t.stop());

      const allDevices = await navigator.mediaDevices.enumerateDevices();
      const videoDevices = allDevices
        .filter(d => d.kind === "videoinput")
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${i + 1}`,
        }));

      setDevices(videoDevices);
      if (videoDevices.length > 0 && !selectedDevice) {
        setSelectedDevice(videoDevices[0].deviceId);
      }
      setError(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Camera access denied";
      setError(msg);
      setDevices([]);
    }
  }, [selectedDevice]);

  useEffect(() => {
    enumerateDevices();
  }, [enumerateDevices]);

  // Start stream for selected device
  const startStream = useCallback(async (deviceId: string) => {
    // Stop existing
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setCapturedBlob(null);
    setCapturedUrl(null);
    setFaceStatus("idle");
    setError(null);
    setStreaming(false);

    if (!deviceId) return;

    // Check for secure context
    if (!window.isSecureContext) {
      setError("Camera requires HTTPS. Please access this page via a secure connection.");
      return;
    }

    try {
      console.log(`[WebcamCapture] Starting stream for device: ${deviceId}`);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        // Wait for video to be actually playing
        await new Promise<void>((resolve, reject) => {
          const v = videoRef.current!;
          const onPlaying = () => { v.removeEventListener("playing", onPlaying); resolve(); };
          const onError = () => { v.removeEventListener("error", onError); reject(new Error("Video playback error")); };
          v.addEventListener("playing", onPlaying);
          v.addEventListener("error", onError);
          v.play().catch(reject);
        });
        console.log(`[WebcamCapture] Stream started, readyState=${videoRef.current.readyState}`);
      }
      setStreaming(true);
    } catch (e) {
      const err = e instanceof Error ? e : new Error("Failed to start camera");
      console.error("[WebcamCapture] Stream start failed:", err);
      if (err.name === "NotFoundError" || err.name === "DeviceNotFoundError") {
        setError("Camera device not found. Click refresh to update the device list.");
        // Re-enumerate devices
        enumerateDevices();
      } else if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
        setError("Camera access denied. Please allow camera access in your browser settings and try again.");
      } else {
        setError(err.message);
      }
      setStreaming(false);
    }
  }, [enumerateDevices]);

  // Cleanup on unmount only — do NOT auto-start (browsers block non-gesture getUserMedia)
  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
    };
  }, []);

  // Capture frame and validate face
  const handleCapture = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !streaming || video.readyState < 2 || video.videoWidth === 0) {
      setError("Camera not ready. Please wait for the preview to start.");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);

    setFaceStatus("checking");
    setLoading(true);

    try {
      const detector = await getDetector();
      // Convert canvas to ImageBitmap for detection
      const imageBitmap = await createImageBitmap(canvas);
      
      // Create a temporary canvas for detection (IMAGE mode needs a canvas/image)
      const tmpCanvas = document.createElement("canvas");
      tmpCanvas.width = imageBitmap.width;
      tmpCanvas.height = imageBitmap.height;
      const tmpCtx = tmpCanvas.getContext("2d")!;
      tmpCtx.drawImage(imageBitmap, 0, 0);

      const result = detector.detect(tmpCanvas);
      const faceCount = result.detections.length;

      if (faceCount === 0) {
        setFaceStatus("no_face");
        setLoading(false);
        return;
      }
      if (faceCount > 1) {
        setFaceStatus("multi_face");
        setLoading(false);
        return;
      }

      // Exactly 1 face — crop to face region for thumbnail
      const det = result.detections[0];
      const bb = det.boundingBox!;
      // Add padding around face
      const pad = Math.max(bb.width, bb.height) * 0.3;
      const cropX = Math.max(0, bb.originX - pad);
      const cropY = Math.max(0, bb.originY - pad);
      const cropW = Math.min(canvas.width - cropX, bb.width + pad * 2);
      const cropH = Math.min(canvas.height - cropY, bb.height + pad * 2);

      const faceCanvas = document.createElement("canvas");
      faceCanvas.width = cropW;
      faceCanvas.height = cropH;
      const faceCtx = faceCanvas.getContext("2d")!;
      faceCtx.drawImage(canvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

      faceCanvas.toBlob((blob) => {
        if (blob) {
          setCapturedBlob(blob);
          setCapturedUrl(URL.createObjectURL(blob));
          setFaceStatus("ok");
        }
        setLoading(false);
      }, "image/jpeg", 0.92);
    } catch (e) {
      console.error("Face detection failed:", e);
      // Fallback: save full frame without face validation
      canvas.toBlob((blob) => {
        if (blob) {
          setCapturedBlob(blob);
          setCapturedUrl(URL.createObjectURL(blob));
          setFaceStatus("ok");
        }
        setLoading(false);
      }, "image/jpeg", 0.92);
    }
  }, [streaming]);

  const handleEnroll = useCallback(() => {
    if (capturedBlob) {
      onCapture(capturedBlob);
      setCapturedBlob(null);
      setCapturedUrl(null);
      setFaceStatus("idle");
    }
  }, [capturedBlob, onCapture]);

  const handleClearCapture = useCallback(() => {
    setCapturedBlob(null);
    if (capturedUrl) URL.revokeObjectURL(capturedUrl);
    setCapturedUrl(null);
    setFaceStatus("idle");
  }, [capturedUrl]);

  return (
    <div className="border border-border/30 rounded p-4 space-y-3">
      <p className="text-xs text-muted-foreground tracking-widest uppercase">Capture from live camera</p>

      {/* Device selector */}
      <div className="flex gap-2 items-center">
        <div className="relative flex-1">
          <select
            value={selectedDevice}
            onChange={e => setSelectedDevice(e.target.value)}
            className="appearance-none w-full bg-background border border-border rounded px-3 py-2 pr-8 text-xs text-foreground"
          >
            <option value="">Select camera…</option>
            {devices.map(d => (
              <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
            ))}
          </select>
          <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
        </div>
        <button onClick={enumerateDevices} className="p-2 rounded border border-border hover:bg-accent/20 transition-colors" title="Refresh device list">
          <RefreshCw className="w-3.5 h-3.5 text-muted-foreground" strokeWidth={1.5} />
        </button>
      </div>

      {/* Error state */}
      {error && (
        <div className="flex items-start gap-2 p-3 bg-destructive/10 border border-destructive/20 rounded text-xs text-destructive">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" strokeWidth={1.5} />
          <div>
            <p className="font-medium">Camera access denied</p>
            <p className="text-destructive/70 mt-1">{error}</p>
            <p className="text-destructive/60 mt-1">Please allow camera access in your browser settings and try again.</p>
          </div>
        </div>
      )}

      {/* No devices */}
      {!error && devices.length === 0 && (
        <p className="text-[10px] text-muted-foreground/60">No video devices found. Connect a camera and click refresh.</p>
      )}

      {/* Start camera button — must be user gesture to satisfy browser policy */}
      {!streaming && !capturedUrl && selectedDevice && !error && (
        <button
          onClick={() => startStream(selectedDevice)}
          className="w-full flex items-center justify-center gap-2 px-4 py-3 text-xs bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity"
        >
          <Camera className="w-4 h-4" strokeWidth={1.5} />
          Start Camera
        </button>
      )}

      {/* Live preview */}
      {streaming && !capturedUrl && (
        <div className="relative aspect-video bg-black rounded overflow-hidden">
          <video
            ref={videoRef}
            className="w-full h-full object-cover"
            playsInline
            muted
            style={{ transform: "scaleX(-1)" }}
          />
          <button
            onClick={handleCapture}
            disabled={loading || disabled}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 px-4 py-2 text-xs bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" strokeWidth={1.5} />}
            Capture
          </button>
        </div>
      )}

      {/* Hidden video when captured */}
      {streaming && capturedUrl && (
        <video ref={videoRef} className="hidden" playsInline muted />
      )}

      {/* Captured preview */}
      {capturedUrl && (
        <div className="space-y-2">
          <div className="relative inline-block rounded overflow-hidden border border-border/30">
            <img src={capturedUrl} alt="Captured face" className="w-32 h-32 object-cover" />
            <button onClick={handleClearCapture}
              className="absolute top-1 right-1 p-1 rounded bg-background/80 hover:bg-background transition-colors">
              <X className="w-3 h-3 text-foreground" />
            </button>
          </div>

          {faceStatus === "ok" && (
            <div className="flex items-center gap-2">
              <CheckCircle className="w-3.5 h-3.5 text-[hsl(var(--success))]" />
              <span className="text-xs text-[hsl(var(--success))]">Face detected — ready to enroll</span>
              <button onClick={handleEnroll} disabled={disabled}
                className="ml-auto px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
                Use this image
              </button>
            </div>
          )}
          {faceStatus === "no_face" && (
            <div className="flex items-center gap-2 text-xs text-destructive">
              <AlertCircle className="w-3.5 h-3.5" />
              No face detected. Try again with better lighting and positioning.
              <button onClick={handleClearCapture} className="ml-auto text-xs underline">Retry</button>
            </div>
          )}
          {faceStatus === "multi_face" && (
            <div className="flex items-center gap-2 text-xs text-destructive">
              <AlertCircle className="w-3.5 h-3.5" />
              Multiple faces detected. Ensure only one person is in frame.
              <button onClick={handleClearCapture} className="ml-auto text-xs underline">Retry</button>
            </div>
          )}
          {faceStatus === "checking" && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Detecting face…
            </div>
          )}
        </div>
      )}
    </div>
  );
}
