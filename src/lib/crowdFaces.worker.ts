/**
 * The crowd detector on a thread of its own: a look takes a quarter of a
 * second on a slow computer, and on the page's thread the boxes over a
 * playing video stood still for as long.
 */
import { loadLooker } from "@/lib/crowdLooker";

export interface LookRequest { id: number; frame: ImageBitmap; side: number; threshold?: number }

const looker = loadLooker(() => new OffscreenCanvas(1, 1));
const post = (message: unknown) => (self as unknown as { postMessage(m: unknown): void }).postMessage(message);

looker.then(() => post({ ready: true }), (e) => post({ ready: false, error: String(e) }));

self.onmessage = async ({ data }: MessageEvent<LookRequest>) => {
  try {
    post({ id: data.id, faces: await (await looker).detect(data.frame, data.side, data.threshold) });
  } catch (e) {
    post({ id: data.id, error: String(e) });
  } finally {
    data.frame.close();
  }
};
