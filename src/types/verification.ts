// ─── Face Analytics Data Contracts ───

export interface NormalizedPoint {
  x: number; // 0..1
  y: number; // 0..1
}

export interface NormalizedBBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FaceLandmarks {
  leftEye: NormalizedPoint;
  rightEye: NormalizedPoint;
  noseTip: NormalizedPoint;
  mouthLeft: NormalizedPoint;
  mouthRight: NormalizedPoint;
}

export type PersonCategory = "VIP" | "Employee" | "Guest" | "Blacklist";

export interface FaceRecognitionResult {
  personId: string;
  name: string;
  category: PersonCategory;
  confidence: number;
  photoUrl?: string;
}

export interface DetectedFace {
  trackId: string;
  bbox: NormalizedBBox;
  landmarks: FaceLandmarks;
  quality: number;
  recognition: FaceRecognitionResult | null;
}

export interface AnalyticsFrame {
  cameraId: string;
  timestamp: number;
  frameId: number;
  faces: DetectedFace[];
}

// ─── Stream & Camera UI Types ───

export type StreamStatus = "connecting" | "live" | "reconnecting" | "error" | "offline";

export interface CameraStream {
  cameraId: string;
  cameraName: string;
  status: StreamStatus;
  fps: number;
  latency: number;
  resolution: string;
  location?: string;
}

export type GridPreset = "1x1" | "2x1" | "2x2" | "1+2" | "1+3";

export interface LiveDetection {
  id: string;
  trackId: string;
  cameraId: string;
  cameraName: string;
  face: DetectedFace;
  timestamp: number;
  /** Base64 face crop from camera frame at detection time */
  detectedFaceThumbnail?: string;
}

// ─── Config ───

export interface AnalyticsConfig {
  samplingFps: number;          // 5–15
  recognitionInterval: number;  // frames between re-recognition
  smoothingFactor: number;      // 0–1 temporal smoothing
  enableLandmarks: boolean;
  enableTracking: boolean;
}

export const DEFAULT_ANALYTICS_CONFIG: AnalyticsConfig = {
  samplingFps: 30,
  recognitionInterval: 5,
  smoothingFactor: 0.25,
  enableLandmarks: true,
  enableTracking: true,
};

// ─── Category Colors ───

export const CATEGORY_COLORS: Record<PersonCategory, string> = {
  VIP: "#C9A84C",
  Employee: "#4A9EBF",
  Guest: "#7A8A7A",
  Blacklist: "#C0392B",
};

export const CATEGORY_BG: Record<PersonCategory, string> = {
  VIP: "rgba(201,168,76,0.15)",
  Employee: "rgba(74,158,191,0.15)",
  Guest: "rgba(122,138,122,0.15)",
  Blacklist: "rgba(192,57,43,0.25)",
};
