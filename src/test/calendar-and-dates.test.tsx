/**
 * The dates lists filter by (src/lib/dateRange.ts, DateRangeFilter), reading
 * events of chosen days (useEventHistory), what a processed video or photo
 * leaves (src/lib/activityLog.ts), and the Calendar page. The database's
 * side is supabase/migrations/20261228100000_activity_calendar.sql. People
 * and files are made up.
 */
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[]>,
  days: [] as unknown[],
  queries: [] as { table: string; calls: [string, ...unknown[]][] }[],
  inserts: [] as { table: string; row: Record<string, unknown> }[],
  insertError: null as { message: string } | null,
  rpc: [] as { fn: string; args: Record<string, unknown> }[],
  onInsert: null as null | ((p: { new: Record<string, unknown> }) => void),
}));

vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const q = { table, calls: [] as [string, ...unknown[]][] };
    const chain: Record<string, unknown> = {
      insert: (row: Record<string, unknown>) => { h.inserts.push({ table, row }); return Promise.resolve({ error: h.insertError }); },
      single: () => Promise.resolve({ data: h.rows[table]?.[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve({ data: h.rows[table] ?? [], error: null, count: 0 }).then(ok, no),
    };
    for (const m of ["select", "eq", "gte", "lt", "in", "order", "range", "limit"]) {
      chain[m] = (...args: unknown[]) => {
        if (m === "select") h.queries.push(q);
        q.calls.push([m, ...args]);
        return chain;
      };
    }
    return chain;
  };
  const channel = { on: (_e: string, _f: unknown, cb: typeof h.onInsert) => { h.onInsert = cb; return channel; }, subscribe: () => channel };
  return {
    supabase: {
      from,
      rpc: (fn: string, args: Record<string, unknown>) => { h.rpc.push({ fn, args }); return Promise.resolve({ data: h.days, error: null }); },
      channel: () => channel,
      removeChannel: () => {},
      storage: { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) },
    },
  };
});
const tenant = vi.hoisted(() => ({ currentTenant: { id: "t1" } }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => tenant }));

// Placing the real pop-up takes seconds in the test browser (jsdom); that it opens, and where, is Chromium's to show.
vi.mock("@/components/ui/popover", async () => {
  const { createContext, useContext } = await import("react");
  const Ctx = createContext<{ open: boolean; set: (o: boolean) => void }>({ open: false, set: () => {} });
  return {
    Popover: ({ open, onOpenChange, children }: { open: boolean; onOpenChange: (o: boolean) => void; children: React.ReactNode }) => <Ctx.Provider value={{ open, set: onOpenChange }}>{children}</Ctx.Provider>,
    PopoverTrigger: ({ children }: { children: React.ReactNode }) => { const c = useContext(Ctx); return <span onClick={() => c.set(!c.open)}>{children}</span>; },
    PopoverContent: ({ children, "data-testid": id }: { children: React.ReactNode; "data-testid"?: string }) => (useContext(Ctx).open ? <div data-testid={id}>{children}</div> : null),
  };
});

import { addDays, boundsOf, dayKey, dayStart, isWithin, monthDays, presetRange, rangeOf } from "@/lib/dateRange";
import { recordRun } from "@/lib/activityLog";
import { useEventHistory } from "@/hooks/useEventHistory";
import { DateRangeFilter } from "@/components/dates/DateRangeFilter";
import { useDateRangeParam } from "@/hooks/useDateRangeParam";
import CalendarPage, { runFacts } from "@/pages/CalendarPage";
import { I18nProvider } from "@/contexts/I18nContext";

const NOW = new Date(2026, 11, 26, 12, 0, 0);
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  Object.assign(h, { rows: {}, days: [], queries: [], inserts: [], insertError: null, rpc: [], onInsert: null });
});
afterEach(() => vi.useRealTimers());

