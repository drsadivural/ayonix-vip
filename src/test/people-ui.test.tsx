/**
 * Enrolment records, review, import, settings and named watchlists
 * (src/components/people), with the database answered by the test. The
 * database's side is supabase/migrations/20270107100000_enrolment_watchlists.sql,
 * checked in tests/integration/enrolment-watchlists.itest.ts.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  rpcs: {} as Record<string, unknown>,
  rpcErrors: {} as Record<string, { message: string; code?: string }>,
  writeErrors: {} as Record<string, { message: string; code?: string }>,
  rpc: vi.fn(),
  write: vi.fn(),
  permissions: new Set<string>(),
  measure: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/integrations/supabase/client", () => {
  const query = (table: string) => {
    let rows: unknown[] = h.tables[table] ?? [];
    let wrote: string | null = null;
    const q: Record<string, unknown> = {};
    for (const m of ["eq", "in", "order", "limit", "select"]) q[m] = () => q;
    for (const m of ["insert", "update", "delete"]) {
      q[m] = (body?: unknown) => {
        h.write(table, m, body);
        wrote = m;
        rows = [{ id: "new" }];
        return q;
      };
    }
    q.then = (done: (r: unknown) => unknown, fail?: (e: unknown) => unknown) => {
      const error = wrote ? h.writeErrors[`${table}.${wrote}`] : undefined;
      return Promise.resolve(error ? { data: null, error } : { data: rows, error: null }).then(done, fail);
    };
    return q;
  };
  return {
    supabase: {
      from: (table: string) => query(table),
      rpc: (fn: string, args: unknown) => {
        h.rpc(fn, args);
        if (h.rpcErrors[fn]) return Promise.resolve({ data: null, error: h.rpcErrors[fn] });
        const answer = h.rpcs[fn];
        return Promise.resolve({ data: typeof answer === "function" ? (answer as (a: unknown) => unknown)(args) : answer ?? null, error: null });
      },
      storage: {
        from: () => ({
          createSignedUrls: (paths: string[]) => Promise.resolve({ data: paths.map((path) => ({ path, signedUrl: `https://files.test/${path}` })) }),
        }),
      },
    },
  };
});
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1", tenantId: "t1" }, hasPermission: (p: string) => h.permissions.has(p) }),
}));
vi.mock("@/hooks/useEnrollment", () => ({
  usePersons: () => ({ data: h.tables.persons ?? [], isLoading: false }),
}));
vi.mock("@/components/people/measure", () => ({ measureStoredPhoto: (...a: unknown[]) => h.measure(...a) }));
vi.mock("sonner", () => ({ toast: h.toast }));

import PersonRecordSheet from "@/components/people/PersonRecordSheet";
import { changeLines, keyFromLabel } from "@/components/people/present";
import ReviewQueueDialog from "@/components/people/ReviewQueueDialog";
import ImportPeopleDialog from "@/components/people/ImportPeopleDialog";
import EnrolmentSettingsDialog from "@/components/people/EnrolmentSettingsDialog";
import NamedLists from "@/components/people/NamedLists";
import { fill, PEOPLE_DICTIONARIES, PEOPLE_KEYS } from "@/components/people/strings";
import { I18nProvider } from "@/contexts/I18nContext";
import { measurePhoto } from "@/lib/faceQuality";

const ALL = ["manage_enrollment", "manage_watchlists", "manage_settings", "approve_enrollment", "view_enrollment"];

function show(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><I18nProvider>{ui}</I18nProvider></QueryClientProvider>);
}
const wrote = (table: string, how: string) => h.write.mock.calls.filter((c) => c[0] === table && c[1] === how).map((c) => c[2]);
const called = (fn: string) => h.rpc.mock.calls.filter((c) => c[0] === fn).map((c) => c[1]);

const PERSON = {
  id: "p1", display_name: "Ada", surname: "Lovelace", status: "enrolled", approval: "approved",
  valid_until: "2031-01-01T00:00:00.000Z", metadata: { badge: "17", dept: "IT" },
};

beforeEach(() => {
  vi.clearAllMocks();
  h.permissions = new Set(ALL);
  h.rpcErrors = {};
  h.writeErrors = {};
  h.rpcs = {};
  h.tables = {
    person_fields: [
      { id: "f1", key: "badge", label: "Badge number", kind: "text", options: [], required: true, position: 1 },
      { id: "f2", key: "dept", label: "Department", kind: "choice", options: ["IT", "Sales"], required: false, position: 2 },
    ],
    watchlists: [
      { id: "w1", name: "Contractors", description: "On site this month", status: "active", site_ids: ["s1"], valid_until: null },
      { id: "w2", name: "Banned", description: "", status: "paused", site_ids: [], valid_until: null },
      { id: "w3", name: "Old event", description: "", status: "active", site_ids: [], valid_until: "2020-01-01T00:00:00Z" },
    ],
    watchlist_members: [{ person_id: "p1", watchlist_id: "w1" }, { person_id: "p2", watchlist_id: "w1" }],
    sites: [{ id: "s1", name: "North gate" }, { id: "s2", name: "Warehouse" }],
    persons: [
      { id: "p1", display_name: "Ada", surname: "Lovelace", external_id: "E-1" },
      { id: "p2", display_name: "Grace", surname: "Hopper", external_id: "E-2" },
      { id: "p3", display_name: "Alan", surname: "Turing", external_id: "E-3" },
    ],
    enrollment_images: [],
    face_embeddings: [],
  };
});

describe("the text", () => {
  it("is there in every language, with the same blanks", () => {
    const blanks = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    for (const [locale, dictionary] of Object.entries(PEOPLE_DICTIONARIES)) {
      expect(Object.keys(dictionary), locale).toEqual(PEOPLE_KEYS);
      for (const key of PEOPLE_KEYS) {
        expect(dictionary[key], `${locale} ${key}`).toBeTruthy();
        expect(blanks(dictionary[key]), `${locale} ${key}`).toBe(blanks(PEOPLE_DICTIONARIES.en[key]));
      }
    }
  });

  it("fills blanks and leaves unknown ones", () => {
    expect(fill("{n} of {total}", { n: 2, total: 5 })).toBe("2 of 5");
    expect(fill("{n} of {total}", { n: 2 })).toBe("2 of {total}");
  });

  it("never calls a camera match an identity or a probability", () => {
    const en = PEOPLE_DICTIONARIES.en;
    expect(en["review.updateIntro"]).toMatch(/not a confirmed identity/);
    expect(en["photos.scoreNote"]).toMatch(/not a probability/);
    expect(en["lists.intro"]).toMatch(/potential match/);
  });
});

describe("a person's record", () => {
  it("shows the end date, the company's fields and the lists, and says where the person stands", async () => {
    show(<PersonRecordSheet person={PERSON} open onOpenChange={() => {}} />);
    expect(screen.getByText("Ada Lovelace: record")).toBeInTheDocument();
    expect(screen.getByText("Cameras look for this person.")).toBeInTheDocument();
    expect(screen.getByLabelText("Valid through")).toHaveValue("2030-12-31");
    expect(await screen.findByLabelText("Badge number *")).toHaveValue("17");
    expect(screen.getByLabelText("Department")).toHaveValue("IT");
    expect(await screen.findByText("Contractors")).toBeInTheDocument();
    const add = screen.getByLabelText("Add to a list…");
    expect(within(add).getAllByRole("option").map((o) => o.textContent)).toEqual(["Add to a list…", "Banned", "Old event"]);
  });

  it("says why someone awaiting approval or past the end date is not searched for", () => {
    const { unmount } = show(<PersonRecordSheet person={{ ...PERSON, approval: "pending" }} open onOpenChange={() => {}} />);
    expect(screen.getByText("Not searched for until someone approves the enrolment.")).toBeInTheDocument();
    unmount();
    show(<PersonRecordSheet person={{ ...PERSON, valid_until: "2020-01-01T00:00:00Z" }} open onOpenChange={() => {}} />);
    expect(screen.getByText("Past the end date: not searched for. The record is kept.")).toBeInTheDocument();
  });

  it("saves the end date as the end of that day, and only the fields that are filled in", async () => {
    show(<PersonRecordSheet person={PERSON} open onOpenChange={() => {}} />);
    await screen.findByLabelText("Badge number *");
    fireEvent.change(screen.getByLabelText("Valid through"), { target: { value: "2027-03-31" } });
    fireEvent.change(screen.getByLabelText("Department"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(wrote("persons", "update")).toEqual([{ valid_until: "2027-04-01T00:00:00.000Z", metadata: { badge: "17" } }]));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Saved."));
  });

  it("does not save without a field that is needed", async () => {
    show(<PersonRecordSheet person={PERSON} open onOpenChange={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Badge number *"), { target: { value: " " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Badge number is needed.");
    expect(wrote("persons", "update")).toEqual([]);
  });

  it("adds the person to a list and takes them off one", async () => {
    show(<PersonRecordSheet person={PERSON} open onOpenChange={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Add to a list…"), { target: { value: "w2" } });
    await waitFor(() => expect(wrote("watchlist_members", "insert")).toEqual([{ watchlist_id: "w2", person_id: "p1" }]));
    fireEvent.click(screen.getByRole("button", { name: "Remove from Contractors" }));
    await waitFor(() => expect(wrote("watchlist_members", "delete")).toHaveLength(1));
  });

  it("is read-only for someone who may not change enrolments or lists", async () => {
    h.permissions = new Set(["view_enrollment"]);
    show(<PersonRecordSheet person={PERSON} open onOpenChange={() => {}} />);
    expect(await screen.findByLabelText("Badge number *")).toBeDisabled();
    expect(screen.getByLabelText("Valid through")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    await screen.findByText("Contractors");
    expect(screen.queryByLabelText("Add to a list…")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove from Contractors" })).not.toBeInTheDocument();
  });

  const gray = { data: new Uint8Array(640 * 480).fill(128), width: 640, height: 480 };
  const noFace = measurePhoto(gray, [], true, new Date("2027-01-01T00:00:00Z"));

  it("shows each photo's report, what to do about it, and which photo is best", async () => {
    const good = { ...noFace, faces: 1, face_px: 220, yaw: 2, pitch: -1, roll: 0, sharpness: 300, brightness: 130, contrast: 50, lower_face_detail: 0.9, landmarks: "good", issues: [], score: 100 };
    const turned = { ...good, yaw: 40, issues: ["turned", "blurred"], score: 45 };
    h.tables.enrollment_images = [
      { id: "i1", image_url: "t1/p1/a.jpg", created_at: "2027-01-01T00:00:00Z", quality: good },
      { id: "i2", image_url: "t1/p1/b.jpg", created_at: "2027-01-02T00:00:00Z", quality: turned },
      { id: "i3", image_url: "t1/p1/c.jpg", created_at: "2027-01-03T00:00:00Z", quality: null },
    ];
    show(<PersonRecordSheet person={PERSON} open onOpenChange={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Photos" }));
    const rows = await screen.findAllByTestId("photo-row");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("Good")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Best photo")).toBeInTheDocument();
    expect(within(rows[0]).getByText("220 px")).toBeInTheDocument();
    expect(within(rows[0]).getByText("turn 2°, nod -1°, tilt 0°")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Replace")).toBeInTheDocument();
    expect(within(rows[1]).getByText("The head is turned to the side. Use a photo facing the camera.")).toBeInTheDocument();
    expect(within(rows[1]).getByText("The face is blurred. Use a sharp photo.")).toBeInTheDocument();
    expect(within(rows[2]).getByText("Not checked yet")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Photos to replace: 1.");
    expect(screen.getByText(/It is not a probability/)).toBeInTheDocument();
  });

  it("checks the photos in the browser and stores each report", async () => {
    h.tables.enrollment_images = [
      { id: "i1", image_url: "t1/p1/a.jpg", created_at: "2027-01-01T00:00:00Z", quality: null },
      { id: "i2", image_url: "t1/p1/b.jpg", created_at: "2027-01-02T00:00:00Z", quality: null },
    ];
    h.tables.face_embeddings = [{ enrollment_image_id: "i1" }];
    h.measure.mockImplementation(async (_url: string, template: boolean) => ({ ...noFace, template }));
    show(<PersonRecordSheet person={PERSON} open onOpenChange={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Photos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check photos" }));
    await waitFor(() => expect(called("enrollment_image_quality_set")).toHaveLength(2));
    expect(h.measure.mock.calls.map((c) => [c[0], c[1]])).toEqual([["https://files.test/t1/p1/a.jpg", true], ["https://files.test/t1/p1/b.jpg", false]]);
    expect(called("enrollment_image_quality_set")[0]).toMatchObject({ p_image: "i1", p_quality: { issues: ["no_face"], template: true } });
  });

  it("says when one photo cannot be read, and goes on with the others", async () => {
    h.tables.enrollment_images = [
      { id: "i1", image_url: "t1/p1/a.jpg", created_at: "2027-01-01T00:00:00Z", quality: null },
      { id: "i2", image_url: "t1/p1/b.jpg", created_at: "2027-01-02T00:00:00Z", quality: null },
    ];
    h.measure.mockRejectedValueOnce(new Error("decode failed")).mockResolvedValueOnce(noFace);
    show(<PersonRecordSheet person={PERSON} open onOpenChange={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Photos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check photos" }));
    expect(await screen.findByText("This photo could not be read.")).toBeInTheDocument();
    expect(called("enrollment_image_quality_set")).toHaveLength(1);
  });

  it("tells what happened to the enrolment, newest first", async () => {
    h.rpcs.person_history = [
      { seq: 5, action: "enrollment.rejected", summary: "Ada", details: { note: "Wrong person" }, actor_name: "Sam Reviewer", actor_role: "supervisor", at: "2027-01-05T10:00:00Z" },
      { seq: 4, action: "enrollment.list_added", summary: "Ada", details: { watchlist: "Contractors" }, actor_name: "Kim", actor_role: "admin", at: "2027-01-04T10:00:00Z" },
      { seq: 3, action: "enrollment.changed", summary: "Ada", details: { changed: { surname: { from: "Byron", to: "Lovelace" }, valid_until: { from: null, to: "2027-04-01T00:00:00Z" } } }, actor_name: null, actor_role: null, at: "2027-01-03T10:00:00Z" },
      { seq: 1, action: "enrollment.created", summary: "Ada", details: {}, actor_name: "Kim", actor_role: "admin", at: "2027-01-01T10:00:00Z" },
    ];
    show(<PersonRecordSheet person={PERSON} open onOpenChange={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    const entries = await screen.findAllByTestId("history-entry");
    expect(entries.map((e) => e.querySelector("p")?.textContent)).toEqual(["Enrolment refused", "Added to the list Contractors", "Changed", "Enrolled"]);
    expect(within(entries[0]).getByText("Reason: Wrong person")).toBeInTheDocument();
    expect(within(entries[0]).getByText(/Sam Reviewer \(supervisor\)/)).toBeInTheDocument();
    expect(within(entries[2]).getByText("Surname: Byron → Lovelace")).toBeInTheDocument();
    expect(within(entries[2]).getByText(/^Valid through: none → /)).toBeInTheDocument();
    expect(called("person_history")).toEqual([{ p_person: "p1" }]);
  });

  it("writes a change it has no name for as it is stored", () => {
    const text = (k: string, v?: Record<string, string | number>) => fill(PEOPLE_DICTIONARIES.en[k as "history.change"] ?? k, v);
    const lines = changeLines({ seq: 1, action: "x", summary: null, actor_name: null, actor_role: null, at: "",
      details: { changed: { tags: { from: ["Visitor"], to: ["VIP", "Employee"] }, shoe: { from: "", to: 44 }, metadata: { from: {}, to: { dept: "IT" } } } } }, text as never);
    expect(lines).toEqual(["Category: Visitor → VIP, Employee", "shoe: none → 44", "Company fields: none → dept: IT"]);
  });
});

describe("the review queue", () => {
  const reviews = (over: Record<string, unknown> = {}) => ({
    can_review: true, require_approval: true,
    people: [
      { id: "p9", display_name: "New", surname: "Starter", external_id: "E-9", tags: ["Visitor"], created_at: "2027-01-05T10:00:00Z", requested_by_name: "Olly Operator", own: false, photos: 2, photo: "t1/p9/a.jpg" },
      { id: "p8", display_name: "My", surname: "Request", external_id: null, tags: [], created_at: "2027-01-05T09:00:00Z", requested_by_name: "Me", own: true, photos: 0, photo: null },
    ],
    updates: [
      { id: "c1", person_id: "p1", display_name: "Ada", surname: "Lovelace", camera_name: "Main gate", cosine: 0.8123, created_at: "2027-01-05T11:00:00Z", photo_path: "t1/captures/c1.jpg", reference_photo: "t1/p1/a.jpg", learned: 3 },
    ],
    ...over,
  });

  it("lists new people with who enrolled them, and approves one with a reason", async () => {
    h.rpcs.enrolment_reviews = reviews();
    show(<ReviewQueueDialog open onOpenChange={() => {}} />);
    const cards = await screen.findAllByTestId("pending-person");
    expect(screen.getByRole("tab", { name: "New people (2)" })).toHaveAttribute("aria-selected", "true");
    expect(within(cards[0]).getByText("Enrolled by Olly Operator")).toBeInTheDocument();
    expect(within(cards[0]).getByRole("img", { name: "Enrolment photo" })).toHaveAttribute("src", "https://files.test/t1/p9/a.jpg");
    fireEvent.change(within(cards[0]).getByLabelText("Reason (optional)"), { target: { value: " Checked ID " } });
    fireEvent.click(within(cards[0]).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(called("person_review")).toEqual([{ p_person: "p9", p_approve: true, p_note: "Checked ID" }]));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Approved."));
  });

  it("does not let someone review their own request", async () => {
    h.rpcs.enrolment_reviews = reviews();
    show(<ReviewQueueDialog open onOpenChange={() => {}} />);
    const own = (await screen.findAllByTestId("pending-person"))[1];
    expect(within(own).getByText("Your own request: someone else must review it.")).toBeInTheDocument();
    expect(within(own).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
  });

  it("shows what waits, without the buttons, to someone who may not approve", async () => {
    h.rpcs.enrolment_reviews = reviews({ can_review: false });
    show(<ReviewQueueDialog open onOpenChange={() => {}} />);
    await screen.findAllByTestId("pending-person");
    expect(screen.getByText(/Approving needs the permission to approve enrolments/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refuse" })).not.toBeInTheDocument();
  });

  it("puts a camera face beside the enrolment photo, as a score and not an identity, and approves or discards it", async () => {
    h.rpcs.enrolment_reviews = reviews();
    show(<ReviewQueueDialog open onOpenChange={() => {}} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Template updates (1)" }));
    const card = screen.getByTestId("pending-update");
    expect(screen.getByText(/The match is automated and is not a confirmed identity/)).toBeInTheDocument();
    expect(within(card).getByRole("img", { name: "Enrolment photo" })).toHaveAttribute("src", "https://files.test/t1/p1/a.jpg");
    expect(within(card).getByRole("img", { name: "Camera face" })).toHaveAttribute("src", "https://files.test/t1/captures/c1.jpg");
    expect(within(card).getByText("Similarity score: 0.81")).toBeInTheDocument();
    expect(within(card).getByText(/Camera: Main gate/)).toBeInTheDocument();
    expect(card.textContent).not.toMatch(/%|probab|confiden/i);
    fireEvent.click(within(card).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(called("template_update_review")).toEqual([{ p_capture: "c1", p_approve: false }]));
    fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(called("template_update_review")[1]).toEqual({ p_capture: "c1", p_approve: true }));
  });

  it("says what the server said when a review is refused", async () => {
    h.rpcs.enrolment_reviews = reviews();
    h.rpcErrors.person_review = { message: "you cannot review your own request", code: "42501" };
    show(<ReviewQueueDialog open onOpenChange={() => {}} />);
    fireEvent.click(within((await screen.findAllByTestId("pending-person"))[0]).getByRole("button", { name: "Refuse" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("That did not work: you cannot review your own request"));
  });

  it("says when nothing waits, and when the queue cannot be loaded", async () => {
    h.rpcs.enrolment_reviews = reviews({ people: [], updates: [] });
    const { unmount } = show(<ReviewQueueDialog open onOpenChange={() => {}} />);
    expect(await screen.findByText("No new person awaits approval.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Template updates (0)" }));
    expect(screen.getByText("No camera face awaits review.")).toBeInTheDocument();
    unmount();
    h.rpcErrors.enrolment_reviews = { message: "down" };
    show(<ReviewQueueDialog open onOpenChange={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("This could not be loaded.");
  });
});

describe("importing a file", () => {
  const file = (csv: string) => Object.assign(new File([csv], "people.csv", { type: "text/csv" }), { text: async () => csv });
  const answer = (args: unknown) => {
    const { p_rows, p_commit } = args as { p_rows: { display_name: string; external_id?: string }[]; p_commit: boolean };
    const rows = p_rows.map((r, row) => r.display_name
      ? { row, action: r.external_id === "E-1" ? "update" : "create", name: r.display_name, external_id: r.external_id || null, errors: [] }
      : { row, action: "error", name: "", external_id: r.external_id || null, errors: ["A name is needed."] });
    return { committed: p_commit, created: rows.filter((r) => r.action === "create").length, updated: rows.filter((r) => r.action === "update").length, failed: rows.filter((r) => r.action === "error").length, rows };
  };
  const choose = async (csv: string) => {
    await screen.findByText("Download a file to start from");
    await waitFor(() => expect(screen.getByTestId("import-file")).toBeInTheDocument());
    fireEvent.change(screen.getByTestId("import-file"), { target: { files: [file(csv)] } });
  };

  it("checks the file first, shows each row's result, then imports the good rows", async () => {
    h.rpcs.persons_import = answer;
    show(<ImportPeopleDialog open onOpenChange={() => {}} />);
    await waitFor(() => expect(h.tables.person_fields).toBeTruthy());
    await choose("name,id,Badge number,Shoe\nAda,E-1,17,40\n,E-5,,\nGrace,E-2,18,38\n");
    expect(await screen.findByRole("status")).toHaveTextContent("1 to add, 1 to update, 1 with problems.");
    expect(called("persons_import")[0]).toMatchObject({ p_tenant: "t1", p_commit: false });
    expect((called("persons_import")[0] as { p_rows: unknown[] }).p_rows[0]).toEqual({ display_name: "Ada", external_id: "E-1", fields: { badge: "17" } });
    expect(screen.getByText("Columns not used: Shoe")).toBeInTheDocument();
    expect(screen.getByText(": A name is needed.")).toBeInTheDocument();
    expect(wrote("persons", "insert")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Import 2 rows" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("1 added, 1 updated."));
    expect(called("persons_import")[1]).toMatchObject({ p_commit: true });
    expect(screen.queryByRole("button", { name: /^Import \d/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download the rows with problems" })).toBeInTheDocument();
  });

  it("refuses a file without a name column before asking the server", async () => {
    show(<ImportPeopleDialog open onOpenChange={() => {}} />);
    await choose("surname,id\nLovelace,E-1\n");
    expect(await screen.findByRole("alert")).toHaveTextContent("The file needs a column called name.");
    expect(called("persons_import")).toEqual([]);
  });

  it("offers nothing to import when every row has a problem", async () => {
    h.rpcs.persons_import = answer;
    show(<ImportPeopleDialog open onOpenChange={() => {}} />);
    await choose("name,id\n,E-5\n");
    expect(await screen.findByText("No row can be imported.")).toBeInTheDocument();
  });

  it("says when the server cannot check the file", async () => {
    h.rpcErrors.persons_import = { message: "not allowed", code: "42501" };
    show(<ImportPeopleDialog open onOpenChange={() => {}} />);
    await choose("name\nAda\n");
    expect(await screen.findByRole("alert")).toHaveTextContent("The file could not be checked: not allowed");
  });
});

describe("enrolment settings", () => {
  it("turns approval of new people on", async () => {
    h.rpcs.enrolment_reviews = { can_review: true, require_approval: false, people: [], updates: [] };
    show(<EnrolmentSettingsDialog open onOpenChange={() => {}} />);
    const toggle = screen.getByRole("switch", { name: "Require approval of new people" });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    await waitFor(() => expect(called("enrolment_settings_set")).toEqual([{ p_tenant: "t1", p_require_approval: true }]));
    expect(screen.getByText(/A template is never changed by a camera alone/)).toBeInTheDocument();
  });

  it("lists the company's fields and adds one, with a column name made from its label", async () => {
    show(<EnrolmentSettingsDialog open onOpenChange={() => {}} />);
    expect(await screen.findAllByTestId("field-row")).toHaveLength(2);
    expect(screen.getByText("dept · Choice: IT, Sales")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add a field" }));
    fireEvent.change(screen.getByLabelText("Label"), { target: { value: "Cost centre" } });
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "choice" } });
    fireEvent.change(screen.getByLabelText("Choices, one per line"), { target: { value: "A1\n\n B2 " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(wrote("person_fields", "insert")).toEqual([
      { label: "Cost centre", kind: "choice", options: ["A1", "B2"], required: false, position: 3, key: "cost_centre", tenant_id: "t1" },
    ]));
  });

  it("refuses a column name that is taken or not valid", async () => {
    show(<EnrolmentSettingsDialog open onOpenChange={() => {}} />);
    await screen.findAllByTestId("field-row");
    fireEvent.click(screen.getByRole("button", { name: "Add a field" }));
    fireEvent.change(screen.getByLabelText("Label"), { target: { value: "Badge" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A field with this column name exists.");
    fireEvent.change(screen.getByLabelText("Column name"), { target: { value: "Bad Key" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent("The column name is not valid.");
    expect(wrote("person_fields", "insert")).toEqual([]);
  });

  it("hides a removed field instead of deleting it", async () => {
    show(<EnrolmentSettingsDialog open onOpenChange={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove Department" }));
    await waitFor(() => expect(wrote("person_fields", "update")).toEqual([{ archived: true }]));
    expect(wrote("person_fields", "delete")).toEqual([]);
  });

  it("is read-only without the permission to manage settings", async () => {
    h.permissions = new Set(["view_enrollment"]);
    h.rpcs.enrolment_reviews = { can_review: false, require_approval: true, people: [], updates: [] };
    show(<EnrolmentSettingsDialog open onOpenChange={() => {}} />);
    await screen.findAllByTestId("field-row");
    expect(screen.getByText("You are not allowed to do this.")).toBeInTheDocument();
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Add a field" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Remove / })).not.toBeInTheDocument();
  });

  it("makes column names from labels", () => {
    expect(keyFromLabel("  Cost Centre (EU) ")).toBe("cost_centre_eu");
    expect(keyFromLabel("2nd phone")).toBe("f_2nd_phone");
    expect(keyFromLabel("部署")).toBe("");
  });
});

describe("named watchlists", () => {
  it("lists each list with where it applies, how many people, and whether it applies now", async () => {
    show(<NamedLists />);
    const cards = await screen.findAllByTestId("list-card");
    expect(cards).toHaveLength(3);
    expect(within(cards[0]).getByText("Active")).toBeInTheDocument();
    expect(within(cards[0]).getByText("Applies at: North gate")).toBeInTheDocument();
    expect(within(cards[0]).getByRole("button", { name: "People: 2" })).toBeInTheDocument();
    expect(within(cards[1]).getByText("Paused")).toBeInTheDocument();
    expect(within(cards[1]).getByText("Applies at: All sites")).toBeInTheDocument();
    expect(within(cards[2]).getByText("Expired")).toBeInTheDocument();
    expect(screen.getByText(/a potential match, to be checked by a person/)).toBeInTheDocument();
  });

  it("makes a list for chosen sites with an end date", async () => {
    show(<NamedLists />);
    fireEvent.click(await screen.findByRole("button", { name: "New list" }));
    const editor = screen.getByTestId("list-editor");
    fireEvent.click(within(editor).getByRole("button", { name: "Save" }));
    expect(within(editor).getByRole("alert")).toHaveTextContent("A name is needed.");
    fireEvent.change(within(editor).getByLabelText("Name"), { target: { value: " Night shift " } });
    fireEvent.click(await within(editor).findByLabelText("Warehouse"));
    fireEvent.change(within(editor).getByLabelText("Valid through"), { target: { value: "2027-06-30" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(wrote("watchlists", "insert")).toEqual([
      { name: "Night shift", description: null, status: "active", site_ids: ["s2"], valid_until: "2027-07-01T00:00:00.000Z", tenant_id: "t1" },
    ]));
  });

  it("says when the name is taken", async () => {
    h.writeErrors["watchlists.insert"] = { message: "duplicate key", code: "23505" };
    show(<NamedLists />);
    fireEvent.click(await screen.findByRole("button", { name: "New list" }));
    const editor = screen.getByTestId("list-editor");
    fireEvent.change(within(editor).getByLabelText("Name"), { target: { value: "banned" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Save" }));
    expect(await within(editor).findByRole("alert")).toHaveTextContent("A list with this name exists.");
  });

  it("pauses and resumes a list", async () => {
    show(<NamedLists />);
    const cards = await screen.findAllByTestId("list-card");
    fireEvent.click(within(cards[0]).getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(wrote("watchlists", "update")[0]).toMatchObject({ name: "Contractors", status: "paused", site_ids: ["s1"] }));
    fireEvent.click(within(cards[1]).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(wrote("watchlists", "update")[1]).toMatchObject({ name: "Banned", status: "active" }));
  });

  it("deletes a list only after asking", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    show(<NamedLists />);
    const card = (await screen.findAllByTestId("list-card"))[1];
    fireEvent.click(within(card).getByRole("button", { name: "Delete: Banned" }));
    expect(ask).toHaveBeenCalledWith("Delete the list Banned? The people on it stay enrolled.");
    expect(wrote("watchlists", "delete")).toEqual([]);
    fireEvent.click(within(card).getByRole("button", { name: "Delete: Banned" }));
    await waitFor(() => expect(wrote("watchlists", "delete")).toHaveLength(1));
    ask.mockRestore();
  });

  it("shows who is on a list, finds a person to add, and removes one", async () => {
    show(<NamedLists />);
    fireEvent.click(within((await screen.findAllByTestId("list-card"))[0]).getByRole("button", { name: "People: 2" }));
    const dialog = screen.getByTestId("list-members");
    expect(within(dialog).getAllByTestId("list-member").map((m) => m.textContent)).toEqual(["Ada Lovelace · E-1", "Grace Hopper · E-2"]);
    fireEvent.change(within(dialog).getByLabelText("Find a person to add…"), { target: { value: "zzz" } });
    expect(within(dialog).getByText("No person matches.")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Find a person to add…"), { target: { value: "e-3" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Alan Turing" }));
    await waitFor(() => expect(wrote("watchlist_members", "insert")).toEqual([{ watchlist_id: "w1", person_id: "p3" }]));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove Grace Hopper" }));
    await waitFor(() => expect(wrote("watchlist_members", "delete")).toHaveLength(1));
  });

  it("is read-only without the permission to manage watchlists", async () => {
    h.permissions = new Set(["view_enrollment"]);
    show(<NamedLists />);
    const cards = await screen.findAllByTestId("list-card");
    expect(screen.queryByRole("button", { name: "New list" })).not.toBeInTheDocument();
    expect(within(cards[0]).queryByRole("button", { name: "Pause" })).not.toBeInTheDocument();
    fireEvent.click(within(cards[0]).getByRole("button", { name: "People: 2" }));
    const dialog = screen.getByTestId("list-members");
    expect(within(dialog).queryByLabelText("Find a person to add…")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /^Remove / })).not.toBeInTheDocument();
  });
});
