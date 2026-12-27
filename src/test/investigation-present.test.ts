/** The Investigation page's pure helpers (src/components/investigation/present.ts) and its text. */
import { describe, expect, it } from "vitest";
import {
  csvField, fileStamp, filterRows, formatScore, groupByCamera, groupByDay, movementPath, parseMinScore, periodSince, placeOf,
  resultsCsv, verdictOf,
} from "@/components/investigation/present";
import { cleanQuery, isEngineUnavailable, type InvestigationRow } from "@/components/investigation/data";
import { DICTIONARIES } from "@/components/investigation/strings";
import { ApiError } from "@/hooks/useGateways";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const row = (over: Partial<InvestigationRow>): InvestigationRow => ({
  event_id: "e", created_at: at(26, 10), matched: true, similarity: 0.9, person_id: "p1", person_name: "Jordan Vale", on_watchlist: true,
  camera_id: "gate", camera_name: "Main gate", site_id: "hq", site_name: "Headquarters", floor_id: "f0", floor_name: "Ground floor",
  thumbnail_url: null, quality: 0.8, review_status: null, reviewed_by: null, reviewed_at: null, review_note: null, incident_ids: [], via: "event",
  ...over,
});
const rows = [
  row({ event_id: "e3", created_at: at(27, 9, 6), camera_id: "lobby", camera_name: "Lobby", similarity: 0.91 }),
  row({ event_id: "e2", created_at: at(27, 9, 3), similarity: 0.94 }),
  row({ event_id: "e1", created_at: at(26, 7), camera_id: "dock", camera_name: "Loading dock", site_id: "wh", site_name: "Warehouse East", floor_id: null, floor_name: null, similarity: 0.9 }),
  row({ event_id: "e0", created_at: at(26, 6), similarity: 0.88 }),
];

describe("periods and scores", () => {
  it("starts a period that long ago, and all time nowhere", () => {
    const now = Date.parse("2026-12-27T12:00:00Z");
    expect(periodSince("7d", now)).toBe("2026-12-20T12:00:00.000Z");
    expect(periodSince("24h", now)).toBe("2026-12-26T12:00:00.000Z");
    expect(periodSince("all", now)).toBeNull();
  });
  it("reads a minimum score as 0 to 1, however it is typed", () => {
    expect(parseMinScore("0.9")).toBe(0.9);
    expect(parseMinScore("0,85")).toBe(0.85);
    expect(parseMinScore("90")).toBe(0.9);
    expect(parseMinScore("90%")).toBe(0.9);
    expect(parseMinScore("")).toBeNull();
    expect(parseMinScore("abc")).toBeNull();
    expect(parseMinScore("-1")).toBeNull();
    expect(parseMinScore("250")).toBeNull();
  });
  it("shows a score as a number, never as a percentage", () => {
    expect(formatScore(0.94)).toBe("0.940");
    expect(formatScore(null)).toBe("—");
    expect(formatScore(0.94)).not.toContain("%");
  });
  it("calls a result nobody has looked at unverified", () => {
    expect(verdictOf(row({}))).toBe("unverified");
    expect(verdictOf(row({ review_status: "confirmed" }))).toBe("confirmed");
  });
});

describe("narrowing and grouping", () => {
  it("narrows by camera, site, group and minimum score", () => {
    const none = { cameraIds: [], siteId: null, groupCameraIds: null, minSimilarity: null };
    expect(filterRows(rows, none)).toHaveLength(4);
    expect(filterRows(rows, { ...none, cameraIds: ["gate"] }).map((r) => r.event_id)).toEqual(["e2", "e0"]);
    expect(filterRows(rows, { ...none, siteId: "wh" }).map((r) => r.event_id)).toEqual(["e1"]);
    expect(filterRows(rows, { ...none, groupCameraIds: ["gate", "lobby"] }).map((r) => r.event_id)).toEqual(["e3", "e2", "e0"]);
    expect(filterRows(rows, { ...none, groupCameraIds: [] })).toEqual([]);
    expect(filterRows(rows, { ...none, minSimilarity: 0.91 }).map((r) => r.event_id)).toEqual(["e3", "e2"]);
  });
  it("groups by day in time order, oldest first", () => {
    const days = groupByDay(rows);
    expect(days.map((d) => d.day)).toEqual(["2026-12-26", "2026-12-27"]);
    expect(days[0].rows.map((r) => r.event_id)).toEqual(["e0", "e1"]);
    expect(days[1].rows.map((r) => r.event_id)).toEqual(["e2", "e3"]);
  });
  it("groups by camera in the order the cameras first saw the person", () => {
    const groups = groupByCamera(rows);
    expect(groups.map((g) => g.camera_name)).toEqual(["Main gate", "Loading dock", "Lobby"]);
    expect(groups[0].rows.map((r) => r.event_id)).toEqual(["e0", "e2"]);
    expect(groups[0].first).toBe(at(26, 6));
    expect(groups[0].last).toBe(at(27, 9, 3));
  });
  it("draws the path across cameras, a return to a camera being a new step", () => {
    const path = movementPath([...rows, row({ event_id: "e0b", created_at: at(26, 6, 5) })]);
    expect(path.map((s) => [s.camera_name, s.count])).toEqual([["Main gate", 2], ["Loading dock", 1], ["Main gate", 1], ["Lobby", 1]]);
  });
  it("names the place by site and floor", () => {
    expect(placeOf(rows[0])).toBe("Headquarters · Ground floor");
    expect(placeOf(rows[2])).toBe("Warehouse East");
  });
});

