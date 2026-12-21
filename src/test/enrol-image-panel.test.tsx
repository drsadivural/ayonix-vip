/**
 * Enrolment's Image tab shows no details of the face detector it uses: not
 * its name, its model, its state or where it runs. A detector that did not
 * load still says so, and the self-test stays.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const detector = vi.hoisted(() => ({
  state: { detector: null as unknown, status: "loaded", error: null as string | null, backend: "WebGL/WASM (GPU delegate)" },
}));

vi.mock("@/lib/preloader", () => ({
  getOrCreateImageDetector: () =>
    detector.state.status === "error" ? Promise.reject(new Error(detector.state.error ?? "failed")) : Promise.resolve({ detect: () => ({ detections: [] }) }),
  getImageDetectorState: () => detector.state,
  getOrCreateImageLandmarker: () => Promise.reject(new Error("not in tests")),
}));

import ImageMethodPanel from "@/components/enrollment/ImageMethodPanel";

describe("enrolment's Image tab", () => {
  beforeEach(() => {
    detector.state = { detector: {}, status: "loaded", error: null, backend: "WebGL/WASM (GPU delegate)" };
  });

  it("does not show which face detector it uses, its model, state or backend", async () => {
    render(<ImageMethodPanel onAddFaces={vi.fn()} />);
    expect(await screen.findByText("Drop images or click to upload")).toBeInTheDocument();
    for (const text of [/Detection Engine/i, /MP Face Detector/, /bl_face_short_range/, /float16/, /GPU delegate/, /WebGL/, /^Loaded$/]) {
      expect(screen.queryByText(text)).not.toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: /Self-Test/ })).toBeInTheDocument();
  });

  it("still says when the face detector did not load", async () => {
    detector.state = { detector: null, status: "error", error: "the model could not be downloaded", backend: "" };
    render(<ImageMethodPanel onAddFaces={vi.fn()} />);
    expect(await screen.findByText(/Face detector not loaded: the model could not be downloaded\. Cannot detect faces\./)).toBeInTheDocument();
    expect(screen.queryByText(/Detection Engine/i)).not.toBeInTheDocument();
  });
});
