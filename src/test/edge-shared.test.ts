/**
 * The server's edge-device helpers (supabase/functions/_shared/edge.ts):
 * connection codes and keys, and the match rule, which must agree with the
 * console's (src/lib/calibration.ts) and the device's
 * (gateway/service/edge/matching.py).
 */
import { describe, expect, it } from "vitest";
import {
  DEVICE_KEY_RE,
  base64ToFloat32,
  edgeCameraStatuses,
  enrolmentAgreement,
  faceViews,
  float32ToBase64,
  formatCode,
  gateAt,
  generateDeviceKey,
  learnDecision,
  matchFloor,
  networkWeights,
  normalizeCode,
  parseEmbedding,
  pickKind,
  pickPlatform,
  pickRole,
  randomCode,
  reportedConfidence,
  updateRule,
} from "../../supabase/functions/_shared/edge";
import { calibratedConfidence as consoleConfidence, matchFloor as consoleFloor, type Calibration } from "@/lib/calibration";

const CAL = { mu: 0.02, sd: 0.04, A: 4.2184, B: 6.1676, gate: 0.3391 };

describe("connection codes and keys", () => {
  it("makes codes from the unambiguous alphabet, evenly", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 400; i++) {
      const c = randomCode(12);
      expect(c).toMatch(/^[A-HJ-KM-NP-Z2-9]{12}$/);
      expect(c).not.toMatch(/[01ILO]/);
      for (const ch of c) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    expect(counts.size).toBe(31);
  });

  it("rejects bytes that would favour some symbols", () => {
    // 248 and above are rejected (31 * 8 = 248); 0 maps to the first symbol.
    const bytes = [255, 250, 248, 0, 31, 62];
    let i = 0;
    const code = randomCode(3, (n) => Uint8Array.from({ length: n }, () => bytes[i++ % bytes.length]));
    expect(code).toHaveLength(3);
    expect(new Set(code).size).toBe(1);
  });

  it("formats and reads back a code as typed", () => {
    expect(formatCode("QKYWSGGR3UW7")).toBe("QKYW-SGGR-3UW7");
    expect(normalizeCode(" qkyw-sggr 3uw7 ")).toBe("QKYWSGGR3UW7");
  });

  it("makes keys the device and the server both accept", () => {
    const key = generateDeviceKey();
    expect(key).toMatch(DEVICE_KEY_RE);
    expect(key).toHaveLength(4 + 43);
    expect(generateDeviceKey()).not.toBe(key);
  });

  it("reads kinds, systems and roles", () => {
    expect(pickKind("bogus", "nvr")).toBe("nvr");
    expect(pickPlatform("Darwin")).toBe("macos");
    expect(pickPlatform("Windows_NT")).toBe("windows");
    expect(pickPlatform(undefined, "Linux")).toBe("linux");
    expect(pickRole("recognition")).toBe("recognition");
    expect(pickRole("matching")).toBeNull();
  });
});

describe("the match rule", () => {
  it("is the console's: the confidence's cosine, never below the engine's gate", () => {
    for (const confidence of [0.48, 0.9, 0.99, 0.999]) {
      expect(matchFloor(CAL, confidence, 0.48)).toBeCloseTo(consoleFloor(CAL as Calibration, confidence), 10);
    }
    expect(matchFloor(CAL, 0.48, 0.48)).toBeCloseTo(0.3391, 10);
  });

  it("uses the plain threshold for an engine that does not calibrate", () => {
    expect(matchFloor(null, 0.9, 0.48)).toBe(0.48);
    expect(reportedConfidence(null, 0.61)).toBe(0.61);
    expect(reportedConfidence(CAL, 0.5)).toBeGreaterThan(0.99);
  });
});

describe("templates on the wire", () => {
  it("round-trips float32 templates as base64", () => {
    const v = Array.from({ length: 1536 }, (_, i) => Math.sin(i) / 7);
    const back = base64ToFloat32(float32ToBase64(v));
    expect(back).toHaveLength(1536);
    back.forEach((x, i) => expect(x).toBeCloseTo(v[i], 6));
    expect(parseEmbedding(float32ToBase64(v))).toHaveLength(1536);
  });

  it("refuses what is not a template", () => {
    expect(parseEmbedding([1, 2, 3])).toBeNull();
    expect(parseEmbedding(Array(128).fill(Number.NaN))).toBeNull();
    expect(parseEmbedding("not base64!")).toBeNull();
    expect(parseEmbedding({})).toBeNull();
  });
});

