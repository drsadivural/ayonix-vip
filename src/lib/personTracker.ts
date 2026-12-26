/**
 * People followed through their faces being lost.
 *
 * The face tracker follows a face while it is in sight; when the person
 * turns away, looks down at a phone, walks behind someone or leaves for a
 * minute, the face's track ends, and the face that comes back was a new
 * track: recognised again, named again, counted again. This follows the
 * person instead:
 *
 *  - Bodies, from a person detector a few times a second, are followed by
 *    where they are going (overlap with where each was expected).
 *  - A face belongs to the body it sits on (the top of the box). A face that
 *    comes back on a body followed all along is that person again ("body").
 *  - Without a body: a face where a face was lost a moment ago is that
 *    person again ("near").
 *  - Someone who left and came back is told by their looks (see
 *    personAppearance: hair or hat, upper and lower clothes), when they look
 *    clearly more like one person seen before than like anyone else
 *    ("look").
 *
 * Looks are a lead, never a name: two people in black look alike. A person
 * found again by looks keeps their track, but the caller must see the face
 * recognised again before showing a name ("look" is for that).
 *
 * Boxes are in the picture's fractions (0 to 1). Plain logic, no browser
 * APIs: the caller passes the looks in.
 */
import { blendLooks, lookSimilarity, type Appearance, type NBox } from "@/lib/personAppearance";

export interface BodySighting {
  box: NBox;
  look?: Appearance | null;
}

export interface FaceSighting {
  /** The face tracker's id for this face. */
  key: string;
  box: NBox;
  /** The person's looks around this face, when the caller has them. */
  look?: Appearance | null;
}

/**
 * How a face was found to be a person:
 *  - "same": the face tracker's same track;
 *  - "body": a face again on a body followed all along (turned away, covered);
 *  - "near": a face again where a face was lost a moment ago;
 *  - "look": someone back in view who looks like a person seen before;
 *  - "new": someone not seen before.
 * "same", "body" and "near" are the person without a doubt: their name can
 * stay. "look" is a lead: a name only once the face is recognised again.
 */
export type LinkKind = "same" | "body" | "near" | "look" | "new";

export interface PersonLink {
  personId: string;
  kind: LinkKind;
  /** How alike the looks were, for "look". */
  similarity?: number;
}

export interface PersonTrackerOptions {
  /** A face unseen this long is lost: its person may take the next face on it. */
  faceLostMs: number;
  /** A body is followed through this long without a sighting. */
  bodyKeepMs: number;
  /** A face lost this recently is taken up again by a new face near it ("near")... */
  nearMs: number;
  /** ...within this many face sizes of where it was. */
  nearDistance: number;
  /** A person is remembered this long after last seen, to be found again by looks... */
  memoryMs: number;
  /** ...once out of sight this long (a face missed for a moment is not someone who left). */
  goneMs: number;
  /** At most this many people remembered (the longest gone go first). */
  maxPersons: number;
  /** Looks at least this alike (0 to 1) are one person's... */
  sameLook: number;
  /** ...when also this much more alike than the next best. */
  lookMargin: number;
  /** Looks less alike than this are two people, however near their boxes. */
  differentLook: number;
  /** Bodies overlapping this much (intersection over union) are one body. */
  bodyIou: number;
}

export const PERSON_TRACKER_DEFAULTS: PersonTrackerOptions = {
  faceLostMs: 400,
  bodyKeepMs: 1500,
  nearMs: 2500,
  nearDistance: 1.0,
  memoryMs: 10 * 60_000,
  goneMs: 1000,
  maxPersons: 64,
  sameLook: 0.84,
  lookMargin: 0.05,
  differentLook: 0.5,
  bodyIou: 0.3,
};

interface Person {
  id: string;
  /** The face tracker's track on this person now, or last. */
  faceKey: string | null;
  face: NBox | null;
  faceAt: number;
  body: NBox | null;
  bodyAt: number;
  /** Where the body's centre is going, in picture fractions per ms. */
  vx: number;
  vy: number;
  look: Appearance | null;
  /** Found again by looks, and no face recognised since: names wait. */
  byLook: boolean;
  similarity?: number;
  lastAt: number;
}

