/**
 * The dashboard's Matches Today chart: each match in the clock hour it came
 * in (a match at 23:39 is in the 23:00 hour), counted by the database, read
 * again as matches come in, and an hour's faces on hover. People fictional.
 */
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/locales/en";

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  rows: [] as unknown[],
  asked: [] as unknown[][],
}));

vi.mock("@/integrations/supabase/client", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "gte", "lt", "order", "limit"]) {
    chain[m] = (...args: unknown[]) => (h.asked.push([m, ...args]), chain);
  }
  chain.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: h.rows, error: null }).then(res);
  return {
    supabase: {
      rpc: (...args: unknown[]) => h.rpc(...args),
      from: (table: string) => (h.asked.push(["from", table]), chain),
    },
  };
});
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (k: string) => en[k] ?? k }) }));
vi.mock("@/hooks/useEventHistory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useEventHistory")>()),
  withFreshPhotos: async <T,>(events: T) => events,
}));
vi.mock("@/components/events/EventThumb", () => ({
  EventThumb: ({ event }: { event: { thumbnailUrl: string | null } }) => <img data-testid="event-thumb" alt="" src={event.thumbnailUrl ?? ""} />,
}));

import { CHART_HOURS, HOUR_MS, chartStart, matchHours } from "@/lib/matchHours";
import { useMatchHours, useRefreshSignal } from "@/hooks/useMatchHours";
import { HOUR_FACES, MatchHourTooltip } from "@/components/dashboard/MatchHourTooltip";

beforeEach(() => {
  h.rpc.mockReset();
  h.rows = [];
  h.asked = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the hours shown", () => {
  it("are the 24 clock hours ending with this one", () => {
    const now = new Date(2026, 11, 21, 23, 46, 12);
    expect(chartStart(now).getTime()).toBe(new Date(2026, 11, 21, 0, 0, 0).getTime());
    expect(chartStart(new Date(2026, 11, 21, 10, 15)).getTime()).toBe(new Date(2026, 11, 21, 10).getTime() - 23 * HOUR_MS);
  });

  it("each has its count, the hours with none a nought; the last is the current hour", () => {
    const start = new Date(2026, 11, 21, 0, 0, 0);
    const hours = matchHours(start, [{ bucket: 23, matches: 3 }, { bucket: 0, matches: "2" }, { bucket: 14, matches: 1 }], CHART_HOURS,
      (at) => String(new Date(at).getHours()).padStart(2, "0") + ":00");
    expect(hours).toHaveLength(24);
    expect(hours[0]).toMatchObject({ time: "00:00", matches: 2 });
    expect(hours[14]).toMatchObject({ time: "14:00", matches: 1 });
    expect(hours[23]).toMatchObject({ time: "23:00", matches: 3, start: new Date(2026, 11, 21, 23).getTime() });
    expect(hours.reduce((n, x) => n + x.matches, 0)).toBe(6);
  });
});

describe("kept current", () => {
  it("reads again every minute, and shortly after a new event (not for the first one shown)", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ newest }: { newest?: string }) => useRefreshSignal(newest, 60_000, 1_500), {
      initialProps: { newest: undefined as string | undefined },
    });
    expect(result.current).toBe(0);
    rerender({ newest: "e1" });
    act(() => void vi.advanceTimersByTime(2_000));
    expect(result.current).toBe(0);
    rerender({ newest: "e2" });
    act(() => void vi.advanceTimersByTime(1_499));
    expect(result.current).toBe(0);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current).toBe(1);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(result.current).toBe(2);
  });

  it("asks the database for the company's matches by hour from the first hour's start, again on each signal", async () => {
    h.rpc.mockResolvedValue({ data: [{ bucket: 23, matches: 3 }], error: null });
    const { result, rerender } = renderHook(({ refresh }: { refresh: number }) => useMatchHours("t1", refresh), {
      initialProps: { refresh: 0 },
    });
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current).toHaveLength(24);
    expect(result.current![23].matches).toBe(3);
    const [name, args] = h.rpc.mock.calls[0] as [string, { p_tenant_id: string; p_since: string; p_hours: number }];
    expect(name).toBe("match_hours");
    expect(args.p_tenant_id).toBe("t1");
    expect(args.p_hours).toBe(24);
    const since = new Date(args.p_since);
    expect(since.getMinutes()).toBe(0);
    expect(since.getSeconds()).toBe(0);
    const back = Date.now() - since.getTime();
    expect(back).toBeGreaterThanOrEqual(23 * HOUR_MS);
    expect(back).toBeLessThan(24 * HOUR_MS);

    h.rpc.mockResolvedValue({ data: [{ bucket: 23, matches: 4 }], error: null });
    rerender({ refresh: 1 });
    await waitFor(() => expect(result.current![23].matches).toBe(4));
    expect(h.rpc).toHaveBeenCalledTimes(2);
  });

  it("keeps what it shows when the database cannot be read", async () => {
    h.rpc.mockResolvedValueOnce({ data: [{ bucket: 5, matches: 2 }], error: null });
    const { result, rerender } = renderHook(({ refresh }: { refresh: number }) => useMatchHours("t1", refresh), {
      initialProps: { refresh: 0 },
    });
    await waitFor(() => expect(result.current?.[5].matches).toBe(2));
    h.rpc.mockResolvedValueOnce({ data: null, error: { message: "unreachable" } });
    rerender({ refresh: 1 });
    await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(2));
    expect(result.current?.[5].matches).toBe(2);
  });
});

