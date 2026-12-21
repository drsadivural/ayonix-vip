/**
 * The Enrolment page's people and pictures past 1000. The server returns at
 * most 1000 rows a request and cuts the rest off without saying so: with
 * 1,059 photos the newest (a person just enrolled) had no picture, and the
 * 57 oldest of 1,057 people were not listed at all. People and photos are
 * now read in pages, photos for a few people at a time, newest photo first.
 * The data is fictional.
 */
import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const MAX_ROWS = 1000;
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  requests: [] as { table: string; ids?: string[]; from: number; to: number }[],
}));

vi.mock("@/integrations/supabase/client", () => {
  function query(table: string) {
    const eq: [string, unknown][] = [];
    let ids: string[] | undefined;
    const orders: [string, boolean][] = [];
    let range: [number, number] = [0, Number.MAX_SAFE_INTEGER];
    let counted = false;
    const run = () => {
      db.requests.push({ table, ids, from: range[0], to: range[1] });
      let rows = (db.tables[table] ?? []).filter((r) => eq.every(([c, v]) => r[c] === v));
      if (ids) rows = rows.filter((r) => ids!.includes(r.person_id as string));
      rows = rows.slice().sort((a, b) => {
        for (const [col, asc] of orders) {
          const x = String(a[col]);
          const y = String(b[col]);
          if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1);
        }
        return 0;
      });
      const total = rows.length;
      // As PostgREST: the range asked for, never more than its row limit.
      const page = rows.slice(range[0], Math.min(range[1] + 1, range[0] + MAX_ROWS));
      return { data: page, error: null, count: counted ? total : null };
    };
    const chain: Record<string, unknown> = {
      select: (_c: string, o?: { count?: string }) => ((counted = o?.count === "exact"), chain),
      eq: (c: string, v: unknown) => (eq.push([c, v]), chain),
      in: (_c: string, v: string[]) => ((ids = v), chain),
      order: (c: string, o?: { ascending?: boolean }) => (orders.push([c, o?.ascending !== false]), chain),
      range: (a: number, b: number) => ((range = [a, b]), chain),
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return chain;
  }
  return { supabase: { from: (t: string) => query(t), storage: { from: () => ({}) } } };
});
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, API_BASE: "" }));

import { readAllRows } from "@/lib/readAllRows";
import { usePersons } from "@/hooks/useEnrollment";
import { IDS_PER_REQUEST, enrolmentPhotoOf, usePersonThumbnails } from "@/hooks/usePersonThumbnails";

const pad = (n: number) => String(n).padStart(5, "0");
/** People p00000.. created a minute apart, and one photo each (some two). */
function gallery(people: number) {
  const persons = Array.from({ length: people }, (_, i) => ({
    id: `p${pad(i)}`,
    tenant_id: "t1",
    display_name: `Person ${i}`,
    created_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
  }));
  const images = persons.map((p, i) => ({
    id: `img${pad(i)}`,
    tenant_id: "t1",
    person_id: p.id,
    image_url: `t1/${p.id}/first.jpg`,
    created_at: p.created_at,
  }));
  return { persons, images };
}

beforeEach(() => {
  db.tables = {};
  db.requests = [];
});