const NEVER = Number.NEGATIVE_INFINITY;

function iou(a: NBox, b: NBox): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

const centre = (b: NBox) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Pairs (a, b, cost), cheapest first, each a and each b used once. */
function greedy<T extends { a: number; b: number; cost: number }>(pairs: T[]): T[] {
  pairs.sort((p, q) => p.cost - q.cost);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const out: T[] = [];
  for (const p of pairs) {
    if (usedA.has(p.a) || usedB.has(p.b)) continue;
    usedA.add(p.a);
    usedB.add(p.b);
    out.push(p);
  }
  return out;
}

let nextId = 1;

export class PersonTracker {
  readonly opts: PersonTrackerOptions;
  private persons: Person[] = [];
  /** When the person detector last looked. */
  private bodiesAt = NEVER;

  constructor(opts: Partial<PersonTrackerOptions> = {}) {
    this.opts = { ...PERSON_TRACKER_DEFAULTS, ...opts };
  }

  /** Where a person's body is expected at `now`, carried along its motion for at most a second. */
  private predicted(p: Person, now: number): NBox | null {
    if (!p.body) return null;
    const dt = Math.min(1000, Math.max(0, now - p.bodyAt));
    return { ...p.body, x: p.body.x + p.vx * dt, y: p.body.y + p.vy * dt };
  }

  private faceVisible(p: Person, now: number): boolean {
    return p.faceAt > NEVER && now - p.faceAt < this.opts.faceLostMs;
  }

  private bodyFollowed(p: Person, now: number): boolean {
    return p.bodyAt > NEVER && now - p.bodyAt <= this.opts.bodyKeepMs;
  }

  /**
   * Out of sight a while: no face for `goneMs`, and the body not in the
   * person detector's latest look. Remembered, to be found again by looks.
   */
  private gone(p: Person, now: number): boolean {
    const o = this.opts;
    if (now - p.lastAt > o.memoryMs) return false;
    if (p.faceAt > NEVER && now - p.faceAt < o.goneMs) return false;
    if (p.bodyAt > NEVER && p.bodyAt >= this.bodiesAt && now - p.bodyAt <= o.bodyKeepMs) return false;
    return true;
  }

  private newPerson(now: number): Person {
    const p: Person = {
      id: `pt_${nextId++}`, faceKey: null, face: null, faceAt: NEVER, body: null, bodyAt: NEVER,
      vx: 0, vy: 0, look: null, byLook: false, lastAt: now,
    };
    this.persons.push(p);
    return p;
  }

  /** The best person by looks for `look` among `candidates`, if clearly the best. */
  private byLooks(look: Appearance | null | undefined, candidates: Person[]): { person: Person; similarity: number } | null {
    if (!look) return null;
    let best: { person: Person; similarity: number } | null = null;
    let second = 0;
    for (const p of candidates) {
      const s = lookSimilarity(look, p.look);
      if (s === null) continue;
      if (!best || s > best.similarity) {
        second = best?.similarity ?? second;
        best = { person: p, similarity: s };
      } else if (s > second) {
        second = s;
      }
    }
    if (!best || best.similarity < this.opts.sameLook || best.similarity - second < this.opts.lookMargin) return null;
    return best;
  }

