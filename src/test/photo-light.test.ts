/**
 * Dark event photos, lifted for viewing: the face's tones are measured, a
 * curve brings a dark face's middle tone up (a lit face is left alone), and
 * the lifted photo is made from it. The stored photo is never changed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyCurve, brightenPhoto, DARK_MID, lightCurve, lightStats, MAX_GAIN, TARGET_MID } from "@/lib/photoLight";

/** RGBA pixels of a w x h grey picture: `face(i)` inside the middle box (where the face is), `around` outside. */
function picture(w: number, h: number, face: (i: number) => number, around: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  let k = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inFace = x >= w * 0.25 && x < w * 0.75 && y >= h * 0.2 && y < h * 0.7;
      const v = inFace ? face(k++) : around;
      data.set([v, v, v, 255], (y * w + x) * 4);
    }
  }
  return data;
}

describe("the tones of a photo", () => {
  it("are the face's, in the middle of the picture, unless the whole is asked for", () => {
    const data = picture(100, 100, () => 200, 0);
    expect(lightStats(data, 100, 100).mid).toBe(200);
    expect(lightStats(data, 100, 100, true).mid).toBe(0); // three quarters of it is black
  });

  it("are the darkest, middle and brightest of them", () => {
    const data = picture(100, 100, (i) => Math.floor((i / 2500) * 256), 0);
    const s = lightStats(data, 100, 100);
    expect(s.low).toBeLessThanOrEqual(3);
    expect(s.mid).toBeGreaterThanOrEqual(126);
    expect(s.mid).toBeLessThanOrEqual(129);
    expect(s.high).toBeGreaterThanOrEqual(252);
  });

  it("weigh green most and blue least, as the eye does", () => {
    const one = (r: number, g: number, b: number) => lightStats(new Uint8ClampedArray([r, g, b, 255]), 1, 1, true).mid;
    expect(one(0, 255, 0)).toBe(149);
    expect(one(255, 0, 0)).toBe(76);
    expect(one(0, 0, 255)).toBe(28);
    expect(one(255, 255, 255)).toBe(255);
  });
});

describe("the curve", () => {
  it("leaves a lit face alone", () => {
    expect(lightCurve({ low: 10, mid: 110, high: 230 })).toBeNull();
    expect(lightCurve({ low: 0, mid: DARK_MID, high: 200 })).toBeNull();
  });

  it("does not lift a picture with no light in it: there is only noise", () => {
    expect(lightCurve({ low: 0, mid: 3, high: 8 })).toBeNull();
  });

  it("brings a dark face's middle tone up, between its own darkest and brightest tones", () => {
    // The webcam photos measured on the server: the face's middle tone about 22.
    const lut = lightCurve({ low: 4, mid: 22, high: 60 })!;
    expect(lut).not.toBeNull();
    expect(lut[4]).toBe(0);
    expect(lut[60]).toBe(255);
    expect(lut[255]).toBe(255);
    expect(Math.abs(lut[22] - TARGET_MID * 255)).toBeLessThanOrEqual(3);
    for (let v = 1; v < 256; v++) expect(lut[v]).toBeGreaterThanOrEqual(lut[v - 1]);
  });

  it("gives a flat, grey face its contrast back", () => {
    const lut = lightCurve({ low: 90, mid: 110, high: 130 })!;
    expect(lut[90]).toBe(0);
    expect(lut[130]).toBe(255);
  });

  it("multiplies a tone at most MAX_GAIN times", () => {
    const lut = lightCurve({ low: 0, mid: 5, high: 12 })!;
    // The brightest tone stays below white: stretching it all the way would magnify the noise.
    expect(lut[12]).toBeLessThan(255);
    expect(lut[Math.ceil(255 / MAX_GAIN)]).toBe(255);
  });

  it("is applied to the colours, not to the transparency", () => {
    const data = new Uint8ClampedArray([22, 30, 10, 128]);
    const lut = lightCurve({ low: 4, mid: 22, high: 60 })!;
    applyCurve(data, lut);
    expect(Array.from(data)).toEqual([lut[22], lut[30], lut[10], 128]);
  });
});

describe("the lifted photo", () => {
  const original = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "toBlob");
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (original) Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", original);
  });

  /** The browser's image loading and canvas, as far as brightenPhoto uses them. */
  function stubBrowser(pixels: Uint8ClampedArray | null, w = 100, h = 100, opts: { readable?: boolean } = {}) {
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = w;
      naturalHeight = h;
      crossOrigin = "";
      set src(_: string) {
        setTimeout(() => (pixels ? this.onload?.() : this.onerror?.()), 0);
      }
    }
    vi.stubGlobal("Image", FakeImage);
    const put: Uint8ClampedArray[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
      drawImage: () => {},
      getImageData: () => {
        if (opts.readable === false) throw new DOMException("The canvas has been tainted", "SecurityError");
        return { data: new Uint8ClampedArray(pixels!), width: w, height: h };
      },
      putImageData: (d: { data: Uint8ClampedArray }) => put.push(d.data),
    })) as never);
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      configurable: true,
      value: (done: (b: Blob | null) => void) => done(new Blob(["jpeg"], { type: "image/jpeg" })),
    });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:lifted") }));
    return put;
  }

  it("is made for a dark face: its middle tone brought up", async () => {
    const put = stubBrowser(picture(100, 100, (i) => 10 + (i % 25), 6));
    expect(await brightenPhoto("https://frs.test/dark.jpg")).toEqual({ url: "blob:lifted", nearlyBlack: false });
    expect(put).toHaveLength(1);
    const after = lightStats(put[0], 100, 100);
    expect(after.mid).toBeGreaterThan(90);
  });

  it("is not made for a lit face", async () => {
    const put = stubBrowser(picture(100, 100, (i) => 90 + (i % 120), 60));
    expect(await brightenPhoto("https://frs.test/lit.jpg")).toBeNull();
    expect(put).toHaveLength(0);
  });

  it("says so when almost no light reached the camera", async () => {
    stubBrowser(picture(100, 100, () => 3, 2));
    expect(await brightenPhoto("https://frs.test/black.jpg")).toEqual({ url: null, nearlyBlack: true });
  });

  it("is not made when the photo cannot be read or loaded: the original is shown", async () => {
    stubBrowser(picture(100, 100, () => 20, 10), 100, 100, { readable: false });
    expect(await brightenPhoto("https://elsewhere.test/dark.jpg")).toBeNull();
    stubBrowser(null);
    expect(await brightenPhoto("https://frs.test/expired.jpg")).toBeNull();
  });
});
