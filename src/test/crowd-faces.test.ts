/** The crowd detector's arithmetic (lib/crowdFaces), and which faces are recognised first. */
import { describe, expect, it } from "vitest";
import { affordableSide, decodeYuNet, lookSize, toPlanes } from "@/lib/crowdFaces";
import { assignFaces, assignLook, glide, isDrawn, nextToRecognise, pictureQuality, rowsInView, settle, type FaceRow, type FaceTrack } from "@/lib/videoFaceTracks";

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

  it("then those about to come on, soonest first, before those that have gone", () => {
    const tracks = [track("gone", 1, 200), track("later", 30, 90), track("soon", 14, 40), track("retry", 10, 90, { outcome: { status: "nomatch" } })];
    const waiting = tracks.map(({ id }) => ({ id }));
    expect(nextToRecognise(waiting, tracks, 10)).toBe(2);
    expect(nextToRecognise([waiting[0], waiting[1]], tracks, 10)).toBe(1);
    expect(nextToRecognise([waiting[0], waiting[3]], tracks, 10)).toBe(0); // one answered already waits for the others
  });

  it("going through a video beforehand, leaves a face in view until its picture is good or it has gone, and never sends a glimpse", () => {
    const sure = { seen: 5, score: 0.9 };
    const tracks = [track("in", 10, 40, { ...sure, sentQuality: 0.3 }), track("glimpse", 2, 40, { score: 0.65 })];
    const waiting = tracks.map(({ id }) => ({ id }));
    expect(nextToRecognise(waiting, tracks, 10, undefined, true)).toBe(-1);
    expect(nextToRecognise(waiting, tracks, 12, undefined, true)).toBe(0);
    expect(nextToRecognise(waiting, [{ ...tracks[0], sentQuality: 0.8 }, tracks[1]], 10, undefined, true)).toBe(0);
  });

  it("draws a sure face until the server says there is none, and never one the detector is unsure of", () => {
    expect(isDrawn(track("a", 1, 40, { seen: 2, score: 0.8 }))).toBe(true); // the answer is still to come
    expect(isDrawn(track("a", 1, 40, { score: 0.8 }))).toBe(false); // a glimpse
    expect(isDrawn(track("a", 1, 40, { score: 0.9 }))).toBe(true); // a most sure one
    expect(isDrawn(track("a", 1, 40, { seen: 9, score: 0.65 }))).toBe(false);
    expect(isDrawn(track("a", 1, 40, { seen: 9, score: 0.95, outcome: { status: "noface" } }))).toBe(false);
    expect(isDrawn(track("a", 1, 40, { seen: 9, score: 0.8, outcome: { status: "error" } }))).toBe(true); // not answered: still a face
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

describe("Keeping the box on the face", () => {
  const b = (x: number, w = 40) => ({ x, y: 0, width: w, height: w });
  const followed = { seenAt: [{ t: 1, box: b(100) }, { t: 1.1, box: b(110) }] };

  it("continues a face by a box the detector is unsure of, and starts none from one", () => {
    expect(assignLook([followed], [], [b(121), b(600)], 1.2)).toEqual([{ box: 0, track: 0 }]);
    // Seen among the sure boxes: the faint one beside it is nobody's.
    expect(assignLook([followed], [b(120)], [b(122)], 1.2)).toEqual([{ box: 0, track: 0 }]);
    // Not seen for a while: a faint box is not proof that they are back.
    expect(assignLook([followed], [], [b(120)], 2.5)).toEqual([]);
  });

  it("does not take a much bigger face beside it for the same one a moment later", () => {
    expect(assignFaces([followed], [b(115, 60)], 1.2)).toEqual([-1]);
  });

  it("glides to where a new look puts it, and is there at once when the video is moved", () => {
    const track = { seenAt: [{ t: 1, box: b(100) }] };
    const last = { box: b(80), now: 1, clock: 1000 };
    const x = glide(track, 1.016, 1016, last).x;
    expect(x).toBeGreaterThan(80);
    expect(x).toBeLessThan(85);
    expect(glide(track, 5, 1016, last).x).toBe(100);
    expect(glide(track, 1.016, 1016, undefined).x).toBe(100);
  });
});

describe("What is sent, and what is kept", () => {
  it("prefers a bigger face, and one facing the camera", () => {
    const eyes = [{ x: 30, y: 30 }, { x: 70, y: 30 }];
    const front = pictureQuality({ width: 100, keypoints: [...eyes, { x: 50, y: 50 }] });
    const turned = pictureQuality({ width: 100, keypoints: [...eyes, { x: 68, y: 50 }] });
    expect(front).toBeGreaterThan(turned);
    expect(pictureQuality({ width: 40 })).toBeLessThan(pictureQuality({ width: 90 }));
    expect(pictureQuality({ width: 400 })).toBe(1);
  });

  it("keeps the face read before when a later picture of it could not be read", () => {
    expect(settle({ status: "nomatch" }, { status: "noface" })).toEqual({ status: "nomatch" });
    expect(settle({ status: "nomatch" }, { status: "match" })).toEqual({ status: "match" });
    expect(settle({ status: "noface" }, { status: "error" })).toEqual({ status: "error" });
    expect(settle(null, { status: "noface" })).toEqual({ status: "noface" });
  });

  it("lists who is on the video now first, those recognised before the others", () => {
    const row = (id: string, status: "match" | "nomatch") => ({ key: id, trackIds: [id], outcome: { status } }) as FaceRow;
    const rows = [row("a", "nomatch"), row("b", "nomatch"), row("c", "match"), row("d", "match")];
    const tracks = rows.map((r) => ({ id: r.key }) as FaceTrack);
    const { inView, others } = rowsInView(rows, tracks, (tr) => tr.id === "b" || tr.id === "c");
    expect(inView.map((r) => r.key)).toEqual(["c", "b"]);
    expect(others.map((r) => r.key)).toEqual(["a", "d"]);
  });
});
