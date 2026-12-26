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
  /** What recognition said (null while it is recognising), for faces being recognised. */
  outcome?: VerifyOutcome | null;
}

/**
 * Longest a face can go unseen (video seconds) and still be the same face,
 * where looks come twice a second. Where they come less often (a slow
 * computer looks less often), the gap allowed grows with them: lookGap().
 */
export const MAX_GAP_S = 2.5;
/** However rarely the looks come, a face unseen this long is someone new. */
export const LONGEST_GAP_S = 6;

/**
 * A face the looks did not see for longer than this has been hidden, and the
 * face that comes up there next is a new one, recognised itself. In a crowd
 * it is mostly the next person: measured on a station gate, the faces that
 * went on after a longer gap went on as someone else.
 */
export const HIDDEN_S = 0.5;
/** A face that a look or two missed goes on only this near (face widths) to where it was, or where it was going. */
export const MISSED_REACH = 0.5;

/** The gap allowed when looks come every `everyS` video seconds: two and a half looks' worth. */
export function lookGap(everyS: number): number {
  return Math.min(LONGEST_GAP_S, Math.max(MAX_GAP_S, 2.5 * everyS));
}
/** A face this many times bigger or smaller than it was is someone else. */
export const MAX_SIZE_RATIO = 1.8;
/** Its size changes no more than this from one look straight to the next. */
const SIZE_AT_ONCE = 1.35;
/** How much a face of another size counts against it being the same one, next to its distance. */
const SIZE_COST = 1.5;
/** Furthest a face can have moved (face widths), however long it was unseen. */
export const MAX_REACH = 1.5;
/**
 * Furthest a face that has a name, or is waiting for one, can have moved
 * (face widths). Further, the box found is a new face to recognise: when the
 * detector misses a person's head for a moment and puts a box on the shelves
 * or a sign beside it, that box must not carry on as the person and take
 * their name with it.
 */
export const NAMED_REACH = 0.75;
/** Sightings kept per face: 12 minutes of a face always in view, at ten looks a second. */
export const MAX_SIGHTINGS = 7200;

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

/** Furthest a face's motion is followed ahead of where it was last seen, in face widths. */
const MAX_AHEAD = 1;

/** How far a face's motion between its last two looks takes it by `t` (none before then, or when they were far apart). */
function motionTo(track: TrackPosition, t: number): { x: number; y: number } {
  const last = track.seenAt[track.seenAt.length - 1];
  const before = track.seenAt[track.seenAt.length - 2];
  if (!last || !before || t <= last.t) return { x: 0, y: 0 };
  const span = last.t - before.t;
  if (span <= 0 || span > LONGEST_GAP_S) return { x: 0, y: 0 };
  const a = centre(before.box);
  const b = centre(last.box);
  const k = (t - last.t) / span;
  const x = (b.x - a.x) * k;
  const y = (b.y - a.y) * k;
  const cut = Math.min(1, (MAX_AHEAD * last.box.width) / Math.max(1e-6, Math.hypot(x, y)));
  return { x: x * cut, y: y * cut };
}

/**
 * How well `box`, seen at `t`, continues a face: 0 is exactly where its
 * motion since the nearest moment it was seen takes it, more the further from
 * there, as a share of the furthest it could have moved (never more than `maxReach` face widths); null when it cannot be that
 * face (unseen too long around `t`, too different in size, too far away).
 */
