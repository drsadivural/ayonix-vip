/**
 * Faces in group photos (src/lib/tiledFaceDetection.ts). The browser's face
 * detector sees a 128-pixel copy of what it is given, so in a group photo the
 * faces were too small to find and enrolment said "No faces detected". The
 * photo is now looked at whole and in overlapping tiles; the boxes are merged
 * and the weak ones checked. These tests drive the rules with a stand-in
 * detector: a face is found in a view when it is big enough in it.
 */
import { describe, expect, it } from "vitest";
import {
  SURE_TILE_SCORE,
  ZOOM_LEVELS,
  cropOverlap,
  findFaces,
  landmarksBox,
  mergeFaces,
  tilesFor,
  type FaceBox,
  type Tile,
} from "@/lib/tiledFaceDetection";

const box = (x: number, y: number, size: number, score: number, source?: FaceBox["source"]): FaceBox => ({ x, y, width: size, height: size, score, source });

describe("the tiles of a photo", () => {
  it("cover every pixel, each zoom level closer than the last", () => {
    for (const [w, h] of [[2000, 1500], [1024, 1280], [640, 480]]) {
      let last = Infinity;
      for (const n of ZOOM_LEVELS) {
        const tiles = tilesFor(w, h, n);
        expect(tiles[0].size).toBeLessThan(last);
        last = tiles[0].size;
        for (const [px, py] of [[0, 0], [w - 1, h - 1], [Math.floor(w / 2), Math.floor(h / 3)], [w - 1, 0]]) {
          expect(tiles.some((t) => px >= t.x && px < t.x + t.size && py >= t.y && py < t.y + t.size)).toBe(true);
        }
        for (const t of tiles) {
          expect(t.x).toBeGreaterThanOrEqual(0);
          expect(t.y).toBeGreaterThanOrEqual(0);
          expect(t.x + t.size).toBeLessThanOrEqual(w);
          expect(t.y + t.size).toBeLessThanOrEqual(h);
        }
      }
    }
  });

  it("overlap, so a face on an edge is whole in one of them", () => {
    const tiles = tilesFor(2000, 1500, 4);
    const xs = [...new Set(tiles.map((t) => t.x))].sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeLessThan(tiles[0].size);
  });

  it("are about sixty views for a phone photo", () => {
    const views = 1 + ZOOM_LEVELS.reduce((n, z) => n + tilesFor(2000, 1500, z).length, 0);
    expect(views).toBeGreaterThan(40);
    expect(views).toBeLessThan(80);
  });
});

describe("merging what the views found", () => {
  it("counts a face seen in several tiles once, keeping the surest box", () => {
    const merged = mergeFaces([box(100, 100, 70, 0.8), box(104, 98, 72, 0.93), box(98, 103, 66, 0.6)]);
    expect(merged).toEqual([box(104, 98, 72, 0.93)]);
  });

  it("keeps two faces side by side apart", () => {
    // A man and the boy next to him (the photo enrolment could not read).
    const merged = mergeFaces([box(1374, 584, 72, 0.93), box(1417, 615, 77, 0.65)]);
    expect(merged).toHaveLength(2);
  });

  it("drops a vague box around faces it is less sure of than they are", () => {
    const merged = mergeFaces([box(1374, 584, 72, 0.93), box(1417, 615, 77, 0.65), box(1375, 601, 130, 0.57)]);
    expect(merged.map((f) => f.score)).toEqual([0.93, 0.65]);
  });

  it("drops part of a face seen up close inside the whole face", () => {
    const merged = mergeFaces([box(200, 200, 400, 0.95), box(300, 380, 120, 0.55)]);
    expect(merged).toEqual([box(200, 200, 400, 0.95)]);
  });
});

/**
 * A stand-in detector over imagined faces: a face is found in a view when it
 * fills enough of it (the real one needs about a tenth of its 128 pixels),
 * with its score; junk is found where given.
 */
function scene(faces: FaceBox[], width = 2000, height = 1500) {
  return (tile: Tile | null): FaceBox[] => {
    const view = tile ?? { x: 0, y: 0, size: Math.max(width, height) };
    return faces.filter(
      (f) =>
        f.width / view.size >= 0.1 &&
        f.x >= view.x &&
        f.y >= view.y &&
        f.x + f.width <= view.x + view.size &&
        f.y + f.height <= view.y + view.size,
    );
  };
}

