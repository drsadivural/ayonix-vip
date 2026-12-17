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
  float32ToBase64,
  formatCode,
  generateDeviceKey,
  matchFloor,
  normalizeCode,
  parseEmbedding,
  pickKind,
  pickPlatform,
  pickRole,
  randomCode,
  reportedConfidence,
} from "../../supabase/functions/_shared/edge";
import { matchFloor as consoleFloor, type Calibration } from "@/lib/calibration";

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
