/**
 * Where a job of the server's installer is (InstallProgress): reaching the
 * device, signing in and checking it, installing (or removing), finished;
 * and where a failed one stopped. Apart from helpers.ts, which the console
 * loads at its start: this is wanted only where a device is added or updated.
 */
import type { InstallJob } from "@/hooks/useGateways";

/** How far a job got: 0 reaching the device, 1 signing in and checking it, 2 installing (or removing), 3 finished. */
export type JobStage = 0 | 1 | 2 | 3;

const STAGE_OF: Record<InstallJob["state"], JobStage> = {
  connecting: 0, signing_in: 1, checking: 1, installing: 2, uninstalling: 2, succeeded: 3, failed: 0,
};

/** Where a refusal that does not say stopped, by its words: at the login or the device's checks, else reaching it. */
function stageOfRefusal(message: string): JobStage {
  return /password|username|sudo|login|Linux|macOS|architecture|not supported/i.test(message) ? 1 : 0;
}

/**
 * Where a job is, and whether it stopped there. `signedIn`: the server
 * answered that it signed in and checked the device (it is installing now);
 * `failedIn`: where a refused start stopped, as the server says.
 */
export function jobProgress(o: {
  job: InstallJob | null | undefined;
  signedIn?: boolean;
  startError: string | null;
  failedIn?: InstallJob["state"] | null;
}): { stage: JobStage; failed: boolean } {
  const { job } = o;
  if (job?.state === "failed") {
    const stage = job.failed_in ? STAGE_OF[job.failed_in] : o.signedIn ? 2 : stageOfRefusal(job.error ?? "");
    return { stage, failed: true };
  }
  if (o.startError) return { stage: o.failedIn ? STAGE_OF[o.failedIn] : stageOfRefusal(o.startError), failed: true };
  if (job?.state === "succeeded") return { stage: 3, failed: false };
  const known: JobStage = job ? STAGE_OF[job.state] : 0;
  return { stage: o.signedIn && known < 2 ? 2 : known, failed: false };
}
