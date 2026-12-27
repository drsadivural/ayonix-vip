/**
 * The dashboard's Live Activity list: each event's face, time, who, camera,
 * confidence and whether it was a match; a click shows the face large. The
 * people and faces are fictional.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/locales/en";
import type { RealEvent } from "@/hooks/useEventHistory";

const h = vi.hoisted(() => ({
  activity: { events: [] as unknown[], loading: false, live: true },
  asked: [] as unknown[],
}));

vi.mock("@/hooks/useLiveActivity", () => ({
  useLiveActivity: (_limit?: number, opts?: unknown) => (h.asked.push(opts), h.activity),
}));
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (k: string) => en[k] ?? k, locale: "en", dir: "ltr" }) }));
// The figures above the list have their own tests (dashboard-overview.test.tsx): here they are still being read.
vi.mock("@/components/dashboard/data", () => ({
  useOverview: () => ({ data: undefined, isError: false, isPlaceholderData: false, isFetching: true, error: null, dataUpdatedAt: 0, refetch: () => Promise.resolve() }),
  usePlaces: () => ({ data: undefined }),
  useScopeCameras: () => null,
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, isTrial: false }) }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1", company_name: "Acme" } }) }));
vi.mock("@/contexts/LicenseContext", () => ({ useLicense: () => ({ isLicensed: true, license: { status: "active" } }) }));
vi.mock("@/stores/settingsStore", () => ({ useSettings: () => ({ settings: { recognitionEnabled: true, matchThreshold: 0.5, recognitionFps: 5 } }) }));
vi.mock("@/lib/preloader", () => ({
  getCachedProvider: () => ({ ready: false, engine: null, provider: "checking" }),
  whenProviderKnown: () => new Promise(() => {}),
}));
vi.mock("@/components/dashboard/GatewayHealth", () => ({ GatewayHealth: () => null }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: () => ({ data: null }) }));
vi.mock("@/integrations/supabase/client", () => {
  const chain: Record<string, unknown> = {};
  Object.assign(chain, {
    select: () => chain,
    eq: () => chain,
    gte: () => chain,
    order: () => chain,
    limit: () => chain,
    then: (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 0 }).then(res),
  });
  return { supabase: { from: () => chain, rpc: () => Promise.resolve({ data: [], error: null }) } };
});
vi.mock("sonner", () => ({ toast: { warning: vi.fn() } }));

// The chart measures its box (ResizeObserver), which jsdom does not have.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

import Dashboard from "@/pages/Dashboard";

function ev(id: string, minute: number, over: Partial<RealEvent>): RealEvent {
  return {
    id,
    timestamp: new Date(Date.UTC(2026, 11, 20, 9, minute)).toISOString(),
    cameraId: null,
    cameraName: "Local Webcam",
    eventType: "UNKNOWN",
    personId: null,
    personName: null,
    personTags: [],
    confidence: 0,
    thumbnailUrl: `https://frs.test/${id}.jpg`,
    matched: false,
    metadata: null,
    ...over,
  };
}

beforeEach(() => {
  h.asked = [];
  localStorage.removeItem("ayonix:dashboard:matched-only");
  h.activity = {
    loading: false,
    live: true,
    events: [
      ev("e3", 3, { eventType: "RECOGNIZED", matched: true, personId: "p-ada", personName: "Ada Lane", confidence: 0.962 }),
      ev("e2", 2, { cameraName: "Front door" }),
      ev("e1", 1, { eventType: "RECOGNIZED", matched: true, personId: "p-ben", personName: "Ben Okafor", confidence: 0.91, thumbnailUrl: null }),
    ],
  };
});

const renderDashboard = () => render(<MemoryRouter><Dashboard /></MemoryRouter>);

describe("Live Activity on the dashboard", () => {
  it("shows each event's face, who it was, where, and how sure", () => {
    renderDashboard();
    const rows = screen.getAllByTestId("activity-row");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByTestId("event-thumb")).toHaveAttribute("src", "https://frs.test/e3.jpg");
    expect(rows[0]).toHaveTextContent("Ada Lane");
    expect(rows[0]).toHaveTextContent("Local Webcam");
    expect(rows[0]).toHaveTextContent("96.2%");
    expect(rows[0]).toHaveTextContent("Match");
    expect(rows[1]).toHaveTextContent("Unknown");
    expect(rows[1]).toHaveTextContent("Front door");
    expect(within(rows[1]).getByTestId("event-thumb")).toHaveAttribute("src", "https://frs.test/e2.jpg");
    // No photo kept: an empty frame, not a broken picture.
    expect(within(rows[2]).getByTestId("event-thumb-empty")).toBeInTheDocument();
    expect(screen.getByText("Face")).toBeInTheDocument();
    expect(screen.getByTestId("activity-live")).toHaveTextContent("Live");
  });

  it("shows the face large on a click", () => {
    renderDashboard();
    fireEvent.click(screen.getAllByTestId("activity-row")[0]);
    const dialog = screen.getByTestId("event-face-dialog");
    expect(within(dialog).getByRole("img", { name: "The face the camera caught: Ada Lane" })).toHaveAttribute("src", "https://frs.test/e3.jpg");
  });

  it("shows matches only when asked, and remembers it", () => {
    renderDashboard();
    expect(h.asked.at(-1)).toEqual({ matchedOnly: false });
    const toggle = screen.getByRole("switch", { name: "Matched only" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(h.asked.at(-1)).toEqual({ matchedOnly: true });
    expect(localStorage.getItem("ayonix:dashboard:matched-only")).toBe("1");

    // Shown again: still on.
    h.activity = { loading: false, live: true, events: [] };
    renderDashboard();
    expect(h.asked.at(-1)).toEqual({ matchedOnly: true });
    expect(screen.getAllByText("No matches yet").length).toBeGreaterThan(0);
  });

  it("says there is nothing yet", () => {
    h.activity = { loading: false, live: true, events: [] };
    renderDashboard();
    expect(screen.queryAllByTestId("activity-row")).toHaveLength(0);
    expect(screen.getAllByText(en["common.noData"]).length).toBeGreaterThan(0);
  });
});
