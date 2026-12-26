/** Processing a video beforehand: the moments looked at, and where its faces are drawn between them. */
import { describe, expect, it } from "vitest";
import { playThrough, prepareMoments, prepareStep } from "@/lib/videoPrepare";
import { boxAt, onVideoAt, withLook } from "@/lib/videoFaceTracks";

const at = (t: number, x: number) => ({ t, box: { x, y: 0, width: 40, height: 40 } });

describe("Moments looked at", () => {
  it("ten a second in a short video, two in a long one, always with the last frame", () => {
    expect(prepareStep(30)).toBe(0.1);
    expect(prepareStep(180)).toBeCloseTo(0.2);
    expect(prepareStep(3600)).toBe(0.5);
    expect(prepareMoments(0.5).map((t) => +t.toFixed(2))).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.45]);
    expect(prepareMoments(0.03)).toEqual([0]);
    expect(prepareMoments(Number.POSITIVE_INFINITY)).toEqual([]);
    expect(prepareMoments(Number.NaN)).toEqual([]);
  });
});

describe("Faces of a processed video", () => {
  const track = { seenAt: [at(1, 100), at(1.2, 120), at(2, 200), at(8, 500)] };

  it("move with the face between looks", () => {
    expect(boxAt(track, 1.1).x).toBeCloseTo(110);
    expect(boxAt(track, 1.6).x).toBeCloseTo(160);
  });

  it("are drawn only while the looks see them, over one missed look but not two", () => {
    // Looked at every 0.2 s from 0 to 3; seen at 1, 1.2, 1.6 (missed once), 2.2 (missed twice).
    const looks = Array.from({ length: 16 }, (_, i) => +(i * 0.2).toFixed(1));
    const tr = { seenAt: [at(1, 100), at(1.2, 120), at(1.6, 160), at(2.2, 220)] };
    const on = (t: number) => onVideoAt(tr, t, looks, 0.8);
    expect([0.7, 0.85].map(on)).toEqual([false, false]);
    expect([0.95, 1, 1.1, 1.4, 1.6].map(on)).toEqual([true, true, true, true, true]);
    expect([1.8, 1.9, 2].map(on)).toEqual([false, false, false]);
    expect([2.2, 2.25].map(on)).toEqual([true, true]);
    expect([2.35, 2.4, 3].map(on)).toEqual([false, false, false]);
  });

  it("leave no box behind: the first look without the face takes it away", () => {
    const tr = { seenAt: [at(1, 100)] };
    expect(onVideoAt(tr, 1.3, [1], 0.8)).toBe(true); // no look since
    expect(onVideoAt(tr, 1.3, [1, 1.25], 0.8)).toBe(false);
    expect(onVideoAt(tr, 1.9, [1], 0.8)).toBe(false); // however rarely it looks
    expect(onVideoAt(tr, 1.2, [1], 0)).toBe(false); // being processed: that very frame only
    expect(onVideoAt(tr, 1, [1], 0)).toBe(true);
  });

  it("keeps the moments looked at in order, each once", () => {
    expect([3, 1, 2, 1].reduce<number[]>((l, t) => withLook(l, t), [])).toEqual([1, 2, 3]);
  });
});

describe("Going through a video by playing it", () => {
  /** A player showing a 50-a-second video, a frame each time `frame()` is called while it plays. */
  function player(length: number) {
    let shown: ((now: number, meta: { mediaTime: number }) => void) | null = null;
    const el = Object.assign(new EventTarget(), {
      paused: true, ended: false, muted: false, playbackRate: 1.5, currentTime: 0,
      play() { this.paused = false; return Promise.resolve(); },
      pause() { this.paused = true; },
      requestVideoFrameCallback(cb: typeof shown) { shown = cb; return 1; },
      cancelVideoFrameCallback() { shown = null; },
    });
    const frame = () => {
      if (el.paused || el.ended) return;
      el.currentTime += 0.02;
      if (el.currentTime >= length) {
        el.ended = el.paused = true;
        el.dispatchEvent(new Event("ended"));
        return;
      }
      const cb = shown;
      shown = null;
      cb?.(0, { mediaTime: el.currentTime });
    };
    return { el: el as unknown as HTMLVideoElement, frame };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("looks at every moment once, holds the player while a look falls behind, and leaves the player as it was", async () => {
    const { el, frame } = player(1);
    const moments = prepareMoments(1, 0.1);
    const seen: number[] = [];
    let looking = 0;
    let done = -1;
    void playThrough(el, moments, 0, async (_i, t) => {
      expect(looking).toBe(0); // one look at a time
      looking++;
      seen.push(t);
      // Slower than the video for a while.
      for (let k = 0; k < (seen.length < 4 ? 12 : 1); k++) await tick();
      looking--;
    }, () => false).then((n) => { done = n; });
    expect(el.muted).toBe(true);
    for (let k = 0; k < 400 && done < 0; k++) { frame(); await tick(); }
    expect(done).toBe(moments.length);
    expect(seen).toHaveLength(moments.length);
    seen.forEach((t, k) => expect(Math.abs(t - moments[k])).toBeLessThan(0.05));
    expect([el.muted, el.playbackRate, el.paused]).toEqual([false, 1.5, true]);
  });

  it("says where it got to when it is stopped", async () => {
    const { el, frame } = player(5);
    let visits = 0;
    let done = -1;
    void playThrough(el, prepareMoments(5, 0.1), 0, async () => { visits++; }, () => visits >= 3).then((n) => { done = n; });
    for (let k = 0; k < 200 && done < 0; k++) { frame(); await tick(); }
    expect(done).toBe(3);
    expect(el.paused).toBe(true);
  });
});