export function continuation(track: TrackPosition, box: Box, t: number, maxGap = MAX_GAP_S, maxReach = MAX_REACH): number | null {
  const near = nearestSighting(track, t);
  if (!near) return null;
  const dt = Math.abs(t - near.t);
  if (dt > maxGap) return null;
  const a = near.box;
  const ratio = Math.max(a.width, box.width) / Math.max(1, Math.min(a.width, box.width));
  if (ratio > Math.min(MAX_SIZE_RATIO, SIZE_AT_ONCE + dt)) return null;
  // How far a face can move between two looks, in face widths: a little
  // between looks at the same moment, more the longer it was unseen.
  const reach = Math.min(maxReach, 0.65 + 0.8 * dt);
  // Where it was, or where its motion takes it (a small face in a crowd walks
  // past its own width between looks): near either is near enough. How well it
  // fits is measured from its motion, so of two people walking in line neither
  // takes the other's place, and name.
  const ca = centre(a);
  const cb = centre(box);
  const m = motionTo(track, t);
  const size = Math.max(a.width, box.width);
  const stayed = Math.hypot(ca.x - cb.x, ca.y - cb.y) / size;
  const moved = Math.hypot(ca.x + m.x - cb.x, ca.y + m.y - cb.y) / size;
  return Math.min(stayed, moved) <= reach ? (moved + SIZE_COST * (ratio - 1)) / reach : null;
}

/**
 * Whether a face is held to NAMED_REACH: it has a name, is being recognised
 * and may get one, or the server read a face in it and found no one (its "No
 * match" is about that face, and must not slide down onto the shirt below it
 * when the detector puts a box there).
 */
export const isNamed = (tr: TrackPosition) =>
  tr.outcome === null || tr.outcome?.status === "match" || tr.outcome?.status === "nomatch";

/**
 * Which face each of `boxes` (one look, at `t`) continues: an index into
 * `tracks`, or -1 for a new face. The closest pairs are joined first, and
 * each track takes at most one box. A face with a name (or waiting for one)
 * is continued only by a box near it (NAMED_REACH). `looks`: the moments
 * looked at, to know a face that was hidden (HIDDEN_S) from one that nobody
 * looked for.
 */
