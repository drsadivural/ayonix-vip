/**
 * Enrolling someone already enrolled: the face (1:N search at the engine's
 * same-person threshold) and the name are checked before a new person is
 * created, and the user chooses: merge into the existing record, enroll a new
 * person, or cancel (src/lib/enrolDuplicates.ts, DuplicatePersonDialog).
 * Nothing here reaches a server; the people are fictional.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  people: [] as Record<string, unknown>[],
  calls: [] as { table: string; filters: [string, ...unknown[]][] }[],
  updates: [] as { table: string; values: Record<string, unknown>; filters: [string, ...unknown[]][] }[],
}));

vi.mock("@/integrations/supabase/client", () => {
  // A chain that records its filters and answers from db.people.
  function query(table: string) {
    const filters: [string, ...unknown[]][] = [];
    let values: Record<string, unknown> | null = null;
    const run = () => {
      if (values) {
        db.updates.push({ table, values, filters });
        return { data: null, error: null };
      }
      db.calls.push({ table, filters });
      let rows = db.people.slice();
      for (const [op, col, val] of filters) {
        if (op === "eq") rows = rows.filter((r) => r[col as string] === val);
        if (op === "in") rows = rows.filter((r) => (val as unknown[]).includes(r[col as string]));
        if (op === "ilike") {
          // ILIKE: % is anything, \x is x itself, any case.
          let re = "";
          const p = String(val);
          for (let i = 0; i < p.length; i++) {
            if (p[i] === "\\") re += p[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            else if (p[i] === "%") re += ".*";
            else if (p[i] === "_") re += ".";
            else re += p[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          }
          rows = rows.filter((r) => new RegExp(`^${re}$`, "is").test(String(r[col as string])));
        }
      }
      return { data: rows, error: null };
    };
    const chain: Record<string, unknown> = {
      select: () => chain,
      update: (v: Record<string, unknown>) => ((values = v), chain),
      eq: (c: string, v: unknown) => (filters.push(["eq", c, v]), chain),
      in: (c: string, v: unknown) => (filters.push(["in", c, v]), chain),
      ilike: (c: string, v: unknown) => (filters.push(["ilike", c, v]), chain),
      limit: () => chain,
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    };
    return chain;
  }
  return { supabase: { from: (t: string) => query(t) } };
});
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false, API_BASE: "http://offline.test" }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: (id: string | null) => ({ data: id ? `https://frs.test/${id}.jpg` : null }) }));

import {
  detailsToFill,
  fillPersonDetails,
  findDuplicates,
  likeExact,
  namePattern,
  sameNameKey,
  type DuplicateCandidate,
  type DuplicateQuery,
} from "@/lib/enrolDuplicates";
import DuplicatePersonDialog from "@/components/enrollment/DuplicatePersonDialog";
import { calibratedConfidence, type Calibration } from "@/lib/calibration";

const T = "t1";
const CAL: Calibration = { mu: 0.05, sd: 0.06, A: 1.7, B: 4.4, gate: 0.3391 };

function person(id: string, name: string, over: Record<string, unknown> = {}) {
  return { id, tenant_id: T, display_name: name, tags: ["Employee"], created_at: "2026-12-01T10:00:00Z", email: null, phone: null, notes: null, external_id: null, ...over };
}

let identify: ReturnType<typeof vi.fn>;
function query(over: Partial<DuplicateQuery> = {}): DuplicateQuery {
  return {
    tenantId: T,
    displayName: "Ada Lane",
    probes: [{ embedding: [0.1, 0.2, 0.3], calibration: CAL }],
    threshold: 0.3391,
    funcUrl: "https://frs.test/functions/v1/verification-api",
    headers: { "Content-Type": "application/json" },
    offline: false,
    ...over,
  };
}

beforeEach(() => {
  db.people = [person("p-ada", "Ada Lane"), person("p-ada2", "ada  lane", { created_at: "2026-12-05T10:00:00Z" }), person("p-ben", "Ben Okafor")];
  db.calls = [];
  db.updates = [];
  identify = vi.fn(async () => new Response(JSON.stringify({ matches: [], top_match: null }), { status: 200 }));
  vi.stubGlobal("fetch", identify);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("looking for the person among those enrolled", () => {
  it("finds the same face, and says how sure it is", async () => {
    identify.mockResolvedValueOnce(new Response(JSON.stringify({ matches: [{ person_id: "p-ben", display_name: "Ben Okafor", confidence: 0.52 }] })));
    const { candidates, faceChecked } = await findDuplicates(query({ displayName: "Benjamin Okafor" }));
    expect(faceChecked).toBe(true);
    expect(candidates.map((c) => c.personId)).toEqual(["p-ben"]);
    expect(candidates[0].faceConfidence).toBeCloseTo(calibratedConfidence(CAL, 0.52), 6);
    expect(candidates[0].sameName).toBe(false);
    // Not a sighting: the search is not logged as an event.
    const body = JSON.parse((identify.mock.calls[0][1] as RequestInit).body as string);
    expect(body).toMatchObject({ tenant_id: T, threshold: 0.3391, limit: 3, log: false });
    expect(identify.mock.calls[0][0]).toBe("https://frs.test/functions/v1/verification-api/identify");
  });

  it("finds the same name in any case and spacing, face matches first", async () => {
    identify.mockResolvedValueOnce(new Response(JSON.stringify({ matches: [{ person_id: "p-ada2", confidence: 0.61 }] })));
    const { candidates } = await findDuplicates(query());
    expect(candidates.map((c) => [c.personId, c.sameName, c.faceConfidence !== null])).toEqual([
      ["p-ada2", true, true],
      ["p-ada", true, false],
    ]);
    const byName = db.calls.find((c) => c.filters.some(([op]) => op === "ilike"));
    expect(byName?.filters).toContainEqual(["eq", "tenant_id", T]);
  });

  it("looks for each of the faces given, keeping a person's surest match", async () => {
    identify
      .mockResolvedValueOnce(new Response(JSON.stringify({ matches: [{ person_id: "p-ben", confidence: 0.4 }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ matches: [{ person_id: "p-ben", confidence: 0.6 }] })));
    const { candidates } = await findDuplicates(query({ displayName: "Someone Else", probes: [{ embedding: [1] }, { embedding: [2] }] }));
    expect(identify).toHaveBeenCalledTimes(2);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].faceConfidence).toBe(0.6); // no calibration: the raw score
  });

  it("still checks the name when the face cannot be checked", async () => {
    identify.mockResolvedValue(new Response("busy", { status: 503 }));
    const { candidates, faceChecked } = await findDuplicates(query());
    expect(faceChecked).toBe(false);
    expect(candidates.map((c) => c.personId).sort()).toEqual(["p-ada", "p-ada2"]);
  });

  it("finds no one for a new face and a new name", async () => {
    const { candidates } = await findDuplicates(query({ displayName: "Cara Diaz" }));
    expect(candidates).toEqual([]);
  });

  it("offline: asks the inference server, at its calibrated confidence", async () => {
    identify.mockImplementation(async (url: string) =>
      url.endsWith("/identify")
        ? new Response(JSON.stringify({ matches: [{ person_id: "p-ben", confidence: 0.97 }] }))
        : new Response(JSON.stringify(db.people)),
    );
    const { candidates } = await findDuplicates(query({ offline: true, displayName: "Ada Lane", funcUrl: "http://offline.test/api" }));
    const body = JSON.parse((identify.mock.calls[0][1] as RequestInit).body as string);
    expect(body.tenant_id).toBe("default");
    expect(body.threshold).toBeCloseTo(calibratedConfidence(CAL, 0.3391), 6);
    expect(candidates.map((c) => c.personId)).toEqual(["p-ben", "p-ada", "p-ada2"]);
    expect(candidates[0].faceConfidence).toBe(0.97);
  });

  it("compares names as typed, with LIKE's wildcards taken literally", () => {
    expect(sameNameKey("  Ada   LANE ")).toBe("ada lane");
    expect(likeExact("100%_sure\\")).toBe("100\\%\\_sure\\\\");
    expect(namePattern(" Ada  Lane ")).toBe("%Ada%Lane%");
  });

  it("keeps only the same name of those the pattern finds", async () => {
    db.people.push(person("p-adam", "Adam Laner"), person("p-x", "100% Lane"));
    const { candidates } = await findDuplicates(query());
    expect(candidates.map((c) => c.personId).sort()).toEqual(["p-ada", "p-ada2"]);
    const { candidates: pct } = await findDuplicates(query({ displayName: "100% Lane" }));
    expect(pct.map((c) => c.personId)).toEqual(["p-x"]);
  });
});

describe("merging into an existing record", () => {
  it("fills in only the details the record lacks", () => {
    const existing = { email: "ada@example.com", phone: null, notes: "", externalId: null };
    expect(detailsToFill(existing, { email: "new@example.com", phone: " 555 0100 ", notes: "Night shift", externalId: "" })).toEqual({
      phone: "555 0100",
      notes: "Night shift",
    });
  });

  it("saves them to the record, in the company", async () => {
    await fillPersonDetails("p-ada", T, { phone: "555 0100" }, false);
    expect(db.updates).toEqual([{ table: "persons", values: { phone: "555 0100" }, filters: [["eq", "id", "p-ada"], ["eq", "tenant_id", T]] }]);
    await fillPersonDetails("p-ada", T, {}, false);
    expect(db.updates).toHaveLength(1);
  });
});

function candidate(id: string, name: string, over: Partial<DuplicateCandidate> = {}): DuplicateCandidate {
  return { personId: id, displayName: name, faceConfidence: null, sameName: false, tags: ["Employee"], createdAt: "2026-12-01T10:00:00Z", email: null, phone: null, notes: null, externalId: null, ...over };
}

describe("the Already enrolled? dialog", () => {
  const two = [candidate("p-ada", "Ada Lane", { faceConfidence: 0.987, sameName: true }), candidate("p-ada2", "Ada Lane", { sameName: true })];

  it("shows who matches and why, with their picture", () => {
    render(<DuplicatePersonDialog candidates={two} newName="Ada Lane" faceChecked onDecide={() => {}} />);
    const dialog = screen.getByTestId("duplicate-dialog");
    expect(within(dialog).getByText("Already enrolled?")).toBeInTheDocument();
    const rows = screen.getAllByTestId("duplicate-candidate");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Same face · 99%");
    expect(rows[0]).toHaveTextContent("Same name");
    expect(rows[1]).not.toHaveTextContent("Same face");
    expect(rows[0].querySelector("img")).toHaveAttribute("src", "https://frs.test/p-ada.jpg");
    expect(rows[0]).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("button", { name: /Merge into existing record/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Enroll as new person/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("merges into the record chosen", () => {
    const onDecide = vi.fn();
    render(<DuplicatePersonDialog candidates={two} newName="Ada Lane" faceChecked onDecide={onDecide} />);
    fireEvent.click(screen.getAllByTestId("duplicate-candidate")[1]);
    fireEvent.click(screen.getByRole("button", { name: /Merge into existing record/ }));
    expect(onDecide).toHaveBeenCalledWith({ action: "merge", personId: "p-ada2" });
  });

  it("enrolls a new person, or goes back", () => {
    const onDecide = vi.fn();
    render(<DuplicatePersonDialog candidates={two} newName="Ada Lane" faceChecked onDecide={onDecide} />);
    fireEvent.click(screen.getByRole("button", { name: /Enroll as new person/ }));
    expect(onDecide).toHaveBeenLastCalledWith({ action: "new" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onDecide).toHaveBeenLastCalledWith({ action: "cancel" });
  });

  it("says when only the name could be checked", () => {
    render(<DuplicatePersonDialog candidates={[two[1]]} newName="Ada Lane" faceChecked={false} onDecide={() => {}} />);
    expect(screen.getByText(/The face could not be checked just now/)).toBeInTheDocument();
  });

  it("is closed when there is no one to ask about", () => {
    render(<DuplicatePersonDialog candidates={null} newName="Ada Lane" faceChecked onDecide={() => {}} />);
    expect(screen.queryByTestId("duplicate-dialog")).not.toBeInTheDocument();
  });
});
