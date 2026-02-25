/**
 * Connects to the inference server's WebSocket at /ws/recognition/{cameraId}
 * for each active camera in offline mode, and converts recognition results
 * into LiveDetection + AnalyticsFrame format for overlays and LiveMatchesPanel.
 *
 * This version prevents WS open/close loops by:
 * - separating active-camera diffing from unmount cleanup
 * - suppressing reconnects on intentional closes
 * - cancelling reconnect timers when camera is deselected/unmounted
 */
import { useRef, useEffect, useState, useCallback } from "react";
import { getRecognitionWsUrl } from "@/lib/offlineMode";
import type { LiveDetection, DetectedFace, NormalizedBBox, FaceLandmarks, PersonCategory, AnalyticsFrame } from "@/types/verification";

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
  bbox: [number, number, number, number] | number[];
  confidence?: number;
  score?: number;
  name?: string;
  landmarks?: [number, number][];
  detectedFaceThumbnail?: string;
  detected_face_thumbnail?: string;
  match?: {
    person_id: string;
    display_name: string;
    confidence: number;
    tags?: string[];
  } | null;
  camera_id?: string;
  cameraId?: string;
  timestamp?: number;
  inference_ms?: number;
}

interface WsMessage {
  type: string;
  camera_id?: string;
  cameraId?: string;
  faces?: WsFaceResult[];
  frame_width?: number;
  frame_height?: number;
  frameWidth?: number;
  frameHeight?: number;
  ts?: number;
  state?: string;
  health?: CameraStreamHealth;
}

/** Per-camera debug info exposed via framesRef for debug HUD */
export interface OfflineWsDebug {
  frameWidth: number;
  frameHeight: number;
  facesCount: number;
  lastMessageTs: number;
  wsConnected: boolean;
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
  const rawBbox = f.bbox as unknown;
  let x1 = 0;
  let y1 = 0;
  let x2 = 0;
  let y2 = 0;

  if (Array.isArray(rawBbox)) {
    [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = rawBbox as number[];
  } else if (rawBbox && typeof rawBbox === "object") {
    const b = rawBbox as Record<string, number>;
    x1 = Number(b.x1 ?? b.x ?? 0);
    y1 = Number(b.y1 ?? b.y ?? 0);
    x2 = Number(b.x2 ?? (b.x != null && b.w != null ? b.x + b.w : 0));
    y2 = Number(b.y2 ?? (b.y != null && b.h != null ? b.y + b.h : 0));
  }

  const safeW = imgW || 1;
  const safeH = imgH || 1;

  // If backend sends normalized bbox, convert to absolute first
  if (x2 <= 1 && y2 <= 1 && x1 >= 0 && y1 >= 0) {
    x1 *= safeW;
    x2 *= safeW;
    y1 *= safeH;
    y2 *= safeH;
  }

  const normBbox: NormalizedBBox = {
    x: x1 / safeW,
    y: y1 / safeH,
    w: Math.max(0, (x2 - x1) / safeW),
    h: Math.max(0, (y2 - y1) / safeH),
  };

  const defaultLandmarks: FaceLandmarks = {
    leftEye: { x: normBbox.x + normBbox.w * 0.3, y: normBbox.y + normBbox.h * 0.35 },
    rightEye: { x: normBbox.x + normBbox.w * 0.7, y: normBbox.y + normBbox.h * 0.35 },
    noseTip: { x: normBbox.x + normBbox.w * 0.5, y: normBbox.y + normBbox.h * 0.55 },
    mouthLeft: { x: normBbox.x + normBbox.w * 0.35, y: normBbox.y + normBbox.h * 0.75 },
    mouthRight: { x: normBbox.x + normBbox.w * 0.65, y: normBbox.y + normBbox.h * 0.75 },
  };

  const trackId = `off_${_idCounter++}`;

  const fallbackName = f.name && f.name.trim().length > 0 && f.name !== "Unknown" ? f.name : null;
  const fallbackScore = Number.isFinite(f.score) ? (f.score as number) : Number.isFinite(f.confidence) ? (f.confidence as number) : 0;

  return {
    trackId,
    bbox: normBbox,
    landmarks: defaultLandmarks,
    quality: Number.isFinite(f.confidence) ? (f.confidence as number) : fallbackScore,
    recognition: f.match
      ? {
          personId: f.match.person_id,
          name: f.match.display_name,
          category: mapCategory(f.match.tags),
          confidence: f.match.confidence,
        }
      : fallbackName
      ? {
          personId: "unknown",
          name: fallbackName,
          category: "Guest",
          confidence: fallbackScore,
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
  const framesRef = useRef<Map<string, AnalyticsFrame>>(new Map());
  const wsDebugRef = useRef<Map<string, OfflineWsDebug>>(new Map());
  const socketsRef = useRef<Map<string, WebSocket>>(new Map());
  const reconnectTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const suppressReconnectRef = useRef<Set<string>>(new Set());
  const desiredCameraIdsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const [cameraHealth, setCameraHealth] = useState<Record<string, CameraStreamHealth>>({});

  // Stable refs for changing values
  const cameraNamesRef = useRef(cameraNames);
  cameraNamesRef.current = cameraNames;
  const onDetectionRef = useRef(onDetection);
  onDetectionRef.current = onDetection;
  const maxDetectionsRef = useRef(maxDetections);
  maxDetectionsRef.current = maxDetections;

  const clearReconnectTimer = useCallback((camId: string) => {
    const t = reconnectTimersRef.current.get(camId);
    if (t) {
      clearTimeout(t);
      reconnectTimersRef.current.delete(camId);
    }
  }, []);

  const closeSocket = useCallback((camId: string, intentional = true) => {
    const ws = socketsRef.current.get(camId);
    if (!ws) return;

    if (intentional) {
      suppressReconnectRef.current.add(camId);
      clearReconnectTimer(camId);
    }

    socketsRef.current.delete(camId);

    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, "intentional-close");
      }
    } catch {
      // no-op
    }
  }, [clearReconnectTimer]);

