import { describe, it, expect } from "vitest";
import { encodeFrame, decodeFrame } from "../src/frame";

describe("frame envelope", () => {
  it("round-trips header + JPEG payload", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const buf = encodeFrame({ ts_ms: 1_700_000_000_000 & 0xffffffff, seq: 42, fps: 15, codec: "mjpeg" }, jpeg);
    const out = decodeFrame(buf);
    expect(out.seq).toBe(42);
    expect(out.fps).toBe(15);
    expect(out.codec).toBe("mjpeg");
    expect(Array.from(out.payload)).toEqual(Array.from(jpeg));
  });

  it("matches the gateway's Python `_frame_envelope` byte layout (golden)", () => {
    // Gateway encoder: struct.pack("<IIHH", ts_ms, seq, fps, len(codec)) + codec + jpeg
    // Pin a known input → byte sequence.
    const jpeg = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    const buf = encodeFrame({ ts_ms: 0x01020304, seq: 0x05060708, fps: 0x0a0b, codec: "mjpeg" }, jpeg);
    // Header: 04 03 02 01 | 08 07 06 05 | 0b 0a | 05 00 | "mjpeg" | 01 02 03 04
    const expected = new Uint8Array([
      0x04, 0x03, 0x02, 0x01,
      0x08, 0x07, 0x06, 0x05,
      0x0b, 0x0a,
      0x05, 0x00,
      0x6d, 0x6a, 0x70, 0x65, 0x67,
      0x01, 0x02, 0x03, 0x04,
    ]);
    expect(Array.from(buf)).toEqual(Array.from(expected));
  });

  it("rejects truncated buffers", () => {
    expect(() => decodeFrame(new Uint8Array(5))).toThrow();
    // Header says codec_len=10 but bytes are missing.
    const tooShort = encodeFrame({ ts_ms: 0, seq: 0, fps: 0, codec: "mjpeg" }, new Uint8Array());
    expect(() => decodeFrame(tooShort.subarray(0, 13))).toThrow();
  });
});