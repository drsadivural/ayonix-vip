/**
 * Incidents: the plain logic behind the page (src/components/incidents/present.ts
 * and strings.ts) — what a history line says, how evidence is named, hashed
 * and exported, and that every language has every text.
 */
import { describe, expect, it } from "vitest";
import {
  activityLine, csvCell, eventHeadline, evidenceKind, evidencePath, exportFileName, formatBytes, isOpen, isUuid,
  parseStatuses, safeFileName, sha256Hex, timelineCsv, OPEN_STATUSES, CLOSED_STATUSES, STATUSES,
} from "@/components/incidents/present";
import { DICTIONARIES, incidentsText, translate } from "@/components/incidents/strings";
import type { IncidentExportDoc } from "@/components/incidents/data";

const text = incidentsText("en");

describe("statuses", () => {
  it("reads the address's statuses, in the workflow's order, dropping anything unknown", () => {
    expect(parseStatuses("closed,new,nonsense")).toEqual(["new", "closed"]);
    expect(parseStatuses(null)).toEqual([]);
    expect(parseStatuses("")).toEqual([]);
  });

  it("counts open and closed as the database's summary does", () => {
    expect([...OPEN_STATUSES, ...CLOSED_STATUSES].sort()).toEqual([...STATUSES].sort());
    expect(CLOSED_STATUSES).toEqual(["resolved", "closed", "rejected"]);
    expect(isOpen("escalated")).toBe(true);
    expect(isOpen("rejected")).toBe(false);
  });

  it("knows an incident id from anything else in the address", () => {
    expect(isUuid("47f044d4-0b03-41a8-b406-a0bb770eae6e")).toBe(true);
    expect(isUuid("47f044d4")).toBe(false);
    expect(isUuid("'; drop table incidents; --")).toBe(false);
    expect(isUuid(null)).toBe(false);
  });
});

describe("a line of the history", () => {
  const line = (action: string, details: Record<string, unknown> = {}, actor_name: string | null = "Ada") =>
    activityLine({ action, actor_name, details }, text);

  it("says what happened, with the words of the statuses and priorities", () => {
    expect(line("created", { source: "manual" })).toBe("Ada opened the incident");
    expect(line("created", { source: "rule" }, "system")).toBe("An alert rule opened the incident");
    expect(line("created", { source: "alert" })).toBe("Ada opened the incident from an alert");
    expect(line("status", { from: "new", to: "under_investigation" })).toBe("Ada moved it from New to Under investigation");
    expect(line("assigned", { assignee_name: "Grace" })).toBe("Ada assigned it to Grace");
    expect(line("unassigned")).toBe("Ada removed the assignment");
    expect(line("priority", { from: "medium", to: "critical" })).toBe("Ada changed the priority from Medium to Critical");
    expect(line("comment")).toBe("Ada commented");
    expect(line("linked", { event_id: "e" })).toBe("Ada linked a recognition event");
    expect(line("unlinked", { alert_id: "a" })).toBe("Ada removed an alert");
    expect(line("evidence_added", { file_name: "gate.jpg" })).toBe("Ada added the evidence file gate.jpg");
    expect(line("evidence_removed", { file_name: "gate.jpg" })).toBe("Ada removed the evidence file gate.jpg");
    expect(line("exported", { format: "pdf" })).toBe("Ada exported the incident (PDF)");
  });

  it("names nobody it does not know, and still shows an action it has no words for", () => {
    expect(line("comment", {}, null)).toBe("Someone commented");
    expect(line("status", { from: "new", to: "escalated" }, "system")).toBe("The system moved it from New to Escalated");
    expect(line("something_new")).toBe("Ada: something_new");
  });

  it("is written in the console's language", () => {
    const es = incidentsText("es");
    expect(activityLine({ action: "status", actor_name: "Ada", details: { from: "new", to: "closed" } }, es)).toBe("Ada lo pasó de «Nuevo» a «Cerrado»");
  });
});

describe("a linked recognition event", () => {
  it("is named by who the camera suggested, or as no match", () => {
    expect(eventHeadline({ matched: true, person_id: "p", person_name: "Jordan Vale" }, text)).toBe("Jordan Vale");
    expect(eventHeadline({ matched: true, person_id: "p" }, text)).toBe("Unnamed person");
    expect(eventHeadline({ matched: false, person_id: "p", person_name: "Jordan Vale" }, text)).toBe("No match in the gallery");
    expect(eventHeadline({ matched: true }, text)).toBe("No match in the gallery");
  });
});

