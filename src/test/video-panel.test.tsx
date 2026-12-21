/**
 * Enrolling from a video (it replaced the YouTube method): a video file from
 * this computer, chosen or dropped, played in the browser while faces are
 * picked from it. The panel releases the video's object URL when it is
 * replaced and when the panel goes.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/preloader", () => ({ getOrCreateImageDetector: async () => ({ detect: () => ({ detections: [] }) }) }));

import VideoMethodPanel from "@/components/enrollment/VideoMethodPanel";

let made: string[];
let released: string[];

beforeEach(() => {
  made = [];
  released = [];
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:video-${++n}`;
    made.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => void released.push(url));
});
afterEach(() => vi.clearAllMocks());

const file = (name: string, type: string) => new File([new Uint8Array([0, 0, 0, 24])], name, { type });
const choose = (f: File) => fireEvent.change(screen.getByTestId("video-file"), { target: { files: [f] } });

describe("enrolling from a video", () => {
  it("asks for a video file, chosen or dropped, and says nothing of YouTube", () => {
    render(<VideoMethodPanel onAddFaces={() => {}} />);
    expect(screen.getByText("Drop a video here, or click to choose one")).toBeInTheDocument();
    expect(screen.queryByText(/youtube/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument(); // no address to paste
  });

  it("plays the video chosen", () => {
    const { container } = render(<VideoMethodPanel onAddFaces={() => {}} />);
    choose(file("visit.mp4", "video/mp4"));
    expect(screen.getByText("visit.mp4")).toBeInTheDocument();
    expect(container.querySelector("video")).toHaveAttribute("src", "blob:video-1");
    expect(screen.getByRole("button", { name: /Capture Frame/ })).toBeInTheDocument();
  });

  it("takes a dropped video, even one the browser gives no type", () => {
    const { container } = render(<VideoMethodPanel onAddFaces={() => {}} />);
    fireEvent.drop(screen.getByTestId("video-drop"), { dataTransfer: { files: [file("clip.mov", "")] } });
    expect(container.querySelector("video")).toHaveAttribute("src", "blob:video-1");
  });

  it("refuses a file that is not a video", () => {
    render(<VideoMethodPanel onAddFaces={() => {}} />);
    fireEvent.drop(screen.getByTestId("video-drop"), { dataTransfer: { files: [file("notes.txt", "text/plain")] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a video file");
    expect(made).toHaveLength(0);
  });

  it("releases a replaced video, and the last one when it goes", () => {
    const { unmount } = render(<VideoMethodPanel onAddFaces={() => {}} />);
    choose(file("a.mp4", "video/mp4"));
    choose(file("b.webm", "video/webm"));
    expect(released).toEqual(["blob:video-1"]);
    unmount();
    expect(released).toEqual(["blob:video-1", "blob:video-2"]);
  });
});
