/**
 * Faces in a video, followed from one look to the next.
 *
 * The video check looks for faces a couple of times a second. Each face it
 * finds is either one it has been following (seen near where that face was at
 * about that moment of the video, about the same size) or a new face to
 * recognise. Two faces in the same frame are never the same person, so a look
 * continues each face once at most. A face is recognised once, and again only
 * when it comes back clearly bigger after an inconclusive answer; the people
 * recognised are listed once each, however often they leave and come back.
 *
 * Each face keeps where it was at every moment it was seen, so seeking back or
 * playing a part again finds the same faces rather than new ones.
 *
 * This replaces an 8×8 picture hash that took different people in the same
 * scene for one face (the scene around them looks alike) and one person, a
 * second later, for another.
 */
import type { VerifyOutcome } from "@/lib/videoVerify";

/** A face's box in the video's own pixels. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a face was at a moment of the video (seconds). */
export interface Sighting {
  t: number;
  box: Box;
}

export interface TrackPosition {
  /** Every moment it was seen, in video-time order (the latest MAX_SIGHTINGS). */
  seenAt: Sighting[];
}

/**
 * Longest a face can go unseen (video seconds) and still be the same face,
 * where looks come twice a second. Where they come less often (a slow
 * computer looks less often), the gap allowed grows with them: lookGap().
 */
export const MAX_GAP_S = 2.5;
/** However rarely the looks come, a face unseen this long is someone new. */
export const LONGEST_GAP_S = 6;

/** The gap allowed when looks come every `everyS` video seconds: two and a half looks' worth. */
export function lookGap(everyS: number): number {
  return Math.min(LONGEST_GAP_S, Math.max(MAX_GAP_S, 2.5 * everyS));
}
/** A face this many times bigger or smaller than it was is someone else. */
export const MAX_SIZE_RATIO = 1.8;
/** Sightings kept per face: minutes of video at a couple of looks a second. */
export const MAX_SIGHTINGS = 600;

const centre = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

export const firstSeen = (tr: TrackPosition) => tr.seenAt[0]?.t ?? 0;
export const lastSeen = (tr: TrackPosition) => tr.seenAt[tr.seenAt.length - 1]?.t ?? 0;

/** The sighting nearest in video time to `t`. */
export function nearestSighting(tr: TrackPosition, t: number): Sighting | null {
  const s = tr.seenAt;
  if (s.length === 0) return null;
  let lo = 0;
  let hi = s.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const after = s[lo];
  const before = lo > 0 ? s[lo - 1] : null;
  return before && Math.abs(before.t - t) <= Math.abs(after.t - t) ? before : after;
}

/** `seenAt` with this sighting added in time order (replacing one at the same moment). */
export function withSighting(seenAt: readonly Sighting[], sighting: Sighting): Sighting[] {
  const out = seenAt.filter((s) => Math.abs(s.t - sighting.t) > 1e-3);
  let i = out.length;
  while (i > 0 && out[i - 1].t > sighting.t) i--;
  out.splice(i, 0, sighting);
  return out.length > MAX_SIGHTINGS ? out.slice(out.length - MAX_SIGHTINGS) : out;
}

/**
 * How well `box`, seen at `t`, continues a face: 0 is exactly where it was at
 * the nearest moment it was seen, up to 1 at the furthest it could have moved
 * since; null when it cannot be that face (unseen too long around `t`, too
 * different in size, too far away).
 */
export function continuation(track: TrackPosition, box: Box, t: number, maxGap = MAX_GAP_S): number | null {
  const near = nearestSighting(track, t);
  if (!near) return null;
  const dt = Math.abs(t - near.t);
  if (dt > maxGap) return null;
  const a = near.box;
  const ratio = Math.max(a.width, box.width) / Math.max(1, Math.min(a.width, box.width));
  if (ratio > MAX_SIZE_RATIO) return null;
  // How far a face can move between two looks, in face widths: a little
  // between looks at the same moment, more the longer it was unseen.
  const reach = Math.min(1.5, 0.5 + 0.8 * dt);
  const ca = centre(a);
  const cb = centre(box);
  const d = Math.hypot(ca.x - cb.x, ca.y - cb.y) / Math.max(a.width, box.width);
  return d <= reach ? d / reach : null;
}

/**
 * Which face each of `boxes` (one look, at `t`) continues: an index into
 * `tracks`, or -1 for a new face. The closest pairs are joined first, and
 * each track takes at most one box.
 */
export function assignFaces(tracks: readonly TrackPosition[], boxes: readonly Box[], t: number, maxGap = MAX_GAP_S): number[] {
  const pairs: Array<{ track: number; box: number; cost: number }> = [];
  tracks.forEach((tr, ti) => {
    boxes.forEach((b, bi) => {
      const cost = continuation(tr, b, t, maxGap);
      if (cost !== null) pairs.push({ track: ti, box: bi, cost });
    });
  });
  pairs.sort((p, q) => p.cost - q.cost);
  const result = boxes.map(() => -1);
  const taken = new Set<number>();
  for (const p of pairs) {
    if (result[p.box] !== -1 || taken.has(p.track)) continue;
    result[p.box] = p.track;
    taken.add(p.track);
  }
  return result;
}

