/** The crowd detector's arithmetic (lib/crowdFaces), and which faces are recognised first. */
import { describe, expect, it } from "vitest";
import { affordableSide, decodeYuNet, lookSize, toPlanes } from "@/lib/crowdFaces";
import { assignFaces, isDrawn, nextToRecognise, type FaceTrack } from "@/lib/videoFaceTracks";

describe("Crowd detector", () => {
  it("reads a face out of the network's output, in the frame's pixels", () => {
    const [w, h] = [64, 32];
    const outs: Record<string, Float32Array> = {};
    for (const s of [8, 16, 32]) {
      const n = (w / s) * (h / s);
      outs[`cls_${s}`] = new Float32Array(n);
      outs[`obj_${s}`] = new Float32Array(n);
      outs[`bbox_${s}`] = new Float32Array(n * 4);
      outs[`kps_${s}`] = new Float32Array(n * 10);
    }
    // Stride 8, second row, fourth column: centre (28, 12), 16 x 24.
    const i = 1 * 8 + 3;
    outs.cls_8[i] = 0.9;
    outs.obj_8[i] = 0.9;
    outs.bbox_8.set([0.5, 0.5, Math.log(2), Math.log(3)], i * 4);
    outs.kps_8.set([0.25, 0.25], i * 10);
    // A doubtful one, below the threshold.
    outs.cls_16[0] = 0.5;
    outs.obj_16[0] = 0.5;
    const faces = decodeYuNet((name) => outs[name], w, h, 0.5);
    expect(faces).toHaveLength(1);
    expect(faces[0].x).toBeCloseTo(40);
    expect(faces[0].y).toBeCloseTo(0);
    expect(faces[0].width).toBeCloseTo(32);
    expect(faces[0].height).toBeCloseTo(48);
    expect(faces[0].score).toBeCloseTo(0.9);
    expect(faces[0].keypoints?.[0].x).toBeCloseTo(52);
    expect(faces[0].keypoints?.[0].y).toBeCloseTo(20);
  });

  it("gives the network blue, green and red planes", () => {
    expect([...toPlanes([1, 2, 3, 255, 4, 5, 6, 255], 2)]).toEqual([3, 6, 2, 5, 1, 4]);
  });

  it("never enlarges a frame, and looks less closely on a slow computer", () => {
    expect(lookSize(640, 360, 1280)).toEqual({ width: 640, height: 360, scale: 1 });
    expect(lookSize(3840, 2160, 1280)).toMatchObject({ width: 1280, height: 720 });
    expect(affordableSide(1920, 1080, 0, 250)).toBe(1280);
    expect(affordableSide(1920, 1080, 300, 250)).toBe(960);
    expect(affordableSide(1920, 1080, 5000, 250)).toBe(640);
  });
});

describe("Faces waiting for the server", () => {
  const track = (id: string, t: number, sentWidth: number, over: Partial<FaceTrack> = {}): FaceTrack => ({
    id, seenAt: [{ t, box: { x: 0, y: 0, width: sentWidth, height: sentWidth } }], seen: 1, thumbnail: "", sentWidth, tries: 1, outcome: null, ...over,
  });

  it("recognises the faces on the video first, the biggest of them before the others", () => {
    const tracks = [track("gone", 1, 200), track("small", 10, 40), track("big", 10, 90)];
    const waiting = [{ id: "gone" }, { id: "small" }, { id: "big" }];
    expect(nextToRecognise(waiting, tracks, 10)).toBe(2);
    expect(nextToRecognise(waiting.slice(0, 2), tracks, 10)).toBe(1);
    expect(nextToRecognise(waiting.slice(0, 1), tracks, 10)).toBe(0);
    expect(nextToRecognise([], tracks, 10)).toBe(-1);
  });

  it("draws a sure face until the server says there is none", () => {
    expect(isDrawn(track("a", 1, 40, { confirmed: true }))).toBe(true); // read before; a clearer picture is being read
    expect(isDrawn(track("a", 1, 40))).toBe(false);
    expect(isDrawn(track("a", 1, 40, { confirmed: true, outcome: { status: "noface" } }))).toBe(false);
    expect(isDrawn(track("a", 1, 40, { outcome: { status: "nomatch" } }))).toBe(true);
  });
});

describe("Following small faces in a crowd", () => {
  const at = (t: number, x: number) => ({ t, box: { x, y: 0, width: 30, height: 30 } });

  it("continues a face that walks past its own width between looks, along its motion", () => {
    const walking = { seenAt: [at(1, 100), at(1.4, 120), at(1.8, 145)] };
    const behind = { seenAt: [at(1, 60), at(1.4, 80), at(1.8, 105)] };
    // The one behind is now where the first was: neither takes the other's place.
    expect(assignFaces([walking, behind], [at(2.4, 143).box, at(2.4, 183).box], 2.4)).toEqual([1, 0]);
  });

  it("does not carry a face more than its own width ahead", () => {
    const fast = { seenAt: [at(1, 100), at(1.2, 140)], outcome: null };
    expect(assignFaces([fast], [at(2, 300).box], 2)).toEqual([-1]);
  });
});
