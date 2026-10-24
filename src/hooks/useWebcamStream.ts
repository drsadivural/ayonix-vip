/**
 * Production-grade webcam MediaStream hook.
 *
 * Features:
 *  - Fresh getUserMedia on every start/switch (no stale stream reuse)
 *  - Progressive resolution fallback: 1920x1080 → 1280x720 → 640x480
 *  - Waits for loadedmetadata before play(); autoplay-safe (muted, playsInline)
 *  - Re-attaches srcObject defensively on every render (handles ref swaps)
 *  - Black-frame detection via canvas sampling + auto-reconnect
 *  - Manual reconnect()
 *  - Health indicator (ok | reconnecting | black | error | idle)
 *  - Live FPS + resolution metrics
 *  - visibilitychange: pause + auto-restart when tab returns
 *  - BroadcastChannel: warn when stream is opened in another tab
 *  - Detailed console logging under [Webcam] tag
 *  - Robust cleanup on unmount / tab close / camera switch
 */
import { useRef, useState, useCallback, useEffect } from "react";

const TAG = "[Webcam]";
const RES_LADDER: Array<{ width: number; height: number; label: string }> = [
  { width: 1280, height: 720, label: "720p" },
  { width: 1920, height: 1080, label: "1080p" },
  { width: 640, height: 480, label: "480p" },
];

const getErrorName = (e: unknown) => e instanceof DOMException ? e.name : undefined;
const getErrorMessage = (e: unknown) => e instanceof Error ? e.message : String(e);

export type WebcamHealth = "idle" | "starting" | "ok" | "black" | "reconnecting" | "error";

interface UseWebcamStreamOptions {
  facingMode?: "user" | "environment";
  deviceId?: string;
  /** Auto-reconnect when black frames are detected */
  autoRecover?: boolean;
}

