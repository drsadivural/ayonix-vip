/**
 * Event History: Rescan matches past events again against the people
 * enrolled now, keeping each event's own result; Search by photo lists the
 * events a face appears in. (The server's side: event-rescan.test.ts.)
 */
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/locales/en";

type Call = { path: string; body: Record<string, unknown> };
const h = vi.hoisted(() => ({
  calls: [] as { path: string; body: Record<string, unknown> }[],
  answer: (async () => ({})) as (c: { path: string; body: Record<string, unknown> }) => Promise<unknown>,
  admin: true,
  events: [] as unknown[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: null }, error: null }) },
    storage: { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) },
  },
}));
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (k: string) => en[k] ?? k }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasPermission: (p: string) => h.admin || p !== "manage_settings" }) }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: () => ({ data: null }) }));
vi.mock("@/hooks/useGateways", () => ({
  api: (path: string, opts: { body?: string } = {}) => {
    const call = { path, body: JSON.parse(opts.body ?? "{}") };
    h.calls.push(call);
    return h.answer(call);
  },
}));
vi.mock("@/hooks/useEventRescan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useEventRescan")>()),
  // jsdom draws no pictures: the photo as the browser would send it.
  photoForSearch: async () => "data:image/jpeg;base64,/9j/searched",
}));
vi.mock("@/hooks/useEventHistory", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useEventHistory")>();
  return {
    ...real,
    useEventHistory: () => ({
      loading: false, hasMore: false, loadMore: () => {}, isLive: false, tenantId: "t1",
      events: h.events, applyRescan: (found: never[]) => { h.events = real.applyRescanTo(h.events as never[], found); },
    }),
  };
});

import { applyRescanTo, mapRow, type RealEvent, type RescanFound } from "@/hooks/useEventHistory";
import { RETRY_MS, useEventRescan } from "@/hooks/useEventRescan";
import { RescanDialog } from "@/components/events/RescanDialog";
import EventHistory from "@/pages/EventHistory";

class NoObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** An event row as the database gives it (fictional people). */
function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id, created_at: "2026-12-20T09:30:00Z", camera_id: "c1", confidence: 0, matched: false, mode: "identify",
    thumbnail_url: null, metadata: { camera_name: "Front door" }, person_id: null, persons: null, event_faces: null, ...over,
  };
}
const rescanned = (person: { id: string; name: string } | null, confidence: number | null, missing: string | null = null) => ({
  rematch_person_id: person?.id ?? null, rematch_confidence: confidence, rematched_at: "2026-12-21T08:00:00Z", missing,
  persons: person ? { display_name: person.name, tags: ["VIP"] } : null,
});
const ANN = { id: "p-ann", name: "Ann" };
const found = (id: string, over: Partial<RescanFound> = {}): RescanFound => ({
  id, before: null, person: null, confidence: null, missing: null, changed: false, ...over,
});

