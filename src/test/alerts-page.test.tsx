/**
 * Alerts (src/pages/AlertsPage.tsx): the figures, the inbox with its search,
 * filters and tabs, the selected alert, and what people do with it. The
 * database's side (raising, closing, who may act) is
 * supabase/migrations/20261220100000_alerts.sql, and
 * 20261223100000_person_match_alerts.sql for everyone recognised.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const h = vi.hoisted(() => ({
  role: "admin",
  alerts: [] as Record<string, unknown>[],
  activity: {} as Record<string, unknown[]>,
  rpc: vi.fn(),
  channel: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => {
  const ok = (data: unknown) => Promise.resolve({ data, error: null });
  return {
    supabase: {
      rpc: (fn: string, args: Record<string, unknown>) => {
        h.rpc(fn, args);
        if (fn === "alert_list") {
          return ok(h.alerts.filter((a) => !args.p_status || a.status === args.p_status));
        }
        if (fn === "alert_summary") {
          const count = (s: string) => h.alerts.filter((a) => a.status === s).length;
          return ok([{ total: h.alerts.length, open: count("open"), under_review: count("under_review"), resolved: count("resolved"),
            critical: h.alerts.filter((a) => a.status !== "resolved" && a.severity === "critical").length }]);
        }
        if (fn === "alert_assignees") return ok([{ user_id: "u1", name: "Ada Admin", role: "admin" }]);
        if (fn === "alerts_check") return ok(0);
        if (fn === "alert_act") return ok(h.alerts.find((a) => a.id === args.p_alert));
        return ok(null);
      },
      from: (table: string) => ({
        select: () => ({
          eq: (_c: string, v: string) => ({
            order: () => ok(table === "alert_activity" ? h.activity[v] ?? [] : []),
            maybeSingle: () => ok(h.alerts.find((a) => a.id === v) ?? null),
          }),
        }),
      }),
      channel: (name: string) => {
        h.channel(name);
        const c = { on: () => c, subscribe: () => c };
        return c;
      },
      removeChannel: () => {},
    },
  };
});
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ currentRole: h.role, isPlatformAdmin: false, user: { id: "u1" } }),
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/hooks/useCameras", () => ({ useCameras: () => ({ data: [{ id: "c1", name: "East Lobby" }, { id: "c2", name: "Warehouse A" }] }) }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: (id: string | null) => ({ data: id ? "/reference.jpg" : null }) }));

import AlertsPage from "@/pages/AlertsPage";
import { I18nProvider } from "@/contexts/I18nContext";
import { formatWhen } from "@/components/alerts/strings";
import { sinceFor } from "@/components/alerts/data";

function sample() {
  return [
    { id: "a1", tenant_id: "t1", kind: "watchlist_match", severity: "high", status: "open", resolution: null, camera_id: "c1", gateway_id: null,
      person_id: "p1", event_id: "e1", similarity: 0.964, occurrences: 3, last_seen_at: ago(4), assigned_to: null,
      details: { person_name: "Alex Morgan", camera_name: "East Lobby", gateway_name: "Lobby AI box", thumbnail_url: "/event.jpg" },
      created_at: ago(38), updated_at: ago(4), resolved_at: null, resolved_by: null },
    { id: "a2", tenant_id: "t1", kind: "camera_offline", severity: "critical", status: "open", resolution: null, camera_id: "c2", gateway_id: null,
      person_id: null, event_id: null, similarity: null, occurrences: 1, last_seen_at: ago(65), assigned_to: null,
      details: { camera_name: "Warehouse A", camera_status: "ERROR" }, created_at: ago(65), updated_at: ago(65), resolved_at: null, resolved_by: null },
    { id: "a3", tenant_id: "t1", kind: "gateway_offline", severity: "high", status: "under_review", resolution: null, camera_id: null, gateway_id: "g3",
      person_id: null, event_id: null, similarity: null, occurrences: 1, last_seen_at: ago(137), assigned_to: "u1",
      details: { gateway_name: "Server room AI box", gateway_kind: "aibox", cameras: 4, last_seen_at: ago(140) },
      created_at: ago(137), updated_at: ago(120), resolved_at: null, resolved_by: null },
    { id: "a4", tenant_id: "t1", kind: "engine_offline", severity: "high", status: "resolved", resolution: "auto", camera_id: null, gateway_id: null,
      person_id: null, event_id: null, similarity: null, occurrences: 2, last_seen_at: ago(300), assigned_to: null,
      details: { detail: "The face engine did not answer its health check." }, created_at: ago(310), updated_at: ago(290), resolved_at: ago(290), resolved_by: null },
  ];
}

function renderAt(path = "/alerts") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <MemoryRouter initialEntries={[path]}>
          <AlertsPage />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const listCalls = () => h.rpc.mock.calls.filter(([fn]) => fn === "alert_list").map(([, args]) => args as Record<string, unknown>);

// Midday: the sample's times (minutes ago) are all today, whenever the tests run.
// Only the date is pinned; timers run as usual.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 18, 12, 0, 0));
});
afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  localStorage.clear();
  h.role = "admin";
  h.alerts = sample();
  h.activity = {
    a1: [
      { id: "x1", alert_id: "a1", action: "created", actor_id: null, actor_name: null, note: null, details: {}, created_at: ago(38) },
      { id: "x2", alert_id: "a1", action: "awaiting_verification", actor_id: null, actor_name: null, note: null, details: {}, created_at: ago(38) },
      { id: "x3", alert_id: "a1", action: "seen_again", actor_id: null, actor_name: null, note: null, details: { camera_name: "Main Entrance" }, created_at: ago(12) },
    ],
    a3: [
      { id: "y1", alert_id: "a3", action: "created", actor_id: null, actor_name: null, note: null, details: {}, created_at: ago(137) },
      { id: "y2", alert_id: "a3", action: "acknowledged", actor_id: "u1", actor_name: "Ada Admin", note: null, details: {}, created_at: ago(120) },
    ],
  };
  h.rpc.mockClear();
  h.channel.mockClear();
});

describe("the Alerts page", () => {
  it("asks for the alerts of days chosen on the calendar", async () => {
    h.alerts = sample();
    renderAt("/alerts?from=2026-12-10&to=2026-12-12");
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(0));
    expect(listCalls().at(-1)).toMatchObject({ p_since: new Date(2026, 11, 10).toISOString(), p_until: new Date(2026, 11, 13).toISOString() });
    expect(screen.getByTestId("date-filter")).toHaveTextContent("2026");
  });

  it("shows the figures, the inbox and the newest alert, as the design does", async () => {
    renderAt();
    expect(screen.getByRole("heading", { level: 1, name: "Alerts" })).toBeInTheDocument();
    expect(screen.getByText("Review and respond to security alerts.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("alert-kpi-open")).toHaveTextContent("Open2"));
    expect(screen.getByTestId("alert-kpi-critical")).toHaveTextContent("Critical1");
    expect(screen.getByTestId("alert-kpi-review")).toHaveTextContent("Under review1");
    expect(screen.getByTestId("alert-kpi-resolved")).toHaveTextContent("Resolved1");
    expect(screen.getByTestId("alert-tab-all")).toHaveTextContent("All (4)");

    const inbox = screen.getByTestId("alert-inbox");
    await waitFor(() => expect(within(inbox).getAllByRole("button", { name: /Today|Yesterday|,/ })).toHaveLength(4));
    expect(screen.getByTestId("alert-row-a1")).toHaveTextContent("Match requires review");
    expect(screen.getByTestId("alert-row-a1")).toHaveTextContent("East Lobby · Lobby AI box");
    expect(screen.getByTestId("alert-row-a2")).toHaveTextContent("Camera disconnected");
    expect(screen.getByTestId("alert-row-a2")).toHaveTextContent("Critical");
    expect(screen.getByTestId("alert-row-a3")).toHaveTextContent("AI box offline");
    expect(screen.getByTestId("alert-row-a3")).toHaveTextContent("Under review");
    expect(screen.getByTestId("alert-row-a4")).toHaveTextContent("Recognition service offline");
    expect(screen.getByTestId("alert-row-a4")).toHaveTextContent("Cleared");
    expect(screen.getByTestId("alert-row-a1")).toHaveAttribute("aria-current", "true");

    const detail = screen.getByTestId("alert-detail");
    expect(within(detail).getByRole("heading", { level: 2, name: "Match requires review" })).toBeInTheDocument();
    expect(screen.getByTestId("alert-similarity")).toHaveTextContent("96.4%");
    expect(detail).toHaveTextContent("Manual verification required — not a confirmed match.");
    expect(detail).toHaveTextContent("Alex Morgan");
    expect(detail).toHaveTextContent("3 times, last at");
    expect(within(detail).getByRole("img", { name: "Reference image" })).toHaveAttribute("src", expect.stringMatching(/\/reference\.jpg$/));
    await waitFor(() => expect(screen.getByTestId("alert-activity")).toHaveTextContent("Seen again at Main Entrance"));
    expect(screen.getByTestId("alert-activity")).toHaveTextContent("Alert createdToday");
    expect(screen.getByTestId("alert-activity")).toHaveTextContent("Awaiting manual verification");
  });

  it("follows changes live and runs the device check while open", async () => {
    renderAt();
    await waitFor(() => expect(h.channel).toHaveBeenCalledWith("alerts-t1"));
    expect(h.rpc).toHaveBeenCalledWith("alerts_check", { p_tenant: "t1" });
  });

  it("asks for the last 24 hours unless told otherwise", async () => {
    renderAt();
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(0));
    const since = Date.parse(listCalls()[0].p_since as string);
    expect(Math.abs(Date.now() - 86_400_000 - since)).toBeLessThan(10_000);
    expect(listCalls()[0]).toMatchObject({ p_tenant: "t1", p_status: null, p_severity: null, p_camera: null, p_query: null, p_kinds: null });
  });

  it("filters from the address: range, state, severity and camera", async () => {
    renderAt("/alerts?range=all&status=open&severity=critical&camera=c2");
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(0));
    expect(listCalls().at(-1)).toMatchObject({ p_since: null, p_status: "open", p_severity: "critical", p_camera: "c2" });
    expect(screen.getByTestId("alert-tab-open")).toHaveAttribute("aria-selected", "true");
  });

  it("a tab or a figure narrows the inbox", async () => {
    renderAt();
    await waitFor(() => expect(screen.getByTestId("alert-row-a1")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("alert-tab-resolved"));
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ p_status: "resolved" }));
    await waitFor(() => expect(screen.queryByTestId("alert-row-a1")).not.toBeInTheDocument());
    expect(screen.getByTestId("alert-row-a4")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("alert-kpi-critical"));
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ p_status: null, p_severity: "critical" }));
  });

  it("searches what is typed, and finds kinds by their title", async () => {
    renderAt();
    await waitFor(() => expect(screen.getByTestId("alert-row-a1")).toBeInTheDocument());
    fireEvent.change(screen.getByRole("searchbox", { name: "Search alerts" }), { target: { value: "offline" } });
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ p_query: "offline" }), { timeout: 2000 });
    expect(new Set(listCalls().at(-1)!.p_kinds as string[])).toEqual(new Set(["gateway_offline", "engine_offline"]));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search alerts" }), { target: { value: "disconnected" } });
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ p_query: "disconnected", p_kinds: ["camera_offline"] }), { timeout: 2000 });
  });

  it("says when there are no alerts", async () => {
    h.alerts = [];
    renderAt();
    await waitFor(() => expect(screen.getByTestId("alert-empty")).toHaveTextContent("No alerts"));
    expect(screen.getByTestId("alert-empty")).toHaveTextContent("Nothing needs attention right now.");
  });
});

describe("acting on an alert", () => {
  it("acknowledges an open alert, or dismisses it", async () => {
    renderAt();
    const detail = await screen.findByTestId("alert-detail");
    fireEvent.click(within(detail).getByRole("button", { name: "Acknowledge" }));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("alert_act", { p_alert: "a1", p_action: "acknowledge", p_note: null, p_assignee: null }));
    fireEvent.click(within(detail).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("alert_act", { p_alert: "a1", p_action: "dismiss", p_note: null, p_assignee: null }));
  });

  it("resolves one under review: a device that went quiet", async () => {
    renderAt("/alerts?alert=a3");
    const detail = await screen.findByTestId("alert-detail");
    expect(within(detail).getByRole("heading", { level: 2, name: "AI box offline" })).toBeInTheDocument();
    expect(detail).toHaveTextContent("This device has stopped reporting, so the cameras it reads are not watched.");
    expect(detail).toHaveTextContent("Cameras4");
    expect(within(detail).queryByRole("button", { name: "Acknowledge" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("alert-activity")).toHaveTextContent("Acknowledged by Ada Admin"));
    fireEvent.click(within(detail).getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("alert_act", { p_alert: "a3", p_action: "resolve", p_note: null, p_assignee: null }));
  });

  it("offers to reopen a closed one, and says how it was closed", async () => {
    renderAt("/alerts?alert=a4");
    const detail = await screen.findByTestId("alert-detail");
    expect(detail).toHaveTextContent("Closed by itself: the problem cleared.");
    expect(within(detail).getByRole("button", { name: "Reopen" })).toBeEnabled();
  });

  it("lets a viewer look but not act", async () => {
    h.role = "viewer";
    renderAt();
    const detail = await screen.findByTestId("alert-detail");
    expect(within(detail).getByRole("button", { name: "Acknowledge" })).toBeDisabled();
    expect(within(detail).getByRole("button", { name: "Dismiss" })).toBeDisabled();
    expect(detail).toHaveTextContent("Viewers can look at alerts but not act on them.");
    expect(within(detail).queryByRole("combobox", { name: "Assigned operator" })).not.toBeInTheDocument();
  });
});

describe("everyone a camera recognises", () => {
  /** A recognised person who is not on the watchlist: one alert for their visit (the newest here). */
  const visit = (over: Record<string, unknown> = {}) => ({
    id: "a5", tenant_id: "t1", kind: "person_match", severity: "low", status: "open", resolution: null, camera_id: "c1", gateway_id: null,
    person_id: "p5", event_id: "e5", similarity: 0.912, occurrences: 4, last_seen_at: ago(2), assigned_to: null,
    details: { person_name: "Sam Lee", camera_name: "East Lobby", gateway_name: "Lobby AI box", thumbnail_url: "/visit.jpg", last_camera_name: "Server room" },
    created_at: ago(1), updated_at: ago(2), resolved_at: null, resolved_by: null, ...over,
  });

  it("lists a low alert for the visit, with the photo and how often they were seen", async () => {
    h.alerts = [visit(), ...sample()];
    h.activity.a5 = [
      { id: "z1", alert_id: "a5", action: "created", actor_id: null, actor_name: null, note: null, details: {}, created_at: ago(25) },
      { id: "z2", alert_id: "a5", action: "seen_again", actor_id: null, actor_name: null, note: null, details: { camera_name: "Server room" }, created_at: ago(2) },
    ];
    renderAt();
    const row = await screen.findByTestId("alert-row-a5");
    expect(row).toHaveTextContent("Person recognised");
    expect(row).toHaveTextContent("East Lobby · Lobby AI box");
    expect(row).toHaveTextContent("Low");
    expect(screen.getByTestId("alert-count-a5")).toHaveTextContent("4 sightings");
    expect(row.querySelector("img")).toHaveAttribute("src", expect.stringMatching(/\/visit\.jpg$/));
    // A watchlist match counts its sightings too; a camera that went offline has none to count.
    expect(screen.getByTestId("alert-count-a1")).toHaveTextContent("3 sightings");
    expect(screen.queryByTestId("alert-count-a2")).not.toBeInTheDocument();

    const detail = screen.getByTestId("alert-detail");
    expect(within(detail).getByRole("heading", { level: 2, name: "Person recognised" })).toBeInTheDocument();
    expect(screen.getByTestId("alert-similarity")).toHaveTextContent("91.2%");
    expect(detail).toHaveTextContent("A known person was recognised. The alert closes by itself when they have not been seen for 30 minutes.");
    expect(detail).not.toHaveTextContent("Manual verification required");
    expect(detail).toHaveTextContent("Sam Lee");
    expect(detail).toHaveTextContent("4 times, last at");
    expect(within(detail).getByRole("img", { name: "Detected face" })).toHaveAttribute("src", expect.stringMatching(/\/visit\.jpg$/));
    expect(within(detail).getByRole("img", { name: "Reference image" })).toHaveAttribute("src", expect.stringMatching(/\/reference\.jpg$/));
    await waitFor(() => expect(screen.getByTestId("alert-activity")).toHaveTextContent("Seen again at Server room"));
    expect(screen.getByTestId("alert-activity")).not.toHaveTextContent("Awaiting manual verification");
    expect(within(detail).getByRole("button", { name: "Acknowledge" })).toBeEnabled();
  });

  it("says a visit that ended closed by itself", async () => {
    h.alerts = [visit({ status: "resolved", resolution: "auto", resolved_at: ago(1), occurrences: 1 })];
    h.activity.a5 = [
      { id: "z1", alert_id: "a5", action: "created", actor_id: null, actor_name: null, note: null, details: {}, created_at: ago(40) },
      { id: "z3", alert_id: "a5", action: "auto_resolved", actor_id: null, actor_name: null, note: "not_seen", details: {}, created_at: ago(1) },
    ];
    renderAt();
    const detail = await screen.findByTestId("alert-detail");
    expect(screen.getByTestId("alert-row-a5")).toHaveTextContent("Cleared");
    expect(screen.queryByTestId("alert-count-a5")).not.toBeInTheDocument();
    expect(detail).toHaveTextContent("Closed by itself: not seen for 30 minutes.");
    await waitFor(() => expect(screen.getByTestId("alert-activity")).toHaveTextContent("Not seen for 30 minutes: closed by itself"));
    expect(within(detail).getByRole("button", { name: "Reopen" })).toBeEnabled();
  });

  it("one taken up stays open until someone closes it", async () => {
    h.alerts = [visit({ status: "under_review", assigned_to: "u1" })];
    renderAt();
    const detail = await screen.findByTestId("alert-detail");
    expect(detail).toHaveTextContent("A known person was recognised. It is under review, so it stays open until someone closes it.");
    expect(detail).not.toHaveTextContent("closes by itself");
    expect(within(detail).getByRole("button", { name: "Resolve" })).toBeEnabled();
  });

  it("finds them by the kind's title", async () => {
    renderAt();
    await waitFor(() => expect(screen.getByTestId("alert-row-a1")).toBeInTheDocument());
    fireEvent.change(screen.getByRole("searchbox", { name: "Search alerts" }), { target: { value: "recognised" } });
    await waitFor(() => expect(listCalls().at(-1)).toMatchObject({ p_query: "recognised", p_kinds: ["person_match"] }), { timeout: 2000 });
  });
});

