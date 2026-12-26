/**
 * Live webcam faces: tracking, head pose, held faces and names, the landmark
 * pipeline's smoothing, and the mesh drawn only from real landmarks.
 *
 * The live view ran the face-mesh model four times a second and slid the
 * landmarks along between runs, so the mesh lagged a turning head; it dropped
 * a face after a few frames turned to one side; it drew a made-up mesh where
 * the model had none, which floated off the face; and a face's name blinked
 * off at every no-match.
 */
import { describe, expect, it } from "vitest";
import { FaceTracker } from "@/lib/faceProcessing";
import { FaceLandmarkPipeline, validateAnchors } from "@/lib/faceLandmarkPipeline";
import {
  DETECTOR_EVERY_MS,
  facesMissing,
  facesToHold,
  HOLD_DETECTOR_MS,
  HOLD_MESH_MS,
  MAX_PASS_MS,
  MIN_PASS_MS,
  passInterval,
  poseFromMatrix,
  sameFace,
} from "@/lib/liveFaces";
import { FORGET_AFTER_MS, TrackIdentities } from "@/lib/trackIdentities";
import { MIN_MESH_POINTS, renderableMesh } from "@/lib/faceMesh";
import type { DetectedFace, FaceLandmarks, FaceRecognitionResult, NormalizedBBox, NormalizedPoint } from "@/types/verification";

const bbox = (x: number, y: number, w = 0.2, h = 0.25): NormalizedBBox => ({ x, y, w, h });

/** Five points of a face looking at the camera, inside `b`. */
function frontal(b: NormalizedBBox): FaceLandmarks {
  const at = (u: number, v: number): NormalizedPoint => ({ x: b.x + u * b.w, y: b.y + v * b.h });
  return {
    leftEye: at(0.3, 0.4),
    rightEye: at(0.7, 0.4),
    noseTip: at(0.5, 0.64),
    mouthLeft: at(0.35, 0.8),
    mouthRight: at(0.65, 0.8),
  };
}

/** Five points of a face turned well to one side: eyes close together, nose past them. */
function profile(b: NormalizedBBox): FaceLandmarks {
  const at = (u: number, v: number): NormalizedPoint => ({ x: b.x + u * b.w, y: b.y + v * b.h });
  return {
    leftEye: at(0.6, 0.4),
    rightEye: at(0.72, 0.4),
    noseTip: at(0.9, 0.64),
    mouthLeft: at(0.65, 0.8),
    mouthRight: at(0.75, 0.8),
  };
}

const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

/** 478 points like the mesh model's: its outline on an ellipse in `b`, the rest inside. */
function meshPoints(b: NormalizedBBox): NormalizedPoint[] {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const pts: NormalizedPoint[] = [];
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 478; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * 0.85;
    pts.push({ x: cx + Math.cos(a) * r * b.w / 2, y: cy + Math.sin(a) * r * b.h / 2, z: 0, confidence: 1 });
  }
  FACE_OVAL.forEach((idx, k) => {
    const a = (k / FACE_OVAL.length) * Math.PI * 2 - Math.PI / 2;
    pts[idx] = { x: cx + Math.cos(a) * b.w / 2, y: cy + Math.sin(a) * b.h / 2, z: 0, confidence: 1 };
  });
  return pts;
}

function face(trackId: string, b: NormalizedBBox, landmarks: FaceLandmarks = frontal(b)): DetectedFace {
  return { trackId, bbox: b, landmarks, quality: 0.8, recognition: null };
}

function person(id: string, confidence: number): FaceRecognitionResult {
  return { personId: id, name: `Person ${id}`, category: "Employee", confidence };
}