beforeEach(() => {
  h.calls = [];
  h.answer = async () => ({});
  h.admin = true;
  h.events = [];
  vi.stubGlobal("IntersectionObserver", NoObserver);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("an event's rescan", () => {
  it("names the person of a face that matched nobody, keeping what the event said", () => {
    const e = mapRow(row("e1", { event_faces: rescanned(ANN, 0.91) }));
    expect(e).toMatchObject({
      eventType: "RECOGNIZED", personId: "p-ann", personName: "Ann", personTags: ["VIP"], confidence: 0.91,
      original: { personId: null, eventType: "UNKNOWN", confidence: 0 },
    });
    // PostgREST may give the one-to-one row as a list of one.
    expect(mapRow(row("e1", { event_faces: [rescanned(ANN, 0.91)] })).personName).toBe("Ann");
  });

  it("leaves a match as it was, and an event no rescan found anyone for", () => {
    const matched = mapRow(row("e2", {
      matched: true, person_id: "p-bob", confidence: 0.88, persons: { display_name: "Bob", tags: [] }, event_faces: rescanned(ANN, 0.7),
    }));
    expect(matched).toMatchObject({ personName: "Bob", confidence: 0.88, rescan: { personName: "Ann" } });
    expect(matched.original).toBeUndefined();
    const nobody = mapRow(row("e3", { event_faces: rescanned(null, null, "no_face") }));
    expect(nobody).toMatchObject({ eventType: "UNKNOWN", personId: null, rescan: { missing: "no_face" } });
    expect(mapRow(row("e4")).rescan).toBeNull();
  });

  it("gives way to a newer rescan's finding", () => {
    const events = [mapRow(row("e1", { event_faces: rescanned(ANN, 0.91) })), mapRow(row("e2"))];
    const after = applyRescanTo(events, [found("e1"), found("e2", { person: { id: "p-cy", display_name: "Cy", tags: [] }, confidence: 0.8, changed: true })]);
    expect(after[0]).toMatchObject({ eventType: "UNKNOWN", personId: null, personName: null, original: null, rescan: { personId: null } });
    expect(after[1]).toMatchObject({ eventType: "RECOGNIZED", personName: "Cy", confidence: 0.8 });
    // A page that failed for an event changes nothing of it.
    expect(applyRescanTo(events, [found("e1", { error: "engine down" })])).toBe(events);
  });
});

describe("a rescan", () => {
  const pages = (c: Call) => {
    if (c.body.count_only) return Promise.resolve({ total: 3 });
    if (!c.body.after) {
      return Promise.resolve({
        results: [found("e1", { person: { id: "p-ann", display_name: "Ann", tags: [] }, confidence: 0.9, changed: true }), found("e2", { missing: "no_face" })],
        next: { created_at: "2026-12-20T09:00:00.123456+00:00", id: "e2" },
      });
    }
    return Promise.resolve({ results: [found("e3")], next: null });
  };

  it("goes page by page to the oldest, the period's end fixed when it starts", async () => {
    h.answer = pages;
    const seen: RescanFound[][] = [];
    const { result } = renderHook(() => useEventRescan("t1", (f) => seen.push(f)));
    await act(() => result.current.run("unknown", "7d"));
    expect(result.current.progress).toMatchObject({ state: "done", total: 3, done: 3, changed: 1, missing: 1, failed: 0 });
    expect(seen.map((p) => p.map((f) => f.id))).toEqual([["e1", "e2"], ["e3"]]);
    const work = h.calls.filter((c) => !c.body.count_only);
    expect(work).toHaveLength(2);
    expect(work[0].body).toMatchObject({ tenant_id: "t1", scope: "unknown", after: null, limit: 8 });
    expect(work[1].body.after).toEqual({ created_at: "2026-12-20T09:00:00.123456+00:00", id: "e2" });
    expect(work[1].body.until).toBe(work[0].body.until);
    expect(Date.parse(String(work[0].body.until)) - Date.parse(String(work[0].body.since))).toBe(7 * 24 * 3600 * 1000);
  });

  it("stops when asked, after the page it is on", async () => {
    h.answer = pages;
    const { result } = renderHook(() => useEventRescan("t1", () => result.current.stop()));
    await act(() => result.current.run("all", "all"));
    expect(result.current.progress).toMatchObject({ state: "stopped", done: 2 });
    expect(h.calls.filter((c) => !c.body.count_only)).toHaveLength(1);
    expect(h.calls[0].body.since ?? null).toBeNull();
  });

  it("asks for a page once more when it fails, and not when the licence or rights refuse", async () => {
    vi.useFakeTimers();
    let fails = 1;
    h.answer = (c) => (c.body.count_only || fails-- <= 0 ? pages(c) : Promise.reject(new Error("Bad gateway")));
    const { result } = renderHook(() => useEventRescan("t1", () => {}));
    let running!: Promise<void>;
    act(() => { running = result.current.run("unknown", "24h"); });
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS));
    await act(() => running);
    expect(result.current.progress.state).toBe("done");

    h.calls = [];
    h.answer = (c) => (c.body.count_only ? Promise.resolve({ total: 3 }) : Promise.reject(Object.assign(new Error("No valid licence"), { status: 402 })));
    await act(() => result.current.run("unknown", "24h"));
    expect(result.current.progress).toMatchObject({ state: "failed", error: "No valid licence" });
    expect(h.calls.filter((c) => !c.body.count_only)).toHaveLength(1);
  });
});

describe("the Rescan dialog", () => {
  it("says how many events it takes, and what it found", async () => {
    h.answer = (c) => (c.body.count_only
      ? Promise.resolve({ total: 2 })
      : Promise.resolve({ results: [found("e1", { person: { id: "p-ann", display_name: "Ann", tags: [] }, confidence: 0.9, changed: true }), found("e2")], next: null }));
    const onPage = vi.fn();
    render(<RescanDialog open onOpenChange={() => {}} tenantId="t1" onPage={onPage} />);
    expect(await screen.findByText("2 events to rescan.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Unknown faces" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "All events" }));
    await waitFor(() => expect(h.calls.some((c) => c.body.count_only && c.body.scope === "all")).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: "Start rescan" }));
    expect(await screen.findByText(/Done: 2 of 2 events rescanned/)).toBeInTheDocument();
    expect(screen.getByText("1 matched someone new")).toBeInTheDocument();
    expect(onPage).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Rescan again" })).toBeInTheDocument();
  });
});