/**
 * How long a face's box stays on the video either side of a moment it was
 * seen (longer where looks come less often: the caller's `hold`).
 */
export const HOLD_S = 1.2;
/** How far ahead a face's box follows its motion between looks. */
const LEAD_S = 1.0;

/** Whether a face is on the video shown at `now`: seen within HOLD_S of it. */
export function shownAt(track: TrackPosition, now: number, hold = HOLD_S): boolean {
  const near = nearestSighting(track, now);
  return !!near && Math.abs(now - near.t) <= hold;
}

/**
 * Where to draw a face at video time `now`: where it was last seen at or
 * before `now`, carried on along its motion since the look before (for up to
 * LEAD_S), so the box keeps up with a moving face between looks.
 */
export function boxAt(track: TrackPosition, now: number): Box {
  const s = track.seenAt;
  let i = s.length - 1;
  while (i > 0 && s[i].t > now) i--;
  const at = s[i];
  const before = i > 0 ? s[i - 1] : null;
  if (!at) return { x: 0, y: 0, width: 0, height: 0 };
  const span = before ? at.t - before.t : 0;
  const ahead = Math.min(LEAD_S, now - at.t);
  if (!before || span <= 0 || span > LONGEST_GAP_S || ahead <= 0) return at.box;
  const k = ahead / span;
  return {
    x: at.box.x + (at.box.x - before.box.x) * k,
    y: at.box.y + (at.box.y - before.box.y) * k,
    width: at.box.width,
    height: at.box.height,
  };
}

/** A face being followed, with what recognition said about it. */
export interface FaceTrack extends TrackPosition {
  id: string;
  /** Looks it was found in. */
  seen: number;
  /** The face picture last sent to be recognised (an object URL). */
  thumbnail: string;
  /** The face's width in that picture, in video pixels. */
  sentWidth: number;
  /** How many times it was sent; a reply for an earlier send is stale. */
  tries: number;
  /** The reply, or null while it is being recognised. */
  outcome: VerifyOutcome | null;
}

/** An inconclusive face is sent again when it is seen this much bigger. */
export const RETRY_GROWTH = 1.4;
/** At most this many sends per face. */
export const MAX_TRIES = 3;

/** Whether a face just seen at `width` should be recognised again. */
export function worthRetrying(track: Pick<FaceTrack, "outcome" | "sentWidth" | "tries">, width: number): boolean {
  const o = track.outcome;
  if (!o || o.status === "match") return false;
  return track.tries < MAX_TRIES && width >= track.sentWidth * RETRY_GROWTH;
}

/** One line of the results: a person recognised, or one face that was not. */
export interface FaceRow {
  key: string;
  /** The faces this line stands for (one, or every face of the same person). */
  trackIds: string[];
  thumbnail: string;
  outcome: VerifyOutcome | null;
  firstT: number;
  lastT: number;
  seen: number;
}

/**
 * The results list: each person recognised once, however many times they
 * left and came back (their surest face shown), and each face that was not
 * recognised on its own line; in the order they first appeared.
 */
export function rowsFrom(tracks: readonly FaceTrack[]): FaceRow[] {
  const people = new Map<string, FaceRow>();
  const surest = new Map<string, number>();
  const rows: FaceRow[] = [];
  for (const tr of tracks) {
    const o = tr.outcome;
    const firstT = firstSeen(tr);
    const lastT = lastSeen(tr);
    if (o?.status === "match" && o.match) {
      const key = `person:${o.match.personId}`;
      const row = people.get(key);
      if (!row) {
        const fresh: FaceRow = { key, trackIds: [tr.id], thumbnail: tr.thumbnail, outcome: o, firstT, lastT, seen: tr.seen };
        people.set(key, fresh);
        surest.set(key, o.match.confidence);
        rows.push(fresh);
      } else {
        row.trackIds.push(tr.id);
        row.firstT = Math.min(row.firstT, firstT);
        row.lastT = Math.max(row.lastT, lastT);
        row.seen += tr.seen;
        if (o.match.confidence > (surest.get(key) ?? 0)) {
          surest.set(key, o.match.confidence);
          row.thumbnail = tr.thumbnail;
          row.outcome = o;
        }
      }
      continue;
    }
    rows.push({ key: `face:${tr.id}`, trackIds: [tr.id], thumbnail: tr.thumbnail, outcome: o, firstT, lastT, seen: tr.seen });
  }
  return rows.sort((a, b) => a.firstT - b.firstT);
}
