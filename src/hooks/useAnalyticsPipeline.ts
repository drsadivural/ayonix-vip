/**
 * Mock analytics pipeline hook.
 * In production, this would connect via WebSocket to /analytics/live?cameraId=...
 * For now, generates simulated detection frames at configured FPS.
 */
import { useRef, useEffect, useCallback } from "react";
import type { AnalyticsFrame, LiveDetection, AnalyticsConfig } from "@/types/verification";
import { DEFAULT_ANALYTICS_CONFIG } from "@/types/verification";
import { generateMockFrame } from "@/lib/mockAnalytics";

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
 * Does NOT trigger React re-renders per frame — overlay drawing reads from ref.
 */
export function useAnalyticsPipeline({
  activeCameraIds,
  cameraNames,
  config = DEFAULT_ANALYTICS_CONFIG,
  onFrame,
  onDetection,
  maxDetections = 50,
}: UseAnalyticsPipelineOptions) {
  const framesRef = useRef<Map<string, AnalyticsFrame>>(new Map());
  const detectionsRef = useRef<LiveDetection[]>([]);
  const intervalRef = useRef<number | null>(null);

  const tick = useCallback(() => {
    for (const camId of activeCameraIds) {
      const frame = generateMockFrame(camId);
      framesRef.current.set(camId, frame);
      onFrame?.(frame);

      // Emit new detections for recognized faces
      for (const face of frame.faces) {
        if (face.recognition) {
          const det: LiveDetection = {
            id: `${frame.frameId}_${face.trackId}`,
            trackId: face.trackId,
            cameraId: camId,
            cameraName: cameraNames[camId] || camId,
            face,
            timestamp: frame.timestamp,
          };
          detectionsRef.current = [det, ...detectionsRef.current].slice(0, maxDetections);
          onDetection?.(det);
        }
      }
    }
  }, [activeCameraIds, cameraNames, onFrame, onDetection, maxDetections]);

  useEffect(() => {
    if (activeCameraIds.length === 0) return;
    const ms = Math.round(1000 / config.samplingFps);
    intervalRef.current = window.setInterval(tick, ms);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [activeCameraIds, config.samplingFps, tick]);

  return { framesRef, detectionsRef };
}
