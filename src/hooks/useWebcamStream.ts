/**
 * Hook for managing webcam MediaStream lifecycle.
 * Ensures tracks are properly stopped on unmount.
 */
import { useRef, useState, useCallback, useEffect } from "react";

interface UseWebcamStreamOptions {
  width?: number;
  height?: number;
  facingMode?: "user" | "environment";
  deviceId?: string;
}

export function useWebcamStream(options: UseWebcamStreamOptions = {}) {
  const { width = 1280, height = 720, facingMode = "user", deviceId } = options;
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | undefined>(deviceId);

  const refreshDevices = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === "videoinput"));
    } catch {
      /* ignore */
    }
  }, []);

  const start = useCallback(async () => {
    try {
      setError(null);
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error(
          "Camera API unavailable. Ensure you are using HTTPS or localhost."
        );
      }
      // Stop any existing stream before starting a new one (device switch)
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      const videoConstraints: MediaTrackConstraints = {
        width: { ideal: width },
        height: { ideal: height },
      };
      if (activeDeviceId) {
        videoConstraints.deviceId = { exact: activeDeviceId };
      } else {
        videoConstraints.facingMode = facingMode;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setActive(true);
      // Labels are only available after permission — refresh now
      refreshDevices();
      // Track the actual device being used
      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.();
      if (settings?.deviceId && settings.deviceId !== activeDeviceId) {
        setActiveDeviceId(settings.deviceId);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Camera access denied";
      setError(msg);
      setActive(false);
    }
  }, [width, height, facingMode, activeDeviceId, refreshDevices]);

  const selectDevice = useCallback(
    async (id: string) => {
      setActiveDeviceId(id);
      // If currently active, restart with new device
      if (streamRef.current) {
        try {
          setError(null);
          streamRef.current.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
          const stream = await navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: width },
              height: { ideal: height },
              deviceId: { exact: id },
            },
            audio: false,
          });
          streamRef.current = stream;
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            await videoRef.current.play();
          }
          setActive(true);
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Camera switch failed";
          setError(msg);
          setActive(false);
        }
      }
    },
    [width, height]
  );

  const stop = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setActive(false);
  }, []);

  // Best-effort device enumeration on mount (labels may be empty before permission)
  useEffect(() => {
    refreshDevices();
    if (navigator.mediaDevices?.addEventListener) {
      const handler = () => refreshDevices();
      navigator.mediaDevices.addEventListener("devicechange", handler);
      return () => navigator.mediaDevices.removeEventListener("devicechange", handler);
    }
  }, [refreshDevices]);

  const captureFrame = useCallback((): HTMLCanvasElement | null => {
    const video = videoRef.current;
    if (!video || !active) return null;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0);
    return canvas;
  }, [active]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  return { videoRef, active, error, start, stop, captureFrame, devices, activeDeviceId, selectDevice };
}
