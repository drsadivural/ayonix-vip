/**
 * Saving a processed video: the video played once more, out of sight, each
 * frame copied with its faces drawn on it and recorded, with its sound.
 *
 * It takes as long as the video is: the browser records what is played. In a
 * tab in the background the browser stops showing frames, so both the video
 * and the recording wait until the tab is back.
 */
import { drawVideoFaces, type OverlayFace } from "@/lib/videoFaceOverlay";
import { videoLoaded } from "@/lib/videoPrepare";

/** What to record, best first: MP4 plays everywhere; browsers that cannot make it make WebM. */
const FORMATS = [
  'video/mp4;codecs="avc1.64002A,mp4a.40.2"',
  'video/mp4;codecs="avc1.4D402A,mp4a.40.2"',
  'video/mp4;codecs="avc1.42E02A,mp4a.40.2"',
  'video/webm;codecs="vp9,opus"',
  'video/webm;codecs="vp8,opus"',
  "video/webm",
];
/** The longest side saved. */
const MAX_SIDE = 1920;
/** Labels are drawn as on a player this high. */
const LABEL_HEIGHT = 600;

export function recordingFormat(supported?: (type: string) => boolean): string | null {
  const can = supported ?? (typeof MediaRecorder === "undefined" ? () => false : (t: string) => MediaRecorder.isTypeSupported(t));
  return FORMATS.find(can) ?? null;
}

/** The size saved: the video's own, or smaller for a very big one; even, as encoders need. */
export function savedSize(w: number, h: number): { width: number; height: number } {
  const k = Math.min(1, MAX_SIDE / Math.max(1, w, h));
  const even = (v: number) => Math.max(2, Math.round((v * k) / 2) * 2);
  return { width: even(w), height: even(h) };
}

/** "street.mov" saved as "street-processed.mp4". */
export function savedName(name: string, type: string): string {
  const stem = name.replace(/\.[^./\\]+$/, "") || "video";
  return `${stem}-processed.${type.startsWith("video/mp4") ? "mp4" : "webm"}`;
}

/**
 * A recorded WebM says nothing of how long it is, and players then show no
 * length and cannot seek. Its Info element (always within the first bytes)
 * is given one. Anything unexpected is left as it was.
 */
export async function withDuration(blob: Blob, seconds: number): Promise<Blob> {
  const head = new Uint8Array(await blob.slice(0, 512).arrayBuffer());
  const at = head.findIndex((_, i) => head[i] === 0x15 && head[i + 1] === 0x49 && head[i + 2] === 0xa9 && head[i + 3] === 0x66);
  // Its size in one byte, with room for 11 more; a clock of 1 ms (2AD7B1 83 0F4240).
  const size = at < 0 ? 0 : head[at + 4];
  const end = at + 5 + (size & 0x7f);
  if (!(size & 0x80) || (size & 0x7f) + 11 > 126 || end > head.length) return blob;
  const info = head.slice(at + 5, end);
  const has = (...b: number[]) => info.some((_, i) => b.every((v, k) => info[i + k] === v));
  if (!has(0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40) || has(0x44, 0x89, 0x88) || has(0x44, 0x89, 0x84)) return blob;
  const duration = new Uint8Array(11);
  duration.set([0x44, 0x89, 0x88]);
  new DataView(duration.buffer).setFloat64(3, seconds * 1000);
  return new Blob([head.slice(0, at + 4), new Uint8Array([size + 11]), info, duration, blob.slice(end)], { type: blob.type });
}

/** One frame of the saved video: the picture, and its faces with labels sized for it. */
export function drawSavedFrame(ctx: CanvasRenderingContext2D, el: HTMLVideoElement, faces: readonly OverlayFace[], width: number, height: number): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(el, 0, 0, width, height);
  if (faces.length === 0) return;
  const k = Math.max(0.5, Math.min(width, height) / LABEL_HEIGHT);
  ctx.setTransform(k, 0, 0, k, 0, 0);
  drawVideoFaces(ctx, faces, { scale: width / el.videoWidth / k, offsetX: 0, offsetY: 0, displayW: width / k, displayH: height / k }, width / k, height / k);
}

