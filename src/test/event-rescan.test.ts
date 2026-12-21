/**
 * Event History's rescan and search by photo, on the server
 * (supabase/functions/_shared/events.ts, used by gateway-api /events/…):
 * what a request may ask, which photo is an event's, and how alike a face
 * must be.
 */
import { describe, expect, it } from "vitest";
import {
  BROAD_CONFIDENCE, EVENT_HISTORY_SELECT, RESCAN_BATCH_MAX, SEARCH_RESULTS_MAX, bytesToBase64, eventPhoto,
  parseRescanRequest, parseSearchRequest, rescanResult, searchFloor, tally,
} from "../../supabase/functions/_shared/events.ts";
import { cosineForConfidence, matchFloor } from "../../supabase/functions/_shared/edge.ts";
import { EVENT_HISTORY_SELECT as CONSOLE_SELECT } from "@/hooks/useEventHistory";

const ID = "6f1c2a9e-1b2c-4d3e-8f4a-5b6c7d8e9f01";

describe("a rescan request", () => {
  it("takes the unknown faces, a page of eight, unless asked otherwise", () => {
    expect(parseRescanRequest({ tenant_id: "t1" })).toEqual({
      tenantId: "t1", scope: "unknown", since: null, until: null, after: null, limit: RESCAN_BATCH_MAX, countOnly: false,
    });
    expect(parseRescanRequest({ tenant_id: "t1", scope: "all", limit: 50, count_only: true })).toMatchObject({
      scope: "all", limit: RESCAN_BATCH_MAX, countOnly: true,
    });
    expect(parseRescanRequest({ tenant_id: "t1", limit: 0 })).toMatchObject({ limit: 1 });
  });

  it("keeps the last event's time exactly, microseconds and all", () => {
    const at = "2026-12-20T10:00:00.123456+00:00";
    expect(parseRescanRequest({ tenant_id: "t1", after: { created_at: at, id: ID } })).toMatchObject({ after: { created_at: at, id: ID } });
    expect(parseRescanRequest({ tenant_id: "t1", since: "2026-12-14T09:00:00.000Z" })).toMatchObject({ since: "2026-12-14T09:00:00.000Z" });
  });

  it("refuses what it cannot read", () => {
    expect(parseRescanRequest(null)).toEqual({ error: "JSON body required" });
    expect(parseRescanRequest({})).toEqual({ error: "tenant_id required" });
    expect(parseRescanRequest({ tenant_id: "t1", scope: "everything" })).toHaveProperty("error");
    expect(parseRescanRequest({ tenant_id: "t1", since: "last week" })).toHaveProperty("error");
    expect(parseRescanRequest({ tenant_id: "t1", until: "2026-12-20'; drop table x; --" })).toHaveProperty("error");
    expect(parseRescanRequest({ tenant_id: "t1", after: { created_at: "2026-12-20T10:00:00Z", id: "1 or 1=1" } })).toHaveProperty("error");
    expect(parseRescanRequest({ tenant_id: "t1", after: { id: ID } })).toHaveProperty("error");
  });
});

describe("a search by photo", () => {
  it("is for close matches, at most a hundred, unless asked otherwise", () => {
    expect(parseSearchRequest({ tenant_id: "t1" })).toEqual({ tenantId: "t1", closeness: "close", since: null, until: null, limit: SEARCH_RESULTS_MAX });
    expect(parseSearchRequest({ tenant_id: "t1", closeness: "broad", limit: 10 })).toMatchObject({ closeness: "broad", limit: 10 });
    expect(parseSearchRequest({ tenant_id: "t1", closeness: "any" })).toHaveProperty("error");
    expect(parseSearchRequest({ tenant_id: "t1", since: 12 })).toHaveProperty("error");
  });

  const cal = { mu: 0.05, sd: 0.08, A: 1.7, B: 3.1, gate: 0.34, gates: { "1e-3": 0.24, "1e-5": 0.34 } };

  it("lists close matches as a live match must reach, and more with the looser gate", () => {
    expect(searchFloor(cal, "close", 0.48, 0.48)).toBe(matchFloor(cal, 0.48, 0.48));
    expect(searchFloor(cal, "close", 0.48, 0.48)).toBeGreaterThanOrEqual(0.34);
    expect(searchFloor(cal, "broad", 0.48, 0.48)).toBe(0.24);
    // Without per-rate gates: a lower confidence; without a calibration, a lower cosine.
    const { gates: _gates, ...plain } = cal;
    expect(searchFloor(plain, "broad", 0.48, 0.48)).toBeCloseTo(cosineForConfidence(plain, BROAD_CONFIDENCE), 6);
    expect(searchFloor(null, "broad", 0.48, 0.48)).toBeCloseTo(0.38, 6);
    expect(searchFloor(null, "close", 0.48, 0.48)).toBe(0.48);
  });
});

