/**
 * The decision that turns the two server responses of a video-verification
 * run into an outcome. A match is reported only when /identify returned one —
 * which it does only past the engine's identity gate — so a stranger reads as
 * "no match" rather than a false high-confidence hit, and a non-face crop
 * (no embedding) reads as "no face".
 */
import { describe, it, expect } from "vitest";
import { outcomeFromIdentify } from "@/lib/videoVerify";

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
});
