/**
 * The client half of calibrated confidence for the hosted matcher.
 *
 * Postgres `identify_face` compares raw cosines; the Ayonix engine's raw
 * cosine is not a probability. These pin the conversion both ways, using the
 * calibration the inference server returned for a real probe in testing.
 */
import { describe, it, expect } from "vitest";
import { calibratedConfidence, cosineForConfidence, isCalibration, matchFloor, sameFaceThreshold, type Calibration } from "@/lib/calibration";

// Recorded from the inference server running the real engine: the calibration
// it returned with /extract for LFW Colin_Powell_0002 (general profile), and
// the cosines and confidences its own matcher then reported for that probe.
const probe: Calibration = { mu: -0.000955, sd: 0.044558, A: 4.2184, B: 6.1676, profile: "general" };

describe("calibrated confidence", () => {
  it("reproduces the server's numbers for the true match and the impostors", () => {
    expect(calibratedConfidence(probe, 0.71153)).toBeGreaterThan(0.9999);  // Colin Powell: server 1.000000
    for (const cos of [-0.00458, 0.03244, -0.052, -0.03072, -0.0042]) {
      expect(calibratedConfidence(probe, cos)).toBeLessThan(1e-6);          // the others: server 0.000000
    }
  });

  it("is 0.5 exactly at mu + B·sd", () => {
    expect(calibratedConfidence(probe, probe.mu + probe.B * probe.sd)).toBeCloseTo(0.5, 10);
  });

  it("increases with the cosine", () => {
    let prev = -1;
    for (let cos = -0.2; cos <= 0.9; cos += 0.01) {
      const c = calibratedConfidence(probe, cos);
      expect(c).toBeGreaterThanOrEqual(prev);
      prev = c;
    }
  });
});

describe("cosine floor for a cosine-only matcher", () => {
  it("is the exact inverse of the confidence", () => {
    for (const target of [0.3, 0.48, 0.5, 0.9, 0.99]) {
      expect(calibratedConfidence(probe, cosineForConfidence(probe, target))).toBeCloseTo(target, 9);
    }
  });

  it("lets every match the user's threshold accepts through, and nothing below it", () => {
    const floor = cosineForConfidence(probe, 0.48);
    expect(calibratedConfidence(probe, floor + 1e-6)).toBeGreaterThan(0.48);
    expect(calibratedConfidence(probe, floor - 1e-6)).toBeLessThan(0.48);
  });

  it("stays finite at the extremes instead of returning ±Infinity", () => {
    expect(Number.isFinite(cosineForConfidence(probe, 0))).toBe(true);
    expect(Number.isFinite(cosineForConfidence(probe, 1))).toBe(true);
  });

  it("is a different floor for a different probe — the whole point of per-probe calibration", () => {
    const harder: Calibration = { ...probe, mu: 0.09, sd: 0.06 };
    expect(cosineForConfidence(harder, 0.5)).not.toBeCloseTo(cosineForConfidence(probe, 0.5), 3);
  });
});

describe("isCalibration", () => {
  it("accepts what the server sends", () => {
    expect(isCalibration(probe)).toBe(true);
  });
  it("rejects anything that would divide by zero or produce NaN", () => {
    expect(isCalibration(null)).toBe(false);
    expect(isCalibration({ ...probe, sd: 0 })).toBe(false);
    expect(isCalibration({ ...probe, A: Number.NaN })).toBe(false);
    expect(isCalibration({ mu: 1 })).toBe(false);
  });
});

describe("the engine's 1:1 gate", () => {
  const gated: Calibration = { ...probe, gate: 0.3391 };

  it("is the floor while the confidence threshold asks less of the cosine", () => {
    // 0.48 and even 0.99 ask well under 0.34 of this probe: the gate decides.
    expect(cosineForConfidence(gated, 0.48)).toBeLessThan(0.3391);
    expect(cosineForConfidence(gated, 0.99)).toBeLessThan(0.3391);
    expect(matchFloor(gated, 0.48)).toBe(0.3391);
    expect(matchFloor(gated, 0.99)).toBe(0.3391);
  });

  it("leaves a floor above the gate as it is", () => {
    const strict: Calibration = { ...probe, gate: 0.05 };
    expect(matchFloor(strict, 0.9)).toBeCloseTo(cosineForConfidence(strict, 0.9), 12);
  });

  it("is ignored when the engine did not publish one", () => {
    expect(matchFloor(probe, 0.48)).toBeCloseTo(cosineForConfidence(probe, 0.48), 12);
    expect(matchFloor({ ...probe, gate: Number.NaN }, 0.48)).toBeCloseTo(cosineForConfidence(probe, 0.48), 12);
  });

  it("decides an enrolment set's same-person check when every face has it", () => {
    expect(sameFaceThreshold([gated, gated], 0.65)).toBe(0.3391);
    // Faces from an engine without one, or a mix: the raw-cosine threshold.
    expect(sameFaceThreshold([undefined, undefined], 0.65)).toBe(0.65);
    expect(sameFaceThreshold([gated, undefined], 0.65)).toBe(0.65);
    expect(sameFaceThreshold([], 0.65)).toBe(0.65);
  });
});
