/**
 * Live webcam recognition hook.
 * Crops detected faces, applies alignment + light normalization,
 * sends to edge function for embedding extraction,
 * uses multi-frame embedding stabilization,
 * then calls /identify to match against enrolled persons.
 * Unknown events are deduplicated via 10-min TTL cache.
 */
import { useRef, useCallback, useEffect, useState } from "react";
import type { DetectedFace, PersonCategory, LiveDetection } from "@/types/verification";
import { useTenant } from "@/contexts/TenantContext";
import { useSettings } from "@/stores/settingsStore";
import { fetchPersonThumbnailUrl } from "@/hooks/usePersonThumbnail";
import { supabase } from "@/integrations/supabase/client";
import {
  alignFaceCrop,
  normalizeLighting,
  estimateHeadPose,
  EmbeddingStabilizer,
  UnknownCache,
  type UnknownRecord,
} from "@/lib/faceProcessing";

const FUNC_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export type InferenceProvider = "huggingface" | "fastapi" | "disabled" | "checking";

export interface RecognitionMatch {
  personId: string;
  name: string;
  category: PersonCategory;
  confidence: number;
  tags: string[];
}

export interface RecognitionState {
  status: "idle" | "loading_models" | "no_enrolled" | "no_face" | "recognizing" | "matched" | "unknown" | "error" | "disabled";
  currentMatch: RecognitionMatch | null;
  topMatches: RecognitionMatch[];
  threshold: number;
  lastUpdated: number;
  error?: string;
  enrolledCount: number;
  provider: InferenceProvider;
  providerMessage?: string;
}

function tagToCategory(tags: string[] | null): PersonCategory {
  if (!tags || tags.length === 0) return "Guest";
  if (tags.includes("VIP")) return "VIP";
  if (tags.includes("Blacklist")) return "Blacklist";
  if (tags.includes("Employee")) return "Employee";
  return "Guest";
}

/**
 * Crop face from video, apply alignment and light normalization.
 * Returns { raw, processed } data URLs.
 */
function cropAndProcessFace(
  video: HTMLVideoElement,
  face: DetectedFace,
): { raw: string | null; processed: string | null } {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return { raw: null, processed: null };

  const pad = 0.35;
  const x = Math.max(0, (face.bbox.x - pad * face.bbox.w)) * vw;
  const y = Math.max(0, (face.bbox.y - pad * face.bbox.h)) * vh;
  const w = Math.min(vw - x, face.bbox.w * (1 + 2 * pad) * vw);
  const h = Math.min(vh - y, face.bbox.h * (1 + 2 * pad) * vh);

  // Raw crop canvas (for thumbnail)
  const rawCanvas = document.createElement("canvas");
  rawCanvas.width = Math.max(112, Math.round(w));
  rawCanvas.height = Math.max(112, Math.round(h));
  const rawCtx = rawCanvas.getContext("2d");
  if (!rawCtx) return { raw: null, processed: null };
  rawCtx.drawImage(video, Math.round(x), Math.round(y), Math.round(w), Math.round(h), 0, 0, rawCanvas.width, rawCanvas.height);

  const rawDataUrl = rawCanvas.toDataURL("image/jpeg", 0.92);

  // Compute eye positions in crop pixel coordinates
  const lm = face.landmarks;
  const leftEyePx = { x: (lm.leftEye.x * vw - x) * (rawCanvas.width / w), y: (lm.leftEye.y * vh - y) * (rawCanvas.height / h) };
  const rightEyePx = { x: (lm.rightEye.x * vw - x) * (rawCanvas.width / w), y: (lm.rightEye.y * vh - y) * (rawCanvas.height / h) };

  // Log pose estimation
  const pose = estimateHeadPose(
    lm.leftEye, lm.rightEye, lm.noseTip,
    lm.mouthLeft, lm.mouthRight,
  );
  console.log(`[Recognition] Pose: yaw=${pose.yaw.toFixed(1)}° pitch=${pose.pitch.toFixed(1)}° roll=${pose.roll.toFixed(1)}°`);

  // Apply alignment
  let processedCanvas = alignFaceCrop(rawCanvas, leftEyePx, rightEyePx, 112);

  // Apply light normalization
  processedCanvas = normalizeLighting(processedCanvas, 0.8);

  const processedDataUrl = processedCanvas.toDataURL("image/jpeg", 0.92);
  return { raw: rawDataUrl, processed: processedDataUrl };
}

