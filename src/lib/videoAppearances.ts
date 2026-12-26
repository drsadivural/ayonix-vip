/**
 * When a result was in the video: the separate appearances of its faces (a
 * person who walks out and back in appears twice), for the video check's
 * "occurrences" and its Detections list, and the clock the video check shows
 * times in (00:21.0).
 */
import type { TrackPosition } from "@/lib/videoFaceTracks";

/** Sightings further apart than this (video seconds) are two appearances. */
export const APPEARANCE_GAP_S = 2;

export interface Appearance {
  /** First and last moment of it, in video seconds. */
  start: number;
  end: number;
}

/** The appearances of these faces (one result's tracks), in time order. */
export function appearancesOf(tracks: readonly Pick<TrackPosition, "seenAt">[], gap = APPEARANCE_GAP_S): Appearance[] {
  const times = tracks.flatMap((tr) => tr.seenAt.map((s) => s.t)).sort((a, b) => a - b);
  const out: Appearance[] = [];
  for (const t of times) {
    const last = out[out.length - 1];
    if (last && t - last.end <= gap) last.end = t;
    else out.push({ start: t, end: t });
  }
  return out;
}

/** The appearance the video is in at `t` (or last passed), as an index; -1 before the first. */
export function appearanceAt(list: readonly Appearance[], t: number): number {
  let at = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i].start <= t + 0.05) at = i;
    else break;
  }
  return at;
}

/** Video time as the player shows it: 00:21.0, or 1:02:03.4 past an hour. */
export function clock(seconds: number): string {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const tenths = Math.floor(s * 10 + 1e-6);
  const h = Math.floor(tenths / 36000);
  const m = Math.floor((tenths % 36000) / 600);
  const sec = (tenths % 600) / 10;
  const ss = sec.toFixed(1).padStart(4, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${String(m).padStart(2, "0")}:${ss}`;
}

/** Ruler marks for a timeline `duration` long: about `count` round steps. */
export function rulerTicks(duration: number, count = 10): number[] {
  if (!(duration > 0)) return [];
  const steps = [0.5, 1, 2, 3, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const step = steps.find((s) => duration / s <= count) ?? 3600;
  const out: number[] = [];
  for (let t = 0; t < duration - step * 0.4; t += step) out.push(t);
  out.push(duration);
  return out;
}