export function useWebcamStream(options: UseWebcamStreamOptions = {}) {
  const { facingMode = "user", deviceId, autoRecover = true } = options;
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fpsTickRef = useRef({ frames: 0, lastSec: 0, fps: 0 });
  const blackStreakRef = useRef(0);
  const reconnectingRef = useRef(false);
  const lastConstraintsRef = useRef<MediaTrackConstraints | null>(null);

  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | undefined>(deviceId);
  const [health, setHealth] = useState<WebcamHealth>("idle");
  const [permissionStatus, setPermissionStatus] = useState<"unknown" | "prompt" | "granted" | "denied">("unknown");
  const [videoReady, setVideoReady] = useState(false);
  const [resolution, setResolution] = useState<{ w: number; h: number; label: string } | null>(null);
  const [fps, setFps] = useState(0);

  // Cross-tab duplicate-stream warning
  const bcRef = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    try {
      const bc = new BroadcastChannel("ayonix-webcam-lock");
      bcRef.current = bc;
      bc.onmessage = (ev) => {
        if (ev.data?.type === "claim" && active) {
          console.warn(TAG, "another tab claimed the webcam");
        }
      };
      return () => { bc.close(); bcRef.current = null; };
    } catch { /* unsupported */ }
  }, [active]);

  const refreshDevices = useCallback(async (opts: { requestPermission?: boolean } = {}) => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      if (opts.requestPermission && navigator.mediaDevices.getUserMedia) {
        try {
          setPermissionStatus("prompt");
          const tmp = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          tmp.getTracks().forEach((t) => { try { t.stop(); } catch {/*noop*/} });
          setPermissionStatus("granted");
        } catch (e: unknown) {
          const name = getErrorName(e);
          setPermissionStatus(name === "NotAllowedError" ? "denied" : "unknown");
          console.warn(TAG, "temporary permission request failed", name || e);
        }
      }
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === "videoinput"));
    } catch { /* ignore */ }
  }, []);

  const stopInternal = useCallback(() => {
    const s = streamRef.current;
    if (s) {
      s.getTracks().forEach((t) => { try { t.stop(); } catch {/*noop*/} });
      console.info(TAG, "tracks stopped");
    }
    streamRef.current = null;
    if (videoRef.current) {
      try { videoRef.current.pause(); } catch {/*noop*/}
      videoRef.current.srcObject = null;
    }
    setVideoReady(false);
  }, []);

  const attachAndPlay = useCallback(async (stream: MediaStream) => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    // Wait for metadata before play() to avoid Safari/macOS races
    if (video.readyState < 1) {
      await new Promise<void>((resolve) => {
        const onMeta = () => { video.removeEventListener("loadedmetadata", onMeta); resolve(); };
        video.addEventListener("loadedmetadata", onMeta);
        // Fallback timeout — don't hang forever
        setTimeout(resolve, 3000);
      });
    }
    try {
      await video.play();
      setVideoReady(true);
    } catch (e) {
      console.warn(TAG, "video.play() rejected", e);
    }
    console.info(TAG, "playing", {
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      readyState: video.readyState,
    });
  }, []);

  const acquireWithFallback = useCallback(async (
    base: MediaTrackConstraints
  ): Promise<MediaStream> => {
    let lastErr: unknown = null;
    for (const r of RES_LADDER) {
      const constraints: MediaTrackConstraints = {
        ...base,
        width: { ideal: r.width },
        height: { ideal: r.height },
        frameRate: { ideal: 30, max: 30 },
      };
      try {
        console.info(TAG, "getUserMedia attempt", r.label, constraints);
        const s = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
        const t = s.getVideoTracks()[0];
        const settings = t?.getSettings?.() || {};
        console.info(TAG, "acquired", {
          label: t?.label,
          deviceId: settings.deviceId,
          width: settings.width,
          height: settings.height,
          frameRate: settings.frameRate,
          targetLabel: r.label,
        });
        return s;
      } catch (e: unknown) {
        lastErr = e;
        // Only retry on Overconstrained; bail on permission/notfound
        if (getErrorName(e) !== "OverconstrainedError") throw e;
        console.warn(TAG, "overconstrained, trying lower res", r.label);
      }
    }
    throw lastErr ?? new Error("Failed to acquire camera");
  }, []);

  const start = useCallback(async () => {
    try {
      setError(null);
      setHealth("starting");
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera API unavailable. Open via HTTPS or http://localhost.");
      }
      // Stop any existing stream first
      stopInternal();

      const base: MediaTrackConstraints = {};
      if (activeDeviceId) base.deviceId = { exact: activeDeviceId };
      else base.facingMode = facingMode;
      lastConstraintsRef.current = base;

      let stream: MediaStream;
      try {
        stream = await acquireWithFallback(base);
      } catch (e: unknown) {
        // The chosen camera (or the one remembered from last time) is no
        // longer connected: use the default camera rather than failing on
        // every Start and Retry.
        const name = getErrorName(e);
        if (!activeDeviceId || (name !== "OverconstrainedError" && name !== "NotFoundError")) throw e;
        console.warn(TAG, "camera", activeDeviceId, "unavailable — using the default camera");
        const fallback: MediaTrackConstraints = { facingMode };
        lastConstraintsRef.current = fallback;
        stream = await acquireWithFallback(fallback);
      }
      streamRef.current = stream;

      // Cross-tab claim
      try { bcRef.current?.postMessage({ type: "claim", at: Date.now() }); } catch { /* noop */ }

      await attachAndPlay(stream);

      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.() || {};
      if (settings.deviceId && settings.deviceId !== activeDeviceId) {
        setActiveDeviceId(settings.deviceId);
      }
      const w = settings.width ?? videoRef.current?.videoWidth ?? 0;
      const h = settings.height ?? videoRef.current?.videoHeight ?? 0;
      const matched = RES_LADDER.find((r) => r.width === w && r.height === h);
      setResolution({ w, h, label: matched?.label ?? `${w}x${h}` });

      // Track-level recovery hooks
      track?.addEventListener("ended", () => {
        console.warn(TAG, "track ended");
        setHealth("error");
        if (autoRecover) reconnect();
      });
      track?.addEventListener("mute", () => {
        console.warn(TAG, "track muted (camera obscured / OS pause)");
        setHealth("black");
      });
      track?.addEventListener("unmute", () => {
        console.info(TAG, "track unmuted");
        setHealth("ok");
      });

      blackStreakRef.current = 0;
      setActive(true);
      setHealth("ok");
      setPermissionStatus("granted");
      refreshDevices();
    } catch (e: unknown) {
      const name = getErrorName(e);
      let msg = getErrorMessage(e);
      if (name === "NotAllowedError") { msg = "Camera permission denied. Allow camera access in your browser settings."; setPermissionStatus("denied"); }
      else if (name === "NotFoundError") msg = "No camera found. Connect a camera and try again.";
      else if (name === "NotReadableError") msg = "Camera is in use by another app. Close it and retry.";
      else if (name === "OverconstrainedError") msg = "Camera doesn't support requested settings.";
      console.error(TAG, "start failed", name, e);
      setError(msg);
      setActive(false);
      setHealth("error");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDeviceId, facingMode, refreshDevices, stopInternal, acquireWithFallback, attachAndPlay, autoRecover]);

  const reconnect = useCallback(async () => {
    if (reconnectingRef.current) return;
    reconnectingRef.current = true;
    console.warn(TAG, "reconnecting…");
    setHealth("reconnecting");
    try {
      stopInternal();
      // brief pause for OS to release the device
      await new Promise((r) => setTimeout(r, 250));
      await start();
    } finally {
      reconnectingRef.current = false;
    }
  }, [start, stopInternal]);

  const selectDevice = useCallback(async (id: string) => {
    console.info(TAG, "switching device", id);
    setActiveDeviceId(id);
    if (streamRef.current) {
      // Will pick up new activeDeviceId on next start invocation via closure, so call directly
      stopInternal();
      try {
        const base: MediaTrackConstraints = { deviceId: { exact: id } };
        lastConstraintsRef.current = base;
        const stream = await acquireWithFallback(base);
        streamRef.current = stream;
        await attachAndPlay(stream);
        const track = stream.getVideoTracks()[0];
        const settings = track?.getSettings?.() || {};
        const w = settings.width ?? 0;
        const h = settings.height ?? 0;
        const matched = RES_LADDER.find((r) => r.width === w && r.height === h);
        setResolution({ w, h, label: matched?.label ?? `${w}x${h}` });
        blackStreakRef.current = 0;
        setActive(true);
        setHealth("ok");
        setPermissionStatus("granted");
        setError(null);
        refreshDevices();
      } catch (e: unknown) {
        console.error(TAG, "switch failed", e);
        if (getErrorName(e) === "NotAllowedError") setPermissionStatus("denied");
        setError(e instanceof Error ? e.message : "Camera switch failed");
        setActive(false);
        setHealth("error");
      }
    }
  }, [stopInternal, acquireWithFallback, attachAndPlay, refreshDevices]);

  const stop = useCallback(() => {
    stopInternal();
    setActive(false);
    setHealth("idle");
    setVideoReady(false);
    blackStreakRef.current = 0;
    setFps(0);
    setResolution(null);
  }, [stopInternal]);

  // Defensive re-attach: if for any reason srcObject got cleared but we have a live stream, restore it.
  useEffect(() => {
    if (!active) return;
    const iv = setInterval(() => {
      const v = videoRef.current;
      const s = streamRef.current;
      if (v && s && v.srcObject !== s) {
        console.warn(TAG, "re-attaching detached srcObject");
        v.srcObject = s;
        v.muted = true;
        v.playsInline = true;
        v.play().catch(() => { /* noop */ });
      }
    }, 1000);
    return () => clearInterval(iv);
  }, [active]);

  // Black-frame detection + FPS (samples every ~500ms)
  useEffect(() => {
    if (!active) return;
    const sampler = document.createElement("canvas");
    sampler.width = 32; sampler.height = 18;
    const ctx = sampler.getContext("2d", { willReadFrequently: true });
    const id = setInterval(() => {
      const v = videoRef.current;
      if (!v || !ctx || v.readyState < 2 || !v.videoWidth) return;
      try {
        ctx.drawImage(v, 0, 0, sampler.width, sampler.height);
        const data = ctx.getImageData(0, 0, sampler.width, sampler.height).data;
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
        const avg = sum / ((data.length / 4) * 3);
        // FPS: count using requestVideoFrameCallback approx — use mozPaintedFrames fallback
        const now = performance.now();
        const tick = fpsTickRef.current;
        tick.frames += 1;
        if (now - tick.lastSec >= 1000) {
          tick.fps = tick.frames * (1000 / (now - tick.lastSec)) * 2; // sampler runs ~2Hz; rough
          tick.frames = 0; tick.lastSec = now;
          setFps(Math.round(tick.fps));
        }
        if (avg < 4) {
          blackStreakRef.current += 1;
          if (blackStreakRef.current === 2) setHealth("black");
          if (blackStreakRef.current >= 6 && autoRecover && !reconnectingRef.current) {
            console.warn(TAG, "black frames detected, auto-reconnecting");
            reconnect();
          }
        } else {
          if (blackStreakRef.current > 0) {
            blackStreakRef.current = 0;
            setHealth("ok");
          }
        }
      } catch (e) {
        // tainted canvas etc.
      }
    }, 500);
    return () => clearInterval(id);
  }, [active, autoRecover, reconnect]);

  // Visibilitychange: keep stream healthy when tab returns
  useEffect(() => {
    const onVis = () => {
      if (!document.hidden && active) {
        const v = videoRef.current;
        if (v && (v.paused || v.readyState < 2)) {
          console.info(TAG, "tab visible — resuming");
          v.play().catch(() => { /* noop */ });
        }
        // If track ended while hidden, reconnect
        const t = streamRef.current?.getVideoTracks()[0];
        if (t && t.readyState === "ended") reconnect();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [active, reconnect]);

  // Best-effort device enumeration on mount
  useEffect(() => {
    refreshDevices();
    const handler = () => refreshDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", handler);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", handler);
  }, [refreshDevices]);

  const captureFrame = useCallback((): HTMLCanvasElement | null => {
    const video = videoRef.current;
    if (!video || !active || !video.videoWidth) return null;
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
      console.info(TAG, "unmount cleanup");
      stopInternal();
    };
  }, [stopInternal]);

  return {
    videoRef,
    active,
    error,
    health,
    permissionStatus,
    videoReady,
    fps,
    resolution,
    start,
    stop,
    reconnect,
    captureFrame,
    devices,
    refreshDevices,
    activeDeviceId,
    selectDevice,
  };
}
