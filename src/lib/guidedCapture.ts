/**
 * Guided webcam enrolment: a face looking at the camera, then turned a little
 * to each side, captured as the person turns.
 *
 * One frontal photo is a poor likeness of the same person seen from the
 * side: recognition of turned faces rests on having been shown them. The
 * engine's vendor advises two or more photos per person for pose coverage,
 * and each photo here becomes its own template, so a face turned to one side
 * is compared with a photo turned the same way.
 *
 * The live view's face-mesh model gives each face's head pose; a step's photo
 * is taken once the head has held that step's pose for a moment (a passing
 * glance is not a pose).
 */
import type { HeadPose } from "@/lib/liveFaces";

export type GuidedStep = "front" | "left" | "right";

export const GUIDED_STEPS: readonly GuidedStep[] = ["front", "left", "right"];

/**
 * Each step's turn, in degrees of yaw (positive when the nose points to the
 * camera picture's right, which is the person's own left). Turned 15-40°: far
 * enough to be another view, near enough that both eyes are still in sight.
 */
export const STEP_YAW: Readonly<Record<GuidedStep, readonly [number, number]>> = {
  front: [-10, 10],
  left: [15, 40],
  right: [-40, -15],
};

/** Not looking far up or down. */
export const MAX_PITCH = 25;
/** The pose held this long before the photo is taken. */
export const HOLD_MS = 400;

export const STEP_PROMPT: Readonly<Record<GuidedStep, string>> = {
  front: "Look straight at the camera",
  left: "Turn your head slightly to your left",
  right: "Turn your head slightly to your right",
};

/** Whether a head pose is the one a step asks for. */
export function poseFits(step: GuidedStep, pose: HeadPose | null | undefined): boolean {
  if (!pose || !Number.isFinite(pose.yaw) || !Number.isFinite(pose.pitch)) return false;
  const [lo, hi] = STEP_YAW[step];
  return pose.yaw >= lo && pose.yaw <= hi && Math.abs(pose.pitch) <= MAX_PITCH;
}

/** The steps, one after the other, each captured once its pose has been held. */
export class GuidedCapture {
  private index = 0;
  private since: number | null = null;
  private capturing = false;

  /** The step being waited for; null when all are done. */
  get step(): GuidedStep | null {
    return GUIDED_STEPS[this.index] ?? null;
  }

  get done(): boolean {
    return this.index >= GUIDED_STEPS.length;
  }

  /** Which step this is (1-based) and how many there are. */
  get position(): { at: number; of: number } {
    return { at: Math.min(this.index + 1, GUIDED_STEPS.length), of: GUIDED_STEPS.length };
  }

  /**
   * The live face's pose now: true when the photo for the current step should
   * be taken (the pose has been held HOLD_MS). Nothing while one is being taken.
   */
  update(pose: HeadPose | null | undefined, now: number): boolean {
    const step = this.step;
    if (!step || this.capturing || !poseFits(step, pose)) {
      if (!this.capturing) this.since = null;
      return false;
    }
    if (this.since === null) this.since = now;
    if (now - this.since < HOLD_MS) return false;
    this.capturing = true;
    return true;
  }

  /** The photo for the current step was taken (`ok`), or found no face: then the step is tried again. */
  captured(ok: boolean): void {
    this.capturing = false;
    this.since = null;
    if (ok) this.index += 1;
  }

  reset(): void {
    this.index = 0;
    this.since = null;
    this.capturing = false;
  }
}
