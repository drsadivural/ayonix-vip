/**
 * Processing a video before it is played: which moments of it are looked at,
 * and moving the player to each. Played afterwards, every face's box and name
 * is already known, so they are on it from the first frame.
 */

/** Looks this far apart (video seconds) follow small, walking faces; a long video's come further apart, up to the second. */
const FINEST_STEP_S = 0.2;
const COARSEST_STEP_S = 0.5;
/** Between the two, a video is looked at about this many times. */
const LOOKS = 600;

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