describe("camera status from a device's heartbeat", () => {
  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

  it("is online while the device reads the stream, an error when it cannot, and unchanged in between", () => {
    expect(
      edgeCameraStatuses({
        cameras: { [A]: { state: "running", fps: 4.7 }, [B]: { state: "error", last_error: "x" }, [C]: { state: "connecting" } },
      }),
    ).toEqual({ online: [A], error: [B] });
  });

  it("ignores what is not a camera's id or stats", () => {
    expect(edgeCameraStatuses({ cameras: { "1; drop table": { state: "running" }, [A]: null } })).toEqual({ online: [], error: [] });
    expect(edgeCameraStatuses(null)).toEqual({ online: [], error: [] });
    expect(edgeCameraStatuses({ cameras: [{ state: "running" }] })).toEqual({ online: [], error: [] });
  });
});

describe("several views of a face", () => {
  const ok = (x: unknown) => (typeof x === "string" && /^[A-Za-z0-9+/=]+$/.test(x) ? x : null);

  it("takes the photo then the other views, each with how good the device judged it", () => {
    const v = faceViews({
      image: "AAAA", more_images: ["BBBB", "not base64!", "CCCC", "DDDD", "EEEE"],
      views: [{ quality: 0.9, sharpness: 2.1, yaw: 0.05 }, { quality: 0.6 }, { quality: 0.5 }, { quality: 0.02 }, {}],
    }, ok);
    expect(v.images).toEqual(["AAAA", "BBBB", "CCCC", "DDDD"]);
    expect(v.weights).toEqual([0.9, 0.6, 0.05, 1]);
    expect(v.meta[0]).toEqual({ quality: 0.9, sharpness: 2.1, yaw: 0.05 });
  });

  it("reads an older device's single photo as one view", () => {
    expect(faceViews({ image: "AAAA", quality: 0.7 }, ok)).toEqual({ images: ["AAAA"], weights: [1], meta: [{}] });
  });
});

describe("learning from sure matches", () => {
  const ENGINE = { ...CAL, mu: 0.01, sd: 0.05, gates: { "1e-3": 0.2424, "1e-5": 0.3391, "1e-6": 0.3764 }, update: { K: 3, shift: 0.0524 } };
  const POLICY = { fmr: "1e-6", confidence: 0.9, margin: 0.06 };

  it("reads the engine's update rule and gates", () => {
    expect(updateRule(ENGINE)).toEqual({ K: 3, shift: 0.0524 });
    expect(updateRule({ ...ENGINE, update: { K: 0, shift: 0.05 } })).toBeNull();
    expect(updateRule(CAL)).toBeNull();
    expect(gateAt(ENGINE, "1e-6")).toBe(0.3764);
    expect(gateAt(ENGINE, "1e-9")).toBeNull();
  });

  it("learns a match past the stricter gate, sure and clear of everyone else, anchored to the enrolment photo", () => {
    expect(learnDecision(ENGINE, 0.45, null, POLICY)).toEqual({ learn: true, keep: 3, shift: 0.0524, minCard: 0.3764 });
    expect(learnDecision(ENGINE, 0.45, 0.30, POLICY).learn).toBe(true);
  });

  it("does not learn what only just matched, what is not sure, or what another person came close to", () => {
    expect(learnDecision(ENGINE, 0.36, null, POLICY)).toEqual({ learn: false, reason: "not past the stricter gate" });
    expect(learnDecision(ENGINE, 0.38, null, { ...POLICY, confidence: 0.95 })).toEqual({ learn: false, reason: "not sure enough" });
    expect(learnDecision(ENGINE, 0.45, 0.41, POLICY)).toEqual({ learn: false, reason: "another person is too close" });
  });

  it("asks the enrolment photo itself to pass the strict gate, so look-alikes cannot walk a template to someone else", () => {
    // Seen: a child's camera face learned into another child's template at
    // the loose 1e-3 gate (0.2424) moved the template 0.41 -> 0.78 towards them.
    const d = learnDecision(ENGINE, 0.45, null, POLICY);
    expect(d.learn && d.minCard).toBe(gateAt(ENGINE, "1e-6"));
  });

  it("never learns for an engine without the rule (ArcFace, the video profile)", () => {
    expect(learnDecision(null, 0.9, null, POLICY).learn).toBe(false);
    expect(learnDecision(CAL, 0.9, null, POLICY).learn).toBe(false);
  });

  it("knows how a template divides between the engine's networks", () => {
    expect(networkWeights([[512, 0.7071], [512, 0.5], [512, 0.5]], "ayonix-frs-003", 1536)).toEqual([0.7071, 0.5, 0.5]);
    expect(networkWeights(undefined, "ayonix-frs-003", 1536)).toEqual([1]);     // none published: one whole
    expect(networkWeights(undefined, "arcface-v1.0", 512)).toEqual([1]);
    expect(networkWeights([[500, 0.7], [1036, 0.7]], "x", 1536)).toBeNull();
  });
});

