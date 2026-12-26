/**
 * Who each tracked live face is, held steady between recognition answers.
 *
 * Recognition looks at each face a few times a second, and a face turned to
 * one side, half out of the light or blurred by a quick move often matches
 * no one — or, now and then, someone else at a low score. Shown as it comes,
 * the name blinks off and back on whenever a person turns their head. A track
 * keeps its name through a few no-matches instead (several in a row, over
 * some seconds, before it is let go), and changes to another person only on a
 * match at least as strong as the one it holds, or on the same other person
 * twice running (as when two people cross and their tracks swap).
 */
import type { FaceRecognitionResult } from "@/types/verification";

/** No-matches in a row, over at least FORGET_AFTER_MS, before a track loses its name. */
export const FORGET_AFTER_MISSES = 3;
export const FORGET_AFTER_MS = 3000;

interface Entry {
  recognition: FaceRecognitionResult;
  misses: number;
  firstMissAt: number;
  rival: { personId: string; count: number } | null;
}

export class TrackIdentities {
  private entries = new Map<string, Entry>();

  /** The track's face matched `match`; returns the name the track now carries. */
  matched(trackId: string, match: FaceRecognitionResult): FaceRecognitionResult {
    const held = this.entries.get(trackId);
    if (!held || held.recognition.personId === match.personId) {
      this.entries.set(trackId, { recognition: match, misses: 0, firstMissAt: 0, rival: null });
      return match;
    }
    const count = held.rival?.personId === match.personId ? held.rival.count + 1 : 1;
    if (match.confidence >= held.recognition.confidence || count >= 2) {
      this.entries.set(trackId, { recognition: match, misses: 0, firstMissAt: 0, rival: null });
      return match;
    }
    held.rival = { personId: match.personId, count };
    return held.recognition;
  }

  /** The track's face matched no one; returns the name it still carries, if any. */
  unmatched(trackId: string, now: number): FaceRecognitionResult | null {
    const held = this.entries.get(trackId);
    if (!held) return null;
    if (held.misses === 0) held.firstMissAt = now;
    held.misses += 1;
    held.rival = null;
    if (held.misses >= FORGET_AFTER_MISSES && now - held.firstMissAt >= FORGET_AFTER_MS) {
      this.entries.delete(trackId);
      return null;
    }
    return held.recognition;
  }

  /**
   * The track is not on the face it was named for (the engine read the face
   * beside its box, not in it): it loses its name at once.
   */
  forget(trackId: string): void {
    this.entries.delete(trackId);
  }

  /** The name a track carries now, if any. */
  get(trackId: string): FaceRecognitionResult | null {
    return this.entries.get(trackId)?.recognition ?? null;
  }

  /** Forget the tracks no longer followed. */
  retain(alive: ReadonlySet<string>): void {
    for (const id of Array.from(this.entries.keys())) {
      if (!alive.has(id)) this.entries.delete(id);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