  const connectCamera = useCallback((camId: string) => {
    const currentSockets = socketsRef.current;
    if (currentSockets.has(camId)) return;
    if (!mountedRef.current) return;
    if (!desiredCameraIdsRef.current.has(camId)) return;

    suppressReconnectRef.current.delete(camId);

    const url = getRecognitionWsUrl(camId);
    console.log(`[OfflineRecognition] Connecting WS for camera ${camId}: ${url}`);
    const ws = new WebSocket(url);

    ws.onopen = () => {
      console.log(`[OfflineRecognition] WS OPEN for camera ${camId}`);
      wsDebugRef.current.set(camId, {
        frameWidth: 0,
        frameHeight: 0,
        facesCount: 0,
        lastMessageTs: 0,
        wsConnected: true,
      });
    };

    ws.onmessage = (ev) => {
      try {
        const msg: WsMessage = JSON.parse(ev.data);

        // Log every message type for debugging
        if (msg.type === "frame_result" || msg.type === "recognition_results") {
          const fCount = Array.isArray(msg.faces) ? msg.faces.length : 0;
          const dims = `${msg.frameWidth ?? msg.frame_width ?? "?"}x${msg.frameHeight ?? msg.frame_height ?? "?"}`;
          console.log(`[OfflineRecognition] ${msg.type} cam=${camId.slice(0,8)} faces=${fCount} dims=${dims}`);
          if (fCount > 0 && msg.faces) {
            const f0 = msg.faces[0];
            const f0keys = Object.keys(f0);
            const hasThumbnail = !!(f0.detectedFaceThumbnail || f0.detected_face_thumbnail);
            const thumbLen = (f0.detectedFaceThumbnail || f0.detected_face_thumbnail || "").length;
            console.log(`[OfflineRecognition] Face[0] keys=[${f0keys.join(",")}] hasThumbnail=${hasThumbnail} thumbLen=${thumbLen}`);
            console.log(`[OfflineRecognition] First face bbox:`, f0.bbox, `match:`, f0.match || f0.name || "none");
          }
        }

        if (msg.type === "status" || msg.type === "pong") {
          if (msg.health) {
            setCameraHealth((prev) => ({ ...prev, [camId]: msg.health! }));
          }
          return;
        }

        // Handle both "frame_result" (new) and "recognition_results" (legacy)
        if (msg.type !== "frame_result" && msg.type !== "recognition_results") {
          console.warn(`[OfflineRecognition] Skipping unknown type="${msg.type}" for cam=${camId.slice(0,8)}`);
          return;
        }

        const incomingCameraId = msg.cameraId || msg.camera_id || camId;
        console.log(`[OfflineRecognition] CamID check: incoming="${incomingCameraId}" socket="${camId}" match=${incomingCameraId === camId}`);
        if (incomingCameraId !== camId) {
          console.warn(`[OfflineRecognition] Camera ID MISMATCH — dropping frame`);
          return;
        }

        const faces = Array.isArray(msg.faces) ? msg.faces : [];
        const names = cameraNamesRef.current;
        const max = maxDetectionsRef.current;
        const cb = onDetectionRef.current;

        // Use backend-provided frame dimensions (supports snake_case + camelCase)
        const imgW = msg.frameWidth ?? msg.frame_width ?? 960;
        const imgH = msg.frameHeight ?? msg.frame_height ?? 540;
        const nowMs = Date.now();

        // Update debug info
        wsDebugRef.current.set(camId, {
          frameWidth: imgW,
          frameHeight: imgH,
          facesCount: faces.length,
          lastMessageTs: nowMs,
          wsConnected: true,
        });

        const detectedFaces: DetectedFace[] = [];

        console.log(`[OfflineRecognition] Entering face loop, faces.length=${faces.length}`);
        for (let fi = 0; fi < faces.length; fi++) {
          const f = faces[fi];
          console.log(`[OfflineRecognition] Face[${fi}] keys=`, Object.keys(f), `has detectedFaceThumbnail=`, !!f.detectedFaceThumbnail, `has detected_face_thumbnail=`, !!f.detected_face_thumbnail);
          const face = toDetectedFace(f, imgW, imgH);
          detectedFaces.push(face);

          const thumbnail = f.detectedFaceThumbnail ?? f.detected_face_thumbnail;
          if (thumbnail) {
            console.log(`[OfflineRecognition] Thumbnail received for cam=${camId.slice(0,8)}, len=${thumbnail.length}`);
          } else {
            console.warn(`[OfflineRecognition] NO thumbnail for cam=${camId.slice(0,8)}, keys=`, Object.keys(f));
          }

          const det: LiveDetection = {
            id: `off_${Date.now()}_${face.trackId}`,
            trackId: face.trackId,
            cameraId: camId,
            cameraName: names[camId] || camId,
            face,
            timestamp: (f.timestamp ?? msg.ts ?? Date.now() / 1000) * 1000,
            detectedFaceThumbnail: thumbnail,
          };

          detectionsRef.current = [det, ...detectionsRef.current].slice(0, max);
          cb?.(det);
        }

        // ALWAYS update framesRef — even with 0 faces to clear stale overlays
        framesRef.current.set(camId, {
          cameraId: camId,
          timestamp: nowMs,
          frameId: _idCounter,
          faces: detectedFaces,
        });
      } catch (err) {
        console.warn(`[OfflineRecognition] Parse error for camera ${camId}:`, err);
      }
    };

    ws.onerror = (err) => {
      console.error(`[OfflineRecognition] WS ERROR for camera ${camId}:`, err);
    };

    ws.onclose = (ev) => {
      console.warn(`[OfflineRecognition] WS CLOSED for camera ${camId} (code=${ev.code}, reason=${ev.reason || "-"})`);
      currentSockets.delete(camId);

      // Update debug
      const dbg = wsDebugRef.current.get(camId);
      if (dbg) dbg.wsConnected = false;

      // Do not reconnect if this was intentional/unmounted/inactive
      if (!mountedRef.current) return;
      if (suppressReconnectRef.current.has(camId)) return;
      if (!desiredCameraIdsRef.current.has(camId)) return;

      clearReconnectTimer(camId);
      const timer = setTimeout(() => {
        reconnectTimersRef.current.delete(camId);
        if (!mountedRef.current) return;
        if (!desiredCameraIdsRef.current.has(camId)) return;
        if (!socketsRef.current.has(camId)) {
          connectCamera(camId);
        }
      }, 3000);
      reconnectTimersRef.current.set(camId, timer);
    };

    currentSockets.set(camId, ws);
  }, [clearReconnectTimer]);

