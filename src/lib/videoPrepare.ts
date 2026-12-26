/**
 * Processing a video before it is played: which moments of it are looked at,
 * and moving the player to each. Played afterwards, every face's box and name
 * is already known, so they are on it from the first frame.
 */

/**
 * Looks this far apart (video seconds) follow small, walking faces; a long
 * video's come further apart, up to the second. On a fast station crowd, looks
 * 0.2 s apart left one box in five off its face between them; 0.1 s, one in 70.
 */
const FINEST_STEP_S = 0.1;
const COARSEST_STEP_S = 0.5;
/** Between the two, a video is looked at about this many times. */
const LOOKS = 900;

/** Seconds from one look to the next, for a video this long. */
export function prepareStep(duration: number): number {
  return Math.min(COARSEST_STEP_S, Math.max(FINEST_STEP_S, duration / LOOKS));
}

/** The moments looked at: from the start, `step` apart, and the last frame. */
export function prepareMoments(duration: number, step = prepareStep(duration)): number[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const last = Math.max(0, duration - 0.05);
  const out: number[] = [];
  for (let i = 0; i * step < last - step / 4; i++) out.push(i * step);
  out.push(last);
  return out;
}

const waitFor = (el: HTMLVideoElement, event: string, timeoutMs: number) =>
  new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      window.clearTimeout(timer);
      el.removeEventListener(event, on);
      resolve(ok);
    };
    const on = () => done(true);
    const timer = window.setTimeout(() => done(false), timeoutMs);
    el.addEventListener(event, on);
  });

/** Show the frame at `t`; false when the player did not get there in time. */
export function seekFrame(el: HTMLVideoElement, t: number, timeoutMs = 8000): Promise<boolean> {
  const there = waitFor(el, "seeked", timeoutMs);
  el.currentTime = t;
  return there;
}

/** Whether the video has a picture to look at, waiting for it to load. */
export async function videoLoaded(el: HTMLVideoElement, timeoutMs = 20000): Promise<boolean> {
  return el.readyState >= 2 || (await waitFor(el, "loadeddata", timeoutMs));
}

/** The player's speed while a video is gone through by playing it. */
const SLOWEST = 0.25;
const FASTEST = 4;
/** No frame for this long: the player is not showing any (a page in the background, a browser that will not play). */
const STALLED_MS = 4000;

/** Whether this browser says which frame it is showing, as it shows it. */
export const canPlayThrough = (el: HTMLVideoElement): boolean => typeof el.requestVideoFrameCallback === "function";

/**
 * Go through a video by playing it, unheard, at the speed the looks keep up
 * with, and `visit` the frame at each of `moments` from the `from`-th on
 * (`visit` copies the frame at once; its look goes on while the video does).
 * Moving the player to each moment instead makes it decode from the last
 * whole frame every time, which can be seconds of video back.
 *
 * Resolves to the first moment not visited: `moments.length` when done, less
 * when the player stalled or `stopped` said so.
 */
export function playThrough(
  el: HTMLVideoElement,
  moments: readonly number[],
  from: number,
  visit: (index: number, t: number) => Promise<unknown>,
  stopped: () => boolean,
): Promise<number> {
  const was = { muted: el.muted, rate: el.playbackRate };
  const step = moments.length > 1 ? moments[1] - moments[0] : 1;
  return new Promise((resolve) => {
    let next = from;
    let looking = false;
    /** The frame shown is due, but the look before it is still going on: the player waits. */
    let due: number | null = null;
    let lookMs = 0;
    let lastFrame = performance.now();
    let over = false;
    let handle = 0;

    const finish = () => {
      if (over) return;
      over = true;
      window.clearInterval(watch);
      el.cancelVideoFrameCallback(handle);
      el.removeEventListener("ended", onEnded);
      if (!el.paused) el.pause();
      el.muted = was.muted;
      el.playbackRate = was.rate;
      resolve(next);
    };
    const play = () => {
      lastFrame = performance.now();
      void el.play()?.catch(finish);
    };
    const take = (t: number) => {
      const index = next;
      while (next < moments.length && moments[next] <= t + 1e-3) next++;
      looking = true;
      const started = performance.now();
      const visited = visit(index, t);
      if (el.paused && next < moments.length && !el.ended) play();
      void visited
        .catch(() => {})
        .then(() => {
          looking = false;
          if (over) return;
          const ms = performance.now() - started;
          lookMs = lookMs ? lookMs * 0.7 + ms * 0.3 : ms;
          const rate = Math.min(FASTEST, Math.max(SLOWEST, (step * 1000) / Math.max(1, lookMs * 1.1)));
          if (Math.abs(rate - el.playbackRate) > 0.15 * el.playbackRate) el.playbackRate = rate;
          if (stopped() || next >= moments.length) finish();
          else if (due !== null) {
            const at = due;
            due = null;
            take(at);
          } else if (el.ended) {
            next = moments.length;
            finish();
          }
        });
    };
    const onFrame = (_now: number, frame: { mediaTime: number }) => {
      if (over) return;
      lastFrame = performance.now();
      if (stopped()) return finish();
      handle = el.requestVideoFrameCallback(onFrame);
      if (next >= moments.length || frame.mediaTime < moments[next] - 1e-3) return;
      if (looking) {
        due = frame.mediaTime;
        if (!el.paused) el.pause();
      } else take(frame.mediaTime);
    };
    const onEnded = () => {
      if (looking) return; // the look going on finishes it
      next = moments.length;
      finish();
    };
    const watch = window.setInterval(() => {
      if (stopped() || (!looking && performance.now() - lastFrame > STALLED_MS)) finish();
    }, 500);
    el.addEventListener("ended", onEnded);
    el.muted = true;
    handle = el.requestVideoFrameCallback(onFrame);
    play();
  });
}