/**
 * Record the video at `url` with `facesAt(t)` on it. Rejects when it cannot
 * be recorded; resolves to null when `signal` stopped it.
 */
export async function saveProcessedVideo(
  url: string,
  facesAt: (t: number) => OverlayFace[],
  onProgress: (share: number) => void,
  signal: AbortSignal,
): Promise<Blob | null> {
  const type = recordingFormat();
  if (!type) throw new Error("this browser cannot record video");
  const el = document.createElement("video");
  el.playsInline = true;
  el.preload = "auto";
  el.src = url;
  let audio: AudioContext | null = null;
  try {
    if (!(await videoLoaded(el)) || !el.videoWidth) throw new Error("the video did not load");
    if (signal.aborted) return null;
    const { width, height } = savedSize(el.videoWidth, el.videoHeight);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("no canvas");
    const stream = canvas.captureStream();
    // Its sound goes to the recording only, not to the speakers.
    try {
      audio = new AudioContext();
      const out = audio.createMediaStreamDestination();
      audio.createMediaElementSource(el).connect(out);
      await audio.resume();
      out.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
    } catch (e) {
      console.warn("[VideoCheck] saved without sound:", e);
      el.muted = true;
    }
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: Math.min(16e6, Math.max(3e6, width * height * 5)) });
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) parts.push(e.data); };

    return await new Promise<Blob | null>((resolve, reject) => {
      let handle = 0;
      let over = false;
      const byFrame = typeof el.requestVideoFrameCallback === "function";
      const next = () => { handle = byFrame ? el.requestVideoFrameCallback((_n, f) => frame(f.mediaTime)) : requestAnimationFrame(() => frame(el.currentTime)); };
      const frame = (t: number) => {
        if (over) return;
        drawSavedFrame(ctx, el, facesAt(t), width, height);
        onProgress(el.duration > 0 ? Math.min(1, t / el.duration) : 0);
        next();
      };
      const finish = (end: () => void) => {
        if (over) return;
        over = true;
        if (byFrame) el.cancelVideoFrameCallback(handle);
        else cancelAnimationFrame(handle);
        document.removeEventListener("visibilitychange", onVisible);
        signal.removeEventListener("abort", onAbort);
        el.pause();
        if (recorder.state === "inactive") end();
        else {
          recorder.onstop = end;
          recorder.stop();
        }
        stream.getTracks().forEach((track) => track.stop());
      };
      const fail = (e: unknown) => finish(() => reject(e instanceof Error ? e : new Error("the recording failed")));
      const onAbort = () => finish(() => resolve(null));
      let hiddenAt = 0;
      const onVisible = () => {
        if (document.hidden) {
          hiddenAt = performance.now();
          el.pause();
          if (recorder.state === "recording") recorder.pause();
        } else {
          if (hiddenAt) waited += performance.now() - hiddenAt;
          hiddenAt = 0;
          if (recorder.state === "paused") recorder.resume();
          void el.play().catch(fail);
        }
      };
      let began = 0;
      let waited = 0;
      el.onended = () => {
        const seconds = (performance.now() - began - waited) / 1000;
        finish(() => {
          const blob = new Blob(parts, { type: type.split(";")[0] });
          resolve(type.startsWith("video/webm") ? withDuration(blob, seconds) : blob);
        });
      };
      el.onerror = () => fail(new Error("the video stopped"));
      recorder.onerror = () => fail(new Error("the recording failed"));
      signal.addEventListener("abort", onAbort);
      document.addEventListener("visibilitychange", onVisible);
      drawSavedFrame(ctx, el, facesAt(0), width, height);
      next();
      recorder.start(1000);
      began = performance.now();
      if (document.hidden) onVisible();
      else void el.play().catch(fail);
    });
  } finally {
    el.removeAttribute("src");
    el.load();
    void audio?.close().catch(() => {});
  }
}

/** Hand `blob` to the browser's downloads. */
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
