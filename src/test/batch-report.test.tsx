/**
 * Batch enrolment's report: what happened to every photo, and changing it.
 *
 * The batch dialog only ever showed five counts ("Merged to existing: 4,
 * Skipped / failed: 9") with no way to see which photos they were, who a photo
 * was merged into, or why one failed. These pin the per-photo record the
 * pipeline now keeps, the report's filters and file, and the moves that undo a
 * wrong merge.
 */
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── a small in-memory backend ───────────────────────────────
type Row = Record<string, unknown> & { id: string };
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  ops: [] as string[],
  seq: 0,
}));

vi.mock("@/integrations/supabase/client", () => {
  const table = (name: string) => {
    db.tables[name] ??= [];
    const filters: [string, string, unknown][] = [];
    let op: "select" | "insert" | "delete" | "update" = "select";
    let payload: Record<string, unknown> | Record<string, unknown>[] | null = null;
    let head = false;
    const matching = () => db.tables[name].filter((r) => filters.every(([k, how, v]) =>
      how === "eq" ? r[k] === v : how === "neq" ? r[k] !== v : String(r[k]).toLowerCase().includes(String(v).replace(/%/g, "").toLowerCase())));
    const run = () => {
      if (op === "insert") {
        const rows = (Array.isArray(payload) ? payload : [payload!]).map((p) => ({ id: `${name}-${++db.seq}`, ...p }) as Row);
        db.tables[name].push(...rows);
        db.ops.push(`insert ${name}`);
        return { data: rows, error: null };
      }
      if (op === "delete") {
        const gone = matching();
        db.tables[name] = db.tables[name].filter((r) => !gone.includes(r));
        db.ops.push(`delete ${name}`);
        return { data: null, error: null };
      }
      if (op === "update") {
        for (const r of matching()) Object.assign(r, payload);
        db.ops.push(`update ${name}`);
        return { data: null, error: null };
      }
      const rows = matching();
      return head ? { data: null, error: null, count: rows.length } : { data: rows, error: null };
    };
    const q: Record<string, unknown> = {
      select: (_cols?: string, opts?: { head?: boolean }) => { if (op === "select") head = !!opts?.head; return q; },
      insert: (p: Record<string, unknown> | Record<string, unknown>[]) => { op = "insert"; payload = p; return q; },
      update: (p: Record<string, unknown>) => { op = "update"; payload = p; return q; },
      delete: () => { op = "delete"; return q; },
      eq: (k: string, v: unknown) => { filters.push([k, "eq", v]); return q; },
      neq: (k: string, v: unknown) => { filters.push([k, "neq", v]); return q; },
      ilike: (k: string, v: unknown) => { filters.push([k, "ilike", v]); return q; },
      order: () => q,
      limit: () => q,
      single: async () => { const r = run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error }; },
      then: (res: (v: unknown) => void, rej?: (e: unknown) => void) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  return {
    supabase: {
      from: table,
      storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async () => ({ data: { signedUrl: "https://x/y" }, error: null }) }) },
    },
  };
});
vi.mock("@/lib/apiAuth", () => ({ getAuthHeaders: async () => ({ "Content-Type": "application/json" }) }));
vi.mock("@/lib/enrollmentImages", () => ({ resolveEnrollmentImageUrl: async (u: string) => `https://signed/${u}` }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import {
  DUPLICATE_THRESHOLD, batchReportCsv, describeResult, inCategory, moveBatchPhoto, runBatchWithDedupe, summarize,
  type BatchItemResult,
} from "@/hooks/useBatchDedupe";
import BatchReport from "@/components/enrollment/BatchReport";
import { getBatchReport, setBatchReport } from "@/lib/batchReportStore";

// ── the engine and the functions ────────────────────────────
type Plan = { face?: boolean; engineDown?: boolean; matchName?: string; embedding?: number[] };
const identifyBodies: Record<string, unknown>[] = [];
const extractBodies: Record<string, unknown>[] = [];
function stubFunctions(plans: Record<string, Plan>) {
  let current = "";
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "https://frs.test").pathname.replace(/.*verification-api/, "");
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const plan = plans[current] ?? {};
    const reply = (status: number, json: unknown) => new Response(JSON.stringify(json), { status });
    if (path === "/extract-embedding") {
      extractBodies.push(body);
      // The photo is known by its content, which is its name.
      current = Object.keys(plans).find((name) => String(body.image).split(",")[1] === btoa(name)) ?? "";
      const p = plans[current] ?? {};
      if (p.engineDown) return reply(502, { error: "engine down" });
      return reply(200, p.face === false ? { no_face: true, embedding: null } : { embedding: p.embedding ?? [0.6, 0.8], model_version: "arcface-v1.0" });
    }
    if (path === "/identify") {
      identifyBodies.push(body);
      if (!plan.matchName) return reply(200, { matches: [], top_match: null });
      const person = (db.tables.persons ?? []).find((p) => p.display_name === plan.matchName);
      return reply(200, { top_match: { person_id: person?.id ?? "gallery-person", display_name: plan.matchName, confidence: 0.91 } });
    }
    if (path === "/register") {
      const row = { id: `face_embeddings-${++db.seq}`, ...body };
      (db.tables.face_embeddings ??= []).push({ ...row, person_id: body.person_id, tenant_id: body.tenant_id, embedding: body.embedding });
      return reply(200, { ok: true, embedding_id: row.id });
    }
    return reply(404, {});
  }));
}