describe("Event History", () => {
  const renderPage = () => render(<MemoryRouter><EventHistory /></MemoryRouter>);

  it("offers a rescan to administrators only, and search by photo to all", () => {
    const first = renderPage();
    expect(screen.getByRole("button", { name: "Rescan" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search by photo" })).toBeInTheDocument();
    first.unmount();
    h.admin = false;
    renderPage();
    expect(screen.queryByRole("button", { name: "Rescan" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search by photo" })).toBeInTheDocument();
  });

  it("shows who a rescan found, and that the event itself matched nobody", () => {
    h.events = [
      mapRow(row("e1", { event_faces: rescanned(ANN, 0.91) })),
      mapRow(row("e2", { matched: true, person_id: "p-bob", confidence: 0.88, persons: { display_name: "Bob", tags: [] }, event_faces: rescanned(ANN, 0.7) })),
    ];
    renderPage();
    const [ann, bob] = screen.getAllByTestId("event-row");
    expect(ann).toHaveTextContent("Ann");
    expect(ann).toHaveTextContent("Rescan · was Unknown");
    expect(ann).toHaveTextContent("91.0%");
    expect(bob).toHaveTextContent("Bob");
    expect(bob).toHaveTextContent("Rescan: Ann");
  });

  it("lists the events a searched face appears in, most alike first, until the search is cleared", async () => {
    h.events = [mapRow(row("e9", { metadata: { camera_name: "Lobby" } }))];
    h.answer = async () => ({
      face: true, total: 3, indexed: 2,
      events: [
        { ...row("e1", { matched: true, person_id: "p-ann", confidence: 0.9, persons: { display_name: "Ann", tags: [] } }), similarity: 0.97 },
        { ...row("e2"), similarity: 0.81 },
      ],
    });
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Search by photo" }));
    const dialog = await screen.findByTestId("photo-search-dialog");
    const file = new File([new Uint8Array([0xff, 0xd8])], "face.jpg", { type: "image/jpeg" });
    fireEvent.change(within(dialog).getByLabelText("Choose a photo"), { target: { files: [file] } });
    expect(await within(dialog).findByAltText("The photo to search with")).toHaveAttribute("src", "data:image/jpeg;base64,/9j/searched");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Last 7 days" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Search" }));

    const banner = await screen.findByTestId("photo-search-banner");
    expect(banner).toHaveTextContent("2 events with this face");
    expect(banner).toHaveTextContent("Last 7 days");
    expect(banner).toHaveTextContent("2 of 3 events in this period could be searched");
    const search = h.calls.find((c) => c.path === "/events/search")!;
    expect(search.body).toMatchObject({ tenant_id: "t1", image: "data:image/jpeg;base64,/9j/searched", closeness: "close" });
    expect(screen.getByText("Similarity")).toBeInTheDocument();
    const rows = screen.getAllByTestId("event-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("97.0%");
    expect(rows[1]).toHaveTextContent("81.0%");

    fireEvent.click(within(banner).getByRole("button", { name: "Clear search" }));
    expect(screen.queryByTestId("photo-search-banner")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("event-row")).toHaveLength(1);
    expect(screen.getByText("Confidence")).toBeInTheDocument();
  });

  it("says so when the photo has no face to search for", async () => {
    h.answer = async () => ({ face: false, events: [], total: 0, indexed: 0 });
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Search by photo" }));
    const dialog = await screen.findByTestId("photo-search-dialog");
    fireEvent.change(within(dialog).getByLabelText("Choose a photo"), { target: { files: [new File(["x"], "x.jpg", { type: "image/jpeg" })] } });
    await within(dialog).findByAltText("The photo to search with");
    fireEvent.click(within(dialog).getByRole("button", { name: "Search" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("No face was found in this photo");
    expect(screen.queryByTestId("photo-search-banner")).not.toBeInTheDocument();
  });
});

// Kept apart: RealEvent's shape is what the page and the dialogs share.
export type { RealEvent };
