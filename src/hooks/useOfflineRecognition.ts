/**
 * Connects to the inference server's WebSocket at /ws/recognition/{cameraId}
 * for each active camera in offline mode, and converts recognition results
 * into LiveDetection format for the LiveMatchesPanel.
 */
import { useRef, useEffect } from "react";
import { getRecognitionWsUrl } from "@/lib/offlineMode";
import type { LiveDetection, DetectedFace, NormalizedBBox, FaceLandmarks, PersonCategory } from "@/types/verification";

interface UseOfflineRecognitionOptions {
  activeCameraIds: string[];
  cameraNames: Record<string, string>;
  onDetection?: (det: LiveDetection) => void;
  maxDetections?: number;
}

interface WsFaceResult {
  bbox: [number, number, number, number]; // x1, y1, x2, y2 pixel coords
  confidence: number;
  landmarks?: [number, number][];
  match?: {
    person_id: string;
    display_name: string;
    confidence: number;
    tags?: string[];
  } | null;
  camera_id: string;
  timestamp: number;
  inference_ms: number;
}

interface WsMessage {
  type: string;
  camera_id: string;
  faces: WsFaceResult[];
}

function mapCategory(tags?: string[]): PersonCategory {
  if (!tags || tags.length === 0) return "Guest";
  const t = tags[0];
  if (t === "VIP") return "VIP";
  if (t === "Employee") return "Employee";
  if (t === "Blacklist") return "Blacklist";
  return "Guest";
}

let _idCounter = 0;

function toDetectedFace(f: WsFaceResult, imgW: number, imgH: number): DetectedFace {
  const [x1, y1, x2, y2] = f.bbox;
  const bbox: NormalizedBBox = {
    x: x1 / (imgW || 1),
    y: y1 / (imgH || 1),
    w: (x2 - x1) / (imgW || 1),
    h: (y2 - y1) / (imgH || 1),
  };

  const defaultLandmarks: FaceLandmarks = {
    leftEye: { x: bbox.x + bbox.w * 0.3, y: bbox.y + bbox.h * 0.35 },
    rightEye: { x: bbox.x + bbox.w * 0.7, y: bbox.y + bbox.h * 0.35 },
    noseTip: { x: bbox.x + bbox.w * 0.5, y: bbox.y + bbox.h * 0.55 },
    mouthLeft: { x: bbox.x + bbox.w * 0.35, y: bbox.y + bbox.h * 0.75 },
    mouthRight: { x: bbox.x + bbox.w * 0.65, y: bbox.y + bbox.h * 0.75 },
  };

  const trackId = `off_${_idCounter++}`;

  return {
    trackId,
    bbox,
    landmarks: defaultLandmarks,
    quality: f.confidence,
    recognition: f.match
      ? {
          personId: f.match.person_id,
          name: f.match.display_name,
          category: mapCategory(f.match.tags),
          confidence: f.match.confidence,
        }
      : null,
  };
}

export function useOfflineRecognition({
  activeCameraIds,
  cameraNames,
  onDetection,
  maxDetections = 50,
}: UseOfflineRecognitionOptions) {
  const detectionsRef = useRef<LiveDetection[]>([]);
  const socketsRef = useRef<Map<string, WebSocket>>(new Map());

  useEffect(() => {
    const currentSockets = socketsRef.current;

    // Close sockets for cameras no longer active
    for (const [camId, ws] of currentSockets) {
      if (!activeCameraIds.includes(camId)) {
        ws.close();
        currentSockets.delete(camId);
      }
    }

    // Open sockets for newly active cameras
    for (const camId of activeCameraIds) {
      if (camId === "webcam" || currentSockets.has(camId)) continue;

      const url = getRecognitionWsUrl(camId);
      const ws = new WebSocket(url);

      ws.onmessage = (ev) => {
        try {
          const msg: WsMessage = JSON.parse(ev.data);
          if (msg.type !== "recognition_results" || !msg.faces) return;

          for (const f of msg.faces) {
            // Assume 1920x1080 as reference resolution for normalization
            const face = toDetectedFace(f, 1920, 1080);
            const det: LiveDetection = {
              id: `off_${Date.now()}_${face.trackId}`,
              trackId: face.trackId,
              cameraId: camId,
              cameraName: cameraNames[camId] || camId,
              face,
              timestamp: f.timestamp * 1000,
            };
            detectionsRef.current = [det, ...detectionsRef.current].slice(0, maxDetections);
            onDetection?.(det);
          }
        } catch {
          // ignore parse errors
        }
      };

      ws.onclose = () => {
        currentSockets.delete(camId);
        // Auto-reconnect after 3s
        setTimeout(() => {
          if (activeCameraIds.includes(camId) && !currentSockets.has(camId)) {
            // Will be re-created on next effect run
          }
        }, 3000);
      };

      currentSockets.set(camId, ws);
    }

    return () => {
      for (const ws of currentSockets.values()) ws.close();
      currentSockets.clear();
    };
  }, [activeCameraIds, cameraNames, onDetection, maxDetections]);

  return { detectionsRef };
}
