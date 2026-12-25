/**
 * The decision that turns the two server responses of a video-verification
 * run into an outcome. A match is reported only when /identify returned one —
 * which it does only past the engine's identity gate — so a stranger reads as
 * "no match" rather than a false high-confidence hit, and a non-face crop
 * (no embedding) reads as "no face".
 */
import { describe, it, expect } from "vitest";
import { matcherThreshold, outcomeFromIdentify } from "@/lib/videoVerify";
import { calibratedConfidence, cosineForConfidence, type Calibration } from "@/lib/calibration";

/**
 * A realistic Ayonix probe: 0.48 confidence asks a cosine of ~0.24 and 0.99
 * only ~0.28, while the engine's 1e-5 gate is 0.339 — the saturation that
 * let a stranger read 99%.
 */
const CAL: Calibration = { mu: 0.1, sd: 0.04, A: 4.675, B: 3.5171, gate: 0.3391 };

describe("matcherThreshold", () => {
  it("sends the confidence itself to the offline matcher, which gates on the server", () => {
    expect(matcherThreshold({ online: false, cal: CAL }, 0.48)).toBe(0.48);
  });

  it("never sends the online matcher a cosine below the engine's gate", () => {
    // The confidence alone asks for ~0.24, where a stranger at 0.28 reads 99%.
    expect(cosineForConfidence(CAL, 0.48)).toBeLessThan(0.3);
    expect(calibratedConfidence(CAL, 0.28)).toBeGreaterThan(0.98);
    // The floor sent is the gate, so that stranger is not returned at all.
    expect(matcherThreshold({ online: true, cal: CAL }, 0.48)).toBeCloseTo(0.3391, 4);
  });

  it("uses the confidence's own cosine online when that is above the gate", () => {
    const lowGate: Calibration = { ...CAL, gate: 0.2 };
    expect(matcherThreshold({ online: true, cal: lowGate }, 0.48)).toBeCloseTo(cosineForConfidence(lowGate, 0.48), 6);
  });

  it("keeps the threshold as it is online for an engine without calibration", () => {
    expect(matcherThreshold({ online: true, cal: null }, 0.48)).toBe(0.48);
  });
});

describe("outcomeFromIdentify", () => {
  const embedding = Array.from({ length: 8 }, (_, i) => i / 8);

  it("reports a match when the server returned a top match", () => {
    const out = outcomeFromIdentify(
      { embedding, no_face: false },
      { top_match: { person_id: "p1", display_name: "Alice", confidence: 0.94, cosine: 0.52, tags: ["VIP"] } },
    );
    expect(out.status).toBe("match");
    expect(out.match?.name).toBe("Alice");
    expect(out.match?.confidence).toBeCloseTo(0.94);
    expect(out.match?.cosine).toBeCloseTo(0.52);
    expect(out.match?.tags).toEqual(["VIP"]);
  });

  it("reports no match when identify returned nothing (below the gate)", () => {
    const out = outcomeFromIdentify({ embedding, no_face: false }, { top_match: null, matches: [] });
    expect(out.status).toBe("nomatch");
    expect(out.match).toBeUndefined();
  });

  it("reports no match when the top match carries no person id", () => {
    const out = outcomeFromIdentify({ embedding, no_face: false }, { top_match: { confidence: 0.9 } });
    expect(out.status).toBe("nomatch");
  });

  it("reports no face when the server found none in the crop", () => {
    expect(outcomeFromIdentify({ embedding: null, no_face: true }, { top_match: null }).status).toBe("noface");
    expect(outcomeFromIdentify({ no_face: true }, null).status).toBe("noface");
    expect(outcomeFromIdentify({ embedding: [], no_face: false }, null).status).toBe("noface");
    expect(outcomeFromIdentify(null, null).status).toBe("noface");
  });

  it("defaults a missing name and tags without throwing", () => {
    const out = outcomeFromIdentify({ embedding }, { top_match: { person_id: "p2", confidence: 0.6 } });
    expect(out.status).toBe("match");
    expect(out.match?.name).toBe("Unknown");
    expect(out.match?.cosine).toBeNull();
    expect(out.match?.tags).toEqual([]);
  });

  it("online, reads identify_face's raw cosine back as calibrated confidence", () => {
    const out = outcomeFromIdentify(
      { embedding },
      { top_match: { person_id: "p3", display_name: "Bea", confidence: 0.42 } },
      { online: true, cal: CAL },
    );
    expect(out.status).toBe("match");
    expect(out.match?.cosine).toBeCloseTo(0.42, 6);
    expect(out.match?.confidence).toBeCloseTo(calibratedConfidence(CAL, 0.42), 6);
  });

  it("online without calibration, shows the raw cosine as the score", () => {
    const out = outcomeFromIdentify(
      { embedding },
      { top_match: { person_id: "p4", display_name: "Cy", confidence: 0.55 } },
      { online: true, cal: null },
    );
    expect(out.match?.confidence).toBeCloseTo(0.55, 6);
    expect(out.match?.cosine).toBeCloseTo(0.55, 6);
  });
});
