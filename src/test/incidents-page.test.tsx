/**
 * Incidents (src/pages/IncidentsPage.tsx): the figures, the list with its
 * filters and pages, one incident's panel, and what each permission shows.
 * The database's side (who may do what, the allowed steps, the export's
 * record) is supabase/migrations/20261231100000_incidents.sql and
 * tests/integration/audit-incidents.itest.ts.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const INC1 = "11111111-1111-4111-8111-111111111111";
const INC2 = "22222222-2222-4222-8222-222222222222";
const EVENT = "33333333-3333-4333-8333-333333333333";
const ALERT = "44444444-4444-4444-8444-444444444444";

const NEXT: Record<string, string[]> = {
  new: ["pending_review", "under_investigation", "rejected", "escalated"],
  confirmed: ["escalated", "resolved"],
  closed: ["under_investigation"],
};

const h = vi.hoisted(() => ({
  permissions: [] as string[],
  incidents: [] as Record<string, unknown>[],
  tables: {} as Record<string, Record<string, unknown>[]>,
  rpc: vi.fn(),
  upload: vi.fn(),
  saved: [] as { name: string; content: string; type: string }[],
}));

vi.mock("@/integrations/supabase/client", () => {
  const ok = (data: unknown) => Promise.resolve({ data, error: null });
  const query = (table: string) => {
    const wants: [string, unknown][] = [];
    const rows = () =>
      (table === "incidents" ? h.incidents : h.tables[table] ?? []).filter((r) =>
        wants.every(([c, v]) => (Array.isArray(v) ? v.includes(r[c]) : r[c] === v)),
      );
    const q = {
      eq: (c: string, v: unknown) => (wants.push([c, v]), q),
      in: (c: string, v: unknown[]) => (wants.push([c, v]), q),
      order: () => q,
      maybeSingle: () => ok(rows()[0] ?? null),
      then: (resolve: (r: { data: unknown; error: null }) => unknown) => resolve({ data: rows(), error: null }),
    };
    return q;
  };
  return {
    supabase: {
      rpc: (fn: string, args: Record<string, unknown>) => {
        h.rpc(fn, args);
        if (fn === "incident_list") return ok(h.incidents);
        if (fn === "incident_summary") return ok([{ total: 12, open: 9, unassigned: 4, critical: 2, awaiting_review: 5, closed: 3 }]);
        if (fn === "incident_assignees") return ok([{ user_id: "u1", name: "Ada Admin", role: "admin" }, { user_id: "u2", name: "Ivan Investigator", role: "investigator" }]);
        if (fn === "incident_next_statuses") return ok(NEXT[args.p_status as string] ?? []);
        if (fn === "incident_act") return ok(h.incidents.find((i) => i.id === args.p_incident));
        if (fn === "incident_create") return ok({ id: INC2, number: "INC-2026-000002", title: args.p_title });
        if (fn === "incident_add_evidence") return ok({ id: "ev-new", ...args });
        if (fn === "event_review_set") return ok({ event_id: args.p_event, status: args.p_status });
        if (fn === "incident_export") {
          return ok({
            incident: { ...h.incidents[0], site_name: "Headquarters", camera_name: "Main gate", company: "Harbour Logistics" },
            links: h.tables.incident_links ?? [], evidence: h.tables.incident_evidence ?? [], activity: h.tables.incident_activity ?? [],
            exported_at: "2026-12-27T07:00:00Z", exported_by: "Ada Admin",
          });
        }
        return ok(null);
      },
      from: (table: string) => ({ select: () => query(table) }),
      storage: {
        from: () => ({
          upload: (path: string, body: ArrayBuffer, opts: unknown) => {
            h.upload(path, body, opts);
            return Promise.resolve({ data: { path }, error: null });
          },
          remove: () => Promise.resolve({ data: [], error: null }),
          createSignedUrl: () => Promise.resolve({ data: { signedUrl: "https://signed.example/file" }, error: null }),
          createSignedUrls: () => Promise.resolve({ data: [], error: null }),
        }),
      },
      channel: () => {
        const c = { on: () => c, subscribe: () => c };
        return c;
      },
      removeChannel: () => {},
    },
  };
});
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1", tenantId: "t1" }, currentRole: "admin", isPlatformAdmin: false, hasPermission: (p: string) => h.permissions.includes(p) }),
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/hooks/useModules", () => ({ useModules: () => ({ hasModule: () => true, entitlements: { edition: "Enterprise" } }) }));
vi.mock("@/hooks/useCameras", () => ({ useCameras: () => ({ data: [{ id: "c1", name: "Main gate", site_id: "s1" }] }) }));
// Plain menus: the real ones need a browser's pointer and focus handling.
vi.mock("@/components/ui/dropdown-menu", () => {
  type P = { children?: React.ReactNode; onClick?: () => void; checked?: boolean; onCheckedChange?: (on: boolean) => void; disabled?: boolean } & Record<string, unknown>;
  const pass = (p: P) => Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith("data-") || k.startsWith("aria-")));
  return {
    DropdownMenu: ({ children }: P) => <div>{children}</div>,
    DropdownMenuTrigger: ({ children, disabled, ...p }: P) => <button type="button" disabled={disabled} {...pass(p)}>{children}</button>,
    DropdownMenuContent: ({ children }: P) => <div role="menu">{children}</div>,
    DropdownMenuItem: ({ children, onClick, disabled }: P) => <button type="button" role="menuitem" disabled={disabled} onClick={onClick}>{children}</button>,
    DropdownMenuCheckboxItem: ({ children, checked, onCheckedChange }: P) => (
      <button type="button" role="menuitemcheckbox" aria-checked={!!checked} onClick={() => onCheckedChange?.(!checked)}>{children}</button>
    ),
    DropdownMenuLabel: ({ children }: P) => <div>{children}</div>,
    DropdownMenuSeparator: () => <hr />,
  };
});
vi.mock("@/components/incidents/present", async (original) => ({
  ...(await original<typeof import("@/components/incidents/present")>()),
  saveFile: (name: string, content: string, type: string) => h.saved.push({ name, content, type }),
}));

import IncidentsPage from "@/pages/IncidentsPage";
import { I18nProvider } from "@/contexts/I18nContext";

const ALL = ["view_incidents", "manage_incidents", "review_matches", "export_evidence"];

function incident(over: Record<string, unknown> = {}) {
  return {
    id: INC1, tenant_id: "t1", number: "INC-2026-000001", title: "Potential watchlist match · Main gate", description: "Opened by a rule.",
    priority: "critical", status: "new", site_id: "s1", camera_id: "c1", assigned_to: null, assigned_name: null, created_by: null,
    created_by_name: "system", source: "rule", created_at: "2026-12-27T06:12:18Z", updated_at: "2026-12-27T06:12:18Z", closed_at: null,
    site_name: "Headquarters", camera_name: "Main gate", events: 1, alerts: 1, evidence: 0, ...over,
  };
}

function seed() {
  h.incidents = [incident()];
  h.tables = {
    sites: [{ id: "s1", tenant_id: "t1", name: "Headquarters" }],
    incident_activity: [
      { id: "a1", incident_id: INC1, action: "created", actor_id: null, actor_name: "system", note: null, details: { source: "rule" }, created_at: "2026-12-27T06:12:18Z" },
      { id: "a2", incident_id: INC1, action: "comment", actor_id: "u2", actor_name: "Ivan Investigator", note: "Checked the gate footage.", details: {}, created_at: "2026-12-27T06:20:00Z" },
    ],
    incident_links: [
      { id: "l1", incident_id: INC1, kind: "event", event_id: EVENT, alert_id: null, created_at: "2026-12-27T06:12:18Z",
        snapshot: { at: "2026-12-27T06:03:18Z", matched: true, similarity: 0.94, person_id: "p1", person_name: "Jordan Vale", camera_name: "Main gate" } },
      { id: "l2", incident_id: INC1, kind: "alert", event_id: null, alert_id: ALERT, created_at: "2026-12-27T06:12:19Z",
        snapshot: { at: "2026-12-27T06:12:18Z", kind: "watchlist_match", severity: "high", similarity: 0.94, person_name: "Jordan Vale", camera_name: "Main gate" } },
    ],
    incident_evidence: [
      { id: "e1", incident_id: INC1, kind: "image", storage_path: `t1/${INC1}/x-frame.jpg`, file_name: "frame.jpg", mime_type: "image/jpeg",
        size_bytes: 2048, sha256: "ab".repeat(32), added_by_name: "Ada Admin", created_at: "2026-12-27T06:30:00Z" },
    ],
    event_reviews: [],
  };
}

function renderAt(path = "/incidents") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <MemoryRouter initialEntries={[path]}>
          <IncidentsPage />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const calls = (fn: string) => h.rpc.mock.calls.filter(([name]) => name === fn).map(([, args]) => args as Record<string, unknown>);

beforeEach(() => {
  h.permissions = [...ALL];
  h.rpc.mockClear();
  h.upload.mockClear();
  h.saved = [];
  seed();
});
afterEach(() => vi.restoreAllMocks());

describe("the list", () => {
  it("shows the six figures and the incidents, asking for the first page of everything", async () => {
    renderAt();
    const row = await screen.findByTestId(`incident-row-${INC1}`);
    expect(within(row).getByText("INC-2026-000001")).toBeInTheDocument();
    expect(within(row).getByText("Potential watchlist match · Main gate")).toBeInTheDocument();
    expect(within(row).getByText("Critical")).toBeInTheDocument();
    expect(within(row).getByText("New")).toBeInTheDocument();
    expect(within(row).getByText("Headquarters · Main gate")).toBeInTheDocument();
    expect(within(row).getByText("Unassigned")).toBeInTheDocument();

    const figures = { total: "12", open: "9", unassigned: "4", critical: "2", awaiting: "5", closed: "3" };
    for (const [key, value] of Object.entries(figures)) {
      await waitFor(() => expect(within(screen.getByTestId(`incident-kpi-${key}`)).getByText(value)).toBeInTheDocument());
    }
    expect(calls("incident_list")[0]).toEqual({
      p_tenant: "t1", p_status: null, p_priority: null, p_site: null, p_camera: null, p_assignee: null, p_query: null,
      p_since: null, p_until: null, p_limit: 21, p_offset: 0,
    });
  });

  it("filters by what the address says: statuses, priority, site, assignee, search, days and page", async () => {
    const site = "55555555-5555-4555-8555-555555555555";
    const who = "66666666-6666-4666-8666-666666666666";
    renderAt(`/incidents?status=escalated,new,bogus&priority=high&site=${site}&assignee=${who}&q=gate&from=2026-12-20&to=2026-12-21&page=3`);
    await waitFor(() => expect(calls("incident_list").length).toBeGreaterThan(0));
    const args = calls("incident_list")[0];
    expect(args).toMatchObject({ p_status: ["new", "escalated"], p_priority: "high", p_site: site, p_assignee: who, p_query: "gate", p_limit: 21, p_offset: 40 });
    expect(args.p_since).toBe(new Date(2026, 11, 20).toISOString());
    expect(args.p_until).toBe(new Date(2026, 11, 22).toISOString());
    expect(screen.getByTestId("incident-status-filter")).toHaveTextContent("2 statuses");
    expect(await screen.findByTestId("incident-page")).toHaveTextContent("Page 3");
  });

  it("ignores a priority, site or incident in the address that is not one", async () => {
    renderAt("/incidents?priority=urgent&site=x&incident=not-an-id");
    await screen.findByTestId(`incident-row-${INC1}`);
    expect(calls("incident_list")[0]).toMatchObject({ p_priority: null, p_site: null });
    expect(screen.queryByTestId("incident-detail")).not.toBeInTheDocument();
  });

  it("a figure shows its incidents; searching waits for typing to stop and goes back to page one", async () => {
    renderAt("/incidents?page=2");
    await waitFor(() => expect(calls("incident_list").length).toBe(1));
    fireEvent.click(screen.getByTestId("incident-kpi-awaiting"));
    await waitFor(() => expect(calls("incident_list").at(-1)).toMatchObject({ p_status: ["new", "pending_review"], p_offset: 0 }));
    fireEvent.click(screen.getByTestId("incident-kpi-critical"));
    await waitFor(() =>
      expect(calls("incident_list").at(-1)).toMatchObject({ p_status: ["new", "pending_review", "under_investigation", "confirmed", "escalated"], p_priority: "critical" }));
    fireEvent.click(screen.getByTestId("incident-kpi-total"));
    await waitFor(() => expect(calls("incident_list").at(-1)).toMatchObject({ p_status: null, p_priority: null }));

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "dock" } });
    await waitFor(() => expect(calls("incident_list").at(-1)).toMatchObject({ p_query: "dock", p_offset: 0 }));
  });

  it("filters by several statuses at once", async () => {
    renderAt("/incidents?status=new&page=2");
    await waitFor(() => expect(calls("incident_list").length).toBe(1));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Escalated" }));
    await waitFor(() => expect(calls("incident_list").at(-1)).toMatchObject({ p_status: ["new", "escalated"], p_offset: 0 }));
    expect(screen.getByRole("menuitemcheckbox", { name: "Escalated" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "New" }));
    await waitFor(() => expect(calls("incident_list").at(-1)).toMatchObject({ p_status: ["escalated"] }));
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(calls("incident_list").at(-1)).toMatchObject({ p_status: null }));
  });

  it("offers a next page only when there is one more incident than a page holds", async () => {
    h.incidents = Array.from({ length: 21 }, (_, i) => incident({ id: `77777777-7777-4777-8777-${String(i).padStart(12, "0")}`, number: `INC-2026-${String(i + 1).padStart(6, "0")}` }));
    renderAt();
    await screen.findByTestId("incident-page");
    expect(screen.getAllByTestId(/^incident-row-/)).toHaveLength(20);
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(calls("incident_list").at(-1)).toMatchObject({ p_offset: 20 }));
  });

  it("says so when nothing matches the filters, and when there are no incidents at all", async () => {
    h.incidents = [];
    const first = renderAt("/incidents?status=closed");
    expect(await screen.findByText("No incidents match these filters.")).toBeInTheDocument();
    first.unmount();
    renderAt();
    expect(await screen.findByText("No incidents yet")).toBeInTheDocument();
  });
});

describe("one incident", () => {
  it("opens from its link, with its number, the allowed next statuses only, its history, links and evidence", async () => {
    renderAt(`/incidents?incident=${INC1}`);
    const panel = await screen.findByTestId("incident-detail");
    expect(await within(panel).findByTestId("incident-number")).toHaveTextContent("INC-2026-000001");
    const next = await within(panel).findByTestId("incident-next");
    await waitFor(() => expect(within(next).getAllByRole("button")).toHaveLength(4));
    expect(within(next).getAllByRole("button").map((b) => b.textContent)).toEqual(["Pending review", "Under investigation", "Rejected", "Escalated"]);
    expect(within(panel).queryByTestId("incident-move-closed")).not.toBeInTheDocument();
    expect(calls("incident_next_statuses")).toEqual([{ p_status: "new" }]);

    const history = await within(panel).findByTestId("incident-activity");
    await waitFor(() => expect(within(history).getAllByRole("listitem")).toHaveLength(2));
    expect(within(history).getByText("An alert rule opened the incident")).toBeInTheDocument();
    expect(within(history).getByText("Ivan Investigator commented")).toBeInTheDocument();
    expect(within(history).getByText("Checked the gate footage.")).toBeInTheDocument();

    expect(await within(panel).findByTestId("evidence-hash-e1")).toHaveTextContent("ab".repeat(32));
    expect(within(panel).getByText("frame.jpg")).toBeInTheDocument();
    expect(await within(panel).findByText("Potential watchlist match · Jordan Vale")).toBeInTheDocument();
  });

  it("shows a camera's match as a potential match, unverified, until a person has reviewed it", async () => {
    renderAt(`/incidents?incident=${INC1}`);
    const review = await screen.findByTestId(`event-review-${EVENT}`);
    expect(review).toHaveAttribute("data-state", "unverified");
    expect(within(review).getByText("Potential match (unverified)")).toBeInTheDocument();
    expect(screen.getAllByText(/Similarity score/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("94.0%").length).toBeGreaterThan(0);
    expect(screen.queryByText(/Confirmed by a person/)).not.toBeInTheDocument();

    fireEvent.click(within(review).getByRole("button", { name: "Inconclusive" }));
    await waitFor(() => expect(calls("event_review_set")).toEqual([{ p_event: EVENT, p_status: "unsure", p_note: null }]));
    expect(within(review).queryByRole("button", { name: "Take the verdict back" })).not.toBeInTheDocument();
  });

  it("shows a person's verdict, who gave it, and lets it be taken back", async () => {
    h.tables.event_reviews = [{ event_id: EVENT, status: "confirmed", note: null, reviewed_by: "u2", reviewer_name: "Ivan Investigator", reviewed_at: "2026-12-27T06:40:00Z" }];
    renderAt(`/incidents?incident=${INC1}`);
    const review = await screen.findByTestId(`event-review-${EVENT}`);
    await waitFor(() => expect(review).toHaveAttribute("data-state", "confirmed"));
    expect(within(review).getByText("Confirmed by a person")).toBeInTheDocument();
    expect(within(review).getByText(/Ivan Investigator/)).toBeInTheDocument();
    expect(within(review).getByRole("button", { name: "Confirm" })).toBeDisabled();
    fireEvent.click(within(review).getByRole("button", { name: "Take the verdict back" }));
    await waitFor(() => expect(calls("event_review_set")).toEqual([{ p_event: EVENT, p_status: null, p_note: null }]));
  });

  it("moves along the workflow with a reason, comments, and takes a link out", async () => {
    renderAt(`/incidents?incident=${INC1}`);
    const panel = await screen.findByTestId("incident-detail");
    fireEvent.change(await within(panel).findByPlaceholderText("Reason for the change (optional)"), { target: { value: "  Looking into it " } });
    fireEvent.click(await within(panel).findByTestId("incident-move-under_investigation"));
    await waitFor(() =>
      expect(calls("incident_act")[0]).toEqual({
        p_incident: INC1, p_action: "status", p_note: "Looking into it", p_status: "under_investigation",
        p_assignee: null, p_priority: null, p_title: null, p_description: null,
      }));

    fireEvent.change(within(panel).getByPlaceholderText("What was found, or what was done"), { target: { value: "Second person not identified." } });
    fireEvent.click(within(panel).getByRole("button", { name: "Add comment" }));
    await waitFor(() => expect(calls("incident_act")[1]).toMatchObject({ p_action: "comment", p_note: "Second person not identified.", p_status: null }));

    const link = await within(panel).findByTestId("incident-link-l2");
    fireEvent.click(within(link).getByRole("button", { name: "Remove from incident" }));
    await waitFor(() => expect(calls("incident_link")).toEqual([{ p_incident: INC1, p_event: null, p_alert: ALERT, p_remove: true }]));
  });

  it("edits the title and description", async () => {
    renderAt(`/incidents?incident=${INC1}`);
    const panel = await screen.findByTestId("incident-detail");
    fireEvent.click(await within(panel).findByRole("button", { name: "Edit title and description" }));
    fireEvent.change(within(panel).getByDisplayValue("Potential watchlist match · Main gate"), { target: { value: " Watchlist sighting at the gate " } });
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls("incident_act")[0]).toMatchObject({ p_action: "edit", p_title: "Watchlist sighting at the gate", p_description: "Opened by a rule.", p_note: null }));
  });

  it("hashes a file here, uploads it to the incident's own folder, and records it with the hash", async () => {
    renderAt(`/incidents?incident=${INC1}`);
    const input = await screen.findByTestId("evidence-input");
    const bytes = new TextEncoder().encode("abc");
    const file = new File([bytes], "Gate note (1).txt", { type: "text/plain" });
    if (!file.arrayBuffer) Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(calls("incident_add_evidence")).toHaveLength(1));
    const args = calls("incident_add_evidence")[0];
    expect(args).toMatchObject({
      p_incident: INC1, p_kind: "document", p_file_name: "Gate note (1).txt", p_mime_type: "text/plain", p_size_bytes: 3,
      p_sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    });
    expect(args.p_storage_path).toMatch(new RegExp(`^t1/${INC1}/[0-9a-f-]{36}-Gate_note_1_\\.txt$`));
    expect(h.upload).toHaveBeenCalledTimes(1);
    expect(h.upload.mock.calls[0][0]).toBe(args.p_storage_path);
    expect(h.upload.mock.calls[0][2]).toMatchObject({ contentType: "text/plain", upsert: false });
  });

  it("says so when the incident is not there (or not the caller's to see)", async () => {
    renderAt("/incidents?incident=99999999-9999-4999-8999-999999999999");
    expect(await screen.findByTestId("incident-not-found")).toBeInTheDocument();
  });
});

describe("exports", () => {
  // Each export asks the database, which records it.
  const choose = async (item: string) => {
    const panel = await screen.findByTestId("incident-detail");
    fireEvent.click(await within(panel).findByRole("menuitem", { name: item }));
  };

  it("gives the whole case as JSON, as the database returned it", async () => {
    renderAt(`/incidents?incident=${INC1}`);
    await choose("Whole case (JSON)");
    await waitFor(() => expect(h.saved).toHaveLength(1));
    expect(h.saved[0].name).toBe("INC-2026-000001-case.json");
    expect(h.saved[0].type).toBe("application/json");
    const doc = JSON.parse(h.saved[0].content);
    expect(doc.evidence[0].sha256).toBe("ab".repeat(32));
    expect(doc.exported_by).toBe("Ada Admin");
    expect(calls("incident_export")).toEqual([{ p_incident: INC1, p_format: "json" }]);
  });

  it("gives the timeline as CSV", async () => {
    renderAt(`/incidents?incident=${INC1}`);
    await choose("Timeline (CSV)");
    await waitFor(() => expect(h.saved).toHaveLength(1));
    expect(h.saved[0].name).toBe("INC-2026-000001-timeline.csv");
    expect(h.saved[0].content.split("\r\n")[2]).toContain('"Ivan Investigator commented","Checked the gate footage."');
    expect(calls("incident_export")).toEqual([{ p_incident: INC1, p_format: "csv" }]);
  });

  it("lays out a report for printing, with the evidence hashes and no match called an identity", async () => {
    const print = vi.fn();
    vi.stubGlobal("print", print);
    renderAt(`/incidents?incident=${INC1}`);
    await choose("Print report or save as PDF");
    const report = await screen.findByTestId("incident-report");
    expect(within(report).getByTestId("report-hash")).toHaveTextContent("ab".repeat(32));
    expect(within(report).getByText(/Harbour Logistics/, { selector: "dd" })).toBeInTheDocument();
    expect(within(report).getByText("Potential match (unverified)")).toBeInTheDocument();
    expect(within(report).getByText(/not identifications/)).toBeInTheDocument();
    expect(within(report).getByText("Ivan Investigator commented")).toBeInTheDocument();
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(calls("incident_export")).toEqual([{ p_incident: INC1, p_format: "pdf" }]);
    expect(h.saved).toEqual([]);
    vi.unstubAllGlobals();
  });
});

describe("permissions", () => {
  it("someone who may only look sees everything but can change, verify and export nothing", async () => {
    h.permissions = ["view_incidents"];
    renderAt(`/incidents?incident=${INC1}`);
    const panel = await screen.findByTestId("incident-detail");
    await within(panel).findByTestId("incident-activity");
    expect(await within(panel).findByText("Your role can look at incidents but not change them.")).toBeInTheDocument();
    expect(screen.queryByTestId("incident-new")).not.toBeInTheDocument();
    expect(within(panel).queryByTestId("incident-next")).not.toBeInTheDocument();
    expect(within(panel).queryByTestId("incident-export")).not.toBeInTheDocument();
    expect(within(panel).queryByTestId("evidence-input")).not.toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Add comment" })).not.toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Remove from incident" })).not.toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
    const review = await within(panel).findByTestId(`event-review-${EVENT}`);
    expect(within(review).getByText("Potential match (unverified)")).toBeInTheDocument();
    expect(within(review).queryByRole("button", { name: "Confirm" })).not.toBeInTheDocument();
    expect(within(review).getByText("Your role cannot verify matches.")).toBeInTheDocument();
    // The file can still be downloaded.
    expect(await within(panel).findByRole("button", { name: "Download" })).toBeInTheDocument();
  });

  it("managing without the review permission cannot confirm or reject; without the export permission there is no export", async () => {
    h.permissions = ["view_incidents", "manage_incidents"];
    renderAt(`/incidents?incident=${INC1}`);
    const panel = await screen.findByTestId("incident-detail");
    expect(await within(panel).findByTestId("incident-move-rejected")).toBeDisabled();
    expect(within(panel).getByTestId("incident-move-escalated")).toBeEnabled();
    expect(within(panel).queryByTestId("incident-export")).not.toBeInTheDocument();
    expect(screen.getByTestId("incident-new")).toBeInTheDocument();
  });

  it("without the permission to see incidents the page asks for nothing", async () => {
    h.permissions = [];
    renderAt();
    expect(screen.queryByTestId("incidents-page")).not.toBeInTheDocument();
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe("opening an incident", () => {
  it("sends what was typed and opens the new incident", async () => {
    renderAt();
    fireEvent.click(await screen.findByTestId("incident-new"));
    const dialog = await screen.findByTestId("incident-create");
    expect(within(dialog).getByRole("button", { name: "Open incident" })).toBeDisabled();
    fireEvent.change(within(dialog).getByPlaceholderText("What happened, in a few words"), { target: { value: "  Door forced at the dock " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Open incident" }));
    await waitFor(() =>
      expect(calls("incident_create")).toEqual([{
        p_tenant: "t1", p_title: "Door forced at the dock", p_description: "", p_priority: "medium", p_site: null, p_camera: null,
        p_event_ids: null, p_alert_ids: null, p_source: "manual",
      }]));
    await waitFor(() => expect(screen.queryByTestId("incident-create")).not.toBeInTheDocument());
  });
});
