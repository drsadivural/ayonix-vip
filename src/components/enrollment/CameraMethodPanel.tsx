/**
 * Camera method: live webcam preview, capture frames, detect faces, select for enrollment.
 */
import { useState, useRef, useEffect, useCallback } from "react";
import { Camera, RefreshCw, ChevronDown, Loader2, AlertCircle, CheckSquare, Square, X } from "lucide-react";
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

interface Props {
  onAddFaces: (faces: EnrollmentFace[]) => void;
}

export default function CameraMethodPanel({ onAddFaces }: Props) {
  const [devices, setDevices] = useState<{ deviceId: string; label: string }[]>([]);
  const [selectedDevice, setSelectedDevice] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectedFaces, setDetectedFaces] = useState<DetectedFace[]>([]);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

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
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
    };
  }, []);

  const startStream = useCallback(async (deviceId: string) => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setStreaming(false);
    setError(null);
    setDetectedFaces([]);

    if (!deviceId) return;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      enumerateDevices(); // refresh labels

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setStreaming(true);
    } catch (e) {
      const err = e instanceof Error ? e : new Error("Camera failed");
      if (err.name === "NotAllowedError") {
        setError("Camera access denied. Allow camera in browser settings.");
      } else {
        setError(err.message);
      }
    }
  }, [enumerateDevices]);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setStreaming(false);
  }, []);

  const handleCapture = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !streaming || video.readyState < 2) return;

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")!.drawImage(video, 0, 0);

    setDetecting(true);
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
  }, [streaming]);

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
        <div className="flex items-center gap-2 text-xs text-destructive p-2 bg-destructive/10 rounded">
          <AlertCircle className="w-4 h-4 flex-shrink-0" /> {error}
        </div>
      )}

      {/* Start/Stop camera */}
      {!streaming && selectedDevice && !error && (
        <Button onClick={() => startStream(selectedDevice)} className="w-full gap-2 text-xs">
          <Camera className="w-4 h-4" /> Start Camera
        </Button>
      )}

      {/* Live preview */}
      {streaming && (
        <div className="space-y-2">
          <div className="relative aspect-video bg-black rounded overflow-hidden">
            <video ref={videoRef} className="w-full h-full object-cover" playsInline muted style={{ transform: "scaleX(-1)" }} />
            <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex gap-2">
              <Button size="sm" onClick={handleCapture} disabled={detecting} className="text-xs h-8 gap-1">
                {detecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
                Capture
              </Button>
              <Button size="sm" variant="outline" onClick={stopStream} className="text-xs h-8 gap-1">
                <X className="w-3 h-3" /> Stop
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Hidden video when not streaming but was streaming */}
      {!streaming && <video ref={videoRef} className="hidden" playsInline muted />}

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
