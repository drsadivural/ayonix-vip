import { describe, expect, it, vi } from "vitest";
import { recordingFormat, savedName, savedSize, withDuration } from "@/lib/videoExport";
import { shotsOf, wantsShot, type FaceTrack } from "@/lib/videoFaceTracks";

describe("saving the processed video", () => {
  it("makes MP4 where the browser can, else WebM, else says it cannot", () => {
    expect(recordingFormat(() => true)).toMatch(/^video\/mp4/);
    expect(recordingFormat((t) => t.includes("webm"))).toMatch(/^video\/webm/);
    expect(recordingFormat(() => false)).toBeNull();
    expect(recordingFormat()).toBeNull();
  });

  it("keeps the size, but even and no longer than 1920", () => {
    expect(savedSize(1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(savedSize(2160, 3840)).toEqual({ width: 1080, height: 1920 });
    expect(savedSize(853, 481)).toEqual({ width: 854, height: 482 });
  });

  it("names the file after the video", () => {
    expect(savedName("my.street.mov", "video/mp4")).toBe("my.street-processed.mp4");
    expect(savedName("clip.mp4", "video/webm")).toBe("clip-processed.webm");
  });
});

describe("a recorded WebM's length", () => {
  const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
  const head = "1a45dfa3804286810118538067" + "01ffffffffffffff" + "1549a966" + "87" + "2ad7b1830f4240" + "1654ae6b80";
  // jsdom's blobs cannot be read back: a stand-in that can.
  const blob = (hex: string) => {
    const b = bytes(hex);
    return { size: b.length, type: "video/webm", slice: (a: number, z = b.length) => ({ arrayBuffer: async () => b.slice(a, z).buffer }) } as unknown as Blob;
  };
  it("is written into it, and nothing else is touched", async () => {
    const made: unknown[][] = [];
    vi.stubGlobal("Blob", class { constructor(parts: unknown[]) { made.push(parts); } });
    await withDuration(blob(head), 2);
    vi.unstubAllGlobals();
    const [before, size, info, duration] = made[0] as Uint8Array[];
    expect([...before.slice(-4)]).toEqual([0x15, 0x49, 0xa9, 0x66]);
    expect(size[0]).toBe(0x80 + 7 + 11);
    expect(info).toHaveLength(7);
    expect(new DataView(duration.buffer).getFloat64(3)).toBe(2000);
  });
  it("is left alone where the file is not as expected", async () => {
    const other = blob("0000002466747970");
    expect(await withDuration(other, 2)).toBe(other);
  });
});

describe("the pictures kept of a face", () => {
  it("are spread over the time it is followed, not one for every look", () => {
    const shots: { t: number; url: string }[] = [];
    for (let t = 0; t < 3600; t += 0.1) if (wantsShot(shots, t)) shots.push({ t, url: `${t}` });
    expect(shots[1].t - shots[0].t).toBeCloseTo(0.5);
    expect(shots.length).toBeGreaterThan(50);
    expect(shots.length).toBeLessThan(200);
  });

  it("are listed in the order of the video, over all of a person's tracks", () => {
    const tracks = new Map([
      ["a", { shots: [{ t: 4, url: "a4" }] }],
      ["b", { shots: [{ t: 1, url: "b1" }, { t: 6, url: "b6" }] }],
    ]) as unknown as Map<string, FaceTrack>;
    expect(shotsOf({ trackIds: ["a", "b"] }, tracks).map((s) => s.url)).toEqual(["b1", "a4", "b6"]);
  });
});