describe("FaceTracker", () => {
  it("keeps each face's id when two people cross", () => {
    const tracker = new FaceTracker();
    // A walks right, B walks left, at the same height; they pass each other.
    const ids: string[][] = [];
    for (let step = 0; step <= 10; step++) {
      const t = step * 100;
      const a = bbox(0.1 + step * 0.06, 0.3, 0.12, 0.15);
      const b = bbox(0.7 - step * 0.06, 0.32, 0.12, 0.15);
      // Listed in either order, to show the order does not decide.
      ids.push(step % 2 ? tracker.update([{ bbox: a }, { bbox: b }], t) : tracker.update([{ bbox: b }, { bbox: a }], t).reverse());
    }
    const [aId, bId] = ids[0];
    expect(aId).not.toBe(bId);
    for (const [a, b] of ids) {
      expect(a).toBe(aId);
      expect(b).toBe(bId);
    }
  });

  it("follows a small face moving fast enough that its boxes barely overlap", () => {
    const tracker = new FaceTracker();
    const first = tracker.update([{ bbox: bbox(0.2, 0.2, 0.05, 0.06) }], 0)[0];
    // 0.04 a frame: four fifths of the face's own width.
    const next = tracker.update([{ bbox: bbox(0.24, 0.2, 0.05, 0.06) }], 33)[0];
    const after = tracker.update([{ bbox: bbox(0.28, 0.2, 0.05, 0.06) }], 66)[0];
    expect(next).toBe(first);
    expect(after).toBe(first);
  });

  it("follows a walking person's face between passes a quarter of a second apart", () => {
    const tracker = new FaceTracker();
    const first = tracker.update([{ bbox: bbox(0.2, 0.2, 0.05, 0.06) }], 0)[0];
    // Two face widths in 250 ms (a slow computer's pass rate).
    expect(tracker.update([{ bbox: bbox(0.3, 0.2, 0.05, 0.06) }], 250)[0]).toBe(first);
    // Its motion is known now: the next step is where it was heading.
    expect(tracker.update([{ bbox: bbox(0.4, 0.2, 0.05, 0.06) }], 500)[0]).toBe(first);
    // A frame apart, the same jump is another face.
    const other = new FaceTracker();
    const a = other.update([{ bbox: bbox(0.2, 0.2, 0.05, 0.06) }], 0)[0];
    expect(other.update([{ bbox: bbox(0.3, 0.2, 0.05, 0.06) }], 33)[0]).not.toBe(a);
  });

  it("starts a new track for a face that appears far from any other", () => {
    const tracker = new FaceTracker();
    const first = tracker.update([{ bbox: bbox(0.1, 0.1, 0.1, 0.12) }], 0)[0];
    const other = tracker.update([{ bbox: bbox(0.7, 0.6, 0.1, 0.12) }], 33)[0];
    expect(other).not.toBe(first);
  });

  it("keeps a track through a second unseen, and lets it go after 1.5 s", () => {
    const tracker = new FaceTracker();
    const id = tracker.update([{ bbox: bbox(0.3, 0.3) }], 0)[0];
    tracker.update([], 600);
    expect(tracker.update([{ bbox: bbox(0.31, 0.3) }], 1200)[0]).toBe(id);
    tracker.update([], 2000);
    expect(tracker.update([{ bbox: bbox(0.31, 0.3) }], 2800)[0]).not.toBe(id);
  });
});

describe("pass timing", () => {
  it("runs the mesh model every frame on a fast computer and four times a second on a slow one", () => {
    expect(passInterval(6)).toBe(MIN_PASS_MS);
    expect(passInterval(20)).toBe(80);
    expect(passInterval(100)).toBe(MAX_PASS_MS);
    expect(passInterval(0)).toBe(MIN_PASS_MS);
    expect(passInterval(Number.NaN)).toBe(MIN_PASS_MS);
  });
});

