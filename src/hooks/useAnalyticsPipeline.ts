/**
 * Analytics pipeline hook.
 * In production, this connects via WebSocket to real camera analytics.
 * Mock/simulated data has been removed — this now returns empty refs
 * until a real analytics backend is connected.
 */
import { useRef } from "react";
import type { AnalyticsFrame, LiveDetection, AnalyticsConfig } from "@/types/verification";
import { DEFAULT_ANALYTICS_CONFIG } from "@/types/verification";

interface UseAnalyticsPipelineOptions {
  activeCameraIds: string[];
  cameraNames: Record<string, string>;
  config?: AnalyticsConfig;
  onFrame?: (frame: AnalyticsFrame) => void;
  onDetection?: (detection: LiveDetection) => void;
  maxDetections?: number;
}

/**
 * Returns a ref to the latest frames map (cameraId → AnalyticsFrame).
 * Currently a no-op stub — no simulated data is generated.
 */
export function useAnalyticsPipeline({
  activeCameraIds: _activeCameraIds,
  cameraNames: _cameraNames,
  config: _config = DEFAULT_ANALYTICS_CONFIG,
  onFrame: _onFrame,
  onDetection: _onDetection,
  maxDetections: _maxDetections = 50,
}: UseAnalyticsPipelineOptions) {
  const framesRef = useRef<Map<string, AnalyticsFrame>>(new Map());
  const detectionsRef = useRef<LiveDetection[]>([]);

  return { framesRef, detectionsRef };
}