  /** One look of the person detector at the picture: who each body is. */
  bodies(sightings: readonly BodySighting[], now: number): string[] {
    const o = this.opts;
    const ids: string[] = new Array(sightings.length);
    const matched = new Set<Person>();
    this.bodiesAt = now;

    // 1. A body followed: overlapping where it was going, or near it.
    const followed = this.persons.filter((p) => this.bodyFollowed(p, now));
    const pairs: Array<{ a: number; b: number; cost: number }> = [];
    followed.forEach((p, a) => {
      const expected = this.predicted(p, now)!;
      sightings.forEach((s, b) => {
        const sim = lookSimilarity(p.look, s.look);
        if (sim !== null && sim < o.differentLook) return; // two people crossing
        const overlap = Math.max(iou(expected, s.box), iou(p.body!, s.box));
        if (overlap >= o.bodyIou) {
          pairs.push({ a, b, cost: 1 - overlap });
          return;
        }
        const size = Math.max(expected.w, expected.h, s.box.w, s.box.h);
        const ratio = Math.max(expected.h, s.box.h) / Math.max(1e-6, Math.min(expected.h, s.box.h));
        const ce = centre(expected);
        const cs = centre(s.box);
        const d = Math.hypot(ce.x - cs.x, ce.y - cs.y) / Math.max(1e-6, size);
        if (d <= 0.6 && ratio <= 1.5) pairs.push({ a, b, cost: 1 + d });
      });
    });
    const taken = new Set<number>();
    for (const { a, b } of greedy(pairs)) {
      this.sawBody(followed[a], sightings[b], now);
      matched.add(followed[a]);
      taken.add(b);
      ids[b] = followed[a].id;
    }

    // 2. A body under a face followed without one (the detector found the
    // body later than the face): that face's person.
    sightings.forEach((s, b) => {
      if (taken.has(b)) return;
      const owner = this.persons.find((p) => !matched.has(p) && this.faceVisible(p, now) && p.face && faceOnBody(p.face, s.box));
      if (owner) {
        this.sawBody(owner, s, now);
        matched.add(owner);
        taken.add(b);
        ids[b] = owner.id;
      }
    });

    // 3. Someone back in view: by looks, among those out of sight a while.
    const away = () => this.persons.filter((p) => !matched.has(p) && this.gone(p, now));
    sightings.forEach((s, b) => {
      if (taken.has(b)) return;
      const found = this.byLooks(s.look, away());
      if (!found) return;
      const p = found.person;
      // A face it still had belongs to the past now.
      p.faceKey = null;
      p.face = null;
      p.byLook = true;
      p.similarity = found.similarity;
      p.vx = 0;
      p.vy = 0;
      p.body = null;
      this.sawBody(p, s, now);
      matched.add(p);
      taken.add(b);
      ids[b] = p.id;
    });

    // 4. Someone new.
    sightings.forEach((s, b) => {
      if (taken.has(b)) return;
      const p = this.newPerson(now);
      this.sawBody(p, s, now);
      ids[b] = p.id;
    });

    this.expire(now);
    return ids;
  }

  private sawBody(p: Person, s: BodySighting, now: number): void {
    if (p.body && p.bodyAt > NEVER && now > p.bodyAt) {
      const dt = now - p.bodyAt;
      if (dt <= this.opts.bodyKeepMs) {
        const c0 = centre(p.body);
        const c1 = centre(s.box);
        // Smoothed: a box jitters more than a person moves.
        p.vx = p.vx * 0.5 + ((c1.x - c0.x) / dt) * 0.5;
        p.vy = p.vy * 0.5 + ((c1.y - c0.y) / dt) * 0.5;
      } else {
        p.vx = 0;
        p.vy = 0;
      }
    }
    p.body = s.box;
    p.bodyAt = now;
    p.lastAt = now;
    if (s.look) p.look = blendLooks(p.look, s.look, p.look ? 0.3 : 1);
  }