describe("finding the faces in a photo", () => {
  it("finds small faces the whole photo hides, each once", () => {
    // Faces of 60-75 px in a 2000 × 1500 photo: a few pixels in the detector's copy of it.
    const faces = [box(1374, 584, 72, 0.93), box(580, 594, 60, 0.74), box(1417, 615, 75, 0.65)];
    const { faces: found, views } = findFaces(2000, 1500, scene(faces), { confirm: () => true });
    expect(scene(faces)(null)).toEqual([]); // the whole photo finds none
    expect(found.map((f) => f.score).sort()).toEqual([0.65, 0.74, 0.93]);
    expect(views).toBeGreaterThan(40);
  });

  it("finds a close-up face in the whole photo, as before", () => {
    const { faces } = findFaces(1024, 1280, scene([box(300, 350, 420, 0.95)], 1024, 1280));
    expect(faces).toHaveLength(1);
    expect(faces[0].width).toBe(420);
  });

  it("asks the face check about a face found only up close that it is not sure of", () => {
    const back = box(921, 645, 83, 0.63); // the back of a head
    const asked: FaceBox[] = [];
    const { faces } = findFaces(2000, 1500, scene([box(1374, 584, 72, 0.93), back]), {
      confirm: (f) => {
        asked.push(f);
        return f.x !== back.x;
      },
    });
    expect(faces.map((f) => f.score)).toEqual([0.93]);
    expect(asked.every((f) => f.score < SURE_TILE_SCORE)).toBe(true);
    expect(asked.some((f) => f.x === back.x)).toBe(true);
  });

  it("does not ask about a face it is sure of, even one the check would turn down", () => {
    const { faces } = findFaces(2000, 1500, scene([box(580, 594, 60, 0.74)]), { confirm: () => false });
    expect(faces).toHaveLength(1);
  });

  it("checks a weak box in the whole photo when sure faces show what faces look like", () => {
    // The Apollo 8 crew photo: the whole photo's only "face" was the rocket.
    const rocket = box(470, 222, 600, 0.54);
    const crew = [box(292, 545, 72, 0.96), box(514, 533, 70, 0.95), box(748, 557, 64, 0.92)];
    const look = (t: Tile | null) => (t ? scene(crew, 1010, 1280)(t) : [rocket]);
    const { faces } = findFaces(1010, 1280, look, { confirm: (f) => f !== rocket && f.width < 200 });
    expect(faces.map((f) => f.width)).toEqual([72, 70, 64]);
  });

  it("keeps a lone weak face in the whole photo, as before, without asking", () => {
    let asked = 0;
    const { faces } = findFaces(800, 1000, () => [], {});
    expect(faces).toEqual([]);
    const lone = findFaces(800, 1000, (t) => (t ? [] : [box(200, 260, 380, 0.35)]), {
      confirm: () => {
        asked += 1;
        return false;
      },
    });
    expect(lone.faces).toHaveLength(1);
    expect(lone.threshold).toBe(0.3);
    expect(asked).toBe(0);
  });

  it("gives a covered face its turn when the box over it fails the check", () => {
    const vague = box(1300, 540, 220, 0.62);
    const face = box(1374, 584, 72, 0.6);
    const look = (t: Tile | null) => (t && t.size < 700 ? [vague, face].filter((f) => f.x >= t.x && f.x + f.width <= t.x + t.size && f.y >= t.y && f.y + f.height <= t.y + t.size) : []);
    const { faces } = findFaces(2000, 1500, look, { confirm: (f) => f.width < 100 });
    expect(faces.map((f) => f.width)).toEqual([72]);
  });

  it("takes less sure faces up close when nothing surer is found, if the check agrees", () => {
    const faint = box(900, 700, 60, 0.4);
    const junk = box(100, 1300, 80, 0.38);
    const { faces } = findFaces(2000, 1500, scene([faint, junk]), { confirm: (f) => f.x === faint.x });
    expect(faces.map((f) => f.x)).toEqual([900]);
  });

  it("leaves out faces too small to enrol anyone by, and boxes below every threshold", () => {
    const { faces } = findFaces(2000, 1500, scene([box(500, 500, 18, 0.95), box(900, 700, 60, 0.3)]), { confirm: () => true });
    expect(faces).toEqual([]);
  });

  it("shows every face when the check cannot run", () => {
    const { faces } = findFaces(2000, 1500, scene([box(921, 645, 83, 0.63)]), {
      confirm: () => {
        throw new Error("no WebGL");
      },
    });
    expect(faces).toHaveLength(1);
  });
});

describe("the face check's answer", () => {
  it("is the box around the face mesh's points", () => {
    expect(landmarksBox([{ x: 0.3, y: 0.25 }, { x: 0.7, y: 0.8 }, { x: 0.5, y: 0.5 }])).toEqual({ x: 0.3, y: 0.25, width: expect.closeTo(0.4, 6), height: expect.closeTo(0.55, 6) });
    expect(landmarksBox(undefined)).toBeNull();
    expect(landmarksBox([])).toBeNull();
  });

  it("counts only where the box is: the same box, not a face beside it", () => {
    const expected = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
    expect(cropOverlap({ x: 0.27, y: 0.22, width: 0.5, height: 0.56 }, expected)).toBeGreaterThan(0.6);
    expect(cropOverlap({ x: 0.7, y: 0.1, width: 0.25, height: 0.25 }, expected)).toBeLessThan(0.1);
  });
});

describe("where enrolment uses it", () => {
  it("the Image tab looks in tiles, checks weak faces, and cuts faces from the photo itself", async () => {
    const code = ((await import("../components/enrollment/ImageMethodPanel.tsx?raw")) as { default: string }).default;
    expect(code).toContain("detectFacesTiled(canvas, detector, { thresholds, findFace })");
    expect(code).toContain("getOrCreateImageLandmarker()");
    // Cut from the orientation-corrected photo, not the copy detection looked at.
    expect(code).toContain("cropFace(correctedCanvas, processedCanvas, face)");
  });

  it("the Video tab's Capture Frame looks closely; auto-detect while playing stays quick", async () => {
    const code = ((await import("../components/enrollment/VideoMethodPanel.tsx?raw")) as { default: string }).default;
    expect(code).toContain("onClick={() => void captureFrame(true)}");
    expect(code).toMatch(/if \(autoCaptureRef\.current\) void captureFrame\(\);/);
  });
});