describe("poseFromMatrix", () => {
  const columnMajor = (r: number[][]) => {
    const data: number[] = [];
    for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) data.push(r[row][c]);
    return { rows: 4, columns: 4, data };
  };
  const rowMajor = (r: number[][]) => ({ rows: 4, columns: 4, data: r.flat() });
  const withTranslation = (rot: number[][]) => [
    [...rot[0], 1.5],
    [...rot[1], -2],
    [...rot[2], -60],
    [0, 0, 0, 1],
  ];

  it("reads a face looking straight at the camera as no turn", () => {
    const m = withTranslation([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    const pose = poseFromMatrix(columnMajor(m))!;
    expect(Math.abs(pose.yaw)).toBeLessThan(1e-9);
    expect(Math.abs(pose.pitch)).toBeLessThan(1e-9);
    expect(Math.abs(pose.roll)).toBeLessThan(1e-9);
  });

  it("reads a head turned 30° to the image's right, in either packing", () => {
    const a = (30 * Math.PI) / 180;
    const m = withTranslation([[Math.cos(a), 0, Math.sin(a)], [0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]]);
    expect(poseFromMatrix(columnMajor(m))!.yaw).toBeCloseTo(30, 6);
    expect(poseFromMatrix(rowMajor(m))!.yaw).toBeCloseTo(30, 6);
  });

  it("reads MediaPipe's documented example as a slight turn and a nod down", () => {
    const m = [
      [0.9992, -0.0123, 0.0391, -0.3708],
      [0.0166, 0.9935, -0.1128, 22.772],
      [-0.0375, 0.1133, 0.9928, -65.1204],
      [0, 0, 0, 1],
    ];
    const pose = poseFromMatrix(columnMajor(m))!;
    expect(pose.yaw).toBeCloseTo(2.25, 1);
    expect(pose.pitch).toBeCloseTo(6.48, 1);
    expect(Math.abs(pose.roll)).toBeLessThan(1.5);
  });

  it("gives nothing for a missing or malformed matrix", () => {
    expect(poseFromMatrix(undefined)).toBeNull();
    expect(poseFromMatrix({ rows: 3, columns: 3, data: [1, 0, 0, 0, 1, 0, 0, 0, 1] })).toBeNull();
    expect(poseFromMatrix({ rows: 4, columns: 4, data: new Array(16).fill(Number.NaN) })).toBeNull();
  });
});

describe("faces the mesh model missed", () => {
  it("takes the detector's box of a face the mesh model has as the same face", () => {
    const mesh = bbox(0.3, 0.3, 0.2, 0.26);
    const detector = bbox(0.32, 0.34, 0.16, 0.18); // tighter, lower: BlazeFace's box of the same face
    expect(sameFace(detector, mesh)).toBe(true);
    const missing = facesMissing([face("d1", detector), face("d2", bbox(0.7, 0.3, 0.1, 0.12))], [face("m1", mesh)]);
    expect(missing.map((f) => f.trackId)).toEqual(["d2"]);
  });

  it("holds a mesh face briefly and a detector-only face until the detector looks again", () => {
    const previous = [face("m", bbox(0.1, 0.1)), face("d", bbox(0.6, 0.6))];
    const meshIds = new Set(["m"]);
    const seen = (m: number, d: number) => new Map([["m", m], ["d", d]]);
    const now = 10_000;
    const held = (m: number, d: number) =>
      facesToHold(previous, [], seen(now - m, now - d), meshIds, now).map((f) => f.trackId);
    expect(held(HOLD_MESH_MS - 50, DETECTOR_EVERY_MS + 100)).toEqual(["m", "d"]);
    expect(held(HOLD_MESH_MS + 50, HOLD_DETECTOR_MS - 50)).toEqual(["d"]);
    expect(held(HOLD_MESH_MS + 50, HOLD_DETECTOR_MS + 50)).toEqual([]);
  });

  it("does not hold a face where this pass found one", () => {
    const previous = [face("old", bbox(0.3, 0.3))];
    const current = [face("new", bbox(0.31, 0.3))];
    expect(facesToHold(previous, current, new Map([["old", 0]]), new Set(["old"]), 100)).toEqual([]);
  });
});

describe("FaceLandmarkPipeline", () => {
  it("keeps a detector face turned to one side instead of dropping it", () => {
    const b = bbox(0.4, 0.3);
    expect(validateAnchors(profile(b), b).valid).toBe(false); // what used to drop it
    const pipeline = new FaceLandmarkPipeline();
    for (let i = 0; i < 12; i++) {
      expect(pipeline.process(face("t", b, profile(b)), i * 33)).not.toBeNull();
    }
  });

  it("still suppresses geometry no face has", () => {
    const b = bbox(0.4, 0.3);
    const lm = frontal(b);
    const broken: FaceLandmarks = {
      ...lm,
      mouthLeft: { x: lm.mouthLeft.x, y: b.y + 0.2 * b.h },
      mouthRight: { x: lm.mouthRight.x, y: b.y + 0.2 * b.h },
    };
    const pipeline = new FaceLandmarkPipeline();
    expect(pipeline.process(face("t", b, broken), 0)).toBeNull();
  });

  it("trusts the mesh model's faces at any pose and passes their points on", () => {
    const b = bbox(0.4, 0.3);
    const dense = meshPoints(b);
    const pipeline = new FaceLandmarkPipeline();
    let out: DetectedFace | null = null;
    for (let i = 0; i < 4; i++) {
      out = pipeline.process({ ...face("t", b, { ...profile(b), dense }), pose: { yaw: 55, pitch: 0, roll: 0 } }, i * 33);
      expect(out).not.toBeNull();
    }
    expect(out!.landmarks.dense).toHaveLength(478);
    expect(out!.pose).toEqual({ yaw: 55, pitch: 0, roll: 0 });
  });

  it("follows a moving face within two frames and steadies a still one", () => {
    const pipeline = new FaceLandmarkPipeline();
    const still = bbox(0.4, 0.3);
    pipeline.process(face("t", still), 0);
    // Jitter of ±0.002 around a still face is mostly taken out.
    let worst = 0;
    for (let i = 1; i <= 20; i++) {
      const jitter = i % 2 ? 0.002 : -0.002;
      const out = pipeline.process(face("t", { ...still, x: still.x + jitter }), i * 33)!;
      worst = Math.max(worst, Math.abs(out.bbox.x - still.x));
    }
    expect(worst).toBeLessThan(0.0015);
    // A step of two face widths is nearly made up within two frames.
    const moved = bbox(0.8, 0.3);
    pipeline.process(face("t", moved), 21 * 33);
    const out = pipeline.process(face("t", moved), 22 * 33)!;
    expect(Math.abs(out.bbox.x - moved.x)).toBeLessThan(0.1 * Math.abs(moved.x - still.x));
  });
});

describe("TrackIdentities", () => {
  it("keeps a name through a few no-matches and lets it go after several over 3 s", () => {
    const ids = new TrackIdentities();
    ids.matched("t", person("a", 0.9));
    expect(ids.unmatched("t", 0)?.personId).toBe("a");
    expect(ids.unmatched("t", 500)?.personId).toBe("a");
    expect(ids.unmatched("t", 1000)?.personId).toBe("a"); // three, but within 3 s
    expect(ids.unmatched("t", FORGET_AFTER_MS + 10)).toBeNull();
    expect(ids.get("t")).toBeNull();
  });

  it("a match in between starts the count again", () => {
    const ids = new TrackIdentities();
    ids.matched("t", person("a", 0.9));
    ids.unmatched("t", 0);
    ids.unmatched("t", 2000);
    ids.matched("t", person("a", 0.7));
    expect(ids.unmatched("t", 3500)?.personId).toBe("a");
    expect(ids.unmatched("t", 4000)?.personId).toBe("a");
  });

  it("changes to someone else on a stronger match, or on the same one twice running", () => {
    const ids = new TrackIdentities();
    ids.matched("t", person("a", 0.8));
    expect(ids.matched("t", person("b", 0.6)).personId).toBe("a");
    expect(ids.matched("t", person("b", 0.6)).personId).toBe("b");
    expect(ids.matched("t", person("c", 0.9)).personId).toBe("c");
    expect(ids.get("t")?.personId).toBe("c");
  });

  it("forgets tracks no longer followed", () => {
    const ids = new TrackIdentities();
    ids.matched("t1", person("a", 0.8));
    ids.matched("t2", person("b", 0.8));
    ids.retain(new Set(["t2"]));
    expect(ids.get("t1")).toBeNull();
    expect(ids.get("t2")?.personId).toBe("b");
  });

  it("drops a track's name at once when its box is not on the face", () => {
    const ids = new TrackIdentities();
    ids.matched("t1", person("a", 0.99));
    ids.matched("t2", person("b", 0.8));
    ids.forget("t1");
    expect(ids.get("t1")).toBeNull();
    expect(ids.unmatched("t1", 0)).toBeNull();
    expect(ids.get("t2")?.personId).toBe("b");
  });
});

describe("renderableMesh", () => {
  it("draws nothing for a face without the mesh model's points", () => {
    const b = bbox(0.4, 0.3);
    expect(renderableMesh(frontal(b))).toBeNull();
    expect(renderableMesh({ ...frontal(b), dense: meshPoints(b).slice(0, MIN_MESH_POINTS - 1) })).toBeNull();
  });

  it("draws the mesh's lines but none to a point off the face", () => {
    const b = bbox(0.4, 0.3);
    const dense = meshPoints(b);
    const mesh = renderableMesh({ ...frontal(b), dense })!;
    expect(mesh.edges.length).toBeGreaterThan(FACE_OVAL.length - 1);
    dense[1] = { x: 0.95, y: 0.95 }; // the nose tip flung off the face
    const guarded = renderableMesh({ ...frontal(b), dense })!;
    expect(guarded.inside[1]).toBe(false);
    expect(guarded.edges.some(([a, c]) => a === 1 || c === 1)).toBe(false);
  });
});
