/**
 * An event opened large: its face fills the panel (a small photo is not left
 * in a black box), a dark photo is shown lifted so the face can be seen, and
 * the original is a click away.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealEvent } from "@/hooks/useEventHistory";

const light = vi.hoisted(() => ({ results: new Map<string, { url: string | null; nearlyBlack: boolean } | null>() }));

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/photoLight", () => ({ brightenPhoto: async (src: string) => light.results.get(src) ?? null }));
vi.mock("@/hooks/usePersonThumbnail", () => ({
  usePersonThumbnail: (id: string | null) => ({ data: id ? "https://frs.test/enrolled-ada.jpg" : null }),
}));

import { EventFaceDialog } from "@/components/events/EventFaceDialog";

function webcamEvent(id: string, photo: string, person = true): RealEvent {
  return {
    id, timestamp: "2026-12-20T19:30:00Z", cameraId: null, cameraName: "Local Webcam",
    eventType: person ? "RECOGNIZED" : "UNKNOWN", personId: person ? "p-ada" : null, personName: person ? "Ada" : null,
    personTags: [], confidence: person ? 0.9 : 0, thumbnailUrl: photo, matched: person, metadata: { source: "webcam" },
  };
}

const revoked: string[] = [];
beforeEach(() => {
  light.results.clear();
  revoked.length = 0;
  vi.stubGlobal("URL", Object.assign(URL, { revokeObjectURL: (u: string) => revoked.push(u) }));
});
afterEach(() => vi.unstubAllGlobals());

function open(events: RealEvent[], index = 0) {
  const onIndexChange = vi.fn();
  const view = render(<EventFaceDialog events={events} index={index} onIndexChange={onIndexChange} />);
  return { ...view, onIndexChange, dialog: screen.getByTestId("event-face-dialog") };
}

describe("the face of an event, large", () => {
  it("fills its panel: a small photo is not left in a black box", () => {
    const { dialog } = open([webcamEvent("e1", "https://frs.test/small.jpg")]);
    const face = within(dialog).getByRole("img", { name: "The face the camera caught: Ada" });
    expect(face.className).toContain("h-full");
    expect(face.className).toContain("w-full");
    expect(face.className).toContain("object-contain");
    expect(dialog.querySelector('[class*="bg-black"]')).toBeNull();
    // Zoomed in, the photo scrolls inside its column rather than widening it over the enrolment photo.
    expect(face.closest("figure")!.className).toContain("min-w-0");
    expect(within(dialog).getByRole("img", { name: "Enrolment photo of Ada" }).className).toContain("h-full");
  });

  it("shows a dark photo lifted, with the original a click away", async () => {
    light.results.set("https://frs.test/dark.jpg", { url: "blob:lifted", nearlyBlack: false });
    const { dialog } = open([webcamEvent("e1", "https://frs.test/dark.jpg")]);
    const face = within(dialog).getByRole("img", { name: "The face the camera caught: Ada" });
    await waitFor(() => expect(face).toHaveAttribute("src", "blob:lifted"));
    expect(dialog).toHaveTextContent("taken in low light: shown brighter so the face can be seen");

    fireEvent.click(within(dialog).getByRole("button", { name: "Show original" }));
    expect(face).toHaveAttribute("src", "https://frs.test/dark.jpg");
    expect(within(dialog).getByRole("button", { name: "Brighten" })).toHaveAttribute("aria-pressed", "true");
    expect(dialog).not.toHaveTextContent("shown brighter");

    fireEvent.click(within(dialog).getByRole("button", { name: "Brighten" }));
    expect(face).toHaveAttribute("src", "blob:lifted");
  });

  it("leaves a lit photo as it is, with no button to change it", async () => {
    const { dialog } = open([webcamEvent("e1", "https://frs.test/lit.jpg")]);
    await act(async () => { await Promise.resolve(); });
    expect(within(dialog).getByRole("img", { name: /The face the camera caught/ })).toHaveAttribute("src", "https://frs.test/lit.jpg");
    expect(within(dialog).queryByRole("button", { name: "Show original" })).toBeNull();
    expect(dialog).not.toHaveTextContent("low light");
  });

  it("says when almost no light reached the camera", async () => {
    light.results.set("https://frs.test/black.jpg", { url: null, nearlyBlack: true });
    const { dialog } = open([webcamEvent("e1", "https://frs.test/black.jpg")]);
    await waitFor(() => expect(dialog).toHaveTextContent("almost no light reached the camera"));
    expect(within(dialog).getByRole("img", { name: /The face the camera caught/ })).toHaveAttribute("src", "https://frs.test/black.jpg");
    expect(within(dialog).queryByRole("button", { name: "Show original" })).toBeNull();
  });

  it("starts lifted again on the next event, and lets the lifted photos go", async () => {
    light.results.set("https://frs.test/dark-1.jpg", { url: "blob:lifted-1", nearlyBlack: false });
    light.results.set("https://frs.test/dark-2.jpg", { url: "blob:lifted-2", nearlyBlack: false });
    const events = [webcamEvent("e1", "https://frs.test/dark-1.jpg"), webcamEvent("e2", "https://frs.test/dark-2.jpg", false)];
    const { rerender, onIndexChange, unmount } = open(events, 0);
    await waitFor(() => expect(screen.getByRole("img", { name: /The face the camera caught/ })).toHaveAttribute("src", "blob:lifted-1"));
    fireEvent.click(screen.getByRole("button", { name: "Show original" }));

    rerender(<EventFaceDialog events={events} index={1} onIndexChange={onIndexChange} />);
    await waitFor(() => expect(screen.getByRole("img", { name: /The face the camera caught/ })).toHaveAttribute("src", "blob:lifted-2"));
    expect(screen.getByRole("button", { name: "Show original" })).toHaveAttribute("aria-pressed", "false");
    expect(revoked).toEqual(["blob:lifted-1"]);

    unmount();
    expect(revoked).toEqual(["blob:lifted-1", "blob:lifted-2"]);
  });
});