describe("pointing at an hour", () => {
  const start = new Date(2026, 11, 21, 23, 0, 0).getTime();
  const row = (i: number, name: string | null) => ({
    id: `e${i}`,
    created_at: new Date(start + (40 - i) * 60_000).toISOString(),
    camera_id: "c1",
    confidence: 0.9,
    matched: true,
    mode: "identify",
    thumbnail_url: `https://frs.test/e${i}.jpg`,
    metadata: { camera_name: "Front door" },
    person_id: name ? `p${i}` : null,
    persons: name ? { display_name: name, tags: [] } : null,
  });
  const wrap = (ui: ReactNode) =>
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

  it("shows the hour's count and its latest matches with their faces, who and when", async () => {
    h.rows = [row(1, "Ada Lovelace"), row(2, "Alan Turing"), row(3, null), row(4, "Grace Hopper"), row(5, "Edsger Dijkstra"), row(6, "Ada Lovelace")];
    wrap(<MatchHourTooltip active payload={[{ payload: { start, time: "23:00", matches: 8 } }]} tenantId="t1" />);
    expect(screen.getByTestId("match-hour-tooltip")).toHaveTextContent("Matches: 8");
    await waitFor(() => expect(screen.getAllByTestId("match-hour-face")).toHaveLength(HOUR_FACES));
    expect(screen.getAllByTestId("event-thumb")[0]).toHaveAttribute("src", "https://frs.test/e1.jpg");
    expect(screen.getByText("Alan Turing")).toBeInTheDocument();
    expect(screen.getByText("Removed person")).toBeInTheDocument();
    expect(screen.getByText("+2 more")).toBeInTheDocument();
    // That hour's matches of this company, newest first, a few.
    expect(h.asked).toContainEqual(["from", "verification_logs"]);
    expect(h.asked).toContainEqual(["eq", "tenant_id", "t1"]);
    expect(h.asked).toContainEqual(["eq", "matched", true]);
    expect(h.asked).toContainEqual(["gte", "created_at", new Date(start).toISOString()]);
    expect(h.asked).toContainEqual(["lt", "created_at", new Date(start + HOUR_MS).toISOString()]);
    expect(h.asked).toContainEqual(["order", "created_at", { ascending: false }]);
    expect(h.asked).toContainEqual(["limit", HOUR_FACES]);
  });

  it("an hour without matches says so, and reads nothing", () => {
    wrap(<MatchHourTooltip active payload={[{ payload: { start, time: "23:00", matches: 0 } }]} tenantId="t1" />);
    expect(screen.getByTestId("match-hour-tooltip")).toHaveTextContent("Matches: 0");
    expect(screen.queryAllByTestId("match-hour-face")).toHaveLength(0);
    expect(h.asked).toHaveLength(0);
  });

  it("nothing when no hour is pointed at", () => {
    const { container } = wrap(<MatchHourTooltip active={false} payload={[]} tenantId="t1" />);
    expect(container).toBeEmptyDOMElement();
  });
});
