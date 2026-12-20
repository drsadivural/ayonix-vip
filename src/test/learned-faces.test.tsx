/**
 * What the console shows of smarter recognition: the camera faces a person's
 * templates learned (and forgetting them), and, for an event, how many views
 * were fused, how the photo was judged, and whether it taught the template.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin",
  faces: [] as unknown[],
  forget: vi.fn(),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ currentRole: h.role, isPlatformAdmin: false }),
}));
vi.mock("@/hooks/useLearnedFaces", () => ({
  useLearnedFaces: () => ({ data: h.faces, isLoading: false }),
  useForgetLearnedFaces: () => ({ isPending: false, mutate: h.forget }),
}));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: () => ({ data: null }) }));

import LearnedFaces from "@/components/enrollment/LearnedFaces";
import { EventFaceDialog } from "@/components/events/EventFaceDialog";
import type { RealEvent } from "@/hooks/useEventHistory";

const FACES = [
  { id: "c1", templateId: "t1", cameraName: "Lobby", photoUrl: "https://x/1.jpg", confidence: 0.97, learnedAt: "2026-12-20T09:15:00Z" },
  { id: "c2", templateId: "t1", cameraName: "Gate 2", photoUrl: null, confidence: 0.93, learnedAt: "2026-12-19T17:40:00Z" },
];

beforeEach(() => {
  h.role = "admin";
  h.faces = FACES;
  h.forget.mockReset();
});

describe("learned faces in the person's dialog", () => {
  it("shows each learned face with its camera, and lets an administrator forget them after asking", () => {
    render(<LearnedFaces personId="p1" name="Ann Lee" />);
    expect(screen.getByText("Learned from cameras (2)")).toBeInTheDocument();
    expect(screen.getByAltText("Learned from Lobby")).toHaveAttribute("src", "https://x/1.jpg");
    expect(screen.getByText("Gate 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Forget learned faces" }));
    expect(screen.getByText("Forget what Ann Lee's template learned?")).toBeInTheDocument();
    expect(h.forget).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));
    expect(h.forget).toHaveBeenCalledWith("p1", expect.anything());
  });

  it("does not offer forgetting to an operator", () => {
    h.role = "operator";
    render(<LearnedFaces personId="p1" name="Ann Lee" />);
    expect(screen.queryByRole("button", { name: "Forget learned faces" })).not.toBeInTheDocument();
  });

  it("says what will happen when nothing is learned yet", () => {
    h.faces = [];
    render(<LearnedFaces personId="p1" name="Ann Lee" />);
    expect(screen.getByText(/None yet\. When a camera recognises Ann Lee with high confidence/)).toBeInTheDocument();
  });
});

function event(metadata: Record<string, unknown>): RealEvent {
  return {
    id: "e1", timestamp: "2026-12-20T09:15:00Z", cameraId: "cam", cameraName: "Lobby", eventType: "RECOGNIZED",
    personId: "p1", personName: "Ann Lee", personTags: [], confidence: 0.97, thumbnailUrl: null, matched: true, metadata,
  };
}

describe("an event's large view", () => {
  it("says how many views were fused, how the photo was judged, and that it taught the template", () => {
    render(<EventFaceDialog events={[event({
      fused: { views: 4, faces: 4, used: 3 },
      views: [{ quality: 0.62, sharpness: 0.5, clipped: 0.4, dark: 0 }],
      learned: true,
    })]} index={0} onIndexChange={() => {}} />);
    expect(screen.getByText("3 views of the face, fused")).toBeInTheDocument();
    expect(screen.getByText("blurred, washed out")).toBeInTheDocument();
    expect(screen.getByText("Taught Ann Lee's template how this camera sees them")).toBeInTheDocument();
  });

  it("says when a match came from what the template learned, and nothing extra for one plain view", () => {
    const { unmount } = render(<EventFaceDialog events={[event({ template_learned: true, views: [{ sharpness: 2.1, clipped: 0, dark: 0 }] })]}
      index={0} onIndexChange={() => {}} />);
    expect(screen.getByText("Matched by what Ann Lee's template learned from cameras")).toBeInTheDocument();
    expect(screen.getByText("sharp")).toBeInTheDocument();
    unmount();
    render(<EventFaceDialog events={[event({ source: "edge" })]} index={0} onIndexChange={() => {}} />);
    expect(screen.queryByText(/views of the face/)).not.toBeInTheDocument();
    expect(screen.queryByText("Learning")).not.toBeInTheDocument();
  });
});
