/**
 * Live webcam recognition hook.
 * Crops detected faces, sends to inference server for embedding extraction,
 * then calls the verification-api /identify endpoint to match against enrolled persons.
 */
import { useRef, useCallback, useEffect, useState } from "react";
import type { DetectedFace, FaceRecognitionResult, PersonCategory, LiveDetection } from "@/types/verification";
import { useTenant } from "@/contexts/TenantContext";

const FUNC_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

// Throttle: one recognition call at a time, min interval between calls
const MIN_RECOGNITION_INTERVAL_MS = 800;

export interface RecognitionMatch {
  personId: string;
  name: string;
  category: PersonCategory;
  confidence: number;
  tags: string[];
}

export interface RecognitionState {
  status: "idle" | "loading_models" | "no_enrolled" | "no_face" | "recognizing" | "matched" | "unknown" | "error";
  currentMatch: RecognitionMatch | null;
  topMatches: RecognitionMatch[];
  threshold: number;
  lastUpdated: number;
  error?: string;
  enrolledCount: number;
}

function tagToCategory(tags: string[] | null): PersonCategory {
  if (!tags || tags.length === 0) return "Guest";
  if (tags.includes("VIP")) return "VIP";
  if (tags.includes("Blacklist")) return "Blacklist";
  if (tags.includes("Employee")) return "Employee";
  return "Guest";
}

/**
 * Crop a face from a video element to a canvas, returns base64 JPEG.
 */
function cropFaceFromVideo(
  video: HTMLVideoElement,
  face: DetectedFace
): string | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  // Expand bbox slightly for better recognition
  const pad = 0.15;
  const x = Math.max(0, face.bbox.x - pad * face.bbox.w) * vw;
  const y = Math.max(0, face.bbox.y - pad * face.bbox.h) * vh;
  const w = Math.min(vw - x, face.bbox.w * (1 + 2 * pad) * vw);
  const h = Math.min(vh - y, face.bbox.h * (1 + 2 * pad) * vh);

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w);
  canvas.height = Math.round(h);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.drawImage(video, Math.round(x), Math.round(y), Math.round(w), Math.round(h), 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}