describe("the CSV", () => {
  const words = {
    notice: ["Scores are similarity scores, not a probability of identity.", "Unverified unless marked Confirmed."],
    columns: ["Time", "Person", "Similarity score", "Human verification", "By", "At", "Note", "Camera", "Site", "Floor", "Quality", "Found by", "Cases", "Event"],
    verdict: { unverified: "Unverified", confirmed: "Confirmed", rejected: "Rejected", unsure: "Inconclusive" },
    via: { event: "event", rescan: "rescan", photo: "photo" },
  };
  it("quotes what must be quoted and disarms formulas", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField('a "b", c')).toBe('"a ""b"", c"');
    expect(csvField("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvField(null)).toBe("");
  });
  it("starts with the notice, then the header, then a line per result", () => {
    const csv = resultsCsv([row({ event_id: "e9", review_status: "confirmed", reviewed_by: "Ada", review_note: "seen, twice", incident_ids: ["i1"] }), row({})], words, { i1: "INC-2026-000001" });
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toContain("# Scores are similarity scores");
    expect(lines[1]).toBe("# Unverified unless marked Confirmed.");
    expect(lines[2].split(",")).toHaveLength(14);
    expect(lines[3]).toContain(",Jordan Vale,0.900,Confirmed,Ada,");
    expect(lines[3]).toContain('"seen, twice"');
    expect(lines[3]).toContain("INC-2026-000001,e9");
    expect(lines[4]).toContain(",0.900,Unverified,,,,");
    expect(lines).toHaveLength(5);
  });
  it("names the file by when it was made", () => {
    expect(fileStamp("investigation", new Date(2026, 11, 27, 14, 5))).toBe("investigation-2026-12-27-1405.csv");
  });
});

describe("the search's edges", () => {
  it("drops the filter syntax's characters from a typed name", () => {
    expect(cleanQuery(' Jor,dan (Vale)%* ')).toBe("Jor dan  Vale");
  });
  it("tells an engine that did not answer from a refusal", () => {
    expect(isEngineUnavailable(new ApiError("Face engine unavailable", 503, {}))).toBe(true);
    expect(isEngineUnavailable(new TypeError("Failed to fetch"))).toBe(true);
    expect(isEngineUnavailable(new ApiError("not allowed", 403, {}))).toBe(false);
    expect(isEngineUnavailable(new Error("other"))).toBe(false);
  });
});

describe("the text", () => {
  it("has every string in all five languages, none left in English", () => {
    const en = DICTIONARIES.en as Record<string, string>;
    for (const locale of ["ja", "ar", "es", "ru"] as const) {
      const d = DICTIONARIES[locale] as Record<string, string>;
      expect(Object.keys(en).filter((k) => !d[k]), locale).toEqual([]);
      expect(Object.keys(d).filter((k) => !(k in en)), locale).toEqual([]);
      // The placeholders of each string survive translation.
      for (const k of Object.keys(en)) expect((d[k].match(/\{\w+\}/g) ?? []).sort(), `${locale} ${k}`).toEqual((en[k].match(/\{\w+\}/g) ?? []).sort());
    }
  });
  it("never calls a score a probability, confidence or percentage of identity", () => {
    const en = DICTIONARIES.en as Record<string, string>;
    expect(en.similarity).toBe("Similarity score");
    expect(en.scoreNote).toMatch(/not a probability/);
    for (const [k, v] of Object.entries(en)) expect(v, k).not.toMatch(/confidence|% (sure|certain|match)|likelihood/i);
    expect(en["verdict.unverified"]).toBe("Unverified");
    expect(en.resultsFor).toMatch(/Potential matches/);
  });
});
