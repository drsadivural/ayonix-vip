/** Processing a video beforehand: the moments looked at, and where its faces are drawn between them. */
import { describe, expect, it } from "vitest";
import { prepareMoments, prepareStep } from "@/lib/videoPrepare";
import { boxAt, shownInPrepared } from "@/lib/videoFaceTracks";

const at = (t: number, x: number) => ({ t, box: { x, y: 0, width: 40, height: 40 } });

describe("Moments looked at", () => {
  it("five a second in a short video, two in a long one, always with the last frame", () => {
    expect(prepareStep(30)).toBe(0.2);
    expect(prepareStep(180)).toBeCloseTo(0.3);
    expect(prepareStep(3600)).toBe(0.5);
    expect(prepareMoments(0.5).map((t) => +t.toFixed(2))).toEqual([0, 0.2, 0.45]);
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

  it("are shown from the first sighting to the last, over a short miss but not a long one", () => {
    expect(shownInPrepared(track, 0.7, 0.2)).toBe(false);
    expect(shownInPrepared(track, 0.95, 0.2)).toBe(true);
    expect(shownInPrepared(track, 1.6, 0.2)).toBe(true);
    expect(shownInPrepared(track, 2.3, 0.2)).toBe(false);
    expect(shownInPrepared(track, 5, 0.2)).toBe(false);
    expect(shownInPrepared(track, 8.05, 0.2)).toBe(true);
  });
});