describe("how times read", () => {
  const now = new Date(2026, 11, 18, 15, 0, 0);
  it("names today and yesterday, and dates the rest", () => {
    expect(formatWhen(new Date(2026, 11, 18, 14, 27, 16).toISOString(), "en", now)).toBe("Today, 02:27:16 PM");
    expect(formatWhen(new Date(2026, 11, 17, 9, 5, 0).toISOString(), "en", now)).toBe("Yesterday, 09:05:00 AM");
    expect(formatWhen(new Date(2026, 11, 12, 9, 5, 0).toISOString(), "en", now)).toBe("Dec 12, 09:05:00 AM");
    expect(formatWhen(new Date(2025, 0, 2, 9, 5, 0).toISOString(), "en", now)).toBe("Jan 2, 2025, 09:05:00 AM");
    expect(formatWhen(new Date(2026, 11, 18, 14, 27, 16).toISOString(), "es", now)).toMatch(/^Hoy, 14:27:16$/);
  });

  it("counts the range back from now", () => {
    const t = Date.UTC(2026, 11, 18, 12);
    expect(sinceFor("hour", t)).toBe(new Date(t - 3_600_000).toISOString());
    expect(sinceFor("week", t)).toBe(new Date(t - 7 * 86_400_000).toISOString());
    expect(sinceFor("all", t)).toBeNull();
  });
});

describe("the old address", () => {
  it("the menu points at /alerts, for everyone who can see events", async () => {
    const { readFileSync } = await import("node:fs");
    const sidebar = readFileSync("src/components/AppSidebar.tsx", "utf8");
    expect(sidebar).toContain('{ titleKey: "nav.alerts", path: "/alerts", icon: Bell, permission: "view_events", menuKey: "alerts" }');
    const app = readFileSync("src/App.tsx", "utf8");
    expect(app).toContain('<Route path="/settings/alerts" element={<Navigate to="/alerts" replace />} />');
    await act(async () => {});
  });
});
