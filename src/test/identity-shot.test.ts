/**
 * The webcam's event photo: the face's identity square (head and shoulders),
 * inside the frame, kept as a canvas at up to 480 px, never enlarged.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { identityShot, identitySquare } from "@/lib/identityThumbnail";

afterEach(() => vi.restoreAllMocks());

describe("the identity square", () => {
  it("holds the whole face, with room above it and more below, inside the frame", () => {
    // A 200 x 240 px face in the middle of a 1280 x 720 frame.
    const sq = identitySquare(1280, 720, { x: 0.42, y: 0.3, w: 200 / 1280, h: 240 / 720 })!;
    const face = { x: 0.42 * 1280, y: 0.3 * 720, w: 200, h: 240 };
    expect(sq.sx).toBeLessThanOrEqual(face.x);
    expect(sq.sy).toBeLessThanOrEqual(face.y);
    expect(sq.sx + sq.ss).toBeGreaterThanOrEqual(face.x + face.w);
    expect(sq.sy + sq.ss).toBeGreaterThanOrEqual(face.y + face.h);
    expect(sq.sx).toBeGreaterThanOrEqual(0);
    expect(sq.sy).toBeGreaterThanOrEqual(0);
    expect(sq.sx + sq.ss).toBeLessThanOrEqual(1280);
    expect(sq.sy + sq.ss).toBeLessThanOrEqual(720);
  });

  it("stays inside the frame for a face at its edge", () => {
    const sq = identitySquare(640, 480, { x: 0.85, y: 0.6, w: 0.2, h: 0.35 })!;
    expect(sq.sx + sq.ss).toBeLessThanOrEqual(640);
    expect(sq.sy + sq.ss).toBeLessThanOrEqual(480);
    expect(sq.ss).toBeLessThanOrEqual(480);
  });

  it("is none for an empty frame or face", () => {
    expect(identitySquare(0, 480, { x: 0.4, y: 0.3, w: 0.2, h: 0.3 })).toBeNull();
    expect(identitySquare(640, 480, { x: 0.4, y: 0.3, w: 0, h: 0 })).toBeNull();
  });
});

describe("the identity shot", () => {
  /** A canvas source of the given size, and what was drawn from it. */
  function frame(w: number, h: number) {
    const draws: number[][] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
      drawImage: (_src: unknown, ...args: number[]) => draws.push(args),
    })) as never);
    const source = document.createElement("canvas");
    source.width = w;
    source.height = h;
    return { source, draws };
  }

  it("keeps a large face's square at 480 px", () => {
    const { source, draws } = frame(1920, 1080);
    const shot = identityShot(source, { x: 0.4, y: 0.2, w: 0.15, h: 0.35 })!;
    expect([shot.width, shot.height]).toEqual([480, 480]);
    const sq = identitySquare(1920, 1080, { x: 0.4, y: 0.2, w: 0.15, h: 0.35 })!;
    expect(draws[0]).toEqual([sq.sx, sq.sy, sq.ss, sq.ss, 0, 0, 480, 480]);
  });

  it("never enlarges a small face's square", () => {
    const { source } = frame(640, 480);
    const box = { x: 0.45, y: 0.4, w: 0.08, h: 0.12 };
    const shot = identityShot(source, box)!;
    const sq = identitySquare(640, 480, box)!;
    expect(sq.ss).toBeLessThan(480);
    expect(shot.width).toBe(sq.ss);
  });
});
