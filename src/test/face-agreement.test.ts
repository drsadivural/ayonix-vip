/**
 * A name comes back only for the face that is in the box asked about.
 *
 * Reported: in the video check, a box over shelves and a sign was labelled
 * "Sadi Vural 100%". The gallery is clean (his template is no hub: the
 * nearest other person is at cosine 0.15), so the cosine of 0.654 was his
 * real face: the picture sent for the box takes in half a face of margin on
 * each side, the engine finds the face in the picture itself, and it read his
 * face beside the box. The engine says where the face it read is; that face
 * must be the one in the box.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ callApi: vi.fn() }));
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, callApi: api.callApi }));

import { clampBox, engineBox, engineReadThisFace, iou, sameFaceBox, type PixelBox } from "@/lib/faceAgreement";
import * as server from "../../supabase/functions/_shared/face-boxes";
import { identifyCrop, pictureOf } from "@/lib/videoVerify";
import { assignFaces, MAX_REACH, NAMED_REACH, type Box, type TrackPosition } from "@/lib/videoFaceTracks";
import type { Calibration } from "@/lib/calibration";

const px = (x: number, y: number, width: number, height = width): PixelBox => ({ x, y, width, height });
const corners = (b: PixelBox) => [b.x, b.y, b.x + b.width, b.y + b.height];

describe("the engine's box", () => {
  it("is read from x1, y1, x2, y2", () => {
    expect(engineBox([10, 20, 110, 140])).toEqual(px(10, 20, 100, 120));
    expect(engineBox([10, 20, 5, 140])).toBeNull();
    expect(engineBox([10, "a", 110, 140])).toBeNull();
    expect(engineBox(null)).toBeNull();
    expect(engineBox([1, 2, 3])).toBeNull();
  });

  it("is compared with the asked box cut to the picture, as the engine cuts its own", () => {
    expect(clampBox(px(-20, 30, 120), 200, 200)).toEqual(px(0, 30, 100, 120));
    expect(clampBox(px(300, 30, 50), 200, 200)).toBeNull();
    expect(iou(px(0, 0, 10), px(0, 0, 10))).toBe(1);
    expect(iou(px(0, 0, 10), px(20, 20, 10))).toBe(0);
  });
});

describe("the same face", () => {
  // The face asked about, in the 240-pixel picture the video check sends of a
  // 120-pixel face (60 pixels of margin on each side).
  const asked = px(60, 60, 120);

  it("as the two detectors draw it: taller, shifted, or turned", () => {
    expect(sameFaceBox(asked, engineBox([70, 50, 175, 185])!)).toBe(true); // forehead to chin
    expect(sameFaceBox(asked, engineBox([100, 70, 210, 190])!)).toBe(true); // a turned face's box shifts
    expect(sameFaceBox(asked, engineBox([20, 20, 220, 220])!)).toBe(true); // drawn bigger, same centre
  });

  it("is not a face beside the box", () => {
    // The real face in the margin, below and to the right of a box on shelves.
    expect(sameFaceBox(asked, engineBox([150, 170, 230, 240])!)).toBe(false);
    expect(sameFaceBox(asked, engineBox([0, 0, 58, 58])!)).toBe(false);
  });

  it("is not a small face inside a big box, nor a big one around a small box", () => {
    expect(sameFaceBox(asked, engineBox([100, 100, 140, 140])!)).toBe(false);
    expect(sameFaceBox(px(110, 110, 30), engineBox([0, 0, 240, 240])!)).toBe(false);
  });

  it("has nothing to check when no box was asked about, or the engine says nowhere", () => {
    expect(engineReadThisFace(null, [0, 0, 10, 10])).toBe(true);
    expect(engineReadThisFace(asked, undefined)).toBe(true);
    expect(engineReadThisFace(asked, [150, 170, 230, 240], { width: 240, height: 240 })).toBe(false);
    expect(engineReadThisFace(asked, [70, 50, 175, 185], { width: 240, height: 240 })).toBe(true);
  });
});

describe("the video check's picture of a face", () => {
  it("has the face in the middle, with half its size around it", () => {
    const { x, y, w, h, face } = pictureOf(1280, 720, px(600, 100, 120));
    expect([x, y, w, h]).toEqual([540, 40, 240, 240]);
    expect(face.box).toEqual(px(60, 60, 120));
    expect([face.width, face.height]).toEqual([240, 240]);
  });

  it("knows where the face is when the frame's edge cuts the margin", () => {
    const { face } = pictureOf(2560, 1440, px(20, 1200, 200));
    expect(face.box).toEqual(px(20, 100, 200));
    expect([face.width, face.height]).toEqual([400, 340]);
  });

  it("enlarges a small face to what the engine can read, and knows where it is", () => {
    // The engine read none of 12 faces sent 24 pixels wide, and all 12 enlarged.
    const { face } = pictureOf(1280, 720, px(100, 100, 28));
    expect([face.width, face.height]).toEqual([224, 224]);
    expect(face.box.x).toBeCloseTo(56);
    expect(face.box.width).toBeCloseTo(112);
  });
});

describe("recognising a face picture", () => {
  const CAL: Calibration = { mu: 0.1, sd: 0.04, A: 4.675, B: 3.5171, gate: 0.3391 };
  const embedding = Array.from({ length: 8 }, (_, i) => (i + 1) / 8);
  const sadi = { person_id: "p1", display_name: "Sadi Vural", confidence: 0.654, cosine: 0.654, tags: [] };
  const face = { box: px(60, 60, 120), width: 240, height: 240 };

  beforeEach(() => {
    api.callApi.mockReset();
  });

  function engineFinds(bbox: number[]) {
    api.callApi.mockImplementation(async (path: string) =>
      path === "/extract-embedding"
        ? { embedding, no_face: false, bbox, calibration: CAL }
        : { top_match: sadi, matches: [sadi] });
  }

  it("is no face when the face the engine read is beside the box: nobody is matched to it", async () => {
    engineFinds([150, 170, 230, 240]);
    const out = await identifyCrop("data:image/jpeg;base64,AAAA", "t1", 0.48, face);
    expect(out).toEqual({ status: "noface", elsewhere: true });
    // The face beside the box is never looked up for it.
    expect(api.callApi.mock.calls.map((c) => c[0])).toEqual(["/extract-embedding"]);
  });

  it("tells the engine where the face is, and matches it when the engine read that face", async () => {
    engineFinds([70, 50, 175, 185]);
    const out = await identifyCrop("data:image/jpeg;base64,AAAA", "t1", 0.48, face);
    expect(out.status).toBe("match");
    expect(out.match?.name).toBe("Sadi Vural");
    const sent = JSON.parse(api.callApi.mock.calls[0][1].body);
    expect(sent.face_box).toEqual(corners(face.box));
    expect(sent.closeup_retry).toBe(true);
  });

  it("works as before without a box to check against", async () => {
    engineFinds([150, 170, 230, 240]);
    const out = await identifyCrop("data:image/jpeg;base64,AAAA", "t1", 0.48);
    expect(out.status).toBe("match");
    expect(JSON.parse(api.callApi.mock.calls[0][1].body).face_box).toBeUndefined();
  });
});

describe("following a named face", () => {
  const box = (x: number, y: number, w = 100): Box => ({ x, y, width: w, height: w });
  const seen = (outcome: TrackPosition["outcome"]): TrackPosition => ({ seenAt: [{ t: 1, box: box(100, 100) }], outcome });
  const sadi = { status: "match" as const, match: { personId: "p1", name: "Sadi Vural", confidence: 0.99, cosine: 0.65, tags: [] } };
  // Half a second later, 0.85 face widths away: as far as a face may have
  // moved, but further than a named face is followed.
  const nearby = box(185, 100);

  it("does not hand its name to a box a little way off: that box is a new face, recognised itself", () => {
    expect(NAMED_REACH).toBeLessThan(MAX_REACH);
    expect(assignFaces([seen(sadi)], [nearby], 1.5)).toEqual([-1]);
    // Nor one still being recognised: its answer would land on that box.
    expect(assignFaces([seen(null)], [nearby], 1.5)).toEqual([-1]);
  });

  it("follows a face with no name there, and a named face that moved a little", () => {
    expect(assignFaces([{ seenAt: [{ t: 1, box: box(100, 100) }], outcome: { status: "noface" } }], [nearby], 1.5)).toEqual([0]);
    expect(assignFaces([seen({ status: "nomatch" })], [box(150, 100)], 1.5)).toEqual([0]);
    expect(assignFaces([{ seenAt: [{ t: 1, box: box(100, 100) }] }], [nearby], 1.5)).toEqual([0]);
    expect(assignFaces([seen(sadi)], [box(150, 100)], 1.5)).toEqual([0]);
  });
});

describe("a face the server found no one for", () => {
  it("keeps its No match on the face, not on the shirt below it", () => {
    const box = (x: number, y: number, w = 100): Box => ({ x, y, width: w, height: w });
    const shirt = box(100, 260); // a box the detector put a face and a half lower
    expect(assignFaces([{ seenAt: [{ t: 1, box: box(100, 100) }], outcome: { status: "nomatch" } }], [shirt], 1.5)).toEqual([-1]);
  });
});

describe("the server's twin of the check (camera faces)", () => {
  const asked = px(60, 60, 120);
  const cases: Array<[number[], boolean]> = [
    [[70, 50, 175, 185], true],
    [[100, 70, 210, 190], true],
    [[20, 20, 220, 220], true],
    [[150, 170, 230, 240], false],
    [[0, 0, 58, 58], false],
    [[100, 100, 140, 140], false],
  ];

  it("decides every case as the console does", () => {
    for (const [bbox, same] of cases) {
      expect(server.sameFaceBox(asked, server.engineBox(bbox)!)).toBe(same);
      expect(sameFaceBox(asked, engineBox(bbox)!)).toBe(same);
      expect(server.engineReadThisFace(asked, bbox, { width: 240, height: 240 })).toBe(same);
    }
    expect(server.SAME_FACE_IOU).toBe(0.3);
    expect(server.SAME_FACE_SIZE_RATIO).toBe(2);
  });

  it("reads a device's x, y, width, height and tells the engine its corners", () => {
    expect(server.deviceBox([60, 60, 120, 120])).toEqual(asked);
    expect(server.deviceBox([60, 60, 0, 120])).toBeNull();
    expect(server.deviceBox("60,60,120,120")).toBeNull();
    expect(server.cornersOf(asked)).toEqual([60, 60, 180, 180]);
    // An engine that does not say where its face is: nothing to check.
    expect(server.engineReadThisFace(asked, undefined)).toBe(true);
    expect(server.engineReadThisFace(null, [0, 0, 5, 5])).toBe(true);
  });
});