describe("days", () => {
  it("reads written days, in either order, and refuses what is not one", () => {
    expect(rangeOf("2026-12-24", "2026-12-20")).toEqual({ from: "2026-12-20", to: "2026-12-24" });
    expect(rangeOf(null, "2026-12-20")).toEqual({ from: "2026-12-20", to: "2026-12-20" });
    expect(rangeOf("2026-02-30", "x")).toBeNull();
    expect(dayStart("2026-13-01")).toBeNull();
  });

  it("covers whole days here, the last one included", () => {
    const b = boundsOf({ from: "2026-12-20", to: "2026-12-21" })!;
    expect(isWithin(at(20, 0), b)).toBe(true);
    expect(isWithin(new Date(2026, 11, 21, 23, 59, 59).toISOString(), b)).toBe(true);
    expect(isWithin(at(22, 0), b)).toBe(false);
    expect(isWithin(null, b)).toBe(false);
    expect(isWithin(null, null)).toBe(true);
  });

  it("knows the usual choices, and a month's six weeks from Monday", () => {
    expect(presetRange("today", NOW)).toEqual({ from: "2026-12-26", to: "2026-12-26" });
    expect(presetRange("yesterday", NOW)).toEqual({ from: "2026-12-25", to: "2026-12-25" });
    expect(presetRange("7d", NOW)).toEqual({ from: "2026-12-20", to: "2026-12-26" });
    const days = monthDays(2026, 11);
    expect(days).toHaveLength(42);
    expect([dayKey(days[0]), dayKey(days[41]), days[0].getDay()]).toEqual(["2026-11-30", "2027-01-10", 1]);
    expect(dayKey(addDays(new Date(2026, 11, 31), 1))).toBe("2027-01-01");
  });
});

describe("the date filter", () => {
  const Where = () => <output data-testid="where">{useLocation().search}</output>;
  const Filter = () => { const { range, setRange } = useDateRangeParam(); return <DateRangeFilter value={range} onChange={setRange} />; };
  const show = (path = "/") => render(<I18nProvider><MemoryRouter initialEntries={[path]}><Filter /><Where /></MemoryRouter></I18nProvider>);

  it("takes a usual choice or two days off the calendar, into the address, and clears", () => {
    show("/?q=x");
    expect(screen.getByTestId("date-filter")).toHaveTextContent("Any date");
    fireEvent.click(screen.getByTestId("date-filter"));
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    expect(screen.getByTestId("where")).toHaveTextContent("?q=x&from=2026-12-20&to=2026-12-26");
    fireEvent.click(screen.getByTestId("date-filter"));
    const panel = screen.getByTestId("date-filter-panel");
    fireEvent.click(within(panel).getByRole("gridcell", { name: "24" }));
    expect(panel).toHaveTextContent("Now the last day");
    fireEvent.click(within(panel).getByRole("gridcell", { name: "22" }));
    expect(screen.getByTestId("where")).toHaveTextContent("?q=x&from=2026-12-22&to=2026-12-24");
    fireEvent.click(screen.getByRole("button", { name: "Show all dates" }));
    expect(screen.getByTestId("where").textContent).toBe("?q=x");
  });

  it("offers no day to come", () => {
    show();
    fireEvent.click(screen.getByTestId("date-filter"));
    expect(within(screen.getByTestId("date-filter-panel")).getAllByRole("gridcell", { name: "27" }).at(-1)).toBeDisabled();
  });
});

describe("events of chosen days", () => {
  it("asks the database for those days, and takes a new event only when it is in them", async () => {
    const bounds = boundsOf({ from: "2026-12-20", to: "2026-12-20" });
    h.rows.verification_logs = [{ id: "e1", created_at: at(20, 9), matched: false, confidence: 0, metadata: {} }];
    const { result } = renderHook(() => useEventHistory(bounds));
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    expect(h.queries[0].calls).toContainEqual(["gte", "created_at", bounds!.from]);
    expect(h.queries[0].calls).toContainEqual(["lt", "created_at", bounds!.to]);
    const asked = h.queries.length;
    await act(async () => { await h.onInsert!({ new: { id: "e2", created_at: at(26, 9) } }); });
    expect(h.queries).toHaveLength(asked);
    expect(result.current.events).toHaveLength(1);
  });
});

