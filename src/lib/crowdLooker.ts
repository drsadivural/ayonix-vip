/**
 * Every face in a video frame, crowds included: YuNet (OpenCV Zoo, MIT), the
 * detector the camera gateways use, run in the browser by ONNX Runtime Web.
 *
 * MediaPipe's browser detector is made for faces close to a camera. On frames
 * of a station crowd it found 7 and 8 faces, looked at in close-up tiles, and
 * put boxes on shirts besides; YuNet found 10 and 17 in one look at the whole
 * frame, all of them faces. The runtime and the model come from this server
 * (bundled with the console), so it works offline.
 */
import type { InferenceSession } from "onnxruntime-web/wasm";
import { mergeFaces, type FaceBox } from "@/lib/tiledFaceDetection";

/** Below this, a detection is not taken for a new face. */
export const CROWD_THRESHOLD = 0.6;
/**
 * Down to this, a detection still continues a face being followed: a face
 * that turns or is half covered for a moment scores lower, and its box must
 * not blink. On its own it is never a face.
 */
export const FAINT_THRESHOLD = 0.4;
const STRIDES = [8, 16, 32] as const;
/** The frame's longer side as the detector sees it: a still frame, and while playing (the first this computer can afford). */
export const STILL_SIDE = 1920;
export const PLAYING_SIDES = [1280, 960, 640] as const;
/** YuNet is made for faces up to about 300 pixels: a second, small look finds the ones that fill the frame. */
const CLOSE_SIDE = 320;
/** That look counts only for faces at least this wide in it; smaller ones it places too roughly. */
const CLOSE_MIN_WIDTH = 48;

/** The size a frame is looked at in: its longer side `side` at most (never enlarged). */
export function lookSize(width: number, height: number, side: number): { width: number; height: number; scale: number } {
  const scale = Math.min(1, side / Math.max(1, width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

/** The largest playing size whose look takes at most `budgetMs`, at `msPerMp` ms per megapixel (0: not measured yet). */
export function affordableSide(width: number, height: number, msPerMp: number, budgetMs: number): number {
  for (const side of PLAYING_SIDES) {
    const s = lookSize(width, height, side);
    if ((s.width * s.height * msPerMp) / 1e6 <= budgetMs) return side;
  }
  return PLAYING_SIDES[PLAYING_SIDES.length - 1];
}

/** The network's outputs for an input this wide and high, as faces in the frame's pixels (`scale`: input pixels per frame pixel). */
export function decodeYuNet(
  out: (name: string) => ArrayLike<number>,
  inputWidth: number,
  inputHeight: number,
  scale: number,
  threshold = CROWD_THRESHOLD,
): FaceBox[] {
  const faces: FaceBox[] = [];
  for (const stride of STRIDES) {
    const cls = out(`cls_${stride}`);
    const obj = out(`obj_${stride}`);
    const bbox = out(`bbox_${stride}`);
    const kps = out(`kps_${stride}`);
    const cols = Math.floor(inputWidth / stride);
    const rows = Math.floor(inputHeight / stride);
    for (let i = 0; i < rows * cols; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (!(score >= threshold)) continue;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const w = Math.exp(bbox[i * 4 + 2]) * stride;
      const h = Math.exp(bbox[i * 4 + 3]) * stride;
      const cx = (col + bbox[i * 4]) * stride;
      const cy = (row + bbox[i * 4 + 1]) * stride;
      faces.push({
        x: (cx - w / 2) / scale,
        y: (cy - h / 2) / scale,
        width: w / scale,
        height: h / scale,
        score,
        source: "photo",
        keypoints: Array.from({ length: 5 }, (_, k) => ({
          x: ((col + kps[i * 10 + k * 2]) * stride) / scale,
          y: ((row + kps[i * 10 + k * 2 + 1]) * stride) / scale,
        })),
      });
    }
  }
  return faces;
}

/** The boxes cut to the frame; those with nothing in it dropped. */
function inFrame(faces: FaceBox[], width: number, height: number): FaceBox[] {
  return faces.flatMap((f) => {
    const x = Math.max(0, f.x);
    const y = Math.max(0, f.y);
    const w = Math.min(width, f.x + f.width) - x;
    const h = Math.min(height, f.y + f.height) - y;
    return w > 1 && h > 1 ? [{ ...f, x, y, width: w, height: h }] : [];
  });
}

export interface CrowdDetector {
  /** The faces in `frame` at least `threshold` sure, looked at with its longer side at most `side` pixels. */
  detect(frame: HTMLCanvasElement, side: number, threshold?: number): Promise<FaceBox[]>;
}

/** What the network can look at: a canvas, or a frame handed to the worker. */
type Picture = HTMLCanvasElement | ImageBitmap;
/** The detector on this thread, whichever that is. */
export interface FrameLooker {
  detect(frame: Picture, side: number, threshold?: number): Promise<FaceBox[]>;
}

/** RGBA pixels as the network takes them: blue, green, red planes, 0 to 255. */
export function toPlanes(rgba: ArrayLike<number>, pixels: number): Float32Array {
  const planes = new Float32Array(pixels * 3);
  for (let i = 0; i < pixels; i++) {
    planes[i] = rgba[i * 4 + 2];
    planes[pixels + i] = rgba[i * 4 + 1];
    planes[pixels * 2 + i] = rgba[i * 4];
  }
  return planes;
}

/** Load the network on this thread, drawing on a canvas from `makeCanvas`. */
export async function loadLooker(makeCanvas: () => HTMLCanvasElement | OffscreenCanvas): Promise<FrameLooker> {
  const [ort, wasm, model] = await Promise.all([
    import("onnxruntime-web/wasm"),
    import("onnxruntime-web/ort-wasm-simd-threaded.wasm?url"),
    import("@/assets/models/yunet_2023mar_dynamic.onnx?url"),
  ]);
  ort.env.wasm.wasmPaths = { wasm: wasm.default };
  ort.env.wasm.numThreads = 1;
  const session: InferenceSession = await ort.InferenceSession.create(model.default, { executionProviders: ["wasm"] });

  const canvas = makeCanvas();
  const lookAt = async (frame: Picture, side: number, threshold: number): Promise<FaceBox[]> => {
    const s = lookSize(frame.width, frame.height, side);
    // The network halves its input five times: sides in multiples of 32, the rest black.
    const w = Math.ceil(s.width / 32) * 32;
    const h = Math.ceil(s.height / 32) * 32;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(frame, 0, 0, s.width, s.height);
    const input = new ort.Tensor("float32", toPlanes(ctx.getImageData(0, 0, w, h).data, w * h), [1, 3, h, w]);
    const out = await session.run({ input });
    return decodeYuNet((name) => out[name].data as Float32Array, w, h, s.scale, threshold);
  };
  return {
    async detect(frame, side, threshold = CROWD_THRESHOLD) {
      const faces = await lookAt(frame, side, threshold);
      if (Math.max(frame.width, frame.height) > CLOSE_SIDE) {
        const { scale } = lookSize(frame.width, frame.height, CLOSE_SIDE);
        faces.push(...(await lookAt(frame, CLOSE_SIDE, threshold)).filter((f) => f.width * scale >= CLOSE_MIN_WIDTH));
      }
      return inFrame(mergeFaces(faces), frame.width, frame.height);
    },
  };
}

