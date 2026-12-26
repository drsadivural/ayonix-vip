/**
 * The crowd detector for the page: on a thread of its own where the browser
 * can (see crowdFaces.worker), else on the page's.
 */
import { loadLooker, type CrowdDetector } from "@/lib/crowdLooker";
import type { FaceBox } from "@/lib/tiledFaceDetection";

export * from "@/lib/crowdLooker";

type Reply = { ready?: boolean; id?: number; faces?: FaceBox[]; error?: string };

/** The detector in a worker; rejects where there are none, or the network does not load in one. */
function loadInWorker(): Promise<CrowdDetector> {
  return new Promise((resolve, reject) => {
    if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
      reject(new Error("no workers here"));
      return;
    }
    const worker = new Worker(new URL("./crowdFaces.worker.ts", import.meta.url), { type: "module" });
    const waiting = new Map<number, { resolve: (f: FaceBox[]) => void; reject: (e: Error) => void }>();
    let next = 0;
    const fail = (message: string) => {
      worker.terminate();
      reject(new Error(message));
      waiting.forEach((w) => w.reject(new Error(message)));
      waiting.clear();
      loading = null; // the next call loads it again
    };
    worker.onerror = (e) => fail(e.message || "the detector's worker failed");
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.ready === false) fail(data.error ?? "the detector did not load");
      else if (data.ready) {
        resolve({
          async detect(frame, side, threshold) {
            const bitmap = await createImageBitmap(frame);
            return new Promise((done, failed) => {
              const id = ++next;
              waiting.set(id, { resolve: done, reject: failed });
              worker.postMessage({ id, frame: bitmap, side, threshold }, [bitmap]);
            });
          },
        });
      } else if (data.id !== undefined) {
        const w = waiting.get(data.id);
        waiting.delete(data.id);
        if (data.faces) w?.resolve(data.faces);
        else w?.reject(new Error(data.error ?? "the look failed"));
      }
    };
  });
}

let loading: Promise<CrowdDetector> | null = null;

/** The detector, loaded once. A failed load is tried again at the next call. */
export function getCrowdDetector(): Promise<CrowdDetector> {
  if (loading) return loading;
  const mine: Promise<CrowdDetector> = loadInWorker()
    .catch(() => loadLooker(() => document.createElement("canvas")))
    .catch((e) => {
      loading = null;
      throw e;
    });
  loading = mine;
  return mine;
}
