/**
 * The video check's timeline: a bar to slide back and forward through the
 * video, with marks where faces were found.
 *
 * Asked for: "in video, show a bar to slide back and forward to see faces."
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import VideoTimeline from "@/components/verification/VideoTimeline";
import { timelineMarks, type FaceTrack } from "@/lib/videoFaceTracks";
import type { VerifyOutcome } from "@/lib/videoVerify";

// jsdom has no ResizeObserver; the slider asks for one.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const box = { x: 0, y: 0, width: 50, height: 50 };
function track(id: string, times: number[], outcome: VerifyOutcome | null): FaceTrack {
  return { id, seenAt: times.map((t) => ({ t, box })), seen: times.length, thumbnail: "", sentWidth: 50, tries: 1, outcome };
}
const ada: VerifyOutcome = { status: "match", match: { personId: "p1", name: "Ada", confidence: 0.9, cosine: 0.6, tags: [] } };

describe("the timeline's marks", () => {
  it("mark each moment faces were seen, the surest answer showing", () => {
    const marks = timelineMarks([
      track("a", [1, 1.01, 5], ada),
      track("b", [1, 9], { status: "nomatch" }),
      track("c", [20], null),
      track("d", [30], { status: "noface" }),
    ], 40, 100);
    expect(marks.map((m) => [m.t, m.tone, m.faces])).toEqual([
      // A face still being recognised (20 s) is not marked: it may be no face.
      [1, "match", 2], [5, "match", 1], [9, "nomatch", 1],
    ]);
    expect(timelineMarks([track("a", [1], ada)], 0)).toEqual([]);
  });
});

describe("the timeline", () => {
  const labels = { slider: "Position in the video", faceAt: (t: string, n: number) => `Faces at ${t}s (${n})` };

  it("is a bar the video can be slid along, with its position", () => {
    render(<VideoTimeline duration={40} currentTime={12} tracks={[]} onSeek={() => {}} labels={labels} />);
    const slider = screen.getByRole("slider", { name: "Position in the video" });
    expect(slider.getAttribute("aria-valuenow")).toBe("12");
    expect(slider.getAttribute("aria-valuemax")).toBe("40");
  });

  it("moves the video with the keyboard, and to a face's moment when its mark is clicked", () => {
    const onSeek = vi.fn();
    render(<VideoTimeline duration={40} currentTime={12} tracks={[track("a", [5], ada)]} onSeek={onSeek} labels={labels} />);
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" });
    expect(onSeek).toHaveBeenCalled();
    expect(onSeek.mock.calls[0][0]).toBeGreaterThan(12);
    fireEvent.click(screen.getByRole("button", { name: "Faces at 5.0s (1)" }));
    expect(onSeek).toHaveBeenLastCalledWith(5);
  });

  it("is not shown before the video's length is known", () => {
    const { container } = render(<VideoTimeline duration={0} currentTime={0} tracks={[]} onSeek={() => {}} labels={labels} />);
    expect(container.firstChild).toBeNull();
  });
});
