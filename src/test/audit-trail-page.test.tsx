/**
 * The Audit Trail page (src/pages/AuditTrailPage.tsx): the list with its
 * filters and paging, an entry's details, the integrity check, and the
 * export. The database's side is supabase/migrations/20261230100000_audit_trail.sql.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  permissions: ["view_audit"] as string[],
  trail: [] as Record<string, unknown>[],
  verify: {} as Record<string, unknown>,
  rpc: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/integrations/supabase/client", () => {
  const ok = (data: unknown) => Promise.resolve({ data, error: null });
  return {
    supabase: {
      rpc: (fn: string, args: Record<string, unknown>) => {
        h.rpc(fn, args);
        if (fn === "audit_list") {
          const a = args.p_action as string | null;
          return ok(h.trail
            .filter((r) => !a || r.action === a || String(r.action).startsWith(`${a}.`))
            .filter((r) => !args.p_actor || r.actor_id === args.p_actor)
            .filter((r) => !args.p_query || String(r.summary).toLowerCase().includes(String(args.p_query).toLowerCase()))
            .filter((r) => args.p_before_seq === null || (r.seq as number) < (args.p_before_seq as number))
            .slice(0, args.p_limit as number));
        }
        if (fn === "audit_verify") return ok([h.verify]);
        if (fn === "audit_log_action") return ok(99);
        return ok(null);
      },
      from: () => {
        const b: Record<string, unknown> = {};
        for (const m of ["select", "eq", "order", "limit"]) b[m] = () => b;
        b.then = (res: (v: unknown) => unknown) => ok(h.trail.map((r) => ({ actor_id: r.actor_id, actor_name: r.actor_name, actor_role: r.actor_role }))).then(res);
        return b;
      },
    },
  };
});
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1", fullName: "Ada Admin" }, hasPermission: (p: string) => h.permissions.includes(p) }),
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/hooks/useModules", () => ({ useModules: () => ({ hasModule: () => true, entitlements: { edition: "enterprise" } }) }));
vi.mock("sonner", () => ({ toast: h.toast }));

import AuditTrailPage from "@/pages/AuditTrailPage";
import { I18nProvider } from "@/contexts/I18nContext";

const entry = (seq: number, over: Record<string, unknown>) => ({
  tenant_id: "t1", seq, action: "camera.changed", entity_type: "camera", entity_id: `c${seq}`, summary: `Camera ${seq}`, details: {},
  actor_id: "u1", actor_name: "Ada Admin", actor_role: "admin", created_at: new Date(Date.now() - (200 - seq) * 60_000).toISOString(),
  prev_hash: "0".repeat(64), hash: `${String(seq).padStart(4, "0")}${"a".repeat(60)}`, ...over,
});
function sample() {
  const rows = Array.from({ length: 57 }, (_, i) => entry(i + 1, {}));
  rows[56] = entry(57, { action: "biometric.search", entity_type: "person", entity_id: "p1", summary: "Jordan Vale", details: { by: "identity", results: 3 }, actor_id: "u2", actor_name: "Ines Investigator", actor_role: "investigator" });
  rows[55] = entry(56, { action: "match.confirmed", entity_type: "event", entity_id: "1967899e-79d7-43d3-8bad-dd5eccb3b5cd", summary: "Ada Admin", details: { similarity: 0.94, note: "Same jacket" } });
  rows[54] = entry(55, { action: "door.opened", entity_type: "door", entity_id: null, summary: "Side door", actor_id: null, actor_name: "system", actor_role: "system" });
  return rows.reverse();
}

function renderAt(path = "/audit") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <MemoryRouter initialEntries={[path]}>
          <AuditTrailPage />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const calls = (fn: string) => h.rpc.mock.calls.filter(([f]) => f === fn).map(([, a]) => a as Record<string, unknown>);

beforeEach(() => {
  localStorage.clear();
  h.permissions = ["view_audit"];
  h.trail = sample();
  h.verify = { ok: true, checked: 57, broken_seq: null, head_seq: 57, head_hash: "f".repeat(64) };
  h.rpc.mockClear();
  Object.values(h.toast).forEach((f) => f.mockClear());
});

describe("the Audit Trail page", () => {
  it("refuses a role that may not read the trail", () => {
    h.permissions = [];
    renderAt();
    expect(screen.queryByTestId("audit-page")).toBeNull();
  });

  it("lists the newest entries: when, who and their role, the action in plain words, and what it was about", async () => {
    renderAt();
    const list = await screen.findByTestId("audit-list");
    const entries = within(list).getAllByTestId("audit-entry");
    expect(entries).toHaveLength(50);
    expect(entries[0]).toHaveTextContent("Searched for a person by face");
    expect(entries[0]).toHaveTextContent("Ines Investigator");
    expect(entries[0]).toHaveTextContent("Investigator");
    expect(entries[0]).toHaveTextContent("Person");
    expect(entries[0]).toHaveTextContent("Jordan Vale");
    expect(entries[1]).toHaveTextContent("Confirmed a match");
    expect(entries[1]).toHaveTextContent("1967899e");
    // An action without words here shows its own name.
    expect(entries[2]).toHaveTextContent("door.opened");
    expect(entries[2]).toHaveTextContent("System");
    expect(calls("audit_list")[0]).toMatchObject({ p_tenant: "t1", p_until: null, p_action: null, p_actor: null, p_query: null, p_limit: 50, p_before_seq: null });
    expect(Date.now() - Date.parse(calls("audit_list")[0].p_since as string)).toBeGreaterThan(6.9 * 86_400_000);
  });

  it("loads more from before the last entry shown", async () => {
    renderAt();
    await screen.findByTestId("audit-list");
    fireEvent.click(screen.getByTestId("audit-more"));
    await waitFor(() => expect(screen.getAllByTestId("audit-entry")).toHaveLength(57));
    expect(calls("audit_list").at(-1)).toMatchObject({ p_before_seq: 8 });
    expect(screen.queryByTestId("audit-more")).toBeNull();
    expect(screen.getByTestId("audit-shown")).toHaveTextContent("57");
  });

  it("opens an entry's details as indented JSON, with its number and hash", async () => {
    renderAt();
    const entries = within(await screen.findByTestId("audit-list")).getAllByTestId("audit-entry");
    fireEvent.click(within(entries[1]).getByTestId("audit-toggle"));
    const details = within(entries[1]).getByTestId("audit-details");
    expect(details).toHaveTextContent("#56");
    expect(details).toHaveTextContent("match.confirmed");
    expect(details.querySelector("pre")!.textContent).toBe('{\n  "similarity": 0.94,\n  "note": "Same jacket"\n}');
    fireEvent.click(within(entries[1]).getByTestId("audit-toggle"));
    expect(within(entries[1]).queryByTestId("audit-details")).toBeNull();
  });

  it("filters by the action, the person and the words in the address", async () => {
    renderAt("/audit?action=match&actor=00000000-0000-4000-8000-000000000001&q=ada&period=30d");
    await screen.findByTestId("audit-empty");
    const args = calls("audit_list")[0];
    expect(args).toMatchObject({ p_action: "match", p_actor: "00000000-0000-4000-8000-000000000001", p_query: "ada" });
    expect(Date.now() - Date.parse(args.p_since as string)).toBeGreaterThan(29 * 86_400_000);
    expect(screen.getByTestId("audit-empty")).toHaveTextContent("No entries match these filters.");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await screen.findByTestId("audit-list");
    expect(calls("audit_list").at(-1)).toMatchObject({ p_action: null, p_actor: null, p_query: null });
  });

  it("searches a moment after typing stops", async () => {
    renderAt();
    await screen.findByTestId("audit-list");
    fireEvent.change(screen.getByTestId("audit-search"), { target: { value: "Jordan" } });
    await waitFor(() => expect(calls("audit_list").at(-1)).toMatchObject({ p_query: "Jordan" }));
    await waitFor(() => expect(screen.getAllByTestId("audit-entry")).toHaveLength(1));
  });

  it("says the chain is intact, with how many were checked and the head to keep", async () => {
    renderAt();
    const panel = await screen.findByTestId("integrity");
    expect(await within(panel).findByTestId("integrity-result")).toHaveTextContent("The chain is intact");
    expect(within(panel).getByTestId("integrity-checked")).toHaveTextContent("57");
    expect(within(panel).getByTestId("integrity-head-seq")).toHaveTextContent("57");
    expect(within(panel).getByTestId("integrity-head-hash")).toHaveTextContent("f".repeat(64));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    fireEvent.click(within(panel).getByTestId("integrity-copy"));
    expect(writeText).toHaveBeenCalledWith("f".repeat(64));
    expect(await within(panel).findByText("Copied")).toBeInTheDocument();
    fireEvent.click(within(panel).getByTestId("integrity-run"));
    await waitFor(() => expect(calls("audit_verify")).toHaveLength(2));
  });

  it("says where the chain breaks", async () => {
    h.verify = { ok: false, checked: 30, broken_seq: 31, head_seq: 31, head_hash: "e".repeat(64) };
    renderAt();
    const result = await screen.findByTestId("integrity-result");
    expect(result).toHaveTextContent("The chain is broken at entry 31");
    expect(result.dataset.ok).toBe("false");
    expect(screen.getByTestId("integrity")).toHaveTextContent("Entry 31 is missing, out of place or was altered.");
    expect(screen.getByTestId("integrity-checked")).toHaveTextContent("30");
  });

  it("exports everything the filters find, and records that it did", async () => {
    let csv = "";
    const RealBlob = globalThis.Blob;
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    vi.stubGlobal("Blob", class extends RealBlob { constructor(parts: BlobPart[], o?: BlobPropertyBag) { super(parts, o); csv = parts.join(""); } });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderAt();
    await screen.findByTestId("audit-list");
    fireEvent.click(screen.getByTestId("audit-export"));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(calls("audit_log_action")[0]).toMatchObject({
      p_tenant: "t1", p_action: "audit.exported", p_entity_type: "audit",
      p_details: { format: "csv", entries: 57, truncated: false, first_seq: 1, last_seq: 57 },
    });
    const lines = csv.replace("\ufeff", "").trimEnd().split("\r\n");
    expect(lines[0]).toContain("Audit trail export.");
    expect(lines[0]).toContain("Ada Admin");
    expect(lines[1]).toBe("# Filters: Last 7 days");
    expect(lines[2]).toBe("Entry,Time (UTC),Who,Role,Action code,Action,About,ID,Summary,Details,Hash");
    expect(lines).toHaveLength(3 + 57);
    expect(lines[3]).toContain(",Ines Investigator,Investigator,biometric.search,Searched for a person by face,Person,p1,Jordan Vale,");
    click.mockRestore();
    vi.unstubAllGlobals();
  });

  it("reads in Japanese", async () => {
    localStorage.setItem("sentinel_locale", "ja");
    renderAt();
    const list = await screen.findByTestId("audit-list");
    expect(screen.getByRole("heading", { name: "監査証跡" })).toBeInTheDocument();
    expect(within(list).getAllByTestId("audit-entry")[0]).toHaveTextContent("顔で人物を検索");
    expect(within(list).getAllByTestId("audit-entry")[2]).toHaveTextContent("door.opened");
  });
});
