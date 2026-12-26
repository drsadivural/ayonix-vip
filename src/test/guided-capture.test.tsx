/**
 * Guided webcam enrolment: the face from the front, then turned a little to
 * each side, each taken once the head has held that pose for a moment.
 *
 * Asked for: better recognition of faces seen in profile. One frontal photo
 * is a poor likeness of the same person turned away; each guided photo
 * becomes its own template, so a turned face is compared with a photo turned
 * the same way.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import FaceTileGrid from "@/components/enrollment/FaceTileGrid";
import { GUIDED_STEPS, GuidedCapture, HOLD_MS, MAX_PITCH, poseFits, STEP_PROMPT, STEP_YAW } from "@/lib/guidedCapture";

const pose = (yaw: number, pitch = 0, roll = 0) => ({ yaw, pitch, roll });

describe("each step's pose", () => {
  it("is the front, then turned 15-40° to each side, not looking far up or down", () => {
    expect(GUIDED_STEPS).toEqual(["front", "left", "right"]);
    expect(poseFits("front", pose(0))).toBe(true);
    expect(poseFits("front", pose(25))).toBe(false);
    // Yaw is positive when the nose points to the picture's right: the person's own left.
    expect(poseFits("left", pose(25))).toBe(true);
    expect(poseFits("left", pose(-25))).toBe(false);
    expect(poseFits("right", pose(-25))).toBe(true);
    expect(poseFits("left", pose(60))).toBe(false); // too far: one eye out of sight
    expect(poseFits("front", pose(0, MAX_PITCH + 5))).toBe(false);
    expect(STEP_YAW.left[0]).toBeGreaterThan(STEP_YAW.front[1]);
  });

  it("is never met without a pose (the face model has not seen the head's angle)", () => {
    expect(poseFits("front", null)).toBe(false);
    expect(poseFits("front", undefined)).toBe(false);
    expect(poseFits("front", pose(Number.NaN))).toBe(false);
  });

  it("asks for each in words", () => {
    for (const step of GUIDED_STEPS) expect(STEP_PROMPT[step].length).toBeGreaterThan(10);
  });
});

describe("the guide", () => {
  it("takes each photo once its pose is held, then moves on", () => {
    const g = new GuidedCapture();
    expect(g.step).toBe("front");
    expect(g.position).toEqual({ at: 1, of: 3 });
    expect(g.update(pose(2), 0)).toBe(false);          // just arrived at the pose
    expect(g.update(pose(1), HOLD_MS - 1)).toBe(false);
    expect(g.update(pose(0), HOLD_MS)).toBe(true);      // held: take it
    expect(g.update(pose(0), HOLD_MS + 10)).toBe(false); // nothing while it is taken
    g.captured(true);
    expect(g.step).toBe("left");
    expect(g.update(pose(25), 1000)).toBe(false);
    expect(g.update(pose(25), 1000 + HOLD_MS)).toBe(true);
    g.captured(true);
    expect(g.step).toBe("right");
    g.update(pose(-25), 2000);
    expect(g.update(pose(-25), 2000 + HOLD_MS)).toBe(true);
    g.captured(true);
    expect(g.done).toBe(true);
    expect(g.step).toBeNull();
    expect(g.update(pose(0), 5000)).toBe(false);
  });

  it("does not take a passing glance: the pose must be held", () => {
    const g = new GuidedCapture();
    g.update(pose(0), 0);
    g.update(pose(30), 200);                            // turned away again
    expect(g.update(pose(0), HOLD_MS + 10)).toBe(false); // the hold starts over
    expect(g.update(pose(0), 2 * HOLD_MS + 20)).toBe(true);
  });

  it("tries the step again when its photo found no face", () => {
    const g = new GuidedCapture();
    g.update(pose(0), 0);
    expect(g.update(pose(0), HOLD_MS)).toBe(true);
    g.captured(false);
    expect(g.step).toBe("front");
    g.update(pose(0), 1000);
    expect(g.update(pose(0), 1000 + HOLD_MS)).toBe(true);
  });

  it("starts over when reset", () => {
    const g = new GuidedCapture();
    g.update(pose(0), 0);
    g.update(pose(0), HOLD_MS);
    g.captured(true);
    g.reset();
    expect(g.step).toBe("front");
    expect(g.position.at).toBe(1);
  });
});

describe("the photos it takes", () => {
  it("say which way the face was turned", () => {
    render(
      <FaceTileGrid
        faces={[
          { id: "a", thumbnail: "blob:a", label: "Front" },
          { id: "b", thumbnail: "blob:b", label: "Left" },
          { id: "c", thumbnail: "blob:c" },
        ]}
        onAddSelected={() => {}}
      />,
    );
    expect(screen.getByText("Front")).toBeTruthy();
    expect(screen.getByText("Left")).toBeTruthy();
    expect(screen.queryByText("Right")).toBeNull();
  });
});
