/**
 * Audit F15 — the dead comparison in the offline detection prune.
 *
 * The original read:
 *
 *   det.face.recognition || det.face.recognition?.personId === matchedPersonId
 *
 * The second operand is unreachable: it is only evaluated when `recognition` is
 * falsy, where `?.personId` is always `undefined`, and `personId` is typed
 * `string`. `matchedPersonId` never affected the result.
 *
 * The apparently obvious repair — add `!` and keep the comparison — would be a
 * worse bug than the dead code. `keeps_only_the_matched_person` below shows
 * what it would do: drop every *other* person's match whenever someone is
 * identified, emptying the live matches panel in any multi-person scene.
 * `LiveMatchesPanel` aggregates from exactly this list.
 */
import { describe, it, expect } from "vitest";
import { pruneUnrecognizedDetections } from "@/hooks/useWebcamRecognition";
import type { LiveDetection } from "@/types/verification";

function detection(id: string, personId: string | null): LiveDetection {
  return {
    id,
    trackId: `track_${id}`,
    cameraId: "webcam",
    cameraName: "Local Webcam",
    timestamp: Date.now(),
    face: {
      trackId: `track_${id}`,
      bbox: { x: 0, y: 0, w: 0.1, h: 0.1 },
      landmarks: {
        leftEye: { x: 0, y: 0 },
        rightEye: { x: 0, y: 0 },
        noseTip: { x: 0, y: 0 },
        mouthLeft: { x: 0, y: 0 },
        mouthRight: { x: 0, y: 0 },
      },
      quality: 0.9,
      recognition: personId
        ? { personId, name: `Person ${personId}`, category: "Guest", confidence: 0.9, tags: [] }
        : null,
    },
  } as LiveDetection;
}

describe("pruneUnrecognizedDetections", () => {
  it("drops entries with no recognition", () => {
    const kept = pruneUnrecognizedDetections([
      detection("a", "alice"),
      detection("unknown_1", null),
      detection("b", "bob"),
    ]);
    expect(kept.map((d) => d.id)).toEqual(["a", "b"]);
  });

  it("keeps every identified person, not just the one just matched", () => {
    // The regression the `!`-repair would have introduced. LiveMatchesPanel
    // aggregates from this list, so dropping other people empties the panel.
    const kept = pruneUnrecognizedDetections([
      detection("a", "alice"),
      detection("b", "bob"),
      detection("c", "carol"),
    ]);
    expect(kept).toHaveLength(3);
    expect(kept.map((d) => d.face.recognition?.personId)).toEqual(["alice", "bob", "carol"]);
  });

  it("returns an empty list when nothing was recognised", () => {
    expect(pruneUnrecognizedDetections([detection("u1", null), detection("u2", null)])).toEqual([]);
  });

  it("handles an empty list", () => {
    expect(pruneUnrecognizedDetections([])).toEqual([]);
  });

  it("does not mutate its input", () => {
    const input = [detection("a", "alice"), detection("unknown_1", null)];
    const before = input.length;
    pruneUnrecognizedDetections(input);
    expect(input).toHaveLength(before);
  });

  it("preserves order", () => {
    const kept = pruneUnrecognizedDetections([
      detection("c", "carol"),
      detection("unknown_1", null),
      detection("a", "alice"),
    ]);
    expect(kept.map((d) => d.id)).toEqual(["c", "a"]);
  });
});
