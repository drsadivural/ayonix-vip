/** The Reports page with the database answered by the test; the figures themselves are checked in tests/integration/reports.itest.ts. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rpc: vi.fn(), rpcs: {} as Record<string, unknown>, errors: {} as Record<string, { message: string }>, tables: {} as Record<string, unknown>,
  permissions: new Set<string>(), download: vi.fn(), toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q;
    q.maybeSingle = () => Promise.resolve({ data: (h.tables[table] as unknown[] ?? [])[0] ?? null, error: null });
    q.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: h.tables[table] ?? [], error: null }).then(ok);
    return q;
  };
  return { supabase: { from, rpc: (name: string, args: unknown) => { h.rpc(name, args); return Promise.resolve(h.errors[name] ? { data: null, error: h.errors[name] } : { data: h.rpcs[name] ?? null, error: null }); } } };
});
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasPermission: (p: string) => h.permissions.has(p) }) }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ locale: "en", dir: "ltr", t: (k: string) => k }) }));
vi.mock("@/hooks/useModules", () => ({ useModules: () => ({ hasModule: () => true, entitlements: null }) }));
vi.mock("@/components/dates/DateRangeFilter", () => ({ DateRangeFilter: () => null }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/components/investigation/present", async (real) => ({ ...(await real<object>()), downloadText: h.download }));

import ReportsPage from "@/pages/ReportsPage";
import { REPORT_DICTIONARIES } from "@/components/reports/strings";
import { change, dayLabel, duration, periodLabel } from "@/components/reports/present";
import type { ReportData } from "@/components/reports/data";

const data = (over: Partial<ReportData> = {}): ReportData => ({
  since: "2026-06-09T15:00:00Z", until: "2026-06-11T15:00:00Z", timezone: "Asia/Tokyo", generated_at: "2026-06-12T00:00:00Z",
  events: { total: 40, matched: 10, unknown: 30, people: 4 }, previous: { events: 20, matched: 0, alerts: 2 },
  days: [{ day: "2026-06-10", total: 15, matched: 5 }, { day: "2026-06-11", total: 25, matched: 5 }], hours: Array.from({ length: 24 }, (_, i) => i % 3),
  cameras: [{ name: "=Gate", site: "North", events: 40, matched: 10 }], cameras_silent: 2, cameras_total: 3, sites: [{ name: "North", events: 40, matched: 10 }],
  reviews: { confirmed: 2, rejected: 1, unsure: 0, none: 7 },
  alerts: { raised: 3, still_open: 1, handled: 2, median_minutes: 75, by_kind: { camera_offline: 2, brand_new: 1 }, by_severity: { high: 3 } },
  incidents: { opened: 1, closed: 0, open_now: 4, by_priority: {} }, enrolment: { added: 2, total: 90 }, ...over,
});
const show = (at = "/reports") => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[at]}><ReportsPage /></MemoryRouter></QueryClientProvider>,
);

beforeEach(() => {
  vi.clearAllMocks();
  h.permissions = new Set(["view_reports", "manage_alert_rules"]);
  h.errors = {}; h.tables = {};
  h.rpcs = { security_report: data(), audit_log_action: 1, report_schedule_save: "s1" };
});

describe("Reports page", () => {
  it("shows the figures, the comparison, and that a match is not a confirmation", async () => {
    show();
    expect(await screen.findByTestId("tile-events")).toHaveTextContent("+100% on the period before (20)");
    expect(screen.getByTestId("tile-matched")).toHaveTextContent("Nothing in the period before to compare with");
    expect(screen.getByTestId("tile-alerts")).toHaveTextContent("Half were handled within 1 h 15 min (2 handled by people)");
    expect(screen.getByTestId("report-view")).toHaveTextContent("Only a person's review confirms it");
    expect(screen.getByTestId("report-view")).toHaveTextContent("Jun 10, 2026 – Jun 11, 2026");
    expect(screen.getByTestId("facts-reviews")).toHaveTextContent("Not reviewed7");
    expect(screen.getByText("2 of 3 cameras recorded no event.")).toBeInTheDocument();
    expect(screen.getByText("brand_new")).toBeInTheDocument();
  });

  it("draws nothing for an empty period, and hides what the reader may not see", async () => {
    h.rpcs.security_report = data({ events: { total: 0, matched: 0, unknown: 0, people: 0 }, cameras: [], incidents: null, enrolment: null, alerts: { raised: 0, still_open: 0, handled: 0, median_minutes: null, by_kind: {}, by_severity: {} } });
    show();
    expect(await screen.findByText("No events in this period.")).toBeInTheDocument();
    expect(screen.queryByTestId("chart-days")).toBeNull();
    expect(screen.queryByTestId("tile-incidents")).toBeNull();
    expect(screen.getByTestId("tile-alerts")).toHaveTextContent("None handled by a person");
  });

  it("records an export before making the file, and guards the spreadsheet", async () => {
    show();
    await screen.findByTestId("tile-events");
    fireEvent.click(screen.getByTestId("report-csv"));
    await waitFor(() => expect(h.download).toHaveBeenCalled());
    expect(h.rpc).toHaveBeenCalledWith("audit_log_action", expect.objectContaining({ p_action: "report.exported" }));
    const csv = h.download.mock.calls[0][1] as string;
    expect(csv).toContain("Events by day,2026-06-10,15,5");
    expect(csv).not.toMatch(/,=Gate/);
  });

  it("makes no file when the export cannot be recorded", async () => {
    h.errors.audit_log_action = { message: "no" };
    show();
    await screen.findByTestId("tile-events");
    fireEvent.click(screen.getByTestId("report-csv"));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Could not export: no"));
    expect(h.download).not.toHaveBeenCalled();
  });

  it("opens a saved report as it was, without counting again", async () => {
    h.tables.report_runs = [{ id: "r1", name: "Morning", site_name: "North", data: data() }];
    show("/reports?run=r1");
    expect(await screen.findByText("Morning")).toBeInTheDocument();
    expect(screen.getByTestId("report-view")).toHaveTextContent("Saved report");
    expect(h.rpc).not.toHaveBeenCalledWith("security_report", expect.anything());
  });

  it("says a missing or hidden report is not there", async () => {
    show("/reports?run=nope");
    expect(await screen.findByText(/not found, or you may not see it/)).toBeInTheDocument();
    expect(screen.getByTestId("report-csv")).toBeDisabled();
  });

  it("schedules a report", async () => {
    h.tables.notification_channels = [{ id: "c1", name: "Ops mail" }];
    show("/reports?tab=scheduled");
    fireEvent.click(await screen.findByTestId("schedule-new"));
    fireEvent.change(screen.getByTestId("schedule-name"), { target: { value: "Weekly" } });
    fireEvent.change(screen.getByLabelText("How often"), { target: { value: "weekly" } });
    fireEvent.click(await screen.findByLabelText("Ops mail"));
    fireEvent.click(screen.getByTestId("schedule-save"));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("report_schedule_save", expect.objectContaining({ p_name: "Weekly", p_cadence: "weekly", p_hour: 7, p_channels: ["c1"], p_site: null, p_enabled: true })));
  });

  it("shows schedules but no editing to someone who may not change them, and a failure plainly", async () => {
    h.permissions = new Set(["view_reports"]);
    h.tables.report_schedules = [{ id: "s", name: "Daily", cadence: "daily", hour: 7, timezone: "UTC", site_id: null, channel_ids: [], enabled: true, next_run_at: "2026-06-12T07:00:00Z", last_run_at: null, last_error: "The licence does not include reports." }];
    show("/reports?tab=scheduled");
    expect(await screen.findByTestId("schedule-row")).toHaveTextContent("Last time failed: The licence does not include reports.");
    expect(screen.queryByTestId("schedule-new")).toBeNull();
    expect(screen.queryByLabelText("Change: Daily")).toBeNull();
  });

  it("lists finished reports by the days they cover, in their own time zone", async () => {
    h.tables.report_runs = [{ id: "r1", name: "Morning", site_name: null, since: "2026-06-09T15:00:00Z", until: "2026-06-10T15:00:00Z", timezone: "Asia/Tokyo" }];
    show("/reports?tab=scheduled");
    expect(await screen.findByTestId("run-row")).toHaveTextContent("Jun 10, 2026 · All sites");
  });

  it("refuses a role without the permission", () => {
    h.permissions = new Set();
    show();
    expect(screen.getByText("gate.roleTitle")).toBeInTheDocument();
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe("how a report words things", () => {
  it("compares only where there is something to compare with", () => {
    expect([change(30, 20), change(0, 20), change(5, 0)]).toEqual([50, -100, null]);
    expect([duration(null), duration(0.4), duration(59.6), duration(185), duration(3000)]).toEqual(["—", "< 1 min", "1 h 0 min", "3 h 5 min", "2 d 2 h"]);
  });
  it("keeps days in the report's zone", () => {
    expect(periodLabel({ since: "2026-06-09T15:00:00Z", until: "2026-06-10T15:00:00Z" }, "Asia/Tokyo", "en")).toBe("Jun 10, 2026");
    expect(dayLabel("2026-06-10", "en")).toBe("Jun 10");
  });
  it("has every text in every language with the same placeholders", () => {
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const d of Object.values(REPORT_DICTIONARIES)) for (const [k, v] of Object.entries(REPORT_DICTIONARIES.en)) expect(`${k} ${holes(d[k as keyof typeof d])}`).toBe(`${k} ${holes(v)}`);
  });
});
