/**
 * The server's device jobs (installs, updates, removals; deploy/tencent/installer),
 * as the console follows them: their ids, and when an update's device is back.
 */
import type { InstallJob } from "@/hooks/useGateways";

/** A job's id made here (the server takes it as the job's); random, also outside a secure context. */
export function newJobId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** After an update, how long the device has to come back before the console says it has not. */
export const UPDATE_REPORT_WAIT_MS = 3 * 60_000;

/**
 * A finished update's device, back: online on the agent this server installs
 * (`expected`), or, when that is not known, heard from since the update ended.
 */
export function updatedDeviceBack(job: InstallJob | null | undefined, expected?: string | null): boolean {
  const gw = job?.gateway;
  if (job?.state !== "succeeded" || !gw || gw.status !== "ONLINE") return false;
  if (expected && gw.version === expected) return true;
  const seen = gw.last_seen_at ? Date.parse(gw.last_seen_at) : NaN;
  const ended = job.finished_at ? Date.parse(job.finished_at) : NaN;
  return Number.isFinite(seen) && Number.isFinite(ended) && seen >= ended;
}