describe("what a processed file leaves", () => {
  it("is its name and counts, and a failure to keep it is not the work's", async () => {
    await recordRun("t1", { kind: "video", fileName: "gate.mp4", faces: 3, matched: 1, details: { seconds: 65 } });
    expect(h.inserts).toEqual([{ table: "processing_runs", row: { tenant_id: "t1", kind: "video", file_name: "gate.mp4", faces: 3, matched: 1, details: { seconds: 65 } } }]);
    h.insertError = { message: "no" };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(recordRun("t1", { kind: "image" })).resolves.toBeUndefined();
    await recordRun("", { kind: "image" });
    expect(h.inserts).toHaveLength(2);
    warn.mockRestore();
  });

  it("reads in words", () => {
    const run = { id: "r", file_name: null, created_at: "" };
    expect(runFacts({ ...run, kind: "video", faces: 3, matched: 1, details: { seconds: 65, whole: true } })).toBe("1:05 · 3 faces found · 1 recognised");
    expect(runFacts({ ...run, kind: "photo_search", faces: 1, matched: 1, details: { of: "people" } })).toBe("1 person found");
    expect(runFacts({ ...run, kind: "batch_enrol", faces: null, matched: 4, details: { photos: 6, enrolled: 3, merged: 1, skipped: 1, failed: 1 } })).toBe("6 photos · 3 enrolled · 1 added to people known · 2 not enrolled");
  });
});

describe("the Calendar", () => {
  const show = (path = "/calendar") => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider><MemoryRouter initialEntries={[path]}><CalendarPage /></MemoryRouter></I18nProvider>
    </QueryClientProvider>,
  );

  it("counts each day, and lists a day's records newest first, by kind", async () => {
    h.days = [{ day: "2026-12-24", matches: "2", unknown: "1", enrolled: "1", alerts: "1", videos: "1", images: "0", searches: "0", batches: "0" }];
    h.rows = {
      verification_logs: [{ id: "e1", created_at: at(24, 9), matched: true, person_id: "p1", persons: { display_name: "Ada Example", tags: [] }, confidence: 0.95, metadata: { camera_name: "Gate" } }],
      persons: [{ id: "p2", display_name: "Ben Example", tags: ["VIP"], created_at: at(24, 8) }],
      processing_runs: [{ id: "r1", kind: "video", file_name: "gate.mp4", faces: 3, matched: 1, details: { seconds: 65, whole: true }, created_at: at(24, 10) }],
      alerts: [{ id: "a1", kind: "camera_offline", severity: "high", status: "open", details: { camera_name: "Yard" }, created_at: at(24, 7) }],
    };
    show();
    const cell = await screen.findByRole("button", { name: /24.*3 Events, 1 Enrolments, 1 Processing, 1 Alerts/ });
    expect(h.rpc[0]).toMatchObject({ fn: "activity_days", args: { p_tenant: "t1", p_from: new Date(2026, 10, 30).toISOString(), p_to: new Date(2027, 0, 11).toISOString() } });
    expect(screen.getByTestId("day-2026-12-27")).toBeDisabled();
    fireEvent.click(cell);
    const day = screen.getByTestId("calendar-day-records");
    await waitFor(() => expect(within(day).getAllByTestId("calendar-entry")).toHaveLength(4));
    const rows = within(day).getAllByTestId("calendar-entry");
    expect(rows[0]).toHaveTextContent("gate.mp4");
    expect(rows[1]).toHaveTextContent("Ada Example");
    expect(rows[1]).toHaveTextContent("Gate · 95.0%");
    expect(rows[2]).toHaveTextContent("Ben Example");
    expect(within(rows[2]).getByRole("link")).toHaveAttribute("href", "/enrollment?from=2026-12-24&to=2026-12-24");
    expect(within(day).getByRole("link", { name: "Open in Event History" })).toHaveAttribute("href", "/events?from=2026-12-24&to=2026-12-24");
    fireEvent.click(within(day).getByRole("button", { name: "Processing 1" }));
    expect(within(day).getAllByTestId("calendar-entry")).toHaveLength(1);
  });

  it("turns the months, not past this one, and says when a day is empty", async () => {
    show("/calendar?day=2026-11-05");
    expect(screen.getByTestId("calendar-month")).toHaveTextContent("November 2026");
    expect(await screen.findByText("Nothing was recorded on this day.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByTestId("calendar-month")).toHaveTextContent("December 2026");
    expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();
  });
});
