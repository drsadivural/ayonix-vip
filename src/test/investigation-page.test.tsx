/**
 * Investigation (src/pages/InvestigationPage.tsx): a search by enrolled
 * person, the results three ways, a verdict, a case, an export, cancelling,
 * and a photo search when the face engine does not answer. The database's
 * side is supabase/migrations/20270103100000_overview_investigation.sql.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const h = vi.hoisted(() => ({
  permissions: [] as string[],
  rows: [] as Record<string, unknown>[],
  rpc: vi.fn(),
  hold: null as null | Promise<void>,
  searchByPhoto: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/integrations/supabase/client", () => {
  const ok = (data: unknown) => Promise.resolve({ data, error: null });
  const tables: Record<string, unknown[]> = {
    persons: [{ id: "p1", display_name: "Jordan", surname: "Vale", tags: [] }, { id: "p2", display_name: "Aiko", surname: "Tanaka", tags: [] }],
    sites: [{ id: "hq", name: "Headquarters" }],
    camera_groups: [{ id: "g1", name: "Entrances" }],
    camera_group_members: [{ group_id: "g1", camera_id: "gate" }],
    cameras: [{ id: "gate", name: "Main gate", site_id: "hq" }, { id: "lobby", name: "Lobby", site_id: "hq" }],
    incidents: [{ id: "i1", number: "INC-2026-000001" }, { id: "i9", number: "INC-2026-000009" }],
  };
  const builder = (table: string) => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "or", "order", "limit", "in"]) b[m] = () => b;
    b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => ok(tables[table] ?? []).then(res, rej);
    return b;
  };
  return {
    supabase: {
      rpc: (fn: string, args: Record<string, unknown>) => {
        h.rpc(fn, args);
        const answer = async () => {
          if (fn === "investigation_person_events") {
            if (h.hold) await h.hold;
            return { data: h.rows, error: null };
          }
          if (fn === "investigation_events") return { data: h.rows.filter((r) => (args.p_events as string[]).includes(r.event_id as string)), error: null };
          if (fn === "event_review_set") {
            const r = h.rows.find((x) => x.event_id === args.p_event)!;
            Object.assign(r, { review_status: args.p_status, reviewed_by: "Ada Admin", reviewed_at: new Date().toISOString(), review_note: args.p_note });
            return { data: {}, error: null };
          }
          if (fn === "incident_create") {
            for (const r of h.rows) if ((args.p_event_ids as string[]).includes(r.event_id as string)) (r.incident_ids as string[]).push("i9");
            return { data: { id: "i9", number: "INC-2026-000009", title: args.p_title, status: "new", priority: args.p_priority }, error: null };
          }
          if (fn === "audit_log_action") return { data: 12, error: null };
          return { data: null, error: null };
        };
        const p = answer() as Promise<unknown> & { abortSignal?: () => Promise<unknown> };
        p.abortSignal = () => p;
        return p;
      },
      from: (table: string) => builder(table),
      storage: { from: () => ({ createSignedUrls: () => ok([]) }) },
    },
  };
});
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1", fullName: "Ada Admin", email: "ada@example.test" }, hasPermission: (p: string) => h.permissions.includes(p) }),
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/hooks/useModules", () => ({ useModules: () => ({ hasModule: () => true, entitlements: { edition: "enterprise" } }) }));
vi.mock("@/hooks/usePersonThumbnail", () => ({ usePersonThumbnail: () => ({ data: null }) }));
vi.mock("@/hooks/useGateways", () => ({
  ApiError: class ApiError extends Error {
    constructor(message: string, public status: number, public data: Record<string, unknown>) { super(message); }
  },
}));
vi.mock("@/hooks/useEventRescan", () => ({
  searchByPhoto: (...a: unknown[]) => h.searchByPhoto(...a),
  photoForSearch: async () => "data:image/jpeg;base64,AAAA",
}));
vi.mock("sonner", () => ({ toast: h.toast }));

import InvestigationPage from "@/pages/InvestigationPage";
import { I18nProvider } from "@/contexts/I18nContext";
import { ApiError } from "@/hooks/useGateways";

const base = {
  matched: true, person_id: "p1", person_name: "Jordan Vale", on_watchlist: true, site_id: "hq", site_name: "Headquarters",
  floor_id: "f0", floor_name: "Ground floor", thumbnail_url: null, review_status: null, reviewed_by: null, reviewed_at: null, review_note: null,
};
const sample = () => [
  { ...base, event_id: "e3", created_at: ago(6), similarity: 0.91, camera_id: "lobby", camera_name: "Lobby", quality: 0.74, incident_ids: [], via: "event" },
  { ...base, event_id: "e2", created_at: ago(9), similarity: 0.94, camera_id: "gate", camera_name: "Main gate", quality: 0.88, incident_ids: ["i1"], via: "event" },
  { ...base, event_id: "e1", created_at: ago(26 * 60), similarity: 0.9, camera_id: "gate", camera_name: "Main gate", quality: null, incident_ids: [], via: "rescan" },
];

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <MemoryRouter initialEntries={["/investigation"]}>
          <InvestigationPage />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const calls = (fn: string) => h.rpc.mock.calls.filter(([f]) => f === fn).map(([, a]) => a as Record<string, unknown>);

async function searchJordan() {
  fireEvent.click(await screen.findByRole("option", { name: /Jordan Vale/ }));
  fireEvent.click(screen.getByTestId("search-run"));
  await screen.findByTestId("results");
}

beforeEach(() => {
  localStorage.clear();
  h.permissions = ["biometric_search", "review_matches", "manage_incidents", "export_evidence", "view_audit"];
  h.rows = sample();
  h.hold = null;
  h.rpc.mockClear();
  h.searchByPhoto.mockReset();
  Object.values(h.toast).forEach((f) => f.mockClear());
});

describe("the Investigation page", () => {
  it("says, before any search, that searches are recorded", async () => {
    renderPage();
    expect(await screen.findByTestId("audit-notice")).toHaveTextContent("Every search is recorded in the audit trail");
    expect(screen.getByTestId("workflow")).toHaveTextContent("1. Search");
    expect(calls("investigation_person_events")).toHaveLength(0);
  });

  it("refuses a role that cannot search", () => {
    h.permissions = [];
    renderPage();
    expect(screen.queryByTestId("investigation-page")).toBeNull();
  });

  it("asks for a person before searching", async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId("search-run"));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a person to search for.");
    expect(calls("investigation_person_events")).toHaveLength(0);
  });

  it("searches for an enrolled person over the last 7 days and shows each result as an unverified potential match", async () => {
    renderPage();
    await searchJordan();
    const [args] = calls("investigation_person_events");
    expect(args).toMatchObject({ p_tenant: "t1", p_person: "p1", p_until: null, p_cameras: null, p_site: null, p_group: null, p_min_similarity: null });
    expect(Date.now() - Date.parse(args.p_since as string)).toBeGreaterThan(6.9 * 86_400_000);
    expect(Date.now() - Date.parse(args.p_since as string)).toBeLessThan(7.1 * 86_400_000);

    expect(screen.getByRole("heading", { name: "Potential matches for Jordan Vale" })).toBeInTheDocument();
    expect(screen.getByTestId("score-note")).toHaveTextContent("It is not a probability that this is the person.");
    const cards = screen.getAllByTestId("result");
    expect(cards).toHaveLength(3);
    expect(within(cards[1]).getByText("Main gate")).toBeInTheDocument();
    expect(within(cards[1]).getByText(/Headquarters · Ground floor/)).toBeInTheDocument();
    expect(within(cards[1]).getByText("Similarity score")).toBeInTheDocument();
    expect(within(cards[1]).getByTestId("score")).toHaveTextContent("0.940");
    expect(within(cards[1]).getByText("0.88")).toBeInTheDocument();
    expect(within(cards[1]).getByTestId("verdict")).toHaveTextContent("Unverified");
    expect(await within(cards[1]).findByRole("link", { name: "INC-2026-000001" })).toHaveAttribute("href", "/incidents?incident=i1");
    expect(within(cards[2]).getByText("Found by a later rescan")).toBeInTheDocument();
    expect(within(cards[0]).getByText("Recognised at the time")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\d%/);
  });

  it("sends the minimum score, and refuses one that is not a score", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("option", { name: /Jordan Vale/ }));
    fireEvent.change(screen.getByTestId("min-score"), { target: { value: "7x" } });
    fireEvent.click(screen.getByTestId("search-run"));
    expect(calls("investigation_person_events")).toHaveLength(0);
    fireEvent.change(screen.getByTestId("min-score"), { target: { value: "0.92" } });
    fireEvent.click(screen.getByTestId("search-run"));
    await screen.findByTestId("results");
    expect(calls("investigation_person_events")[0].p_min_similarity).toBe(0.92);
  });

  it("shows the same results as a timeline by day and per camera with the path", async () => {
    renderPage();
    await searchJordan();
    fireEvent.click(screen.getByTestId("view-timeline"));
    const days = screen.getAllByTestId("day-group");
    expect(days).toHaveLength(2);
    expect(within(days[0]).getAllByTestId("result").map((c) => c.dataset.event)).toEqual(["e1"]);
    expect(within(days[1]).getAllByTestId("result").map((c) => c.dataset.event)).toEqual(["e2", "e3"]);
    fireEvent.click(screen.getByTestId("view-cameras"));
    expect(screen.getAllByTestId("camera-group")).toHaveLength(2);
    expect(within(screen.getByTestId("movement-path")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringContaining("Main gate"), expect.stringContaining("Lobby"),
    ]);
    // Switching views is not a new search.
    expect(calls("investigation_person_events")).toHaveLength(1);
  });

  it("records a person's verdict with a note, and reads the results again as a refresh", async () => {
    renderPage();
    await searchJordan();
    fireEvent.click(within(screen.getAllByTestId("result")[0]).getByTestId("review-confirmed"));
    const dialog = await screen.findByTestId("review-dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Same jacket" } });
    fireEvent.click(within(dialog).getByTestId("review-save"));
    await waitFor(() => expect(calls("event_review_set")).toEqual([{ p_event: "e3", p_status: "confirmed", p_note: "Same jacket" }]));
    await waitFor(() => expect(within(screen.getAllByTestId("result")[0]).getByTestId("verdict")).toHaveTextContent("Confirmed"));
    expect(within(screen.getAllByTestId("result")[0]).getByTestId("reviewed-by")).toHaveTextContent("Confirmed by Ada Admin");
    expect(calls("investigation_events")).toEqual([{ p_tenant: "t1", p_events: ["e3", "e2", "e1"], p_by: "refresh" }]);
    expect(calls("investigation_person_events")).toHaveLength(1);
  });

  it("rejects several selected results at once", async () => {
    renderPage();
    await searchJordan();
    fireEvent.click(screen.getByTestId("select-all"));
    expect(screen.getByTestId("selection-bar")).toHaveTextContent("3 selected");
    fireEvent.click(screen.getByTestId("bulk-rejected"));
    fireEvent.click(within(await screen.findByTestId("review-dialog")).getByTestId("review-save"));
    await waitFor(() => expect(calls("event_review_set").map((c) => [c.p_event, c.p_status, c.p_note])).toEqual([
      ["e3", "rejected", null], ["e2", "rejected", null], ["e1", "rejected", null],
    ]));
    await waitFor(() => expect(screen.getAllByTestId("verdict").map((v) => v.textContent)).toEqual(["Rejected", "Rejected", "Rejected"]));
  });

  it("opens a new case from the selected results and links to it", async () => {
    renderPage();
    await searchJordan();
    fireEvent.click(within(screen.getAllByTestId("result")[2]).getByRole("checkbox"));
    fireEvent.click(screen.getByTestId("add-to-case"));
    const dialog = await screen.findByTestId("case-dialog");
    fireEvent.change(within(dialog).getByTestId("case-title"), { target: { value: "Jordan Vale at the gate" } });
    fireEvent.click(within(dialog).getByTestId("case-save"));
    expect(await screen.findByTestId("case-added")).toHaveTextContent("Added to INC-2026-000009.");
    expect(calls("incident_create")[0]).toMatchObject({ p_tenant: "t1", p_title: "Jordan Vale at the gate", p_priority: "medium", p_event_ids: ["e1"] });
    expect(screen.getByTestId("case-open")).toHaveAttribute("href", "/incidents?incident=i9");
  });

  it("records an export before making the file, whose first lines say what the scores are", async () => {
    let csv = "";
    const RealBlob = globalThis.Blob;
    URL.createObjectURL = vi.fn((b: Blob) => { void b; return "blob:x"; });
    URL.revokeObjectURL = vi.fn();
    vi.stubGlobal("Blob", class extends RealBlob { constructor(parts: BlobPart[], o?: BlobPropertyBag) { super(parts, o); csv = parts.join(""); } });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderPage();
    await searchJordan();
    fireEvent.click(screen.getByTestId("export"));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(calls("audit_log_action")[0]).toMatchObject({
      p_tenant: "t1", p_action: "events.exported", p_entity_type: "person", p_entity_id: "p1",
      p_details: { format: "csv", results: 3, by: "identity", unverified: 3, confirmed: 0 },
    });
    const lines = csv.replace("\ufeff", "").split("\r\n");
    expect(lines[0]).toContain("Scores are similarity scores (0 to 1)");
    expect(lines[0]).toContain("not a probability of identity");
    expect(lines[1]).toContain("unverified unless the verification column says Confirmed");
    expect(lines[3]).toContain("Similarity score,Human verification");
    expect(lines[4]).toContain(",Jordan Vale,0.910,Unverified,");
    expect(h.toast.success).toHaveBeenCalled();
    click.mockRestore();
    vi.unstubAllGlobals();
  });

  it("hides what a role cannot do", async () => {
    h.permissions = ["biometric_search"];
    renderPage();
    await searchJordan();
    expect(screen.queryByTestId("review-confirmed")).toBeNull();
    expect(screen.queryByTestId("export")).toBeNull();
    fireEvent.click(screen.getByTestId("select-all"));
    expect(screen.queryByTestId("add-to-case")).toBeNull();
    expect(screen.queryByTestId("bulk-confirmed")).toBeNull();
  });

  it("shows that it is searching, and a cancelled search shows nothing when its answer comes", async () => {
    let release = () => {};
    h.hold = new Promise<void>((r) => { release = r; });
    renderPage();
    fireEvent.click(await screen.findByRole("option", { name: /Jordan Vale/ }));
    fireEvent.click(screen.getByTestId("search-run"));
    expect(await screen.findByTestId("searching")).toHaveTextContent("Searching…");
    fireEvent.click(screen.getByTestId("search-cancel"));
    expect(screen.getByTestId("problem-cancelled")).toBeInTheDocument();
    release();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("results")).toBeNull();
    expect(screen.getByTestId("search-run")).toBeInTheDocument();
  });

  it("says the face engine could not be reached, and shows no results, when a photo search gets no answer", async () => {
    h.searchByPhoto.mockRejectedValue(new ApiError("Face engine unavailable", 503, {}));
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: "Photo" }));
    fireEvent.change(screen.getByTestId("photo-input"), { target: { files: [new File(["x"], "face.jpg", { type: "image/jpeg" })] } });
    await screen.findByTestId("photo-preview");
    fireEvent.click(screen.getByTestId("search-run"));
    expect(await screen.findByTestId("problem-engine")).toHaveTextContent("The face engine could not be reached");
    expect(screen.queryByTestId("results")).toBeNull();
    expect(calls("investigation_events")).toHaveLength(0);
  });

  it("decorates a photo search's hits as a refresh (the server recorded the search), keeping the photo's score", async () => {
    h.searchByPhoto.mockResolvedValue({ face: true, total: 40, indexed: 12, events: [{ id: "e2", similarity: 0.81 }, { id: "e3", similarity: 0.77 }] });
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: "Photo" }));
    fireEvent.change(screen.getByTestId("photo-input"), { target: { files: [new File(["x"], "face.jpg", { type: "image/jpeg" })] } });
    await screen.findByTestId("photo-preview");
    fireEvent.click(screen.getByTestId("search-run"));
    await screen.findByTestId("results");
    expect(h.searchByPhoto).toHaveBeenCalledWith("t1", "data:image/jpeg;base64,AAAA", { period: "7d", closeness: "broad" });
    expect(calls("investigation_events")).toEqual([{ p_tenant: "t1", p_events: ["e2", "e3"], p_by: "refresh" }]);
    const cards = screen.getAllByTestId("result");
    expect(cards.map((c) => within(c).getByTestId("score").textContent)).toEqual(["0.810", "0.770"]);
    expect(within(cards[0]).getByText("Found by photo")).toBeInTheDocument();
    expect(within(cards[0]).getByText(/Event recorded as/)).toHaveTextContent("Jordan Vale");
    expect(screen.getByText("12 of the period's 40 events could be compared with the photo.")).toBeInTheDocument();
  });
});
