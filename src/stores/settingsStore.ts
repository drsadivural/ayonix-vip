/**
 * Persistent application settings store using localStorage.
 * Single source of truth for all configurable settings.
 */

export interface AppSettings {
  // Camera defaults
  defaultCameraId: string;
  mirrorVideo: boolean;
  defaultFrameRate: number; // 1-60
  motionSensitivity: number; // 0-100
  autoReconnect: boolean;
  onvifDiscovery: boolean;

  // Face recognition
  recognitionEnabled: boolean;
  recognitionFps: number; // 1-30
  matchThreshold: number; // 0.0-1.0
  maxFaces: number; // 1-50
  detectionConfidence: number; // 0.0-1.0
  bboxPadding: number; // 0-0.5
  minFaceSize: number; // 20-512 px (square edge)

  // ─── Strict face validation pipeline ───
  minFaceWidth: number;        // px, min bbox width for webcam/live
  minFaceHeight: number;       // px, min bbox height for webcam/live
  faceAspectMin: number;       // bbox w/h ratio lower bound (~0.65)
  faceAspectMax: number;       // bbox w/h ratio upper bound (~1.45)
  minEyeDistRatio: number;     // eye distance / bbox width (~0.20)
  maxYaw: number;              // degrees
  maxPitch: number;            // degrees
  maxRoll: number;             // degrees
  minBlurScore: number;        // Laplacian variance proxy
  minBrightness: number;       // 0..255
  maxBrightness: number;       // 0..255
  minContrast: number;         // luminance stddev
  nmsIou: number;              // post-validation NMS IoU
  consecutiveFramesRequired: number; // temporal stability
  invalidFramesToDrop: number;       // remove after N invalid frames
  verificationLargestOnly: boolean;  // verification mode
  showRejectedDetections: boolean;   // debug overlay toggle
  /**
   * When false (default), emitted faces only need to pass detector confidence
   * and minimum face size — same behavior as IP camera frames coming from the
   * backend. The full pose/quality/temporal validation pipeline still runs and
   * its result is attached to each face for the debug overlay, but it does NOT
   * gate emission. Set to true to require the full strict pipeline.
   */
  strictValidation: boolean;

  // Overlay
  showLandmarks: boolean;
  showBbox: boolean;
  showMesh: boolean;
  showLandmarkPoints: boolean;

  // Recognition engine
  antiSpoofing: boolean;
  livenessDetection: number; // 0-100

  // Privacy
  autoDelete: boolean;
  retentionPeriod: number; // days
  gdprCompliance: boolean;
  encryptFaces: boolean;

  // System
  autoStart: boolean;
  enableNotifications: boolean;
  systemLogging: boolean;
  diagnosticTelemetry: boolean;

  // Security
  ssoSaml: boolean;
  ipAllowlist: boolean;
  mfaAll: boolean;
}

const STORAGE_KEY = "ayonix_app_settings";
const VALIDATION_RESET_VERSION_KEY = "ayonix_validation_reset_v4";

// Keys whose persisted values should be force-reset to the new permissive
// defaults once (so users with stale strict thresholds get working webcam
// detection without needing to manually reset settings).
const VALIDATION_KEYS_TO_RESET: Array<keyof AppSettings> = [
  "faceAspectMin", "faceAspectMax", "minEyeDistRatio",
  "maxYaw", "maxPitch", "maxRoll",
  "minBlurScore", "minBrightness", "maxBrightness", "minContrast",
  "consecutiveFramesRequired", "invalidFramesToDrop",
  "verificationLargestOnly", "maxFaces", "matchThreshold",
];

export const DEFAULT_SETTINGS: AppSettings = {
  defaultCameraId: "",
  mirrorVideo: true,
  defaultFrameRate: 30,
  motionSensitivity: 65,
  autoReconnect: true,
  onvifDiscovery: true,

  recognitionEnabled: true,
  recognitionFps: 5,
  matchThreshold: 0.48,
  maxFaces: 10,
  detectionConfidence: 0.5,
  bboxPadding: 0.50,
  minFaceSize: 64,

  minFaceWidth: 64,
  minFaceHeight: 64,
  faceAspectMin: 0.55,
  faceAspectMax: 1.6,
  minEyeDistRatio: 0.12,
  maxYaw: 60,
  maxPitch: 50,
  maxRoll: 50,
  minBlurScore: 2,
  minBrightness: 15,
  maxBrightness: 250,
  minContrast: 4,
  nmsIou: 0.35,
  consecutiveFramesRequired: 1,
  invalidFramesToDrop: 8,
  verificationLargestOnly: false,
  showRejectedDetections: false,
  strictValidation: false,

  showLandmarks: true,
  showBbox: true,
  showMesh: true,
  showLandmarkPoints: true,

  antiSpoofing: true,
  livenessDetection: 90,

  autoDelete: true,
  retentionPeriod: 30,
  gdprCompliance: true,
  encryptFaces: true,

  autoStart: true,
  enableNotifications: true,
  systemLogging: true,
  diagnosticTelemetry: false,

  ssoSaml: false,
  ipAllowlist: false,
  mfaAll: false,
};

let _cache: AppSettings | null = null;
let _listeners: Array<(s: AppSettings) => void> = [];

export function getSettings(): AppSettings {
  if (_cache) return _cache;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const stored = JSON.parse(raw);
      // One-time migration: drop stale strict validation thresholds so the
      // new permissive defaults take effect for existing users.
      if (!localStorage.getItem(VALIDATION_RESET_VERSION_KEY)) {
        for (const k of VALIDATION_KEYS_TO_RESET) delete stored[k];
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
          localStorage.setItem(VALIDATION_RESET_VERSION_KEY, "1");
        } catch { /* ignore */ }
      }
      _cache = { ...DEFAULT_SETTINGS, ...stored };
    } else {
      _cache = { ...DEFAULT_SETTINGS };
    }
  } catch {
    _cache = { ...DEFAULT_SETTINGS };
  }
  return _cache!;
}

export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  const current = getSettings();
  const next = { ...current, ...patch };
  _cache = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // storage full — silently fail
  }
  _listeners.forEach((fn) => fn(next));
  return next;
}

export function resetSettings(): AppSettings {
  _cache = { ...DEFAULT_SETTINGS };
  localStorage.removeItem(STORAGE_KEY);
  _listeners.forEach((fn) => fn(_cache!));
  return _cache;
}

export function subscribeSettings(fn: (s: AppSettings) => void): () => void {
  _listeners.push(fn);
  return () => {
    _listeners = _listeners.filter((l) => l !== fn);
  };
}

/** React hook for settings */
import { useState, useEffect } from "react";

export function useSettings() {
  const [settings, setSettings] = useState<AppSettings>(getSettings);

  useEffect(() => {
    return subscribeSettings(setSettings);
  }, []);

  const update = (patch: Partial<AppSettings>) => {
    updateSettings(patch);
  };

  const reset = () => {
    resetSettings();
  };

  return { settings, updateSettings: update, resetSettings: reset };
}
