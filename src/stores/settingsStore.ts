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
  maxFaces: 3,
  detectionConfidence: 0.5,
  bboxPadding: 0.50,
  minFaceSize: 64,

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
      _cache = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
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
