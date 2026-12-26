/**
 * Masked faces: the occluded-face rule the console and the edge functions
 * send the matcher (src/lib/occludedFaces.ts and its twin in
 * supabase/functions/_shared/edge.ts).
 *
 * A face the engine finds occluded (a mask, a visor or cap across the eyes)
 * is also matched against masked and visor-cut versions of enrolment photos,
 * at the occluded-face gate for the same false-match rate as the plain
 * floor, never a looser one.
 */
import { describe, expect, it } from "vitest";
import { occludedFloor, occludedRule, occludedSearch, matchedOccluded } from "@/lib/occludedFaces";
import * as shared from "../../supabase/functions/_shared/edge";

// The general profile's numbers (Ayonix SDK calibration.json).
const CAL = {
  mu: 0.01, sd: 0.05, A: 4.2184, B: 6.1676, gate: 0.3391,
  gates: { "1e-3": 0.2424, "1e-4": 0.2939, "1e-5": 0.3391, "1e-6": 0.3764 },
  occ: { gates: { "1e-3": 0.2665, "1e-4": 0.319, "1e-5": 0.365, "1e-6": 0.4008 }, tau: 0.0183, delta: 0 },
};
const OCCLUDED = { index: 0.031, occluded: true };

describe("occludedRule", () => {
  it("reads the engine's rule", () => {
    expect(occludedRule(CAL)).toEqual({ gates: CAL.occ.gates, tau: 0.0183, delta: 0 });
  });

  it("refuses a rule it cannot use", () => {
    expect(occludedRule({ ...CAL, occ: undefined })).toBeNull();
    expect(occludedRule({ ...CAL, occ: { ...CAL.occ, gates: { "1e-5": 0.365 } } })).toBeNull(); // one gate is no curve
    expect(occludedRule({ ...CAL, occ: { ...CAL.occ, gates: { "1e-5": 0.3, "1e-6": 0.2 } } })).toBeNull(); // stricter must be higher
    expect(occludedRule({ ...CAL, occ: { ...CAL.occ, tau: "x" } })).toBeNull();
    expect(occludedRule({ ...CAL, occ: { ...CAL.occ, delta: -1 } })).toBeNull();
    expect(occludedRule(null)).toBeNull();
  });
});

describe("occludedFloor", () => {
  it("is the occluded gate at the plain floor's false-match rate", () => {
    expect(occludedFloor(CAL, 0.3391)).toBeCloseTo(0.365, 6);
    expect(occludedFloor(CAL, 0.3764)).toBeCloseTo(0.4008, 6);
    expect(occludedFloor(CAL, 0.2424)).toBeCloseTo(0.2665, 6);
  });

  it("goes straight between gates and on past them", () => {
    // Between 1e-5 and 1e-6: 29% of the way, on both curves.
    const f = 0.3391 + 0.29 * (0.3764 - 0.3391);
    expect(occludedFloor(CAL, f)).toBeCloseTo(0.365 + 0.29 * (0.4008 - 0.365), 4);
    // Stricter than any gate (a high confidence setting): still stricter on the occluded curve.
    const high = occludedFloor(CAL, 0.42)!;
    expect(high).toBeGreaterThan(0.4008);
  });

  it("is never looser than the plain floor", () => {
    const flat = { ...CAL, occ: { ...CAL.occ, gates: { "1e-3": 0.1, "1e-6": 0.2 } } };
    expect(occludedFloor(flat, 0.3391)).toBe(0.3391);
  });

  it("needs both curves", () => {
    expect(occludedFloor({ ...CAL, gates: undefined }, 0.3391)).toBeNull();
    expect(occludedFloor({ ...CAL, occ: undefined }, 0.3391)).toBeNull();
  });
});

describe("occludedSearch", () => {
  it("asks the matcher for the occluded rule for an occluded face only", () => {
    expect(occludedSearch(CAL, OCCLUDED, 0.3391)).toEqual({ occluded: true, threshold_occ: expect.closeTo(0.365, 6), occ_delta: 0 });
    expect(occludedSearch(CAL, { index: 0.004, occluded: false }, 0.3391)).toBeNull();
    expect(occludedSearch(CAL, undefined, 0.3391)).toBeNull();
    expect(occludedSearch({ ...CAL, occ: undefined }, OCCLUDED, 0.3391)).toBeNull();
  });

  it("tells a match through a masked or visor-cut version", () => {
    expect(matchedOccluded("mask")).toBe(true);
    expect(matchedOccluded("visor")).toBe(true);
    expect(matchedOccluded("photo")).toBe(false);
    expect(matchedOccluded("learned")).toBe(false);
  });
});

describe("the edge functions' copy", () => {
  const cases: Array<[unknown, number]> = [
    [CAL, 0.3391], [CAL, 0.35], [CAL, 0.2], [CAL, 0.45], [CAL, 0.3764],
    [{ ...CAL, occ: { ...CAL.occ, delta: 0.01 } }, 0.36],
    [{ ...CAL, occ: { ...CAL.occ, gates: { "1e-4": 0.3, "1e-5": 0.35 } } }, 0.34],
    [{ ...CAL, occ: undefined }, 0.3391],
  ];

  it("gives the same rule, floor and search", () => {
    for (const [cal, floor] of cases) {
      expect(shared.occludedRule(cal)).toEqual(occludedRule(cal));
      expect(shared.occludedFloor(cal, floor)).toEqual(occludedFloor(cal, floor));
      const mine = occludedSearch(cal, OCCLUDED, floor);
      const theirs = shared.occludedSearch(cal, OCCLUDED, floor);
      expect(theirs === null ? null : { occluded: theirs.p_occluded, threshold_occ: theirs.p_threshold_occ, occ_delta: theirs.p_occ_delta })
        .toEqual(mine);
    }
  });
});
