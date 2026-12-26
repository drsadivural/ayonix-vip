/**
 * The live webcam view (Verification → Live cameras):
 * - the name over a face read back to front: the overlay canvas was flipped
 *   with the mirrored video, text and all;
 * - a box was drawn where there was no face (between two children): the
 *   detector's boxes were shown unchecked;
 * - faces a few metres away were never found: the detector sees a 128-pixel
 *   copy of the frame and is made for faces close to the camera.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mirrorFace } from "@/lib/drawOverlay";
import { SURE_TILE_SCORE, detectFacesTiled, findFaces, type FaceBox, type Tile } from "@/lib/tiledFaceDetection";
import { DETECTOR_EVERY_MS, LIVE_LEVEL_CHOICES, LOST_LOOK_MS, lookDue } from "@/lib/liveFaces";
import type { DetectedFace } from "@/types/verification";

const face: DetectedFace = {
  trackId: "t1",
  bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
  landmarks: {
    leftEye: { x: 0.2, y: 0.3 },
    rightEye: { x: 0.3, y: 0.3 },
    noseTip: { x: 0.25, y: 0.4 },
    mouthLeft: { x: 0.21, y: 0.5 },
    mouthRight: { x: 0.29, y: 0.5 },
    dense: [{ x: 0.15, y: 0.25 }],
  },
  quality: 0.9,
  recognition: null,
  pose: { yaw: 20, pitch: 5, roll: -8 },
};

describe("names on a mirrored webcam picture", () => {
  it("mirrors the face, not the canvas, so the text reads the right way", () => {
    const m = mirrorFace(face);
    expect(m.bbox.x).toBeCloseTo(0.6);
    expect(m.bbox.w).toBeCloseTo(0.3);
    expect(m.landmarks.leftEye.x).toBeCloseTo(0.7); // was the right eye at 0.3
    expect(m.landmarks.noseTip.x).toBeCloseTo(0.75);
    expect(m.landmarks.dense?.[0].x).toBeCloseTo(0.85);
    expect(m.pose).toEqual({ yaw: -20, pitch: 5, roll: 8 });
    expect(mirrorFace(m).bbox.x).toBeCloseTo(face.bbox.x);
  });

  it("the webcam and enrolment canvases are no longer flipped", () => {
    for (const file of ["src/components/verification/WebcamTile.tsx", "src/components/enrollment/CameraMethodPanel.tsx"]) {
      const src = readFileSync(file, "utf8");
      const canvas = src.slice(src.indexOf("<canvas"), src.indexOf("/>", src.indexOf("<canvas")));
      expect(canvas).not.toContain("scaleX(-1)");
      expect(src).toContain("mirrored: true");
    }
  });
});

const box = (x: number, y: number, size: number, score: number): FaceBox => ({ x, y, width: size, height: size, score });

describe("live faces must pass the face check", () => {
  it("drops a box the detector is sure of when the face mesh finds no face there", () => {
    const between = box(430, 0, 700, 0.82); // the box between two children
    const { faces } = findFaces(1280, 720, (t) => (t ? [] : [between]), { confirm: () => false, confirmAll: true });
    expect(faces).toEqual([]);
  });

  it("keeps a real face, however sure the detector is", () => {
    const real = box(500, 200, 200, 0.95);
    const { faces } = findFaces(1280, 720, (t) => (t ? [] : [real]), { confirm: () => true, confirmAll: true });
    expect(faces).toHaveLength(1);
  });

  it("keeps only sure faces while the check has not loaded", () => {
    const { faces } = findFaces(1280, 720, (t) => (t ? [] : [box(100, 100, 200, 0.6), box(700, 100, 200, SURE_TILE_SCORE)]), {
      confirmAll: true,
    });
    expect(faces.map((f) => f.x)).toEqual([700]);
  });
});

describe("small faces in the live picture", () => {
  it("are found in closer views of the frame", () => {
    // Two children a few metres away: 40-pixel faces in a 1280 × 720 frame.
    const kids = [box(560, 300, 40, 0.8), box(980, 310, 38, 0.75)];
    const look = (t: Tile | null) => {
      const view = t ?? { x: 0, y: 0, size: 1280 };
      return kids.filter((f) => f.width / view.size >= 0.06 && f.x >= view.x && f.x + f.width <= view.x + view.size && f.y >= view.y && f.y + f.height <= view.y + view.size);
    };
    expect(look(null)).toEqual([]);
    const { faces } = findFaces(1280, 720, look, { levels: LIVE_LEVEL_CHOICES[0], confirm: () => true, confirmAll: true, minFace: 24 });
    expect(faces.map((f) => f.x).sort()).toEqual([560, 980]);
  });

  it("are looked for twice a second, and soon after the mesh model loses a face", () => {
    expect(lookDue(1000, 1000 - DETECTOR_EVERY_MS, false)).toBe(true);
    expect(lookDue(1000, 1000 - LOST_LOOK_MS, false)).toBe(false);
    expect(lookDue(1000, 1000 - LOST_LOOK_MS, true)).toBe(true);
    expect(lookDue(1000, 1000 - 50, true)).toBe(false);
  });

  it("the live hook uses the tiled look with the face check on every face", () => {
    const src = readFileSync("src/hooks/useMediaPipeFaceDetection.ts", "utf8");
    expect(src).toContain("detectFacesTiled(frame, wide");
    expect(src).toContain("confirmAll: true");
    expect(src).toContain("getOrCreateImageLandmarker");
  });
});

describe("the detector's face points", () => {
  it("come back in the frame's pixels, so the dots sit on the eyes", () => {
    const frame = { width: 1280, height: 720 } as HTMLCanvasElement;
    const detector = {
      detect: () => ({
        detections: [
          {
            boundingBox: { originX: 500, originY: 200, width: 200, height: 200 },
            categories: [{ score: 0.95 }],
            keypoints: [{ x: 0.42, y: 0.4 }, { x: 0.53, y: 0.4 }],
          },
        ],
      }),
    };
    const { faces } = detectFacesTiled(frame, detector, { levels: [], confirmAll: true, findFace: () => ({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 }) });
    expect(faces).toHaveLength(1);
    expect(faces[0].keypoints?.[0].x).toBeCloseTo(0.42 * 1280);
    expect(faces[0].keypoints?.[1].y).toBeCloseTo(0.4 * 720);
  });
});
