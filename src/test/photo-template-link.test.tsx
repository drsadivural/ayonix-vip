/**
 * A face template goes with the photo it was made from.
 *
 * Removing a photo in the person editor deleted the picture but kept the face
 * template made from it, so the person was still recognised from that face:
 * removing a photo that batch enrolment had merged into the wrong person did
 * not undo the merge. Each template now records its photo (the database
 * deletes it with the photo), every enrolment path records it, and the editor
 * says what removing a photo did.
 */
import React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

type Row = Record<string, unknown> & { id: string };
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, seq: 0 }));
const toasts = vi.hoisted(() => ({ success: [] as string[] }));

vi.mock("@/integrations/supabase/client", () => {
  const table = (name: string) => {
    db.tables[name] ??= [];
    const filters: [string, "eq" | "in", unknown][] = [];
    let op: "select" | "insert" | "delete" | "update" = "select";
    let payload: Record<string, unknown> | null = null;
    let head = false;
    const matching = () => db.tables[name].filter((r) => filters.every(([k, how, v]) =>
      how === "eq" ? r[k] === v : (v as unknown[]).includes(r[k])));
    const run = () => {
      if (op === "insert") {
        const row = { id: `${name}-${++db.seq}`, ...payload } as Row;
        db.tables[name].push(row);
        return { data: [row], error: null };
      }
      if (op === "delete") {
        const gone = matching();
        db.tables[name] = db.tables[name].filter((r) => !gone.includes(r));
        // As the database does: a photo's templates go with it.
        if (name === "enrollment_images") {
          const ids = gone.map((r) => r.id);
          db.tables.face_embeddings = (db.tables.face_embeddings ?? []).filter((t) => !ids.includes(t.enrollment_image_id as string));
        }
        return { data: null, error: null };
      }
      if (op === "update") {
        for (const r of matching()) Object.assign(r, payload);
        return { data: null, error: null };
      }
      const rows = matching();
      return head ? { data: null, error: null, count: rows.length } : { data: rows, error: null };
    };
    const q: Record<string, unknown> = {
      select: (_c?: string, o?: { head?: boolean }) => { if (op === "select") head = !!o?.head; return q; },
      insert: (p: Record<string, unknown>) => { op = "insert"; payload = p; return q; },
      update: (p: Record<string, unknown>) => { op = "update"; payload = p; return q; },
      delete: () => { op = "delete"; return q; },
      eq: (k: string, v: unknown) => { filters.push([k, "eq", v]); return q; },
      in: (k: string, v: unknown[]) => { filters.push([k, "in", v]); return q; },
      order: () => q,
      limit: () => q,
      single: async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error }; },
      then: (res: (v: unknown) => void, rej?: (e: unknown) => void) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  return { supabase: { from: table, storage: { from: () => ({ remove: async () => ({ error: null }), upload: async () => ({ error: null }) }) } } };
});
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, API_BASE: "" }));
vi.mock("@/lib/apiAuth", () => ({ getAuthHeaders: async () => ({ "Content-Type": "application/json" }) }));
vi.mock("@/lib/enrollmentImages", () => ({ resolveEnrollmentImageUrl: async (u: string) => `https://signed.test/${u}` }));
vi.mock("sonner", () => ({ toast: { success: (m: string) => toasts.success.push(m), error: vi.fn() } }));

import { useDeleteEnrollmentImage, photoRemovedMessage } from "@/hooks/useEnrollment";
import { resyncPerson } from "@/hooks/useBulkEnrollment";
import { storeFacesAsPhotos } from "@/lib/enrolFaces";

function personWith(photos: { id: string; template?: string }[], unlinked: string[] = []) {
  db.tables.enrollment_images = photos.map((p) => ({ id: p.id, tenant_id: "t1", person_id: "ana", image_url: `t1/ana/${p.id}.jpg` }));
  db.tables.face_embeddings = [
    ...photos.filter((p) => p.template).map((p) => ({ id: p.template!, tenant_id: "t1", person_id: "ana", enrollment_image_id: p.id })),
    ...unlinked.map((id) => ({ id, tenant_id: "t1", person_id: "ana", enrollment_image_id: null })),
  ];
}