  /** The faces in the picture now: who each is, and how that was found (index by index). */
  faces(sightings: readonly FaceSighting[], now: number): PersonLink[] {
    const o = this.opts;
    const links: PersonLink[] = new Array(sightings.length);
    const used = new Set<Person>();
    const bind = (i: number, p: Person, kind: LinkKind) => {
      const s = sightings[i];
      const viaLook = p.byLook && kind !== "same";
      links[i] = { personId: p.id, kind: viaLook ? "look" : kind, ...(viaLook && p.similarity !== undefined ? { similarity: p.similarity } : {}) };
      p.faceKey = s.key;
      p.face = s.box;
      p.faceAt = now;
      p.lastAt = now;
      // The face, recognised from here on, decides who this is.
      p.byLook = false;
      p.similarity = undefined;
      // Looks around a face are rougher than a body's: they count for less.
      if (s.look) p.look = blendLooks(p.look, s.look, p.look ? 0.15 : 1);
      used.add(p);
    };

    // 1. The same face.
    sightings.forEach((s, i) => {
      const p = this.persons.find((q) => q.faceKey === s.key && !used.has(q));
      if (p) bind(i, p, "same");
    });
    const left = () => sightings.map((_, i) => i).filter((i) => !links[i]);
    // A person whose face is in this picture already cannot take another.
    const free = (p: Person) => !used.has(p);

    // 2. On a body followed: the face sitting on it.
    {
      const pairs: Array<{ a: number; b: number; cost: number }> = [];
      const cands = this.persons.filter((p) => free(p) && this.bodyFollowed(p, now));
      cands.forEach((p, a) => {
        const body = this.predicted(p, now)!;
        for (const i of left()) {
          if (!faceOnBody(sightings[i].box, body)) continue;
          const c = centre(sightings[i].box);
          pairs.push({ a, b: i, cost: Math.hypot(c.x - (body.x + body.w / 2), c.y - (body.y + body.h * 0.12)) });
        }
      });
      for (const { a, b } of greedy(pairs)) bind(b, cands[a], cands[a].faceAt > NEVER ? "body" : "new");
    }

    // 3. Where a face was lost a moment ago.
    {
      const pairs: Array<{ a: number; b: number; cost: number }> = [];
      const cands = this.persons.filter((p) => free(p) && p.face && now - p.faceAt <= o.nearMs);
      cands.forEach((p, a) => {
        for (const i of left()) {
          const f = sightings[i].box;
          const size = Math.max(p.face!.w, p.face!.h, f.w, f.h);
          const ratio = Math.max(p.face!.w, f.w) / Math.max(1e-6, Math.min(p.face!.w, f.w));
          const c0 = centre(p.face!);
          const c1 = centre(f);
          const d = Math.hypot(c0.x - c1.x, c0.y - c1.y) / Math.max(1e-6, size);
          if (d > o.nearDistance || ratio > 1.6) continue;
          const sim = lookSimilarity(p.look, sightings[i].look);
          if (sim !== null && sim < o.differentLook) continue;
          pairs.push({ a, b: i, cost: d });
        }
      });
      for (const { a, b } of greedy(pairs)) bind(b, cands[a], "near");
    }

    // 4. Someone back in view, by looks: only among people out of sight a
    // while (whose body the person detector did not just see elsewhere).
    for (const i of left()) {
      const cands = this.persons.filter((p) => free(p) && this.gone(p, now));
      const found = this.byLooks(sightings[i].look, cands);
      if (found) {
        found.person.byLook = true;
        found.person.similarity = found.similarity;
        bind(i, found.person, "look");
      }
    }

    // 5. Someone new.
    for (const i of left()) bind(i, this.newPerson(now), "new");

    this.expire(now);
    return links;
  }

  /** Whether this face tracker's track is someone's face already. */
  has(key: string): boolean {
    return this.persons.some((p) => p.faceKey === key);
  }

  /** People in sight now, by face or body: their names stay while they are. */
  inSight(now: number): Set<string> {
    const out = new Set<string>();
    for (const p of this.persons) {
      if (this.faceVisible(p, now) || this.bodyFollowed(p, now)) out.add(p.id);
    }
    return out;
  }

  /** People remembered (in sight or not). */
  get size(): number {
    return this.persons.length;
  }

  private expire(now: number): void {
    const o = this.opts;
    this.persons = this.persons.filter((p) => now - p.lastAt <= o.memoryMs);
    if (this.persons.length > o.maxPersons) {
      this.persons.sort((a, b) => b.lastAt - a.lastAt);
      this.persons.length = o.maxPersons;
    }
  }

  clear(): void {
    this.persons = [];
    this.bodiesAt = NEVER;
  }
}

/**
 * Whether a face sits on a body: its centre in the top part of the body's
 * box, not wider than it. (A person detector's box runs from the top of the
 * head; a face low in the box is someone in front of that person.)
 */
export function faceOnBody(face: NBox, body: NBox): boolean {
  const c = centre(face);
  if (face.w > body.w * 1.1) return false;
  const topPart = Math.max(face.h * 2.2, body.h * 0.4);
  return c.x >= body.x && c.x <= body.x + body.w && c.y >= body.y - face.h * 0.3 && c.y <= body.y + Math.min(body.h, topPart);
}