  // Sync desired cameras and open/close sockets by diff
  useEffect(() => {
    const desired = new Set(activeCameraIds.filter((id) => id !== "webcam"));
    desiredCameraIdsRef.current = desired;

    // Close sockets for removed cameras
    for (const camId of Array.from(socketsRef.current.keys())) {
      if (!desired.has(camId)) {
        closeSocket(camId, true);
      }
    }

    // Cancel timers for removed cameras
    for (const camId of Array.from(reconnectTimersRef.current.keys())) {
      if (!desired.has(camId)) {
        clearReconnectTimer(camId);
      }
    }

    // Open sockets for added cameras
    for (const camId of desired) {
      if (!socketsRef.current.has(camId)) {
        connectCamera(camId);
      }
    }
  }, [activeCameraIds, connectCamera, closeSocket, clearReconnectTimer]);

  // Ping for health updates
  useEffect(() => {
    const iv = setInterval(() => {
      for (const [, ws] of socketsRef.current) {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send("ping");
          } catch {
            // no-op
          }
        }
      }
    }, 5000);
    return () => clearInterval(iv);
  }, []);

  // Unmount cleanup (single place)
  useEffect(() => {
    return () => {
      mountedRef.current = false;
      for (const camId of Array.from(socketsRef.current.keys())) {
        closeSocket(camId, true);
      }
      for (const t of reconnectTimersRef.current.values()) {
        clearTimeout(t);
      }
      reconnectTimersRef.current.clear();
    };
  }, [closeSocket]);

  return { detectionsRef, framesRef, wsDebugRef, cameraHealth };
}
