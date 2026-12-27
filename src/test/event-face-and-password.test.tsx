/**
 * Event history: clicking an event shows its face large, beside the matched
 * person's enrolment photo, with zoom and the arrow keys; nothing opens under
 * the row. And the account menu's Change password.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/locales/en";

const h = vi.hoisted(() => ({
  signIn: [] as unknown[],
  updates: [] as unknown[],
  signInError: null as null | { message: string },
  updateError: null as null | { message: string; code?: string },
  canEnrol: false,
}));

vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (k: string) => en[k] ?? k }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", email: "tushar@example.com" }, hasPermission: (p: string) => p === "manage_enrollment" && h.canEnrol }) }));
vi.mock("@/components/cameras/EnrolFaceDialog", () => ({
  EnrolFaceDialog: ({ face, tenantId }: { face: { id: string; personId: string | null }; tenantId: string }) => (
    <div data-testid="enrol-dialog">{`${face.id} ${face.personId} ${tenantId}`}</div>
  ),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      updateUser: async (x: unknown) => { h.updates.push(x); return { error: h.updateError }; },
    },
  },
}));
vi.mock("@/lib/checkPassword", () => ({
  checkPassword: async (email: string, password: string) => { h.signIn.push({ email, password }); return h.signInError; },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/usePersonThumbnail", () => ({
  usePersonThumbnail: (id: string | null) => ({ data: id === "p-ada" ? "https://frs.test/enrolled-ada.jpg" : null }),
}));
vi.mock("@/hooks/useEventHistory", () => ({
  useEventHistory: () => ({
    loading: false, hasMore: false, loadMore: () => {}, isLive: false, applyRescan: () => {}, tenantId: "t1",
    events: [
      {
        id: "e1", timestamp: "2026-12-18T09:30:00Z", cameraId: "c1", cameraName: "Front door", eventType: "RECOGNIZED",
        personId: "p-ada", personName: "Ada", personTags: ["staff", "night shift"], confidence: 0.912, thumbnailUrl: "https://frs.test/face-1.jpg",
        matched: true, metadata: { source: "edge" }, trackId: "t-9", durationSeconds: 2.5, frameCount: 40,
      },
      {
        id: "e2", timestamp: "2026-12-18T09:29:00Z", cameraId: "c1", cameraName: "Front door", eventType: "UNKNOWN",
        personId: null, personName: null, personTags: [], confidence: 0, thumbnailUrl: "https://frs.test/face-2.jpg",
        matched: false, metadata: null,
      },
    ],
  }),
}));

import EventHistory from "@/pages/EventHistory";
import { ChangePasswordDialog } from "@/components/ChangePasswordDialog";

// The event list loads more as its end scrolls into view: jsdom has no observer.
class NoObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  Object.assign(h, { signIn: [], updates: [], signInError: null, updateError: null, canEnrol: false });
  vi.stubGlobal("IntersectionObserver", NoObserver);
});

describe("an event, large", () => {
  it("adds the event's face to the enrolment, for whoever manages enrolment", () => {
    h.canEnrol = true;
    render(<MemoryRouter><EventHistory /></MemoryRouter>);
    fireEvent.click(screen.getAllByTestId("event-row")[0]);
    fireEvent.click(screen.getByTestId("event-enrol"));
    expect(screen.getByTestId("enrol-dialog")).toHaveTextContent("e1 p-ada t1");
  });

  it("offers no enrolment to others", () => {
    render(<MemoryRouter><EventHistory /></MemoryRouter>);
    fireEvent.click(screen.getAllByTestId("event-row")[0]);
    expect(screen.queryByTestId("event-enrol")).toBeNull();
  });

  it("opens on a click, with the face beside the enrolment photo, and nothing opens under the row", () => {
    render(<MemoryRouter><EventHistory /></MemoryRouter>);
    fireEvent.click(screen.getAllByTestId("event-row")[0]);
    const dialog = screen.getByTestId("event-face-dialog");
    // The row's old details are not shown under it; the large view has them.
    expect(screen.queryByText(/Full timestamp/i)).not.toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: "See the face larger" })).toHaveLength(0);
    expect(dialog).toHaveTextContent("staff, night shift");
    expect(within(dialog).getByRole("img", { name: "The face the camera caught: Ada" })).toHaveAttribute("src", "https://frs.test/face-1.jpg");
    expect(within(dialog).getByRole("img", { name: "Enrolment photo of Ada" })).toHaveAttribute("src", "https://frs.test/enrolled-ada.jpg");
    expect(dialog).toHaveTextContent("91.2% match");
    expect(dialog).toHaveTextContent("1 of 2");
    expect(dialog).toHaveTextContent("2.5 s (40 frames)");
  });

  it("zooms in on the face, and steps through events with the arrow keys", () => {
    render(<MemoryRouter><EventHistory /></MemoryRouter>);
    fireEvent.click(screen.getAllByTestId("event-row")[0]);
    let dialog = screen.getByTestId("event-face-dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Zoom in" }));
    expect(within(dialog).getByRole("button", { name: "Whole face" })).toBeInTheDocument();
    act(() => { fireEvent.keyDown(window, { key: "ArrowRight" }); });
    dialog = screen.getByTestId("event-face-dialog");
    expect(within(dialog).getByRole("img", { name: "The face the camera caught: Unknown" })).toHaveAttribute("src", "https://frs.test/face-2.jpg");
    expect(within(dialog).queryByRole("img", { name: /Enrolment photo/ })).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent("2 of 2");
    // Back to the whole face for another event.
    expect(within(dialog).getByRole("button", { name: "Zoom in" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /Older/ })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: /Newer/ }));
    expect(screen.getByTestId("event-face-dialog")).toHaveTextContent("1 of 2");
  });

  it("opens from the keyboard too: Enter on an event", () => {
    render(<MemoryRouter><EventHistory /></MemoryRouter>);
    const row = screen.getAllByTestId("event-row")[1];
    expect(row).toHaveAttribute("role", "button");
    fireEvent.keyDown(row, { key: "Enter" });
    expect(screen.getByTestId("event-face-dialog")).toHaveTextContent("2 of 2");
  });
});

describe("changing one's password", () => {
  const fill = (current: string, next: string, again: string) => {
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: current } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: next } });
    fireEvent.change(screen.getByLabelText("New password again"), { target: { value: again } });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
  };

  it("checks the new password before asking the server", () => {
    render(<ChangePasswordDialog open onOpenChange={() => {}} />);
    fill("OldPassword9", "short", "short");
    expect(screen.getByRole("alert")).toHaveTextContent("at least 8 characters");
    fill("OldPassword9", "NewPassword1", "NewPassword2");
    expect(screen.getByRole("alert")).toHaveTextContent("not the same");
    fill("OldPassword9", "OldPassword9", "OldPassword9");
    expect(screen.getByRole("alert")).toHaveTextContent("different from the current one");
    expect(h.signIn).toEqual([]);
  });

  it("refuses a wrong current password", async () => {
    h.signInError = { message: "Invalid login credentials" };
    render(<ChangePasswordDialog open onOpenChange={() => {}} />);
    fill("wrong-one", "NewPassword1", "NewPassword1");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The current password is wrong."));
    expect(h.updates).toEqual([]);
  });

  it("changes it after the current one checks", async () => {
    const onOpenChange = vi.fn();
    render(<ChangePasswordDialog open onOpenChange={onOpenChange} />);
    fill("OldPassword9", "NewPassword1", "NewPassword1");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(h.signIn).toEqual([{ email: "tushar@example.com", password: "OldPassword9" }]);
    expect(h.updates).toEqual([{ password: "NewPassword1" }]);
  });
});
