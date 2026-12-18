#!/usr/bin/env node
/**
 * Serves MediaPipe's engine from this server, not a CDN: copies the WASM files
 * of the installed @mediapipe/tasks-vision into public/mediapipe/wasm (run by
 * `npm run dev` and `npm run build`, so they always match the JS bundled from
 * the same package). The two face models are committed beside them, in
 * public/mediapipe/models. The console works offline: nothing it loads comes
 * from the internet.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const from = resolve(root, "node_modules/@mediapipe/tasks-vision/wasm");
const to = resolve(root, "public/mediapipe/wasm");
// What FilesetResolver.forVisionTasks loads: with SIMD, or without where the browser has none.
const files = [
  "vision_wasm_internal.js",
  "vision_wasm_internal.wasm",
  "vision_wasm_nosimd_internal.js",
  "vision_wasm_nosimd_internal.wasm",
];

if (!existsSync(from)) {
  console.error(`✗ ${from} is missing: run npm install first.`);
  process.exit(1);
}
mkdirSync(to, { recursive: true });
let copied = 0;
for (const f of files) {
  const src = resolve(from, f);
  const dst = resolve(to, f);
  const same = existsSync(dst) && statSync(dst).size === statSync(src).size && readFileSync(dst).equals(readFileSync(src));
  if (!same) {
    copyFileSync(src, dst);
    copied++;
  }
}
const version = JSON.parse(readFileSync(resolve(root, "node_modules/@mediapipe/tasks-vision/package.json"), "utf8")).version;
console.log(`MediaPipe ${version}: ${copied ? `${copied} file(s) copied` : "up to date"} in public/mediapipe/wasm`);