/** Upload detected face crop to storage, return public URL */
async function uploadDetectedFace(tenantId: string, faceDataUrl: string): Promise<string | null> {
  try {
    const res = await fetch(faceDataUrl);
    const blob = await res.blob();
    const path = `match-captures/${tenantId}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
    const { error } = await supabase.storage.from("enrollment-images").upload(path, blob, {
      contentType: "image/jpeg",
    });
    if (error) {
      console.warn("[Recognition] Thumbnail upload failed:", error.message);
      return null;
    }
    const { data } = supabase.storage.from("enrollment-images").getPublicUrl(path);
    return data.publicUrl;
  } catch {
    return null;
  }
}

// Module-level singletons (survive re-renders, reset on page reload)
const embeddingStabilizer = new EmbeddingStabilizer(5);
const unknownCache = new UnknownCache(10 * 60 * 1000, 0.80);

export function useWebcamRecognition(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  facesRef: React.MutableRefObject<DetectedFace[]>,
  options: { enabled?: boolean; threshold?: number } = {}
) {
  const { settings } = useSettings();
  const enabled = settings.recognitionEnabled && (options.enabled !== false);
  const threshold = settings.matchThreshold;
  const intervalMs = Math.max(100, Math.round(1000 / settings.recognitionFps));
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  const [state, setState] = useState<RecognitionState>({
    status: "idle",
    currentMatch: null,
    topMatches: [],
    threshold,
    lastUpdated: 0,
    enrolledCount: 0,
    provider: "checking",
  });

  const busyRef = useRef(false);
  const lastCallRef = useRef(0);
  const detectionsRef = useRef<LiveDetection[]>([]);
  const providerRef = useRef<InferenceProvider>("checking");
  const providerMsgRef = useRef<string>("");
  const unknownRecordsRef = useRef<UnknownRecord[]>([]);

  // Check provider status + enrolled count on mount
  useEffect(() => {
    if (!tenantId || !enabled) return;

    fetch(`${FUNC_URL}/provider-status`, { headers: { apikey: ANON_KEY } })
      .then((r) => r.json())
      .then((data) => {
        const p = data.provider as InferenceProvider;
        providerRef.current = p;
        providerMsgRef.current = data.message || "";
        console.log(`[Recognition] Provider: ${p} — ${data.message}`);
        if (p === "disabled") {
          setState((s) => ({ ...s, provider: p, providerMessage: data.message, status: "disabled" }));
        } else {
          setState((s) => ({ ...s, provider: p, providerMessage: data.message }));
        }
      })
      .catch((e) => {
        console.warn("[Recognition] Provider check failed:", e);
        providerRef.current = "disabled";
        setState((s) => ({ ...s, provider: "disabled", status: "disabled", providerMessage: "Could not reach inference backend." }));
      });

    fetch(`${FUNC_URL}/persons/search?tenant_id=${tenantId}`, { headers: { apikey: ANON_KEY } })
      .then((r) => r.json())
      .then((data) => {
        const count = Array.isArray(data) ? data.length : 0;
        setState((s) => ({
          ...s,
          enrolledCount: count,
          status: s.provider === "disabled" ? "disabled" : count === 0 ? "no_enrolled" : s.status === "idle" ? "idle" : s.status,
        }));
        console.log(`[Recognition] ${count} enrolled persons loaded`);
      })
      .catch(() => {});
  }, [tenantId, enabled]);

  const recognize = useCallback(async () => {
    if (busyRef.current || !enabled || !tenantId) return;
    if (providerRef.current === "disabled" || providerRef.current === "checking") return;

    const now = performance.now();
    if (now - lastCallRef.current < intervalMs) return;

    const faces = facesRef.current;
    const video = videoRef.current;

    if (!faces.length || !video || video.readyState < 2) {
      setState((s) => (s.status !== "no_face" && s.status !== "disabled" ? { ...s, status: "no_face", currentMatch: null, topMatches: [] } : s));
      return;
    }

    const bestFace = faces.reduce((a, b) => (a.bbox.w * a.bbox.h > b.bbox.w * b.bbox.h ? a : b));
    const { raw: rawImage, processed: processedImage } = cropAndProcessFace(video, bestFace);
    if (!rawImage || !processedImage) return;

    busyRef.current = true;
    lastCallRef.current = now;
    setState((s) => ({ ...s, status: "recognizing" }));

    try {
      // Send aligned + light-normalized crop for embedding extraction
      const embedRes = await fetch(`${FUNC_URL}/extract-embedding`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: ANON_KEY },
        body: JSON.stringify({ image: processedImage }),
      });

      if (!embedRes.ok) {
        const errText = await embedRes.text();
        console.warn("[Recognition] Embedding extraction failed:", errText);
        if (embedRes.status === 503) {
          providerRef.current = "disabled";
          setState((s) => ({ ...s, status: "disabled", provider: "disabled", providerMessage: "Inference backend not configured." }));
        } else {
          setState((s) => ({ ...s, status: "error", error: `Embedding extraction failed (${embedRes.status})` }));
        }
        busyRef.current = false;
        return;
      }

      const embedData = await embedRes.json();
      let embedding = embedData.embedding;
      if (!embedding || !Array.isArray(embedding)) {
        if (embedData.no_face) {
          setState((s) => (s.status !== "no_face" ? { ...s, status: "no_face", currentMatch: null, topMatches: [] } : s));
        } else {
          console.warn("[Recognition] Invalid embedding response");
        }
        busyRef.current = false;
        return;
      }

      // Multi-frame embedding stabilization
      const trackId = bestFace.trackId;
      embedding = embeddingStabilizer.add(trackId, embedding);
      console.log(`[Recognition] Stabilized embedding (${embedding.length} dims, track=${trackId})`);

      // Identify against enrolled persons
      const identRes = await fetch(`${FUNC_URL}/identify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: ANON_KEY },
        body: JSON.stringify({ tenant_id: tenantId, embedding, threshold, limit: 3 }),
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

      if (currentMatch) {
        // Matched — create detection event
        const photoUrl = await fetchPersonThumbnailUrl(tenantId, currentMatch.personId);
        bestFace.recognition = {
          personId: currentMatch.personId,
          name: currentMatch.name,
          category: currentMatch.category,
          confidence: currentMatch.confidence,
          photoUrl: photoUrl ?? undefined,
        };

        const det: LiveDetection = {
          id: `webcam_${Date.now()}_${trackId}`,
          trackId,
          cameraId: "webcam",
          cameraName: "Local Webcam",
          face: { ...bestFace },
          timestamp: Date.now(),
          detectedFaceThumbnail: rawImage,
        };

        detectionsRef.current = [det, ...detectionsRef.current].slice(0, 50);

        // Persist match event (fire-and-forget)
        uploadDetectedFace(tenantId, rawImage).then((thumbUrl) => {
          supabase
            .from("verification_logs")
            .insert({
              tenant_id: tenantId,
              person_id: currentMatch.personId,
              camera_id: null,
              confidence: currentMatch.confidence,
              matched: true,
              mode: "identify",
              thumbnail_url: thumbUrl,
              metadata: { camera_name: "Local Webcam", source: "webcam" },
            })
            .then(({ error: logErr }) => {
              if (logErr) console.warn("[Recognition] Failed to persist match event:", logErr.message);
            });
        });
      } else {
        // Unknown — deduplicate via cache
        bestFace.recognition = null;
        const unkRecord = unknownCache.addOrMerge(
          trackId, embedding, rawImage, "webcam", "Local Webcam",
        );

        // Only create a new detection row if this is a new unknown (count === 1)
        if (unkRecord.count === 1) {
          const det: LiveDetection = {
            id: `unknown_${unkRecord.key}`,
            trackId,
            cameraId: "webcam",
            cameraName: "Local Webcam",
            face: { ...bestFace },
            timestamp: Date.now(),
            detectedFaceThumbnail: rawImage,
          };
          detectionsRef.current = [det, ...detectionsRef.current].slice(0, 50);
        } else {
          // Update existing unknown detection in the list
          const existingIdx = detectionsRef.current.findIndex(
            (d) => d.id === `unknown_${unkRecord.key}`,
          );
          if (existingIdx >= 0) {
            const updated = { ...detectionsRef.current[existingIdx] };
            updated.timestamp = Date.now();
            updated.detectedFaceThumbnail = rawImage;
            // Move to top
            detectionsRef.current.splice(existingIdx, 1);
            detectionsRef.current.unshift(updated);
          }
        }

        // Update unknown records ref for UI consumption
        unknownRecordsRef.current = unknownCache.getAll();
      }

      setState({
        status: currentMatch ? "matched" : "unknown",
        currentMatch,
        topMatches,
        threshold,
        lastUpdated: Date.now(),
        enrolledCount: state.enrolledCount,
        provider: state.provider,
        providerMessage: state.providerMessage,
      });

      console.log(
        `[Recognition] ${currentMatch ? `Matched: ${currentMatch.name} (${(currentMatch.confidence * 100).toFixed(1)}%)` : "No match (deduped)"} | Track: ${trackId}`
      );
    } catch (e) {
      console.error("[Recognition] Error:", e);
      setState((s) => ({ ...s, status: "error", error: e instanceof Error ? e.message : "Recognition failed" }));
    } finally {
      busyRef.current = false;
    }
  }, [enabled, tenantId, facesRef, videoRef, threshold, intervalMs, state.enrolledCount, state.provider, state.providerMessage]);

  // Recognition loop
  useEffect(() => {
    if (!enabled) return;
    const iv = setInterval(recognize, intervalMs);
    return () => clearInterval(iv);
  }, [enabled, recognize, intervalMs]);

  return { recognitionState: state, detectionsRef, unknownRecordsRef };
}
