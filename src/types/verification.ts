// ─── Face Analytics Data Contracts ───

export interface NormalizedPoint {
  x: number; // 0..1
  y: number; // 0..1
  z?: number; // optional normalized depth for 3D face meshes
  confidence?: number;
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
  /** Optional dense topology-aligned landmarks, e.g. MediaPipe FaceMesh/FaceLandmarker 468+ points. */
  dense?: NormalizedPoint[];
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
  /**
   * Head pose in degrees, when known: yaw (turn; positive when the nose
   * points to the image's right), pitch (nod; positive looking down) and roll
   * (tilt; positive clockwise on screen). From the face-mesh model's 3D
   * transform for live webcam faces, else estimated from the five points.
   */
  pose?: { yaw: number; pitch: number; roll: number };
  /**
   * Result of the strict post-detection validation pipeline.
   * When omitted, callers may treat the face as unvalidated (legacy).
   */
  validation?: FaceValidationResult;
}

export type FaceRejectionReason =
  | "FACE_TOO_SMALL"
  | "INVALID_ASPECT_RATIO"
  | "LANDMARKS_MISSING"
  | "LANDMARKS_OUTSIDE_BBOX"
  | "INVALID_LANDMARK_GEOMETRY"
  | "FACE_TOO_BLURRY"
  | "BAD_BRIGHTNESS"
  | "LOW_CONTRAST"
  | "BAD_POSE"
  | "DUPLICATE_FACE"
  | "TEMPORAL_VALIDATION_FAILED";

export interface FaceValidationMetrics {
  bboxPxW: number;
  bboxPxH: number;
  aspect: number;
  eyeDistRatio: number;
  yaw: number;
  pitch: number;
  roll: number;
  blur: number;       // Laplacian variance proxy (higher = sharper)
  brightness: number; // 0..255
  contrast: number;   // stddev luminance
}

export interface FaceValidationResult {
  valid: boolean;
  reason?: FaceRejectionReason;
  metrics: FaceValidationMetrics;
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

export type GridPreset = "1x1" | "2x1" | "2x2" | "1+2" | "1+3" | "3x3" | "4x4" | "8x8" | "16x16" | "32x32";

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
