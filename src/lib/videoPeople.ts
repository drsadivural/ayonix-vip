/**
 * The video check's people: which face that starts a new track is someone
 * followed before (PersonTracker), so a person who turned away, walked behind
 * someone or was missed for a few looks is not counted and recognised as
 * someone new.
 *
 * Video time runs backwards when the user seeks back; the people are then
 * forgotten (the faces' own tracks find them again by where they were at
 * that moment of the video).
 */
import { PersonTracker, type BodySighting, type LinkKind } from "@/lib/personTracker";
import type { Appearance, NBox } from "@/lib/personAppearance";

export interface VideoFace {
  /** The video check's track for this face. */
  trackId: string;
  box: NBox;
  look?: Appearance | null;
  /** Whether this look started its track. */
  isNew: boolean;
}

export interface EarlierTrack {
  /** The earlier track of the same person. */
  trackId: string;
  kind: Exclude<LinkKind, "same" | "new">;
}

export class VideoPeople {
  private people = new PersonTracker();
  private lastMs = Number.NEGATIVE_INFINITY;
  /** Each person's latest track. */
  private trackOf = new Map<string, string>();

  /**
   * One look at video time `t` (seconds): the bodies and the faces seen.
   * For each new track that is someone seen before: their earlier track.
   */
  look(t: number, bodies: readonly BodySighting[] | null, faces: readonly VideoFace[]): Map<string, EarlierTrack> {
    const ms = t * 1000;
    if (ms < this.lastMs - 500) this.clear();
    this.lastMs = ms;
    if (bodies) this.people.bodies(bodies, ms);
    const links = this.people.faces(faces.map((f) => ({ key: f.trackId, box: f.box, look: f.look })), ms);
    const out = new Map<string, EarlierTrack>();
    faces.forEach((f, i) => {
      const link = links[i];
      const earlier = this.trackOf.get(link.personId);
      if (f.isNew && earlier && earlier !== f.trackId && link.kind !== "same" && link.kind !== "new") {
        out.set(f.trackId, { trackId: earlier, kind: link.kind });
      }
      this.trackOf.set(link.personId, f.trackId);
    });
    return out;
  }

  clear(): void {
    this.people.clear();
    this.trackOf.clear();
    this.lastMs = Number.NEGATIVE_INFINITY;
  }
}
