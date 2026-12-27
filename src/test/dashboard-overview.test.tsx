/**
 * The dashboard's figures (src/pages/Dashboard.tsx): the tiles, chart and
 * busiest cameras come from one security_overview call for the place and
 * period in the address, each labelled for what it counts; a failed call is
 * said, with no zeros in its place. The database's side is
 * supabase/migrations/20270103100000_overview_investigation.sql.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/locales/en";

const SITE = "11111111-1111-4111-8111-111111111111";
const SITE2 = "11111111-1111-4111-8111-222222222222";
const BUILDING = "22222222-2222-4222-8222-222222222222";
const GROUP = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  answer: null as unknown,
  error: null as { message: string } | null,
  tables: {} as Record<string, unknown[]>,
  locale: "en",
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (fn: string, args: Record<string, unknown>) => {
      h.rpc(fn, args);
      return Promise.resolve(h.error ? { data: null, error: h.error } : { data: h.answer, error: null });
    },
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      Object.assign(chain, {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        then: (res: (v: unknown) => unknown) => Promise.resolve({ data: h.tables[table] ?? [], error: null }).then(res),
      });
      return chain;
    },
  },
}));
vi.mock("@/hooks/useLiveActivity", () => ({ useLiveActivity: () => ({ events: [], loading: false, live: false }) }));
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (k: string) => en[k] ?? k, locale: h.locale, dir: "ltr" }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, isTrial: false }) }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1", company_name: "Acme" } }) }));
vi.mock("@/contexts/LicenseContext", () => ({ useLicense: () => ({ isLicensed: true, license: { status: "active" } }) }));
vi.mock("@/stores/settingsStore", () => ({ useSettings: () => ({ settings: { recognitionEnabled: true, matchThreshold: 0.5, recognitionFps: 5 } }) }));
vi.mock("@/lib/preloader", () => ({
  getCachedProvider: () => ({ ready: false, engine: null, provider: "checking" }),
  whenProviderKnown: () => new Promise(() => {}),
}));
vi.mock("@/components/dashboard/GatewayHealth", () => ({ GatewayHealth: () => <div data-testid="gateway-health" /> }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: () => ({ data: null }) }));
vi.mock("sonner", () => ({ toast: { warning: vi.fn() } }));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

import Dashboard from "@/pages/Dashboard";
import { tileSpecs } from "@/components/dashboard/OverviewTiles";
import { NO_FILTERS } from "@/components/dashboard/present";
import type { Overview } from "@/components/dashboard/data";

function overview(over: Partial<Overview> = {}): Overview {
  const until = Date.now();
  return {
    since: new Date(until - 24 * 3_600_000).toISOString(),
    until: new Date(until).toISOString(),
    bucket: "hour",
    cameras: { total: 5, online: 4, offline: 1, other: 0 },
    devices: { total: 2, online: 2, offline: 0 },
    events: { total: 42, matched: 34, unknown: 8, people: 3 },
    watchlist: { potential: 6, pending: 3, confirmed: 2, rejected: 1, inconclusive: 0 },
    alerts: { open: 4, under_review: 1, critical_open: 2, raised: 5, resolved: 1 },
    incidents: { open: 2, escalated: 1, unassigned: 2, opened: 2 },
    enrollment: { people: 17, watchlist: 3 },
    series: [{ t: new Date(until - 3 * 3_600_000).toISOString(), total: 42, matched: 34 }],
    top_cameras: [
      { camera_id: "c1", name: "Main gate", events: 30, matched: 25 },
      { camera_id: "c2", name: "Lobby", events: 12, matched: 9 },
    ],
    license: { edition: "Enterprise", state: "active", expires_at: "2027-12-27T00:00:00Z" },
    ...over,
  };
}

function show(path = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}><Dashboard /></MemoryRouter>
    </QueryClientProvider>,
  );
}
const tile = (key: string) => screen.findByTestId(`tile-${key}`);
const lastArgs = () => h.rpc.mock.calls.filter((c) => c[0] === "security_overview").at(-1)?.[1] as Record<string, string | null>;

beforeEach(() => {
  h.rpc.mockReset();
  h.answer = overview();
  h.error = null;
  h.locale = "en";
  h.tables = {
    sites: [{ id: SITE, name: "Headquarters" }, { id: SITE2, name: "Warehouse East" }],
    buildings: [{ id: BUILDING, name: "Main building", site_id: SITE }],
    floors: [{ id: "f1", name: "Ground floor", building_id: BUILDING, level: 0 }],
    camera_groups: [{ id: GROUP, name: "Entrances" }],
  };
});

describe("the dashboard's tiles", () => {
  it("label each figure for what it counts, and link to its page", async () => {
    show();
    const cameras = await tile("cameras");
    expect(cameras).toHaveTextContent("Cameras online");
    expect(within(cameras).getByTestId("tile-cameras-value")).toHaveTextContent("4");
    expect(cameras).toHaveTextContent("/ 5");
    expect(within(cameras).getByText("1 offline").closest("li")).toHaveAttribute("data-tone", "bad");
    expect(cameras).toHaveAttribute("href", "/cameras");
    // The old tiles: people under "Total Cameras", every camera under "Cameras Online".
    expect(screen.queryByText("Total Cameras")).not.toBeInTheDocument();

    const devices = await tile("devices");
    expect(devices).toHaveTextContent("Edge devices online");
    expect(devices).toHaveTextContent("2/ 2");
    expect(devices).toHaveAttribute("href", "/gateway");

    const events = await tile("events");
    expect(within(events).getByTestId("tile-events-value")).toHaveTextContent("42");
    expect(events).toHaveTextContent("34 matched");
    expect(events).toHaveTextContent("8 unknown");
    expect(events).toHaveTextContent("Last 24 hours");
    expect(events).toHaveAttribute("href", "/events");

    const watchlist = await tile("watchlist");
    expect(watchlist).toHaveTextContent("Potential watchlist matches");
    expect(within(watchlist).getByTestId("tile-watchlist-value")).toHaveTextContent("6");
    expect(within(watchlist).getByText("3 awaiting review").closest("li")).toHaveAttribute("data-tone", "warn");
    expect(within(watchlist).getByText("2 confirmed").closest("li")).toHaveAttribute("data-tone", "good");
    expect(watchlist).toHaveTextContent("1 rejected");
    expect(watchlist).toHaveTextContent(/unverified until a person has reviewed them/i);

    const alerts = await tile("alerts");
    expect(within(alerts).getByTestId("tile-alerts-value")).toHaveTextContent("4");
    expect(within(alerts).getByText("2 critical").closest("li")).toHaveAttribute("data-tone", "bad");
    expect(alerts).toHaveAttribute("href", "/alerts");

    const incidents = await tile("incidents");
    expect(within(incidents).getByTestId("tile-incidents-value")).toHaveTextContent("2");
    expect(incidents).toHaveTextContent("1 escalated");
    expect(incidents).toHaveTextContent("2 unassigned");
    expect(incidents).toHaveAttribute("href", "/incidents");

    const enrolled = await tile("enrolled");
    expect(enrolled).toHaveTextContent("Enrolled people");
    expect(within(enrolled).getByTestId("tile-enrolled-value")).toHaveTextContent("17");
    expect(enrolled).toHaveTextContent("3 on the watchlist");

    const licence = await tile("licence");
    expect(within(licence).getByTestId("tile-licence-value")).toHaveTextContent("Enterprise");
    expect(within(licence).getByText("Active").closest("li")).toHaveAttribute("data-tone", "good");
    expect(licence.querySelector('[data-tone="bad"], [data-tone="warn"]')).toBeNull();

    expect(document.body.textContent).not.toMatch(/identified/i);
  });

  it("ask once, for everywhere over the last 24 hours, when the address says nothing", async () => {
    show();
    await tile("cameras");
    const args = lastArgs();
    expect(args).toMatchObject({ p_tenant: "t1", p_site: null, p_building: null, p_floor: null, p_group: null });
    expect(Date.parse(args.p_until!) - Date.parse(args.p_since!)).toBe(24 * 3_600_000);
    expect(h.rpc.mock.calls.filter((c) => c[0] === "security_overview")).toHaveLength(1);
    // Nothing is counted in the browser any more.
    expect(h.rpc.mock.calls.every((c) => c[0] === "security_overview")).toBe(true);
  });

  it("ask for the place and period in the address, and show them chosen", async () => {
    show(`/?site=${SITE}&building=${BUILDING}&group=${GROUP}&period=7d`);
    await tile("cameras");
    const args = lastArgs();
    expect(args).toMatchObject({ p_site: SITE, p_building: BUILDING, p_floor: null, p_group: GROUP });
    const since = new Date(args.p_since!);
    expect([since.getHours(), since.getMinutes()]).toEqual([0, 0]);
    expect(Math.round((Date.now() - since.getTime()) / 86_400_000)).toBeGreaterThanOrEqual(6);
    await waitFor(() => expect(screen.getByTestId("filter-site")).toHaveTextContent("Headquarters"));
    expect(screen.getByTestId("filter-building")).toHaveTextContent("Main building");
    expect(screen.getByTestId("filter-floor")).toHaveTextContent("All floors");
    expect(screen.getByTestId("filter-group")).toHaveTextContent("Entrances");
    expect(screen.getByTestId("filter-period")).toHaveTextContent("Last 7 days");
    expect(await tile("events")).toHaveTextContent("Last 7 days");
    // Devices and incidents are counted by site: said, when the view is finer.
    expect(await tile("devices")).toHaveTextContent(/counted by site/i);
    expect(await tile("incidents")).toHaveTextContent(/counted by site/i);
  });

  it("offer buildings only once a site is chosen, and no site filters to a company with no sites", async () => {
    const first = show();
    await tile("cameras");
    await waitFor(() => expect(screen.getByTestId("filter-site")).toBeInTheDocument());
    expect(screen.queryByTestId("filter-building")).not.toBeInTheDocument();
    expect(screen.queryByTestId("filter-reset")).not.toBeInTheDocument();
    first.unmount();

    h.tables = { camera_groups: [{ id: GROUP, name: "Entrances" }] };
    show();
    await tile("cameras");
    await waitFor(() => expect(screen.getByTestId("filter-group")).toBeInTheDocument());
    expect(screen.queryByTestId("filter-site")).not.toBeInTheDocument();
    expect(screen.getByTestId("filter-period")).toBeInTheDocument();
  });

  it("leave incidents out for someone who may not see them", async () => {
    h.answer = overview({ incidents: null });
    show();
    await tile("alerts");
    expect(screen.queryByTestId("tile-incidents")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^tile-[a-z]+$/)).toHaveLength(7);
  });

  it("show a licence in its grace period in amber and an expired one in red, with the date", () => {
    const text = Object.assign((k: string, v?: Record<string, string | number>) => `~${k}${v ? `:${Object.values(v).join(",")}` : ""}`, {
      locale: "en" as const, n: String, moment: String, clock: String, date: (iso: string) => iso.slice(0, 10),
    });
    const licence = (state: string) =>
      tileSpecs(overview({ license: { edition: "Professional", state, expires_at: "2026-12-01T00:00:00Z" } }), NO_FILTERS, text as never, "p").find((t) => t.key === "licence")!;
    expect(licence("grace").lines).toEqual([
      { key: "state", text: "~licence.state.grace", tone: "warn" },
      { key: "date", text: "~licence.expiredOn:2026-12-01", tone: "warn" },
    ]);
    expect(licence("expired").lines.map((l) => l.tone)).toEqual(["bad", "bad"]);
    expect(licence("active").lines).toEqual([
      { key: "state", text: "~licence.state.active", tone: "good" },
      { key: "date", text: "~licence.expires:2026-12-01", tone: undefined },
    ]);
  });

  it("are in the console's language", async () => {
    h.locale = "es";
    show();
    expect(await tile("watchlist")).toHaveTextContent("Posibles coincidencias con la lista de vigilancia");
    expect(await tile("cameras")).toHaveTextContent("1 sin conexión");
  });
});

describe("the chart and the busiest cameras", () => {
  it("draw the period's events and rank the cameras", async () => {
    show();
    await tile("events");
    expect(screen.getByTestId("events-chart")).toHaveTextContent("Recognition events");
    expect(screen.getByTestId("events-chart")).toHaveTextContent("per hour");
    expect(screen.getByTestId("events-chart-plot")).toBeInTheDocument();
    expect(screen.queryByTestId("events-chart-empty")).not.toBeInTheDocument();
    const cameras = screen.getAllByTestId("busiest-camera");
    expect(cameras).toHaveLength(2);
    expect(cameras[0]).toHaveTextContent("Main gate");
    expect(cameras[0]).toHaveTextContent("30 events");
    expect(cameras[0]).toHaveTextContent("25 matched");
  });

  it("say a period had no events, rather than draw a flat line", async () => {
    h.answer = overview({ bucket: "day", events: { total: 0, matched: 0, unknown: 0, people: 0 }, series: [], top_cameras: [] });
    show("/?period=custom&from=2026-01-05&to=2026-01-08");
    await tile("events");
    expect(screen.getByTestId("events-chart-empty")).toHaveTextContent("No recognition events in this period.");
    expect(screen.queryByTestId("events-chart-plot")).not.toBeInTheDocument();
    expect(screen.getByTestId("busiest-cameras-empty")).toBeInTheDocument();
    expect(lastArgs()).toMatchObject({ p_since: new Date(2026, 0, 5).toISOString(), p_until: new Date(2026, 0, 9).toISOString() });
  });
});

describe("when the figures cannot be read", () => {
  it("says so with the server's words and a retry, and shows no zeros", async () => {
    h.error = { message: "your role cannot see this dashboard" };
    show();
    const error = await screen.findByTestId("dashboard-error");
    expect(error).toHaveTextContent("The dashboard figures could not be loaded");
    expect(error).toHaveTextContent("your role cannot see this dashboard");
    expect(screen.queryAllByTestId(/^tile-/)).toHaveLength(0);
    expect(screen.queryByTestId("events-chart")).not.toBeInTheDocument();
    // What does not depend on the figures is still there.
    expect(screen.getByTestId("gateway-health")).toBeInTheDocument();
    expect(screen.getByTestId("activity-matched-only")).toBeInTheDocument();

    h.error = null;
    fireEvent.click(screen.getByTestId("dashboard-retry"));
    expect(within(await tile("events")).getByTestId("tile-events-value")).toHaveTextContent("42");
    expect(screen.queryByTestId("dashboard-error")).not.toBeInTheDocument();
  });

  it("an answer that is not an overview is an error, not a page of zeros", async () => {
    h.answer = [];
    show();
    expect(await screen.findByTestId("dashboard-error")).toBeInTheDocument();
    expect(screen.queryAllByTestId(/^tile-/)).toHaveLength(0);
  });

  it("shows placeholders, not figures, while the first answer is awaited", () => {
    show();
    expect(screen.getByTestId("dashboard-tiles-loading")).toBeInTheDocument();
    expect(screen.queryAllByTestId(/^tile-/)).toHaveLength(0);
  });
});
