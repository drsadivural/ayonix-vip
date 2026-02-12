/**
 * Image method: upload images, detect faces, show selectable thumbnails.
 */
import { useState, useRef, useCallback } from "react";
import { Upload, Loader2, AlertCircle, CheckSquare, Square } from "lucide-react";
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

export default function ImageMethodPanel({ onAddFaces }: Props) {
  const [detecting, setDetecting] = useState(false);
  const [detectedFaces, setDetectedFaces] = useState<DetectedFace[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFiles = useCallback(async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setDetecting(true);
    setError(null);
    setDetectedFaces([]);

    const allFaces: DetectedFace[] = [];

    try {
      const detector = await getDetector();

      for (const file of Array.from(files)) {
        const bitmap = await createImageBitmap(file);
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);

        // Show preview of last image
        setPreviewUrl(canvas.toDataURL("image/jpeg", 0.8));

        const result = detector.detect(canvas);
        if (result.detections.length === 0) {
          setError(`No faces detected in ${file.name}`);
          continue;
        }

        for (const det of result.detections) {
          const bb = det.boundingBox!;
          const pad = Math.max(bb.width, bb.height) * 0.3;
          const x = Math.max(0, bb.originX - pad);
          const y = Math.max(0, bb.originY - pad);
          const w = Math.min(canvas.width - x, bb.width + pad * 2);
          const h = Math.min(canvas.height - y, bb.height + pad * 2);

          const faceCanvas = document.createElement("canvas");
          faceCanvas.width = w;
          faceCanvas.height = h;
          faceCanvas.getContext("2d")!.drawImage(canvas, x, y, w, h, 0, 0, w, h);

          const blob = await new Promise<Blob>((resolve) => {
            faceCanvas.toBlob(b => resolve(b!), "image/jpeg", 0.92);
          });

          allFaces.push({
            id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            thumbnail: URL.createObjectURL(blob),
            blob,
            confidence: det.categories?.[0]?.score ?? 0.9,
            selected: false,
          });
        }
      }

      if (allFaces.length === 0 && !error) {
        setError("No faces detected in any of the uploaded images");
      }
      setDetectedFaces(allFaces);
    } catch (err) {
      console.error("Image detection error:", err);
      setError("Face detection failed. Please try again.");
    } finally {
      setDetecting(false);
    }
  }, []);

  const toggleFace = useCallback((id: string) => {
    setDetectedFaces(prev => prev.map(f => f.id === id ? { ...f, selected: !f.selected } : f));
  }, []);

  const addSelected = useCallback(() => {
    const selected = detectedFaces.filter(f => f.selected);
    if (selected.length === 0) return;
    onAddFaces(selected.map(f => ({
      id: f.id,
      thumbnail: f.thumbnail,
      blob: f.blob,
      embedding: null,
      confidence: f.confidence,
      source: "image" as const,
    })));
    setDetectedFaces(prev => prev.map(f => ({ ...f, selected: false })));
  }, [detectedFaces, onAddFaces]);

  const selectedCount = detectedFaces.filter(f => f.selected).length;

  return (
    <div className="space-y-4 border border-border rounded p-4 mt-2">
      {/* Upload area */}
      <div
        onClick={() => fileRef.current?.click()}
        onDrop={e => { e.preventDefault(); handleFiles(e.dataTransfer.files); }}
        onDragOver={e => e.preventDefault()}
        className="flex flex-col items-center justify-center gap-2 p-8 border border-dashed border-border rounded cursor-pointer hover:border-primary/30 transition-colors"
      >
        {detecting ? (
          <><Loader2 className="w-6 h-6 text-primary animate-spin" /><span className="text-xs text-muted-foreground">Detecting faces…</span></>
        ) : (
          <><Upload className="w-6 h-6 text-muted-foreground/40" strokeWidth={1} />
          <span className="text-sm text-muted-foreground">Drop images or click to upload</span>
          <span className="text-xs text-muted-foreground/50">Supports multiple images</span></>
        )}
      </div>
      <input ref={fileRef} type="file" accept="image/*" multiple className="hidden"
        onChange={e => { handleFiles(e.target.files); e.target.value = ""; }} />

      {error && (
        <div className="flex items-center gap-2 text-xs text-destructive p-2 bg-destructive/10 rounded">
          <AlertCircle className="w-4 h-4 flex-shrink-0" /> {error}
        </div>
      )}

      {/* Detected faces grid */}
      {detectedFaces.length > 0 && (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            {detectedFaces.length} face{detectedFaces.length !== 1 ? "s" : ""} detected — select to add to enrollment set
          </p>
          <div className="flex flex-wrap gap-2">
            {detectedFaces.map(face => (
              <button key={face.id} onClick={() => toggleFace(face.id)}
                className={`relative w-20 h-20 rounded overflow-hidden border-2 transition-colors ${
                  face.selected ? "border-primary" : "border-border/30 hover:border-border"
                }`}>
                <img src={face.thumbnail} alt="" className="w-full h-full object-cover" />
                <div className="absolute top-0.5 right-0.5">
                  {face.selected
                    ? <CheckSquare className="w-4 h-4 text-primary bg-background/80 rounded-sm" />
                    : <Square className="w-4 h-4 text-muted-foreground bg-background/80 rounded-sm" />}
                </div>
                <div className="absolute bottom-0.5 left-0.5 text-[8px] bg-background/80 px-1 rounded text-muted-foreground">
                  {(face.confidence * 100).toFixed(0)}%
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