describe("scores on the engine's 1:1 scale", () => {
  // The engine's published gates and a probe whose cohort scores spread little
  // (sd 0.048): on the 1:N scale a cosine just past the 1e-5 gate read 99.5%.
  const PROBE = {
    mu: -0.007, sd: 0.048, A: 1.5, B: 3, gate: 0.3391,
    gates: { "1e-3": 0.2424, "1e-4": 0.2939, "1e-5": 0.3391, "1e-6": 0.3764 },
  };

  it("reads 50% at the 1-in-100,000 gate and about 91% ten times rarer", () => {
    expect(reportedConfidence(PROBE, 0.3391)).toBeCloseTo(0.5, 6);
    expect(reportedConfidence(PROBE, 0.3764)).toBeCloseTo(10 / 11, 6);
    expect(reportedConfidence(PROBE, 0.2939)).toBeCloseTo(1 / 11, 6);
  });

  it("no longer calls a cosine just past the gate a sure match", () => {
    expect(reportedConfidence(PROBE, 0.347)).toBeGreaterThan(0.55);
    expect(reportedConfidence(PROBE, 0.347)).toBeLessThan(0.7);
  });

  it("keeps the threshold and the score in step, as the console does", () => {
    for (const cos of [0.2, 0.31, 0.35, 0.4, 0.45]) {
      expect(reportedConfidence(PROBE, cos)).toBeCloseTo(consoleConfidence(PROBE as Calibration, cos), 10);
    }
    for (const p of [0.48, 0.5, 0.9, 0.99]) {
      expect(matchFloor(PROBE, p, 0.48)).toBeCloseTo(consoleFloor(PROBE as Calibration, p), 10);
      expect(reportedConfidence(PROBE, Math.max(matchFloor(PROBE, p, 0.48), 0))).toBeGreaterThanOrEqual(Math.min(p, 0.5) - 1e-9);
    }
    expect(matchFloor(PROBE, 0.9, 0.48)).toBeCloseTo(0.3747, 3);
  });
});

describe("adding a face to someone enrolled", () => {
  const CAL_G = { mu: 0, sd: 0.05, A: 1.5, B: 3, gates: { "1e-3": 0.2424, "1e-5": 0.3391, "1e-6": 0.3764 } };
  const unit = (angle: number) => {
    const v = new Array(64).fill(0);
    v[0] = Math.cos(angle);
    v[1] = Math.sin(angle);
    return v;
  };

  it("accepts the face when it reaches the 1:1 gate against one of their photos", () => {
    const a = enrolmentAgreement(CAL_G, unit(0), [unit(Math.acos(0.12)), unit(Math.acos(0.5))]);
    expect(a?.agrees).toBe(true);
    expect(a?.best).toBeCloseTo(0.5, 6);
  });

  it("refuses a different person: Atlas's camera photo was 0.12 alike with his own", () => {
    const a = enrolmentAgreement(CAL_G, unit(0), [unit(Math.acos(0.121))]);
    expect(a).toEqual({ best: expect.closeTo(0.121, 6), gate: 0.3391, agrees: false });
  });

  it("has nothing to say without photos of the same engine or without a gate", () => {
    expect(enrolmentAgreement(CAL_G, unit(0), [])).toBeNull();
    expect(enrolmentAgreement(CAL_G, unit(0), [[1, 0, 0]])).toBeNull();
    expect(enrolmentAgreement(null, unit(0), [unit(0)])).toBeNull();
  });
});
