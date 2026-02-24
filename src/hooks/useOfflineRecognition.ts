/**
 * Connects to the inference server's WebSocket at /ws/recognition/{cameraId}
 * for each active camera in offline mode, and converts recognition results
 * into LiveDetection format for the LiveMatchesPanel.
 *
 * Stable WS: stays open during RTSP reconnects, processes status heartbeats.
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

export interface CameraStreamHealth {
  state: "CONNECTING" | "ONLINE" | "DEGRADED" | "RECONNECTING" | "OFFLINE";
  lastFrameAgeMs: number | null;
  fpsIn: number;
  decodeErrors: number;
  reconnectCount: number;
  lastError: string | null;
}

interface WsFaceResult {
  bbox: [number, number, number, number];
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
  faces?: WsFaceResult[];
  state?: string;
  health?: CameraStreamHealth;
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
  const [cameraHealth, setCameraHealth] = useState<Record<string, CameraStreamHealth>>({});

  const connectCamera = useCallback((camId: string) => {
    const currentSockets = socketsRef.current;
    if (currentSockets.has(camId)) return;

    const url = getRecognitionWsUrl(camId);
    console.log(`[OfflineRecognition] Connecting WS for camera ${camId}: ${url}`);
    const ws = new WebSocket(url);

    ws.onopen = () => {
      console.log(`[OfflineRecognition] WS OPEN for camera ${camId}`);
    };

    ws.onmessage = (ev) => {
      try {
        const msg: WsMessage = JSON.parse(ev.data);

        // Handle status messages (heartbeats during reconnects)
        if (msg.type === "status" || msg.type === "pong") {
          if (msg.health) {
            setCameraHealth((prev) => ({
              ...prev,
              [camId]: msg.health!,
            }));
          }
          return;
        }

        if (msg.type !== "recognition_results" || !msg.faces) return;

        for (const f of msg.faces) {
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
      console.error(`[OfflineRecognition] WS ERROR for camera ${camId}:`, err);
    };

    ws.onclose = (ev) => {
      console.warn(`[OfflineRecognition] WS CLOSED for camera ${camId} (code=${ev.code})`);
      currentSockets.delete(camId);

      // Auto-reconnect after 3s (the server-side WS should stay open,
      // but if it does close due to server restart, reconnect client-side)
      setTimeout(() => {
        if (socketsRef.current !== currentSockets) return; // component unmounted
        // Only reconnect if this camera is still in our active list
        connectCamera(camId);
      }, 3000);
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
    };
  }, [activeCameraIds, connectCamera]);

  // Send periodic pings to keep connection alive and get health updates
  useEffect(() => {
    const iv = setInterval(() => {
      for (const [, ws] of socketsRef.current) {
        if (ws.readyState === WebSocket.OPEN) {
          try { ws.send("ping"); } catch {}
        }
      }
    }, 5000);
    return () => clearInterval(iv);
  }, []);

  return { detectionsRef, cameraHealth };
}