beforeEach(() => {
  db.tables = { persons: [{ id: "ana", tenant_id: "t1", display_name: "Ana" }] };
  toasts.success.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe("removing a photo in the editor", () => {
  function remove(id: string) {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useDeleteEnrollmentImage(), { wrapper });
    result.current.mutate({ id, personId: "ana", imageUrl: `t1/ana/${id}.jpg` });
    return result;
  }

  it("removes the face template made from it, and says so", async () => {
    personWith([{ id: "p1", template: "e1" }, { id: "p2", template: "e2" }]);
    const result = remove("p1");
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(db.tables.face_embeddings.map((t) => t.id)).toEqual(["e2"]);
    expect(toasts.success).toEqual(["Photo removed, with the face template made from it."]);
  });

  it("warns when the person has no face templates left", async () => {
    personWith([{ id: "p1", template: "e1" }]);
    const result = remove("p1");
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(toasts.success[0]).toMatch(/no face templates left and will not be recognised until a photo is added/);
  });

  it("says when a photo had no template linked to it (enrolled before the link existed)", async () => {
    personWith([{ id: "p1" }], ["old"]);
    const result = remove("p1");
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(db.tables.face_embeddings.map((t) => t.id)).toEqual(["old"]);
    expect(toasts.success).toEqual(["Photo removed. No face template was linked to it."]);
  });

  it("puts it in words", () => {
    expect(photoRemovedMessage(1, 3)).toBe("Photo removed, with the face template made from it.");
    expect(photoRemovedMessage(1, null)).toBe("Photo removed, with the face template made from it.");
  });
});

describe("enrolling one person from several faces", () => {
  it("stores every face as a photo, the best one last, each template linked to its photo", async () => {
    const face = (name: string) => ({ name, blob: new Blob([name]) });
    const [a, b, c] = [face("a"), face("b"), face("c")];
    const uploads: string[] = [];
    const registered: [string, string][] = [];
    const n = await storeFacesAsPhotos([a, b, c], b,
      async (file, f) => { expect(file.type).toBe("image/jpeg"); uploads.push(f.name); return { id: `photo-${f.name}` }; },
      async (f, photoId) => { registered.push([f.name, photoId]); });
    expect(n).toBe(3);
    expect(uploads).toEqual(["a", "c", "b"]);           // the newest photo is the thumbnail
    expect(registered).toEqual([["a", "photo-a"], ["c", "photo-c"], ["b", "photo-b"]]);
  });
});

describe("re-syncing a person's templates", () => {
  function engine(faceless: string[] = []) {
    const calls: { url: string; body?: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      // A blob of this test environment's own kind (its FileReader rejects Node's).
      if (url.startsWith("https://signed.test/")) return { ok: true, blob: async () => new Blob([url.split("/").pop()!]) } as unknown as Response;
      if (url.endsWith("/extract-embedding")) {
        const name = atob(String(body.image).split(",")[1]);
        return new Response(JSON.stringify(faceless.includes(name)
          ? { no_face: true, embedding: null }
          : { embedding: [0.6, 0.8], model_version: "arcface-v1.0" }));
      }
      if (url.endsWith("/register")) {
        const row = { id: `new-${body.enrollment_image_id}`, ...body };
        db.tables.face_embeddings.push(row as Row);
        return new Response(JSON.stringify({ ok: true, embedding_id: row.id }));
      }
      return new Response("{}", { status: 404 });
    }));
    return calls;
  }

  it("makes one template per photo, linked to it, and only then drops the old ones", async () => {
    personWith([{ id: "p1", template: "old1" }, { id: "p2" }], ["old2"]);
    const calls = engine();
    const out = await resyncPerson("t1", { id: "ana", display_name: "Ana" });
    expect(out).toEqual({ success: true });
    expect(db.tables.face_embeddings.map((t) => [t.id, t.enrollment_image_id])).toEqual([["new-p1", "p1"], ["new-p2", "p2"]]);
    // Photos are fetched through signed URLs, not by their storage path.
    expect(calls.filter((c) => c.url.startsWith("https://signed.test/")).length).toBe(2);
    expect(calls.filter((c) => c.url.endsWith("/extract-embedding")).every((c) => c.body?.closeup_retry === true)).toBe(true);
  });

  it("keeps the old templates when no photo gives a face", async () => {
    personWith([{ id: "p1", template: "old1" }]);
    engine(["p1.jpg"]);
    const out = await resyncPerson("t1", { id: "ana", display_name: "Ana" });
    expect(out.success).toBe(false);
    expect(db.tables.face_embeddings.map((t) => t.id)).toEqual(["old1"]);
  });

  it("says how many photos had no face", async () => {
    personWith([{ id: "p1", template: "old1" }, { id: "p2", template: "old2" }]);
    engine(["p2.jpg"]);
    const out = await resyncPerson("t1", { id: "ana", display_name: "Ana" });
    expect(out).toEqual({ success: true, reason: "1 of 2 photos had no face" });
    expect(db.tables.face_embeddings.map((t) => t.id)).toEqual(["new-p1"]);
  });
});
