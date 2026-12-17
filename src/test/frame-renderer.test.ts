/**
 * Live view drawing (src/lib/frameRenderer.ts): one decode at a time, always
 * of the newest frame, drawn on the screen's refresh. What it prevents: the
 * picture stepping back (decodes finishing out of order) and falling behind
 * (decodes queuing up when the browser cannot keep up).
 */
import { describe, expect, it, vi } from "vitest";
import { LatestFrameRenderer, type LiveFrame } from "@/lib/frameRenderer";

interface Img {
  width: number;
  height: number;
  close: ReturnType<typeof vi.fn>;
}

function harness(opts: { hidden?: () => boolean; fail?: (n: number) => boolean } = {}) {
  const decodes: { resolve: (img: Img) => void; reject: (e: unknown) => void; n: number }[] = [];
  const refreshes: (() => void)[] = [];
  const drawn: { seq: number; img: Img }[] = [];
  const renderer = new LatestFrameRenderer<Img>((img, frame) => drawn.push({ seq: frame.seq, img }), {
    decode: () =>
      new Promise<Img>((resolve, reject) => {
        decodes.push({ resolve, reject, n: decodes.length });
      }),
    schedule: (cb) => refreshes.push(cb),
    hidden: opts.hidden ?? (() => false),
  });
  const frame = (seq: number): LiveFrame => ({ seq, tsMs: 0, jpeg: new Uint8Array([0xff, 0xd8, seq]), faces: null });
  const img = (): Img => ({ width: 2, height: 2, close: vi.fn() });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const refresh = () => refreshes.splice(0).forEach((cb) => cb());
  return { renderer, decodes, drawn, frame, img, settle, refresh };
}

describe("live view drawing", () => {
  it("decodes one frame at a time, and next the newest of those that came meanwhile", async () => {
    const h = harness();
    h.renderer.push(h.frame(1));
    expect(h.decodes).toHaveLength(1);
    for (const seq of [2, 3, 4]) h.renderer.push(h.frame(seq)); // the camera goes on
    expect(h.decodes).toHaveLength(1);                           // still one decode

    h.decodes[0].resolve(h.img());
    await h.settle();
    h.refresh();
    expect(h.drawn.map((d) => d.seq)).toEqual([1]);
    expect(h.decodes).toHaveLength(2);                           // the next decode is of 4, not 2

    h.decodes[1].resolve(h.img());
    await h.settle();
    h.refresh();
    expect(h.drawn.map((d) => d.seq)).toEqual([1, 4]);
    expect(h.renderer.skipped).toBe(2);
    expect(h.renderer.drawn).toBe(2);
    expect(h.drawn.every((d) => d.img.close.mock.calls.length === 1)).toBe(true); // bitmaps freed
  });

  it("draws only the newer of two frames decoded before the screen refreshed", async () => {
    const h = harness();
    h.renderer.push(h.frame(1));
    const first = h.img();
    h.decodes[0].resolve(first);
    await h.settle();
    h.renderer.push(h.frame(2));
    h.decodes[1].resolve(h.img());
    await h.settle();
    h.refresh();
    expect(h.drawn.map((d) => d.seq)).toEqual([2]);
    expect(first.close).toHaveBeenCalledTimes(1);
  });

  it("decodes nothing while the page is hidden, and shows the newest frame on its return", async () => {
    let hidden = true;
    const h = harness({ hidden: () => hidden });
    for (const seq of [1, 2, 3]) h.renderer.push(h.frame(seq));
    expect(h.decodes).toHaveLength(0);
    hidden = false;
    h.renderer.resume();
    expect(h.decodes).toHaveLength(1);
    h.decodes[0].resolve(h.img());
    await h.settle();
    h.refresh();
    expect(h.drawn.map((d) => d.seq)).toEqual([3]);
  });

  it("skips a frame that does not decode, and shows the next", async () => {
    const h = harness();
    h.renderer.push(h.frame(1));
    h.decodes[0].reject(new Error("broken JPEG"));
    await h.settle();
    h.renderer.push(h.frame(2));
    h.decodes[1].resolve(h.img());
    await h.settle();
    h.refresh();
    expect(h.drawn.map((d) => d.seq)).toEqual([2]);
  });

  it("draws nothing once closed, and frees what was in flight", async () => {
    const h = harness();
    h.renderer.push(h.frame(1));
    h.renderer.close();
    const late = h.img();
    h.decodes[0].resolve(late);
    await h.settle();
    h.refresh();
    h.renderer.push(h.frame(2));
    expect(h.drawn).toEqual([]);
    expect(late.close).toHaveBeenCalledTimes(1);
    expect(h.decodes).toHaveLength(1);
  });
});
