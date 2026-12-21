/**
 * The dashboard's Live Activity: the latest events with the face each one
 * caught, who it was and where, arriving as they are recorded; a click shows
 * the face large. The people and faces are fictional.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RealEvent } from "@/hooks/useEventHistory";

const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  insert: null as null | ((payload: { new: { id: string } }) => Promise<void>),
  channels: [] as string[],
  removed: 0,
}));

vi.mock("@/integrations/supabase/client", () => {
  function query() {
    let id: string | null = null;
    let single = false;
    // What the list was asked for, as the database would filter it.
    const where: [string, unknown][] = [];
    const notNull: string[] = [];
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: (c: string, v: string) => (c === "id" ? (id = v) : c !== "tenant_id" ? where.push([c, v]) : null, chain),
      not: (c: string, op: string, v: unknown) => (op === "is" && v === null ? notNull.push(c) : null, chain),
      gte: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: () => ((single = true), chain),
      then: (res: (v: unknown) => unknown) => {
        const rows = (id ? h.rows.filter((r) => r.id === id) : h.rows).filter(
          (r) => where.every(([c, v]) => r[c] === v) && notNull.every((c) => r[c] != null),
        );
        return Promise.resolve(single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null, count: rows.length }).then(res);
      },
    };
    return chain;
  }
  return {
    supabase: {
      from: () => query(),
      channel: (name: string) => {
        h.channels.push(name);
        const ch = {
          on: (_e: string, _f: unknown, cb: (p: { new: { id: string } }) => Promise<void>) => ((h.insert = cb), ch),
          subscribe: (cb: (s: string) => void) => (cb("SUBSCRIBED"), ch),
        };
        return ch;
      },
      removeChannel: async () => {
        h.removed += 1;
      },
    },
  };
});
vi.mock("@/lib/eventPhotos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/eventPhotos")>()),
  signPhotoPath: async (path: string) => `https://signed.test/${path}`,
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1", company_name: "Acme" } }) }));
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, API_BASE: "" }));

import { mergeEvents, useLiveActivity } from "@/hooks/useLiveActivity";

function row(id: string, minute: number, over: Record<string, unknown> = {}) {
  return {
    id,
    created_at: new Date(Date.UTC(2026, 11, 20, 9, minute)).toISOString(),
    camera_id: null,
    confidence: 0.93,
    matched: true,
    mode: "identify",
    thumbnail_url: `https://192.168.3.10:9443/storage/v1/object/sign/enrollment-images/match-captures/t1/${id}.jpg?token=expired`,
    metadata: { camera_name: "Local Webcam", source: "webcam" },
    person_id: "p-ada",
    persons: { display_name: "Ada Lane", tags: ["Employee"] },
    ...over,
  };
}

beforeEach(() => {
  h.rows = [row("e2", 2), row("e1", 1, { matched: false, person_id: null, persons: null, confidence: 0 })];
  h.insert = null;
  h.channels = [];
  h.removed = 0;
});

describe("the latest events", () => {
  it("come newest first, each once, with photo links signed now", async () => {
    const { result } = renderHook(() => useLiveActivity());
    await waitFor(() => expect(result.current.events.map((e) => e.id)).toEqual(["e2", "e1"]));
    expect(result.current.events[0].thumbnailUrl).toBe("https://signed.test/match-captures/t1/e2.jpg");
    expect(result.current.live).toBe(true);
    expect(h.channels).toEqual(["dashboard-live-activity-t1"]);
  });

  it("take a new event as it is recorded", async () => {
    const { result, unmount } = renderHook(() => useLiveActivity());
    await waitFor(() => expect(result.current.events).toHaveLength(2));
    h.rows.unshift(row("e3", 3, { persons: { display_name: "Ben Okafor", tags: [] }, person_id: "p-ben" }));
    await act(async () => {
      await h.insert!({ new: { id: "e3" } });
    });
    expect(result.current.events.map((e) => [e.id, e.personName])).toEqual([["e3", "Ben Okafor"], ["e2", "Ada Lane"], ["e1", null]]);
    unmount();
    expect(h.removed).toBe(1);
  });

  it("are only matches when asked: the latest matches, and new ones as they come", async () => {
    h.rows = [row("e3", 3, { matched: false, person_id: null, persons: null }), ...h.rows];
    const { result } = renderHook(() => useLiveActivity(20, { matchedOnly: true }));
    await waitFor(() => expect(result.current.events.map((e) => e.id)).toEqual(["e2"]));
    // An unknown face arriving is left out; a match is shown.
    h.rows.unshift(row("e4", 4, { matched: false, person_id: null, persons: null }));
    await act(async () => {
      await h.insert!({ new: { id: "e4" } });
    });
    expect(result.current.events.map((e) => e.id)).toEqual(["e2"]);
    h.rows.unshift(row("e5", 5, { persons: { display_name: "Ben Okafor", tags: [] }, person_id: "p-ben" }));
    await act(async () => {
      await h.insert!({ new: { id: "e5" } });
    });
    expect(result.current.events.map((e) => e.id)).toEqual(["e5", "e2"]);
  });

  it("are merged by id and time, at most as many as asked", () => {
    const ev = (id: string, minute: number) => ({ id, timestamp: new Date(Date.UTC(2026, 11, 20, 9, minute)).toISOString() }) as RealEvent;
    expect(mergeEvents([ev("b", 2), ev("c", 3)], [ev("a", 1), ev("b", 2)], 2).map((e) => e.id)).toEqual(["c", "b"]);
  });
});
