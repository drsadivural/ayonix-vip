/**
 * Event History: the matched person's category in the table, and each
 * person's matches in one row (src/lib/eventGroups.ts); a click on the row
 * opens the large view, which then steps through that person's matches.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/locales/en";
import type { RealEvent } from "@/hooks/useEventHistory";

const h = vi.hoisted(() => ({ events: [] as unknown[] }));

vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (k: string) => en[k] ?? k }) }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: () => ({ data: null }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasPermission: () => true }) }));
vi.mock("@/hooks/useEventHistory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useEventHistory")>()),
  useEventHistory: () => ({ loading: false, hasMore: false, loadMore: () => {}, isLive: true, events: h.events, applyRescan: () => {}, tenantId: "t1" }),
}));

import EventHistory from "@/pages/EventHistory";
import { bestConfidence, camerasOf, categoryOf, groupByPerson } from "@/lib/eventGroups";

class NoObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let n = 0;
/** An event, `min` minutes after 09:00 (fictional people). */
function ev(min: number, over: Partial<RealEvent>): RealEvent {
  n += 1;
  return {
    id: `e${n}`, timestamp: new Date(Date.UTC(2026, 11, 18, 9, min)).toISOString(), cameraId: "c1", cameraName: "Front door",
    eventType: "UNKNOWN", personId: null, personName: null, personTags: [], confidence: 0, thumbnailUrl: `https://frs.test/f${n}.jpg`,
    matched: false, metadata: null, ...over,
  };
}
const ada = (min: number, camera: string, confidence: number) =>
  ev(min, { eventType: "RECOGNIZED", matched: true, personId: "p-ada", personName: "Ada", personTags: ["VIP", "Visitor"], cameraName: camera, confidence });

/** Newest first, as the page gets them: Ada three times, an unknown face, Ben once. */
function sample(): RealEvent[] {
  n = 0;
  return [
    ada(30, "Front door", 0.912),
    ev(29, {}),
    ada(28, "Back door", 0.954),
    ev(27, { eventType: "RECOGNIZED", matched: true, personId: "p-ben", personName: "Ben", personTags: ["Blacklist"], confidence: 0.881 }),
    ada(26, "Front door", 0.903),
  ];
}

const rows = () => screen.getAllByTestId("event-row");
const render_ = () => render(<MemoryRouter><EventHistory /></MemoryRouter>);

beforeEach(() => {
  h.events = sample();
  vi.stubGlobal("IntersectionObserver", NoObserver);
});

describe("Event History", () => {
  it("has a Category column: the matched person's, as Enrollment names it", () => {
    render_();
    expect(screen.getByText("Category")).toBeInTheDocument();
    const [adaRow, unknownRow, benRow] = rows();
    expect(within(adaRow).getByText("VIP")).toHaveClass("text-primary");
    expect(within(benRow).getByText("Blacklist")).toHaveClass("text-destructive");
    expect(unknownRow).toHaveTextContent("—");
  });

  it("puts each person's matches in one row, where their newest match is", () => {
    render_();
    expect(rows()).toHaveLength(3);
    const [adaRow, unknownRow, benRow] = rows();
    expect(adaRow).toHaveAccessibleName(/^Ada, 3 matches, latest .* at Front door: see the faces larger$/);
    expect(adaRow).toHaveTextContent("3 matches");
    // Its cameras, and its best match.
    expect(adaRow).toHaveTextContent("and 1 more camera");
    expect(adaRow).toHaveTextContent("95.4%");
    expect(unknownRow).toHaveAccessibleName(/^Unknown, Front door, .*: see the face larger$/);
    expect(benRow).toHaveTextContent("Ben");
    expect(benRow).not.toHaveTextContent("matches");
  });

  it("opens a person's row on their newest match, and steps through their matches only", () => {
    render_();
    fireEvent.click(rows()[0]);
    let dialog = screen.getByTestId("event-face-dialog");
    expect(dialog).toHaveTextContent("1 of 3 matches of Ada");
    expect(within(dialog).getByRole("img", { name: "The face the camera caught: Ada" })).toHaveAttribute("src", "https://frs.test/f1.jpg");
    act(() => { fireEvent.keyDown(window, { key: "ArrowRight" }); });
    dialog = screen.getByTestId("event-face-dialog");
    expect(dialog).toHaveTextContent("2 of 3 matches of Ada");
    expect(dialog).toHaveTextContent("Back door");
    act(() => { fireEvent.keyDown(window, { key: "ArrowRight" }); });
    dialog = screen.getByTestId("event-face-dialog");
    expect(within(dialog).getByRole("img", { name: "The face the camera caught: Ada" })).toHaveAttribute("src", "https://frs.test/f5.jpg");
    expect(within(dialog).getByRole("button", { name: /Older/ })).toBeDisabled();
  });

  it("opens any other row among all the events, as before", () => {
    render_();
    fireEvent.keyDown(rows()[1], { key: "Enter" });
    const dialog = screen.getByTestId("event-face-dialog");
    expect(dialog).toHaveTextContent("2 of 5 · arrow keys move between events");
    expect(within(dialog).getByRole("img", { name: "The face the camera caught: Unknown" })).toBeInTheDocument();
  });

  it("finds people by their category, and groups what the filters keep", () => {
    render_();
    fireEvent.change(screen.getByPlaceholderText(en["events.searchEvents"]), { target: { value: "blacklist" } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent("Ben");
    fireEvent.change(screen.getByPlaceholderText(en["events.searchEvents"]), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: en["events.matches"] }));
    expect(rows().map((r) => r.getAttribute("aria-label")?.split(",")[0])).toEqual(["Ada", "Ben"]);
  });

  it("keeps a person in their one row as new matches come in", () => {
    const { rerender } = render_();
    h.events = [ada(31, "Lobby", 0.97), ...(h.events as RealEvent[])];
    rerender(<MemoryRouter><EventHistory /></MemoryRouter>);
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).toHaveTextContent("4 matches");
    expect(rows()[0]).toHaveTextContent("Lobby");
  });
});

describe("the rows' parts", () => {
  it("groups by person, keeps the rest apart, and sums up a group", () => {
    const events = sample();
    const grouped = groupByPerson(events);
    expect(grouped.map((r) => (r.kind === "person" ? `${r.personId}×${r.events.length}` : r.event.id))).toEqual(["p-ada×3", "e2", "p-ben×1"]);
    const adaRow = grouped[0];
    if (adaRow.kind !== "person") throw new Error("a person's row");
    expect(camerasOf(adaRow.events)).toEqual(["Front door", "Back door"]);
    expect(bestConfidence(adaRow.events)).toBeCloseTo(0.954);
    expect(categoryOf(events[0])).toBe("VIP");
    expect(categoryOf(events[1])).toBeNull();
    // An unknown face that looked like someone has no category.
    expect(categoryOf({ ...events[0], eventType: "UNKNOWN", matched: false })).toBeNull();
  });
});
