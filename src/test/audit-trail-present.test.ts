/** The Audit Trail page's pure helpers (src/components/audit/present.ts) and its text. */
import { describe, expect, it } from "vitest";
import {
  ACTION_FILTERS, ENTITY_TYPES, KNOWN_ACTIONS, ROLES, aboutOf, actionLabel, auditCsv, entityLabel, hasDetails, periodSince, prettyDetails,
  roleLabel, shortHash, shortId,
} from "@/components/audit/present";
import type { AuditRow } from "@/components/audit/data";
import { DICTIONARIES } from "@/components/audit/strings";

const en = DICTIONARIES.en as Record<string, string | undefined>;
const lookup = (key: string) => en[key];
const row = (over: Partial<AuditRow>): AuditRow => ({
  tenant_id: "t1", seq: 7, action: "biometric.search", entity_type: "person", entity_id: "1967899e-79d7-43d3-8bad-dd5eccb3b5cd", summary: "Jordan Vale",
  details: { by: "identity", results: 3 }, actor_id: "u1", actor_name: "Ada Admin", actor_role: "admin", created_at: "2026-12-27T06:33:43.4Z",
  prev_hash: "0".repeat(64), hash: "ab".repeat(32), ...over,
});

describe("how an entry reads", () => {
  it("puts an action in plain words, or shows its own name", () => {
    expect(actionLabel("biometric.search", lookup)).toBe("Searched for a person by face");
    expect(actionLabel("match.confirmed", lookup)).toBe("Confirmed a match");
    expect(actionLabel("door.opened", lookup)).toBe("door.opened");
    expect(entityLabel("incident", lookup)).toBe("Incident");
    expect(entityLabel("widget", lookup)).toBe("widget");
    expect(roleLabel("admin", lookup)).toBe("Administrator");
    expect(roleLabel("janitor", lookup)).toBe("janitor");
    expect(roleLabel(null, lookup)).toBe("");
  });
  it("says what it was about", () => {
    expect(aboutOf(row({}), lookup)).toEqual({ kind: "Person", name: "Jordan Vale" });
    // A verdict's summary is the reviewer's name: the event is named by its id.
    expect(aboutOf(row({ action: "match.confirmed", entity_type: "event", summary: "Ada Admin" }), lookup)).toEqual({ kind: "Event", name: "1967899e" });
    // A watchlist entry's summary is an id.
    expect(aboutOf(row({ action: "watchlist.created", entity_type: "watchlist", summary: "5a9f5792-0000-4000-8000-000000000000", entity_id: "w1" }), lookup))
      .toEqual({ kind: "Watchlist entry", name: "w1" });
    expect(aboutOf(row({ entity_type: "search", entity_id: null, summary: "" }), lookup)).toEqual({ kind: "Search", name: "" });
  });
  it("shortens ids and hashes", () => {
    expect(shortId("1967899e-79d7-43d3-8bad-dd5eccb3b5cd")).toBe("1967899e");
    expect(shortId("INC-2026-000001")).toBe("INC-2026-000001");
    expect(shortHash("ab".repeat(32))).toBe("abababab…abababab");
  });
  it("prints details as indented JSON", () => {
    expect(prettyDetails({ a: 1, b: { c: [1, 2] } })).toBe('{\n  "a": 1,\n  "b": {\n    "c": [\n      1,\n      2\n    ]\n  }\n}');
    expect(hasDetails(row({ details: {} }))).toBe(false);
    expect(hasDetails(row({}))).toBe(true);
  });
  it("starts a period that long ago", () => {
    const now = Date.parse("2026-12-27T12:00:00Z");
    expect(periodSince("30d", now)).toBe("2026-11-27T12:00:00.000Z");
    expect(periodSince("all", now)).toBeNull();
  });
});

describe("the CSV", () => {
  it("has the notice, the header, and a line per entry with its hash", () => {
    const csv = auditCsv([row({}), row({ seq: 6, action: "door.opened", details: {}, summary: 'said "hi", left' })],
      { notice: ["Audit trail export."], columns: ["Entry", "Time", "Who", "Role", "Code", "Action", "About", "ID", "Summary", "Details", "Hash"] }, lookup);
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe("# Audit trail export.");
    expect(lines[1]).toBe("Entry,Time,Who,Role,Code,Action,About,ID,Summary,Details,Hash");
    expect(lines[2]).toContain("7,2026-12-27T06:33:43.4Z,Ada Admin,Administrator,biometric.search,Searched for a person by face,Person,");
    expect(lines[2]).toContain('"{""by"":""identity"",""results"":3}"');
    expect(lines[2].endsWith("ab".repeat(32))).toBe(true);
    expect(lines[3]).toContain(",door.opened,door.opened,");
    expect(lines[3]).toContain('"said ""hi"", left"');
  });
});

describe("the text", () => {
  it("has words for every action, filter, kind of thing and role the database uses", () => {
    for (const a of KNOWN_ACTIONS) expect(en[`action.${a}`], a).toBeTruthy();
    for (const f of ACTION_FILTERS) expect(en[`filter.${f}`], f).toBeTruthy();
    for (const e of ENTITY_TYPES) expect(en[`entity.${e}`], e).toBeTruthy();
    for (const r of ROLES) expect(en[`role.${r}`], r).toBeTruthy();
    // Every action is found by one of the filters (a filter is an action or its first part).
    for (const a of KNOWN_ACTIONS) expect(ACTION_FILTERS.some((f) => a === f || a.startsWith(`${f}.`)), a).toBe(true);
  });
  it("has every string in all five languages", () => {
    const keys = Object.keys(DICTIONARIES.en);
    for (const locale of ["ja", "ar", "es", "ru"] as const) {
      const d = DICTIONARIES[locale] as Record<string, string>;
      expect(keys.filter((k) => !d[k]), locale).toEqual([]);
      expect(Object.keys(d).filter((k) => !keys.includes(k)), locale).toEqual([]);
      for (const k of keys) expect((d[k].match(/\{\w+\}/g) ?? []).sort(), `${locale} ${k}`).toEqual(((en[k] ?? "").match(/\{\w+\}/g) ?? []).sort());
    }
  });
});