describe("an event's photo", () => {
  it("is the path its metadata keeps, among its own company's", () => {
    expect(eventPhoto("t1", null, { thumbnail_path: "match-captures/t1/2026-12-20/a.jpg" })).toEqual({ path: "match-captures/t1/2026-12-20/a.jpg" });
    // Another company's photo, or a way out of the folder: none.
    expect(eventPhoto("t1", null, { thumbnail_path: "match-captures/t2/2026-12-20/a.jpg" })).toBeNull();
    expect(eventPhoto("t1", null, { thumbnail_path: "match-captures/t1/../t2/a.jpg" })).toBeNull();
    expect(eventPhoto("t1", null, { thumbnail_path: "persons/t1/a.jpg" })).toBeNull();
  });

  it("is read from its link when the metadata has none", () => {
    const link = "/storage/v1/object/sign/enrollment-images/match-captures/t1/2026-12-20/b%20c.jpg?token=x";
    expect(eventPhoto("t1", link, {})).toEqual({ path: "match-captures/t1/2026-12-20/b c.jpg" });
    expect(eventPhoto("t1", `https://frs.example.com${link}`, null)).toEqual({ path: "match-captures/t1/2026-12-20/b c.jpg" });
    expect(eventPhoto("t2", link, {})).toBeNull();
    expect(eventPhoto("t1", "/storage/v1/object/sign/enrollment-images/match-captures/t1/%E0%A4%A.jpg", {})).toBeNull();
    expect(eventPhoto("t1", "https://elsewhere.example.com/a.jpg", {})).toBeNull();
  });

  it("is the photo itself in an older webcam event's link", () => {
    expect(eventPhoto("t1", "data:image/jpeg;base64,/9j/4AAQ", {})).toEqual({ b64: "/9j/4AAQ" });
    expect(eventPhoto("t1", "data:image/jpeg;base64,not base64!", {})).toBeNull();
  });

  it("is sent to the engine as base64, however large", () => {
    const bytes = new Uint8Array(100_000).map((_, i) => (i * 31) % 256);
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    expect(bytesToBase64(new Uint8Array())).toBe("");
  });
});

describe("what a rescan found", () => {
  const ann = { id: "p-ann", display_name: "Ann", tags: ["VIP"] };

  it("is new when it found someone the event did not say", () => {
    expect(rescanResult("e1", null, { person: ann, confidence: 0.91 })).toEqual({
      id: "e1", before: null, person: ann, confidence: 0.91, missing: null, changed: true,
    });
    expect(rescanResult("e2", "p-ann", { person: ann, confidence: 0.95 }).changed).toBe(false);
    expect(rescanResult("e3", "p-bob", { person: ann, confidence: 0.8 }).changed).toBe(true);
    expect(rescanResult("e4", "p-bob", { person: null, confidence: 0.3 })).toMatchObject({ changed: false, confidence: null });
    expect(rescanResult("e5", null, { missing: "no_face" })).toMatchObject({ person: null, missing: "no_face", changed: false });
  });

  it("is counted by page", () => {
    const page = [
      rescanResult("e1", null, { person: ann, confidence: 0.91 }),
      rescanResult("e2", null, { missing: "no_photo" }),
      { ...rescanResult("e3", null, { person: null, confidence: null }), error: "engine down" },
      rescanResult("e4", null, { person: null, confidence: null }),
    ];
    expect(tally(page)).toEqual({ rescanned: 3, changed: 1, missing: 1, failed: 1 });
  });
});

it("reads events as the console does", () => {
  expect(EVENT_HISTORY_SELECT).toBe(CONSOLE_SELECT);
  expect(EVENT_HISTORY_SELECT).not.toMatch(/embedding|calibration/);
});
