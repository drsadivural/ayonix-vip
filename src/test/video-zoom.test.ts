import { describe, expect, it } from "vitest";
import { centredOn, easeTo, faceNear, MAX_ZOOM, panBy, wheelFactor, WHOLE, zoomAt, zoomedMapping, zoomForFace } from "@/lib/videoZoom";

const wheel = (deltaY: number, more = {}) => ({ deltaY, deltaMode: 0, ctrlKey: false, ...more });

describe("zooming into the video", () => {
  it("keeps the point under the mouse where it is", () => {
    const v = zoomAt(zoomAt(WHOLE, 2, 0.3, 0.6), 1.5, 0.4, 0.5);
    const before = zoomAt(WHOLE, 2, 0.3, 0.6);
    // The picture's point at (0.4, 0.5), before and after.
    expect((0.4 - v.x) / v.s).toBeCloseTo((0.4 - before.x) / before.s);
    expect((0.5 - v.y) / v.s).toBeCloseTo((0.5 - before.y) / before.s);
  });

  it("never shows past the picture's edges, nor less than all of it", () => {
    const v = panBy(zoomAt(WHOLE, 3, 0.5, 0.5), 9, -9);
    expect(v).toEqual({ s: 3, x: 0, y: -2 });
    expect(zoomAt(v, 0.01, 0.5, 0.5)).toEqual(WHOLE);
    expect(zoomAt(v, 1000, 0.5, 0.5).s).toBe(MAX_ZOOM);
    expect(centredOn(4, 0.01, 0.5)).toEqual({ s: 4, x: 0, y: -1.5 });
  });

  it("zooms in when the wheel turns away, and by a bounded step", () => {
    expect(wheelFactor(wheel(-100))).toBeGreaterThan(1);
    expect(wheelFactor(wheel(100))).toBeLessThan(1);
    expect(wheelFactor(wheel(-5000))).toBeLessThan(1.6);
    expect(wheelFactor(wheel(-3, { deltaMode: 1 }))).toBeCloseTo(wheelFactor(wheel(-99)));
  });

  it("zooms closer for a smaller face", () => {
    expect(zoomForFace(0.05)).toBeCloseTo(7);
    expect(zoomForFace(0.001)).toBe(MAX_ZOOM);
    expect(zoomForFace(0.9)).toBe(2.5);
  });

  it("gets where it is going", () => {
    const goal = zoomAt(WHOLE, 4, 0.2, 0.2);
    let v = WHOLE;
    for (let i = 0; i < 60; i++) v = easeTo(v, goal, 1 / 60);
    expect(v).toBe(goal);
  });

  it("draws a box where the zoomed picture has it", () => {
    const m = { scale: 0.5, offsetX: 0, offsetY: 10, displayW: 640, displayH: 340 };
    const v = zoomAt(WHOLE, 2, 1, 1);
    const z = zoomedMapping(m, v, 640, 360);
    // The point at the pointer (the far corner) stays there.
    expect(1280 * z.scale + z.offsetX).toBeCloseTo(640);
    expect(z.scale).toBe(1);
    expect(z.offsetY).toBe(10 * 2 - 360);
  });

  it("knows the face the mouse is on, or right beside", () => {
    const faces = [{ id: "a", box: { x: 100, y: 100, width: 20, height: 20 } }, { id: "b", box: { x: 125, y: 100, width: 20, height: 20 } }];
    expect(faceNear(faces, 110, 110)?.id).toBe("a");
    expect(faceNear(faces, 124, 110)?.id).toBe("b");
    expect(faceNear(faces, 300, 300)).toBeNull();
  });
});