const photo = (name: string) => new File([name], `${name}.jpg`, { type: "image/jpeg" });

beforeEach(() => {
  db.tables = { persons: [{ id: "gallery-1", tenant_id: "t1", display_name: "Kim Lee" }] };
  db.ops = [];
  identifyBodies.length = 0;
  extractBodies.length = 0;
  setBatchReport(null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the batch pipeline's record of each photo", () => {
  it("says what happened to every photo, and keeps what it added", async () => {
    stubFunctions({
      ana: {},
      "ana-again": { matchName: "Ana" },        // the person the first photo just created
      kim: { matchName: "Kim Lee" },             // someone enrolled before the batch
      blank: { face: false },
      broken: { engineDown: true },
    });
    const names: Record<string, string> = { ana: "Ana", "ana-again": "Ana Again", kim: "Kim", blank: "Blank", broken: "Broken" };
    const files = Object.entries(names).map(([content, personName]) => ({ file: photo(content), personName }));
    const out = await runBatchWithDedupe({ files, tenantId: "t1", tag: "Employee", threshold: 0.6, dedupe: true, onProgress: () => {}, stopRef: { current: false } });
    const by = Object.fromEntries(out.results.map((r) => [r.personName, r]));

    expect(by.Ana.status).toBe("new_enrollment_created");
    expect(by.Ana.personId).toBeTruthy();
    expect(by.Ana.embeddingId).toBeTruthy();
    expect(by.Ana.imageRowId).toBeTruthy();

    expect(by["Ana Again"]).toMatchObject({
      status: "merged_to_existing", matchedPersonName: "Ana", personId: by.Ana.personId, matchSource: "batch",
    });
    expect(by["Ana Again"].embeddingId).toBeTruthy();
    expect(by["Ana Again"].imageRowId).toBeTruthy();

    expect(by.Kim).toMatchObject({ status: "merged_to_existing", matchedPersonName: "Kim Lee", matchedPersonId: "gallery-1", matchSource: "gallery", similarity: 0.91 });
    expect(by.Blank).toMatchObject({ status: "skipped_no_face" });
    expect(by.Blank.faceFound).toBeFalsy();
    expect(by.Broken.status).toBe("failed_processing");
    // The function's own reason, not just a status code.
    expect(by.Broken.error).toBe("engine down");

    expect(out.summary).toMatchObject({ totalInput: 5, totalFacesDetected: 3, totalNewEnrollments: 1, totalMerged: 2, totalSkipped: 1, totalFailed: 1 });
    // Each template is linked to the photo it was made from, so removing the
    // photo later removes it too.
    for (const r of [by.Ana, by["Ana Again"], by.Kim]) {
      const template = db.tables.face_embeddings.find((t) => t.id === r.embeddingId);
      expect(template?.enrollment_image_id).toBe(r.imageRowId);
    }
    // An enrolment photo that is a tight close-up is looked at again with a margin.
    expect(extractBodies.length).toBe(5);
    expect(extractBodies.every((b) => b.closeup_retry === true)).toBe(true);
    // A duplicate check is not a sighting: no event per photo.
    expect(identifyBodies.length).toBeGreaterThan(0);
    expect(identifyBodies.every((b) => b.log === false)).toBe(true);
  });

  it("enrols every photo with its face template when the duplicate check is off", async () => {
    stubFunctions({ ana: {}, bo: {} });
    const out = await runBatchWithDedupe({
      files: [{ file: photo("ana"), personName: "Ana" }, { file: photo("bo"), personName: "Bo" }],
      tenantId: "t1", tag: "Employee", threshold: 0.6, dedupe: false, onProgress: () => {}, stopRef: { current: false },
    });
    expect(out.results.map((r) => r.status)).toEqual(["new_enrollment_created", "new_enrollment_created"]);
    expect(out.results.every((r) => r.embeddingId)).toBe(true);
    expect(identifyBodies).toHaveLength(0);
  });

  it("keeps identical twins apart and still merges a real duplicate", async () => {
    // The scores from the 1,067-photo batch: twins at 0.636 against each other
    // (and 0.606), one person under two spellings at 0.674 (and 0.679).
    const at = (cos: number, i: number) => { const v = [0, 0, 0, 0]; v[i] = cos; v[i + 1] = Math.sqrt(1 - cos * cos); return v; };
    stubFunctions({
      benji: { embedding: [1, 0, 0, 0] }, joel: { embedding: at(0.636, 0) },
      sakshi: { embedding: [0, 0, 1, 0] }, sakshi2: { embedding: at(0.674, 2) },
    });
    const files = [["benji", "Benji Madden"], ["joel", "Joel Madden"], ["sakshi", "Sakshi Choudary"], ["sakshi2", "Sakshi Choudhary"]]
      .map(([content, personName]) => ({ file: photo(content), personName }));
    const out = await runBatchWithDedupe({ files, tenantId: "t1", tag: "Employee", threshold: DUPLICATE_THRESHOLD, dedupe: true, onProgress: () => {}, stopRef: { current: false } });
    const by = Object.fromEntries(out.results.map((r) => [r.personName, r]));
    expect(DUPLICATE_THRESHOLD).toBe(0.65);
    expect(by["Joel Madden"].status).toBe("new_enrollment_created");
    expect(by["Sakshi Choudhary"]).toMatchObject({ status: "merged_to_existing", matchedPersonName: "Sakshi Choudary" });
    expect(by["Sakshi Choudhary"].similarity).toBeCloseTo(0.674, 3);
    // The search in the gallery is asked for the same threshold.
    expect(identifyBodies.every((b) => b.threshold === DUPLICATE_THRESHOLD)).toBe(true);
  });

  it("lists the photos a stopped batch never reached", async () => {
    stubFunctions({ a: {}, b: {}, c: {} });
    const stopRef = { current: false };
    const out = await runBatchWithDedupe({
      files: ["a", "b", "c"].map((n) => ({ file: photo(n), personName: n })),
      tenantId: "t1", tag: "Employee", threshold: 0.6, dedupe: false, stopRef,
      onProgress: (p) => { if (p.current === 1 && p.results[0]?.status === "new_enrollment_created") stopRef.current = true; },
    });
    expect(out.results.map((r) => r.status)).toEqual(["new_enrollment_created", "not_processed", "not_processed"]);
    expect(out.summary?.totalNotProcessed).toBe(2);
    expect(inCategory(out.results[2], "problems")).toBe(true);
  });
});

describe("moving a photo to another person", () => {
  it("copies the photo record, then the template linked to the copy, before deleting the originals", async () => {
    db.tables.face_embeddings = [{ id: "e1", tenant_id: "t1", person_id: "kim", embedding: [0.6, 0.8], model_version: "arcface-v1.0", enrollment_image_id: "i1" }];
    db.tables.enrollment_images = [{ id: "i1", tenant_id: "t1", person_id: "kim", image_url: "t1/kim/a.jpg", source: "UPLOAD", quality_score: 80, camera_id: null }];
    const item: BatchItemResult = { index: 0, fileName: "a.jpg", personName: "Ana", status: "merged_to_existing", personId: "kim", embeddingId: "e1", imageRowId: "i1" };
    const moved = await moveBatchPhoto("t1", item, "ana");
    expect(db.ops).toEqual(["insert enrollment_images", "insert face_embeddings", "delete enrollment_images", "delete face_embeddings"]);
    expect(db.tables.face_embeddings).toEqual([expect.objectContaining({
      id: moved.embeddingId, person_id: "ana", embedding: [0.6, 0.8], enrollment_image_id: moved.imageRowId,
    })]);
    expect(db.tables.enrollment_images).toEqual([expect.objectContaining({ id: moved.imageRowId, person_id: "ana", image_url: "t1/kim/a.jpg" })]);
  });

  it("leaves no copy of the photo behind when its template cannot be moved", async () => {
    db.tables.face_embeddings = [];
    db.tables.enrollment_images = [{ id: "i1", tenant_id: "t1", person_id: "kim", image_url: "t1/kim/a.jpg", source: "UPLOAD", quality_score: 80, camera_id: null }];
    const item: BatchItemResult = { index: 0, fileName: "a.jpg", personName: "Ana", status: "merged_to_existing", personId: "kim", embeddingId: "gone", imageRowId: "i1" };
    await expect(moveBatchPhoto("t1", item, "ana")).rejects.toThrow(/could not be moved/);
    expect(db.tables.enrollment_images).toEqual([expect.objectContaining({ id: "i1", person_id: "kim" })]);
  });

  it("refuses a photo whose rows are not known, rather than guessing", async () => {
    await expect(moveBatchPhoto("t1", { index: 0, fileName: "a", personName: "a", status: "merged_to_existing" }, "x"))
      .rejects.toThrow(/not known/);
  });
});

describe("the report as a file", () => {
  it("is CSV a spreadsheet opens safely", () => {
    const csv = batchReportCsv([
      { index: 0, fileName: 'Lee, "Kim".jpg', personName: "Lee Kim", status: "merged_to_existing", matchedPersonName: "Kim Lee", similarity: 0.8123, matchSource: "gallery", enrolledAs: "Kim Lee", personId: "p1" },
      { index: 1, fileName: "=HYPERLINK(1).jpg", personName: "x", status: "skipped_no_face" },
    ]);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe("file,outcome,enrolled_as,person_id,matched_to,similarity,matched_person_was,detail");
    expect(lines[1].startsWith('"Lee, ""Kim"".jpg",merged,Kim Lee,p1,Kim Lee,0.8123,already enrolled,')).toBe(true);
    expect(lines[2].startsWith("'=HYPERLINK(1).jpg,no face")).toBe(true);
  });

  it("explains each outcome in words", () => {
    expect(describeResult({ index: 0, fileName: "a", personName: "a", status: "skipped_no_face" })).toMatch(/No face/);
    expect(describeResult({ index: 0, fileName: "a", personName: "a", status: "failed_processing", error: "The file could not be read as an image." }))
      .toBe("Failed: The file could not be read as an image.");
    expect(describeResult({ index: 0, fileName: "a", personName: "a", status: "merged_to_existing", matchedPersonName: "Kim", similarity: 0.9, matchSource: "batch" }))
      .toMatch(/Kim \(90\.0% similar\).*earlier photo in this batch/);
  });
});

describe("the report", () => {
  function results(): BatchItemResult[] {
    return [
      { index: 0, fileName: "ana.jpg", personName: "Ana", status: "new_enrollment_created", faceFound: true, personId: "pa", enrolledAs: "Ana" },
      { index: 1, fileName: "ana2.jpg", personName: "Ana 2", status: "merged_to_existing", faceFound: true, personId: "pa", matchedPersonName: "Ana", matchSource: "batch", similarity: 0.88, enrolledAs: "Ana", embeddingId: "e2", imageRowId: "i2" },
      { index: 2, fileName: "blank.jpg", personName: "Blank", status: "skipped_no_face" },
      { index: 3, fileName: "err.jpg", personName: "Err", status: "failed_processing", faceFound: true, error: "the photo could not be stored: quota" },
    ];
  }
  function renderReport() {
    const report = { tenantId: "t1", files: results().map((r) => photo(r.personName)), results: results(), tag: "Employee", dedupe: true, threshold: 0.6, finishedAt: Date.now(), stopped: false };
    setBatchReport(report);
    return render(<BatchReport report={getBatchReport()!} previewUrls={["u0", "u1", "u2", "u3"]} tenantId="t1" onRetry={vi.fn()} onEnrollByHand={vi.fn()} />);
  }
  const listed = () => screen.getAllByRole("button").filter((b) => b.querySelector("img[loading=lazy]") || b.textContent?.match(/^(Ana|Ana 2|Blank|Err)/)).map((b) => b.textContent);

  it("filters the photos by the count that was clicked", () => {
    renderReport();
    const tiles = screen.getByRole("group", { name: /Show photos by outcome/ });
    fireEvent.click(within(tiles).getByRole("button", { name: /Skipped \/ failed/ }));
    expect(within(tiles).getByRole("button", { name: /Skipped \/ failed/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/2 photos · skipped \/ failed/)).toBeTruthy();
    fireEvent.click(within(tiles).getByRole("button", { name: /Merged to existing/ }));
    expect(screen.getByText(/1 photo · merged to existing/)).toBeTruthy();
    expect(listed().join(" ")).toMatch(/Ana 2/);
  });

  it("shows who a photo was merged into, and offers to undo it", () => {
    renderReport();
    fireEvent.click(screen.getByText("Ana 2"));
    expect(screen.getByText(/Added to Ana \(88\.0% similar\), who was enrolled from an earlier photo in this batch/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Not the same person: enrol as new/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Move to another person/ })).toBeTruthy();
  });

  it("says why a photo failed, and offers to try again or enrol it by hand", () => {
    renderReport();
    fireEvent.click(screen.getByText("Err"));
    expect(screen.getByText(/Failed: the photo could not be stored: quota/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Enrol by hand/ })).toBeTruthy();
  });

  it("counts from what the photos are now", () => {
    expect(summarize(results(), 4)).toMatchObject({ totalInput: 4, totalFacesDetected: 3, totalNewEnrollments: 1, totalMerged: 1, totalSkipped: 1, totalFailed: 1 });
  });
});