export function useWebcamRecognition(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  facesRef: React.MutableRefObject<DetectedFace[]>,
  options: { enabled?: boolean; threshold?: number } = {}
) {
  const { enabled = true, threshold = 0.6 } = options;
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  const [state, setState] = useState<RecognitionState>({
    status: "idle",
    currentMatch: null,
    topMatches: [],
    threshold,
    lastUpdated: 0,
    enrolledCount: 0,
  });

  const busyRef = useRef(false);
  const lastCallRef = useRef(0);
  const detectionsRef = useRef<LiveDetection[]>([]);

  // Check enrolled count on mount
  useEffect(() => {
    if (!tenantId || !enabled) return;
    fetch(`${FUNC_URL}/persons/search?tenant_id=${tenantId}`, {
      headers: { apikey: ANON_KEY },
    })
      .then((r) => r.json())
      .then((data) => {
        const count = Array.isArray(data) ? data.length : 0;
        setState((s) => ({
          ...s,
          enrolledCount: count,
          status: count === 0 ? "no_enrolled" : s.status,
        }));
        if (count === 0) {
          console.log("[Recognition] No enrolled persons found for tenant:", tenantId);
        } else {
          console.log(`[Recognition] ${count} enrolled persons loaded`);
        }
      })
      .catch(() => {});
  }, [tenantId, enabled]);

  const recognize = useCallback(async () => {
    if (busyRef.current || !enabled || !tenantId) return;
    const now = performance.now();
    if (now - lastCallRef.current < MIN_RECOGNITION_INTERVAL_MS) return;

    const faces = facesRef.current;
    const video = videoRef.current;

    if (!faces.length || !video || video.readyState < 2) {
      setState((s) => (s.status !== "no_face" ? { ...s, status: "no_face", currentMatch: null, topMatches: [] } : s));
      return;
    }

    // Use the largest face (by area)
    const bestFace = faces.reduce((a, b) => (a.bbox.w * a.bbox.h > b.bbox.w * b.bbox.h ? a : b));
    const faceImage = cropFaceFromVideo(video, bestFace);
    if (!faceImage) return;

    busyRef.current = true;
    lastCallRef.current = now;
    setState((s) => ({ ...s, status: "recognizing" }));

    try {
      // Step 1: Send face crop to inference server for embedding extraction
      // The inference server should be accessible via an edge function or direct URL
      const embedRes = await fetch(`${FUNC_URL}/extract-embedding`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: ANON_KEY },
        body: JSON.stringify({ image: faceImage }),
      });

      if (!embedRes.ok) {
        // If embedding extraction endpoint isn't available, log and set error
        const errText = await embedRes.text();
        console.warn("[Recognition] Embedding extraction failed:", errText);
        setState((s) => ({
          ...s,
          status: "error",
          error: "Embedding extraction unavailable. Configure inference server.",
        }));
        busyRef.current = false;
        return;
      }

      const { embedding } = await embedRes.json();
      if (!embedding || !Array.isArray(embedding)) {
        console.warn("[Recognition] Invalid embedding response");
        busyRef.current = false;
        return;
      }

      console.log(`[Recognition] Embedding extracted: ${embedding.length} dims`);

      // Step 2: Identify against enrolled persons
      const identRes = await fetch(`${FUNC_URL}/identify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: ANON_KEY },
        body: JSON.stringify({
          tenant_id: tenantId,
          embedding,
          threshold,
          limit: 3,
        }),
      });

      if (!identRes.ok) throw new Error("Identify API error");
      const { matches, top_match } = await identRes.json();

      const topMatches: RecognitionMatch[] = (matches || []).map((m: any) => ({
        personId: m.person_id,
        name: m.display_name,
        category: tagToCategory(m.tags),
        confidence: m.confidence,
        tags: m.tags || [],
      }));

      const currentMatch = top_match
        ? {
            personId: top_match.person_id,
            name: top_match.display_name,
            category: tagToCategory(top_match.tags),
            confidence: top_match.confidence,
            tags: top_match.tags || [],
          }
        : null;

      // Apply recognition result to the face for overlay rendering
      if (currentMatch) {
        bestFace.recognition = {
          personId: currentMatch.personId,
          name: currentMatch.name,
          category: currentMatch.category,
          confidence: currentMatch.confidence,
        };

        // Add to live detections
        const det: LiveDetection = {
          id: `webcam_${Date.now()}_${bestFace.trackId}`,
          trackId: bestFace.trackId,
          cameraId: "webcam",
          cameraName: "Local Webcam",
          face: { ...bestFace },
          timestamp: Date.now(),
        };
        detectionsRef.current = [det, ...detectionsRef.current].slice(0, 50);
      } else {
        bestFace.recognition = null;
      }

      setState({
        status: currentMatch ? "matched" : "unknown",
        currentMatch,
        topMatches,
        threshold,
        lastUpdated: Date.now(),
        enrolledCount: state.enrolledCount,
      });

      console.log(
        `[Recognition] ${currentMatch ? `Matched: ${currentMatch.name} (${(currentMatch.confidence * 100).toFixed(1)}%)` : "No match"} | Top ${topMatches.length} candidates`
      );
    } catch (e) {
      console.error("[Recognition] Error:", e);
      setState((s) => ({ ...s, status: "error", error: e instanceof Error ? e.message : "Recognition failed" }));
    } finally {
      busyRef.current = false;
    }
  }, [enabled, tenantId, facesRef, videoRef, threshold, state.enrolledCount]);

  // Recognition loop
  useEffect(() => {
    if (!enabled) return;
    const iv = setInterval(recognize, MIN_RECOGNITION_INTERVAL_MS);
    return () => clearInterval(iv);
  }, [enabled, recognize]);

  return { recognitionState: state, detectionsRef };
}