export function assignFaces(tracks: readonly TrackPosition[], boxes: readonly Box[], t: number, maxGap = MAX_GAP_S, looks: readonly number[] = []): number[] {
  const pairs: Array<{ track: number; box: number; cost: number }> = [];
  tracks.forEach((tr, ti) => {
    const missed = missedFor(tr, t, looks);
    if (missed > HIDDEN_S + 1e-3) return;
    const reach = missed > 0 ? MISSED_REACH : isNamed(tr) ? NAMED_REACH : MAX_REACH;
    boxes.forEach((b, bi) => {
      const cost = continuation(tr, b, t, maxGap, reach);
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

/** How long before `t` (or after) `track` was seen, if looks in between missed it; 0 when there were none. */
function missedFor(track: TrackPosition, t: number, looks: readonly number[]): number {
  const near = nearestSighting(track, t);
  if (!near) return 0;
  const next = looks[firstAfter(looks, Math.min(t, near.t) + 1e-3)];
  return next !== undefined && next < Math.max(t, near.t) - 1e-3 ? Math.abs(t - near.t) : 0;
}

/** How recently a face must have been seen for a faint box to continue it (video seconds). */
const FAINT_GAP_S = 1;

/**
 * One look's boxes joined to the faces followed: the sure ones first, then
 * the faint ones, each only to a face followed until just now and not seen
 * among the sure (turned, or half covered, for a moment). What a faint box
 * does not continue is dropped. For each box kept: its index among `sure`
 * then `faint`, and the track it continues (-1: a new face).
 */
export function assignLook(tracks: readonly TrackPosition[], sure: readonly Box[], faint: readonly Box[], t: number, maxGap = MAX_GAP_S, looks: readonly number[] = []): Array<{ box: number; track: number }> {
  const out = assignFaces(tracks, sure, t, maxGap, looks).map((track, box) => ({ box, track }));
  if (faint.length === 0) return out;
  const taken = new Set(out.map((a) => a.track));
  const left = tracks.map((_, i) => i).filter((i) => !taken.has(i));
  assignFaces(left.map((i) => tracks[i]), faint, t, Math.min(maxGap, FAINT_GAP_S), looks).forEach((k, i) => {
    if (k >= 0) out.push({ box: sure.length + i, track: left[k] });
  });
  return out;
}

/**
 * How long a face's box stays on the video either side of a moment it was
 * seen (longer where looks come less often: the caller's `hold`).
 */
export const HOLD_S = 1.2;
/** How far ahead a face's box follows its motion between looks. */
const LEAD_S = 0.5;
/** Furthest a box is carried along its motion, in face widths: past that it would leave the face. */
const MAX_LEAD_SHIFT = 0.5;

/** Whether a face is on the video shown at `now`: seen within HOLD_S of it. */
export function shownAt(track: TrackPosition, now: number, hold = HOLD_S): boolean {
  const near = nearestSighting(track, now);
  return !!near && Math.abs(now - near.t) <= hold;
}

/** Sightings this close (video seconds) are one stretch: the face was there between them. */
const BRIDGE_S = 1.2;

/** `looks` (moments of the video looked at, in order) with `t` added. */
export function withLook(looks: readonly number[], t: number): number[] {
  const i = firstAfter(looks, t - 1e-3);
  if (i < looks.length && looks[i] <= t + 1e-3) return looks.slice();
  return [...looks.slice(0, i), t, ...looks.slice(i)];
}

/** Index of the first look after `t`. */
function firstAfter(looks: readonly number[], t: number): number {
  let lo = 0;
  let hi = looks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (looks[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Whether a face is drawn on the video at `now`, given every moment looked
 * at: only while the looks say it is there. The first look that does not see
 * it takes its box away, so no box stays where a person has walked on from.
 * One look missing it between two that saw it is a blink of the detector, not
 * the face leaving. Past the last look, for `hold` seconds at most.
 */
export function onVideoAt(track: TrackPosition, now: number, looks: readonly number[], hold: number): boolean {
  const s = track.seenAt;
  let i = s.length - 1;
  while (i >= 0 && s[i].t > now + 1e-3) i--;
  const before = s[i];
  const after = s[i + 1];
  if (before && after && after.t - before.t <= BRIDGE_S) {
    const missed = firstAfter(looks, after.t - 1e-3) - firstAfter(looks, before.t + 1e-3);
    if (missed <= 1) return true;
  }
  const n = firstAfter(looks, now + 1e-3);
  const last = looks[n - 1];
  const next = looks[n];
  // Between a look that saw it and one that did not, it is drawn up to halfway.
  if (before && (last === undefined || before.t >= last - 1e-3)) {
    const until = next !== undefined ? Math.min(hold, (next - before.t) / 2) : hold;
    if (now - before.t <= until + 1e-3) return true;
  }
  if (after && next !== undefined && after.t <= next + 1e-3) {
    const from = last !== undefined ? Math.min(hold, (after.t - last) / 2) : hold;
    return after.t - now < from;
  }
  return false;
}

/** The sightings that say where a face is at a moment: this far either side of it (video seconds). */
const CURVE_S = 0.8;
/** How much of its neighbours each point of the curve takes in, as a share of the time between looks. */
const CURVE_SHARE = 1.0;

/**
 * Where to draw a face at video time `now`: on a smooth curve through the
 * moments it was seen (a straight line fitted to the sightings around `now`,
 * the nearest counting most). The detector's box jitters by a few pixels
 * from look to look, and joining its boxes one by one shook the box on the
 * video and turned it sharply at every look. Past the last sighting the box
 * goes on along the curve (for up to LEAD_S), so it keeps up with a moving
 * face between looks.
 */
export function boxAt(track: TrackPosition, now: number): Box {
  const s = track.seenAt;
  if (s.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let i = s.length - 1;
  while (i > 0 && s[i].t > now) i--;
  const at = s[i];
  // The sightings around it, up to a gap in which the face was away.
  let lo = i;
  let hi = i;
  while (lo > 0 && s[lo].t - s[lo - 1].t <= BRIDGE_S * 1.5 && at.t - s[lo - 1].t <= Math.max(CURVE_S, at.t - s[i - 1].t)) lo--;
  while (hi < s.length - 1 && s[hi + 1].t - s[hi].t <= BRIDGE_S * 1.5 && s[hi + 1].t - now <= Math.max(CURVE_S, s[i + 1].t - now)) hi++;
  if (lo === hi) return at.box;
  const t = Math.min(now, s[hi].t + LEAD_S);
  const centreT = Math.max(s[lo].t, Math.min(t, s[hi].t));
  // One width for the whole track, or the curve would jump where it changed.
  const width = Math.min(0.4, Math.max(0.05, CURVE_SHARE * ((s[s.length - 1].t - s[0].t) / (s.length - 1))));
  let sw = 0;
  let st = 0;
  const w: number[] = [];
  for (let k = lo; k <= hi; k++) {
    const d = (s[k].t - centreT) / width;
    // Never quite nothing: a face seen twice, far apart, still has a line.
    const v = Math.exp(-0.5 * d * d) + 1e-6;
    w.push(v);
    sw += v;
    st += v * s[k].t;
  }
  const mt = st / sw;
  const fit = (of: (b: Box) => number, ahead: number): number => {
    let sy = 0;
    let stt = 0;
    let sty = 0;
    for (let k = lo; k <= hi; k++) {
      const v = w[k - lo];
      const y = of(s[k].box);
      sy += v * y;
      stt += v * (s[k].t - mt) * (s[k].t - mt);
      sty += v * (s[k].t - mt) * y;
    }
    return sy / sw + (stt > 1e-9 ? (sty / stt) * (ahead - mt) : 0);
  };
  // Its size is not carried past where it was seen: only where it is.
  const size = { width: fit((b) => b.width, centreT), height: fit((b) => b.height, centreT) };
  const from = { x: fit((b) => b.x, centreT), y: fit((b) => b.y, centreT) };
  if (t === centreT) return { ...from, ...size };
  const dx = fit((b) => b.x, t) - from.x;
  const dy = fit((b) => b.y, t) - from.y;
  const cut = Math.min(1, (MAX_LEAD_SHIFT * size.width) / Math.max(1e-6, Math.hypot(dx, dy)));
  return { x: from.x + dx * cut, y: from.y + dy * cut, ...size };
}

/** Time a drawn box takes to close most of the way to where a new look puts it (seconds). */
const SETTLE_S = 0.18;

/** What was last drawn of a face: where, and at which moments of the video and of the clock (ms). */
export interface Drawn {
  box: Box;
  now: number;
  clock: number;
}

/**
 * Where to draw a face while the video plays, given what was last drawn of
 * it: with its motion, and gliding to where the latest look puts it rather
 * than jumping there.
 */
export function glide(track: TrackPosition, now: number, clock: number, last: Drawn | undefined): Box {
  const to = boxAt(track, now);
  const step = last ? now - last.now : 0;
  // Sought, paused, or not drawn a moment ago: straight there.
  if (!last || step < 0 || step > 0.25 || clock - last.clock > 250) return to;
  const was = boxAt(track, last.now);
  const left = Math.exp(-(clock - last.clock) / 1000 / SETTLE_S);
  const mix = (k: keyof Box) => to[k] + (last.box[k] - was[k]) * left;
  return { x: mix("x"), y: mix("y"), width: mix("width"), height: mix("height") };
}

/** A picture of a face, kept for the person's page. */
export interface FaceShot {
  t: number;
  url: string;
}

/** Pictures of a face are kept this far apart, and further the longer it is followed (a share of that time). */
const SHOT_EVERY_S = 0.5;
const SHOT_SHARE = 1 / 24;

/** Whether a picture of this face at `t` is worth keeping beside those kept. */
export function wantsShot(shots: readonly FaceShot[], t: number): boolean {
  if (shots.length === 0) return true;
  const apart = Math.max(SHOT_EVERY_S, Math.abs(t - shots[0].t) * SHOT_SHARE);
  return shots.every((s) => Math.abs(s.t - t) >= apart - 1e-3);
}

/** Every picture kept of one result's faces, in the order of the video. */
export function shotsOf(row: Pick<FaceRow, "trackIds">, tracks: ReadonlyMap<string, FaceTrack>): FaceShot[] {
  return row.trackIds.flatMap((id) => tracks.get(id)?.shots ?? []).sort((a, b) => a.t - b.t);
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
  /** How good the picture sent was (pictureQuality). */
  sentQuality?: number;
  /** The surest the browser's detector was of it, 0..1. */
  score?: number;
  /** Pictures of it through the video. */
  shots?: FaceShot[];
}

/**
 * The browser's detector alone is sure of a face this far: of 72 such faces
 * in a station crowd the server read a face in 70.
 */
export const SURE_SCORE = 0.75;
/** So sure that one look is enough. */
export const CERTAIN_SCORE = 0.85;

/** Whether the detector saw this face surely, more than once (or most surely): not a pattern it took for a face for a moment. */
export function isSureFace(tr: Pick<FaceTrack, "seen" | "score">): boolean {
  return (tr.score ?? 0) >= (tr.seen >= 2 ? SURE_SCORE : CERTAIN_SCORE);
}

/** How good a picture of a face is to recognise it by, 0..1: big enough, and facing the camera. */
export function pictureQuality(face: { width: number; keypoints?: readonly { x: number; y: number }[] }): number {
  const size = Math.min(1, face.width / 112);
  const [eye, other, nose] = face.keypoints ?? [];
  if (!eye || !other || !nose) return size;
  // Turned away, the nose comes nearer to one eye than to the other.
  const a = Math.hypot(nose.x - eye.x, nose.y - eye.y);
  const b = Math.hypot(nose.x - other.x, nose.y - other.y);
  return size * (0.5 + 0.5 * (Math.min(a, b) / Math.max(1e-6, a, b)));
}

/**
 * Whether a face may be drawn on the video: once the server has read a face
 * in it, or while it has not answered yet (or could not) and the detector is
 * sure of it. Never one the server found no face in.
 */
export function isDrawn(tr: Pick<FaceTrack, "outcome" | "seen" | "score">): boolean {
  const status = tr.outcome?.status;
  if (status === "match" || status === "nomatch") return true;
  return status !== "noface" && isSureFace(tr);
}

/** Going through a video beforehand, a face still in view is sent already when its picture is this good. */
const GOOD_ENOUGH = 0.7;

/**
 * Which waiting face to recognise next (an index into `waiting`), the server
 * reading about one a second: a face never answered before one sent again; a
 * sure face before a glimpse; one on the video now, then those about to come
 * on, soonest first, before those that have gone; then the best picture. -1
 * when none waits.
 *
 * While the video is gone through beforehand (`scanning`) a face in view
 * waits until it has gone or its picture is a good one: its best is likely
 * still to come.
 */
export function nextToRecognise(waiting: readonly { id: string }[], tracks: readonly FaceTrack[], now: number, hold = HOLD_S, scanning = false): number {
  const byId = new Map(tracks.map((tr) => [tr.id, tr]));
  let best = -1;
  let bestRank: number[] = [];
  waiting.forEach((job, i) => {
    const tr = byId.get(job.id);
    const shown = !!tr && shownAt(tr, now, hold);
    if (scanning && tr && ((shown && (tr.sentQuality ?? 0) < GOOD_ENOUGH) || !isSureFace(tr))) return;
    const ahead = tr && !shown && firstSeen(tr) > now ? now - firstSeen(tr) : Number.NEGATIVE_INFINITY;
    const rank = [tr && !tr.outcome ? 1 : 0, tr && isSureFace(tr) ? 1 : 0, shown ? 1 : 0, shown ? 0 : ahead, tr?.sentQuality ?? 0, tr?.sentWidth ?? 0];
    const k = rank.findIndex((v, at) => v !== bestRank[at]);
    if (best === -1 || (k !== -1 && rank[k] > bestRank[k])) {
      best = i;
      bestRank = rank;
    }
  });
  return best;
}

/** A face waiting its turn, or answered inconclusively, is worth a new picture this much better. */
export const BETTER_WAITING = 1.15;
export const BETTER_SENT = 1.4;
/** At most this many sends per face. */
export const MAX_TRIES = 3;

/** Whether a face just seen at this picture quality should be recognised again. */
export function worthRetrying(track: Pick<FaceTrack, "outcome" | "sentQuality" | "tries">, quality: number): boolean {
  const o = track.outcome;
  if (!o || o.status === "match") return false;
  return track.tries < MAX_TRIES && quality >= (track.sentQuality ?? 0) * BETTER_SENT;
}

/**
 * What a face is after the server's answer: a clearer-looking picture in
 * which it read nothing takes nothing away from the face it read before.
 */
export function settle(was: VerifyOutcome | null, answer: VerifyOutcome): VerifyOutcome {
  const read = was?.status === "match" || was?.status === "nomatch";
  return read && (answer.status === "noface" || answer.status === "error") ? was : answer;
}

/** Cosine similarity of two templates. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Faces found to be one person by their templates, though followed as
 * separate faces (lost in a crowd, gone and back): a union-find over face ids.
 */
export class FaceGroups {
  private parent = new Map<string, string>();

  root(id: string): string {
    let r = id;
    for (let up = this.parent.get(r); up !== undefined && up !== r; up = this.parent.get(r)) r = up;
    // Point the path straight at the root, so later look-ups are short.
    for (let at = id, up = this.parent.get(at); up !== undefined && up !== r; at = up, up = this.parent.get(at)) this.parent.set(at, r);
    return r;
  }

  join(a: string, b: string): void {
    const ra = this.root(a);
    const rb = this.root(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }

  clear(): void {
    this.parent.clear();
  }
}

/**
 * A face that came up where another was lost, or on the body it was on, is
 * that person only if their templates agree this far: less than a match
 * needs, as the place speaks for it too, but further than two people do. In a
 * crowd the place alone joins strangers, one to the next.
 */
export const SAME_PLACE_COSINE = 0.22;

/** Whether two sets of faces were in the video at one moment: then they are two people. */
export function seenTogether(a: readonly TrackPosition[], b: readonly TrackPosition[]): boolean {
  const at = new Set(a.flatMap((tr) => tr.seenAt.map((s) => s.t)));
  return b.some((tr) => tr.seenAt.some((s) => at.has(s.t)));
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
 * left and came back (their surest face shown); each unknown person once,
 * where their templates show faces followed apart were one person (`groupOf`,
 * a face's group); in the order they first appeared. Faces the server found
 * no face in (the back of a head, a pattern) are not listed.
 */
export function rowsFrom(tracks: readonly FaceTrack[], groupOf: (id: string) => string = (id) => id, alikeOf: (id: string) => string = groupOf): FaceRow[] {
  const rows = new Map<string, FaceRow>();
  const surest = new Map<string, number>();
  const widest = new Map<string, number>();
  // Faces alike (`alikeOf`: by their templates) one of which is recognised are
  // that person. Being followed as one (`groupOf`) is not enough for a name:
  // in a crowd the next face where one was lost can be someone else's.
  const personOf = new Map<string, string>();
  for (const tr of tracks) {
    const o = tr.outcome;
    if (o?.status === "match" && o.match && !personOf.has(alikeOf(tr.id))) personOf.set(alikeOf(tr.id), o.match.personId);
  }
  const add = (key: string, tr: FaceTrack, o: VerifyOutcome | null) => {
    const firstT = firstSeen(tr);
    const lastT = lastSeen(tr);
    const row = rows.get(key);
    if (!row) {
      rows.set(key, { key, trackIds: [tr.id], thumbnail: tr.thumbnail, outcome: o, firstT, lastT, seen: tr.seen });
      return rows.get(key)!;
    }
    row.trackIds.push(tr.id);
    row.firstT = Math.min(row.firstT, firstT);
    row.lastT = Math.max(row.lastT, lastT);
    row.seen += tr.seen;
    return row;
  };
  for (const tr of tracks) {
    const o = tr.outcome;
    if (o?.status === "noface") continue;
    // Waiting, or unanswered: listed once it is surely a face.
    if ((!o || o.status === "error") && !isSureFace(tr)) continue;
    if (o?.status === "match" && o.match) {
      const key = `person:${o.match.personId}`;
      const row = add(key, tr, o);
      if (o.match.confidence > (surest.get(key) ?? -1)) {
        surest.set(key, o.match.confidence);
        row.thumbnail = tr.thumbnail;
        row.outcome = o;
      }
      continue;
    }
    const group = groupOf(tr.id);
    const person = o?.status === "nomatch" ? personOf.get(alikeOf(tr.id)) : undefined;
    if (person) {
      add(`person:${person}`, tr, o);
      continue;
    }
    const key = o?.status === "nomatch" ? `face:${group}` : `face:${tr.id}`;
    const row = add(key, tr, o);
    // An unknown person is shown by their biggest, clearest view.
    if (tr.sentWidth > (widest.get(key) ?? -1)) {
      widest.set(key, tr.sentWidth);
      row.thumbnail = tr.thumbnail;
    }
  }
  return [...rows.values()].sort((a, b) => a.firstT - b.firstT);
}

/**
 * The results as the video plays: the people on it at `now` first (those
 * recognised, then by when they came in), then everyone else in the list's
 * own order.
 */
export function rowsInView(rows: readonly FaceRow[], tracks: readonly FaceTrack[], isOn: (tr: FaceTrack) => boolean): { inView: FaceRow[]; others: FaceRow[] } {
  const on = new Set(tracks.filter(isOn).map((tr) => tr.id));
  const inView: FaceRow[] = [];
  const others: FaceRow[] = [];
  for (const r of rows) (r.trackIds.some((id) => on.has(id)) ? inView : others).push(r);
  const known = (r: FaceRow) => (r.outcome?.status === "match" ? 0 : 1);
  return { inView: inView.sort((a, b) => known(a) - known(b)), others };
}

/** A mark on the video check's timeline: faces seen around a moment, and what recognition said. */
export type MarkTone = "match" | "nomatch" | "pending";

export interface TimelineMark {
  t: number;
  tone: MarkTone;
  /** How many faces were seen around this moment. */
  faces: number;
}

/** Marks for the timeline: the faces seen, one per `buckets`-th of the video (the surest tone wins). */
export function timelineMarks(tracks: readonly FaceTrack[], duration: number, buckets = 200): TimelineMark[] {
  if (!(duration > 0)) return [];
  const rank: Record<MarkTone, number> = { pending: 0, nomatch: 1, match: 2 };
  const byBucket = new Map<number, TimelineMark>();
  for (const tr of tracks) {
    const o = tr.outcome;
    // Only faces the server confirmed are marked (see the video check's overlay).
    if (!o || o.status === "noface" || o.status === "error") continue;
    const tone: MarkTone = o.status === "match" ? "match" : "nomatch";
    const seen = new Set<number>();
    for (const s of tr.seenAt) {
      const b = Math.min(buckets - 1, Math.max(0, Math.floor((s.t / duration) * buckets)));
      if (seen.has(b)) continue;
      seen.add(b);
      const m = byBucket.get(b);
      if (!m) byBucket.set(b, { t: s.t, tone, faces: 1 });
      else {
        m.faces += 1;
        if (rank[tone] > rank[m.tone]) m.tone = tone;
      }
    }
  }
  return [...byBucket.values()].sort((a, b) => a.t - b.t);
}