describe("evidence files", () => {
  it("are sorted into image, video or document by their type", () => {
    expect(evidenceKind("image/jpeg")).toBe("image");
    expect(evidenceKind("video/mp4")).toBe("video");
    expect(evidenceKind("application/pdf")).toBe("document");
    expect(evidenceKind("")).toBe("document");
    expect(evidenceKind(null)).toBe("document");
  });

  it("get a name storage accepts, which cannot climb out of the folder", () => {
    expect(safeFileName("Gate camera (1).JPG")).toBe("Gate_camera_1_.JPG");
    expect(safeFileName("../../etc/passwd")).toBe("etc_passwd");
    expect(safeFileName("..")).toBe("file");
    expect(safeFileName("写真.png")).toBe("png");
    expect(safeFileName("")).toBe("file");
    expect(safeFileName("a".repeat(300) + ".mp4")).toHaveLength(120);
  });

  it("live in the incident's own folder: <tenant>/<incident>/<unique>-<file>", () => {
    expect(evidencePath("t1", "i1", "../frame 1.jpg", "u1")).toBe("t1/i1/u1-frame_1.jpg");
    const path = evidencePath("t1", "i1", "frame.jpg");
    expect(path).toMatch(/^t1\/i1\/[0-9a-f-]{36}-frame\.jpg$/);
    expect(path.split("/")).toHaveLength(3);
  });

  it("are hashed with SHA-256, as 64 lower-case hex digits", async () => {
    const bytes = new TextEncoder().encode("abc");
    expect(await sha256Hex(bytes.buffer as ArrayBuffer)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(await sha256Hex(new ArrayBuffer(0))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it("show their size in the language's units", () => {
    expect(formatBytes(43, "en")).toBe("43 bytes");
    expect(formatBytes(1536, "en")).toBe("1.5 kB");
    expect(formatBytes(5 * 1024 * 1024, "en")).toBe("5 MB");
    expect(formatBytes(-1, "en")).toBe("0 bytes");
  });
});

describe("the timeline as CSV", () => {
  it("quotes every cell and defuses what a spreadsheet would run", () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell("+1")).toBe('"\'+1"');
    expect(csvCell("-1")).toBe('"\'-1"');
    expect(csvCell("@cmd")).toBe('"\'@cmd"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell({ to: "closed" })).toBe('"{""to"":""closed""}"');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
  });

  it("has a line per step, in words, with the note and the recorded details", () => {
    const doc = {
      incident: { number: "INC-2026-000004" },
      activity: [
        { id: "1", incident_id: "i", action: "created", actor_id: "u", actor_name: "Ada", note: null, details: { source: "manual" }, created_at: "2026-12-27T06:00:00Z" },
        { id: "2", incident_id: "i", action: "comment", actor_id: "u", actor_name: "Ada", note: "=cmd, \"quoted\"", details: {}, created_at: "2026-12-27T06:01:00Z" },
        { id: "3", incident_id: "i", action: "evidence_added", actor_id: "u", actor_name: "Ada", note: null, details: { file_name: "a.txt", sha256: "ab".repeat(32) }, created_at: "2026-12-27T06:02:00Z" },
      ],
    } as unknown as IncidentExportDoc;
    const lines = timelineCsv(doc, text).split("\r\n");
    expect(lines[0]).toBe('"incident","at","action","actor","summary","note","details"');
    expect(lines[1]).toBe('"INC-2026-000004","2026-12-27T06:00:00Z","created","Ada","Ada opened the incident","","{""source"":""manual""}"');
    expect(lines[2]).toBe('"INC-2026-000004","2026-12-27T06:01:00Z","comment","Ada","Ada commented","\'=cmd, ""quoted""",""');
    expect(lines[3]).toContain("ab".repeat(32));
    expect(lines).toHaveLength(5);
    expect(lines[4]).toBe("");
  });

  it("names its files after the incident", () => {
    expect(exportFileName("INC-2026-000004", "timeline.csv")).toBe("INC-2026-000004-timeline.csv");
  });
});

describe("the page's text", () => {
  const en = DICTIONARIES.en as Record<string, string>;
  const keys = Object.keys(en);
  const others = ["ja", "ar", "es", "ru"] as const;
  const holes = (s: string) => (s.match(/\{[a-z]+\}/g) ?? []).sort();

  it("is whole in every language, with the same blanks to fill in", () => {
    for (const locale of others) {
      const dict = DICTIONARIES[locale] as Record<string, string>;
      expect(Object.keys(dict).sort()).toEqual([...keys].sort());
      for (const key of keys) {
        expect(dict[key].trim(), `${locale} ${key}`).not.toBe("");
        expect(holes(dict[key]), `${locale} ${key}`).toEqual(holes(en[key]));
      }
    }
  });

  it("is translated, not copied from English", () => {
    for (const locale of others) {
      const dict = DICTIONARIES[locale] as Record<string, string>;
      const same = keys.filter((k) => dict[k] === en[k]);
      // Only what is the same everywhere: the hash's name, a line of names and times, a word Spanish shares.
      expect(same.filter((k) => !["sha256", "review.by", "kpi.total"].includes(k)), locale).toEqual([]);
    }
  });

  it("never calls an automated match an identity, or a similarity score a chance", () => {
    for (const s of Object.values(en)) expect(s).not.toMatch(/probab|likelihood|chance|confidence|identified as/i);
    expect(en["review.unverified"]).toBe("Potential match (unverified)");
    expect(en.similarity).toBe("Similarity score");
    expect(en["alertKind.watchlist_match"]).toMatch(/^Potential /);
    expect(en["alertKind.person_match"]).toMatch(/^Potential /);
  });

  it("fills in the blanks, and falls back to English and then the key", () => {
    expect(translate("en", "created", { number: "INC-2026-000001" })).toBe("Incident INC-2026-000001 opened");
    expect(translate("ru", "page", { n: 2 })).toBe("Страница 2");
    expect(translate("ja", "no.such.key")).toBe("no.such.key");
    expect(text.percent(0.94)).toBe("94.0%");
  });
});
