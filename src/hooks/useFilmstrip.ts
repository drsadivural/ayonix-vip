/**
 * Small pictures across a video, for its timeline's filmstrip: `count` frames
 * at even steps, read from a second, hidden copy of the video so the one
 * being watched never jumps. They arrive one by one; none where the browser
 * cannot decode the video (or gives no picture within a few seconds).
 */
import { useEffect, useState } from "react";

const FRAME_HEIGHT = 54;
const WAIT_MS = 3000;

export function useFilmstrip(url: string | null, duration: number, count = 12): string[] {
  const [frames, setFrames] = useState<string[]>([]);

  useEffect(() => {
    setFrames([]);
    if (!url || !(duration > 0) || count < 1) return;
    let stopped = false;
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.playsInline = true;
    v.src = url;
    const c = document.createElement("canvas");

    const ready = () => new Promise<void>((resolve) => {
      if (v.readyState >= 1) return resolve();
      const timer = window.setTimeout(resolve, WAIT_MS);
      v.addEventListener("loadedmetadata", () => { window.clearTimeout(timer); resolve(); }, { once: true });
    });

    const grab = (t: number) => new Promise<string | null>((resolve) => {
      const done = () => {
        window.clearTimeout(timer);
        v.removeEventListener("seeked", done);
        if (stopped || !v.videoWidth || !v.videoHeight) return resolve(null);
        c.height = FRAME_HEIGHT;
        c.width = Math.max(1, Math.round((FRAME_HEIGHT * v.videoWidth) / v.videoHeight));
        const ctx = c.getContext("2d");
        if (!ctx) return resolve(null);
        try {
          ctx.drawImage(v, 0, 0, c.width, c.height);
          resolve(c.toDataURL("image/jpeg", 0.6));
        } catch {
          resolve(null);
        }
      };
      const timer = window.setTimeout(done, WAIT_MS);
      v.addEventListener("seeked", done);
      v.currentTime = t;
    });

    void (async () => {
      await ready();
      const out: string[] = [];
      for (let i = 0; i < count && !stopped; i++) {
        const frame = await grab(((i + 0.5) / count) * duration);
        if (stopped || !frame) return;
        out.push(frame);
        setFrames([...out]);
      }
    })();

    return () => {
      stopped = true;
      v.removeAttribute("src");
    };
  }, [url, duration, count]);

  return frames;
}
