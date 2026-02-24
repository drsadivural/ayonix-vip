/**
 * Connects to the inference server's WebSocket at /ws/recognition/{cameraId}
 * for each active camera in offline mode, and converts recognition results
 * into LiveDetection format for the LiveMatchesPanel.
 */
import { useRef, useEffect, useCallback, useState } from "react";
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
  const reconnectTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const [, setTick] = useState(0); // force re-render for reconnection

  const connectCamera = useCallback((camId: string) => {
    const currentSockets = socketsRef.current;
    if (currentSockets.has(camId)) return;

    const url = getRecognitionWsUrl(camId);
    console.log(`[OfflineRecognition] Connecting WebSocket for camera ${camId}: ${url}`);
    const ws = new WebSocket(url);

    ws.onopen = () => {
      console.log(`[OfflineRecognition] WebSocket OPEN for camera ${camId}`);
    };

    ws.onmessage = (ev) => {
      try {
        const msg: WsMessage = JSON.parse(ev.data);
        if (msg.type !== "recognition_results" || !msg.faces) return;

        console.log(`[OfflineRecognition] Received ${msg.faces.length} face(s) from camera ${camId}`);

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
      } catch (err) {
        console.warn(`[OfflineRecognition] Parse error for camera ${camId}:`, err);
      }
    };

    ws.onerror = (err) => {
      console.error(`[OfflineRecognition] WebSocket ERROR for camera ${camId}:`, err);
    };

    ws.onclose = (ev) => {
      console.warn(`[OfflineRecognition] WebSocket CLOSED for camera ${camId} (code=${ev.code})`);
      currentSockets.delete(camId);
      // Auto-reconnect after 3s
      const timer = setTimeout(() => {
        reconnectTimersRef.current.delete(camId);
        // Trigger re-render so the effect can reconnect
        setTick((t) => t + 1);
      }, 3000);
      reconnectTimersRef.current.set(camId, timer);
    };

    currentSockets.set(camId, ws);
  }, [cameraNames, onDetection, maxDetections]);

  useEffect(() => {
    const currentSockets = socketsRef.current;

    // Close sockets for cameras no longer active
    for (const [camId, ws] of currentSockets) {
      if (!activeCameraIds.includes(camId)) {
        ws.close();
        currentSockets.delete(camId);
        // Clear any pending reconnect timers
        const timer = reconnectTimersRef.current.get(camId);
        if (timer) {
          clearTimeout(timer);
          reconnectTimersRef.current.delete(camId);
        }
      }
    }

    // Open sockets for newly active cameras
    for (const camId of activeCameraIds) {
      if (camId === "webcam" || currentSockets.has(camId)) continue;
      connectCamera(camId);
    }

    return () => {
      for (const ws of currentSockets.values()) ws.close();
      currentSockets.clear();
      for (const timer of reconnectTimersRef.current.values()) clearTimeout(timer);
      reconnectTimersRef.current.clear();
    };
  }, [activeCameraIds, connectCamera]);

  return { detectionsRef };
}