describe("reading every row", () => {
  it("reads page after page until all counted rows have come", async () => {
    const rows = Array.from({ length: 2345 }, (_, i) => i);
    const pages: [number, number][] = [];
    const all = await readAllRows<number>(async (from, to) => {
      pages.push([from, to]);
      return { data: rows.slice(from, Math.min(to + 1, from + MAX_ROWS)), error: null, count: rows.length };
    });
    expect(all).toHaveLength(2345);
    expect(pages).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it("keeps going when the server returns fewer rows a page than asked", async () => {
    const rows = Array.from({ length: 1200 }, (_, i) => i);
    const all = await readAllRows<number>(async (from, to) => ({ data: rows.slice(from, Math.min(to + 1, from + 500)), error: null, count: rows.length }));
    expect(all).toHaveLength(1200);
  });

  it("stops at a short page when the server gives no count, and passes errors on", async () => {
    const all = await readAllRows<number>(async (from) => ({ data: from === 0 ? [1, 2, 3] : [], error: null }));
    expect(all).toEqual([1, 2, 3]);
    await expect(readAllRows(async () => ({ data: null, error: { message: "boom" } }))).rejects.toEqual({ message: "boom" });
  });
});

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("the people listed", () => {
  it("are all of them, not the first 1000", async () => {
    db.tables.persons = gallery(1057).persons;
    const { result } = renderHook(() => usePersons(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1057);
    // Newest first, as before.
    expect(result.current.data![0].id).toBe("p01056");
    expect(result.current.data![1056].id).toBe("p00000");
  });
});

describe("each person's picture", () => {
  it("is found for every person, a few at a time, past the 1000-row limit", async () => {
    const { persons, images } = gallery(1059);
    db.tables.enrollment_images = images;
    const { result } = renderHook(() => usePersonThumbnails(persons, "t1"));
    await waitFor(() => expect(Object.keys(result.current.photos)).toHaveLength(1059));
    expect(result.current.photos.p01058).toEqual({ link: null, path: "t1/p01058/first.jpg" });
    const asked = db.requests.filter((r) => r.table === "enrollment_images");
    expect(Math.max(...asked.map((r) => r.ids!.length))).toBe(IDS_PER_REQUEST);
    expect(asked).toHaveLength(Math.ceil(1059 / IDS_PER_REQUEST));
  });

  it("is the person's newest photo: the best face of their last enrolment", async () => {
    const { persons, images } = gallery(2);
    images.push({ id: "img-new", tenant_id: "t1", person_id: "p00001", image_url: "t1/p00001/best.jpg", created_at: "2026-12-20T10:00:00.000Z" });
    db.tables.enrollment_images = images;
    const { result } = renderHook(() => usePersonThumbnails(persons, "t1"));
    await waitFor(() => expect(result.current.photos.p00001?.path).toBe("t1/p00001/best.jpg"));
  });

  it("appears for someone just enrolled: their photos are stored after they are created", async () => {
    const { persons, images } = gallery(3);
    db.tables.enrollment_images = images;
    const { result, rerender } = renderHook(({ list }) => usePersonThumbnails(list, "t1"), { initialProps: { list: persons } });
    await waitFor(() => expect(Object.keys(result.current.photos)).toHaveLength(3));

    // Created: listed before any photo is stored.
    const newcomer = { id: "p-new", tenant_id: "t1", display_name: "New", created_at: "2026-12-20T10:00:00.000Z" };
    rerender({ list: [newcomer, ...persons] });
    await waitFor(() => expect(db.requests.some((r) => r.ids?.includes("p-new"))).toBe(true));
    expect(result.current.photos["p-new"]).toBeUndefined();

    // Its photos stored, the list read again: the picture comes.
    db.tables.enrollment_images.push({ id: "img-n", tenant_id: "t1", person_id: "p-new", image_url: "t1/p-new/a.jpg", created_at: newcomer.created_at });
    const before = db.requests.length;
    rerender({ list: [newcomer, ...persons] });
    await waitFor(() => expect(result.current.photos["p-new"]?.path).toBe("t1/p-new/a.jpg"));
    // Only the newcomer was looked up again, not everyone.
    expect(db.requests.slice(before).every((r) => r.ids?.length === 1)).toBe(true);
  });

  it("is looked up again for a person whose photos changed", async () => {
    const { persons, images } = gallery(2);
    db.tables.enrollment_images = images;
    const { result } = renderHook(() => usePersonThumbnails(persons, "t1"));
    await waitFor(() => expect(result.current.photos.p00000?.path).toBe("t1/p00000/first.jpg"));
    db.tables.enrollment_images = images.filter((i) => i.person_id !== "p00000");
    act(() => result.current.refresh("p00000"));
    await waitFor(() => expect(result.current.photos.p00000).toBeUndefined());
    expect(result.current.photos.p00001?.path).toBe("t1/p00001/first.jpg");
  });

  it("reads a photo stored as a path, or as a link with one inside", () => {
    expect(enrolmentPhotoOf("t1/p1/a.jpg")).toEqual({ link: null, path: "t1/p1/a.jpg" });
    expect(enrolmentPhotoOf("https://x.supabase.co/storage/v1/object/public/enrollment-images/t1/p1/a.jpg")).toEqual({
      link: "https://x.supabase.co/storage/v1/object/public/enrollment-images/t1/p1/a.jpg",
      path: "t1/p1/a.jpg",
    });
    expect(enrolmentPhotoOf("https://cdn.test/a.jpg")).toEqual({ link: "https://cdn.test/a.jpg", path: null });
    expect(enrolmentPhotoOf(null)).toBeNull();
  });
});
