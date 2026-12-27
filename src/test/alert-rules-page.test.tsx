/**
 * Alert rules (src/pages/AlertRulesPage.tsx) and the notification bell
 * (src/components/NotificationBell.tsx), with the database answered by the test.
 * The database's side is supabase/migrations/20270101100000_alert_rules.sql and
 * 20270102100000_notify_dispatch.sql.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  failing: new Set<string>(),
  rpcs: {} as Record<string, unknown>,
  rpc: vi.fn(),
  write: vi.fn(),
  select: vi.fn(),
  permitted: true,
}));

vi.mock("@/integrations/supabase/client", () => {
  /** A query that answers with the table's rows whatever is asked of it. */
  const query = (table: string) => {
    let rows: unknown[] = h.tables[table] ?? [];
    let one = false;
    let head = false;
    const q: Record<string, unknown> = {};
    q.is = (column: string, value: unknown) => {
      rows = rows.filter((r) => ((r as Record<string, unknown>)[column] ?? null) === value);
      return q;
    };
    for (const m of ["eq", "neq", "in", "ilike", "or", "order", "limit", "gte", "lte", "not", "range"]) q[m] = () => q;
    q.select = (columns?: string, options?: { head?: boolean }) => {
      h.select(table, columns);
      head = !!options?.head;
      return q;
    };
    for (const m of ["insert", "update", "delete", "upsert"]) {
      q[m] = (body?: unknown) => {
        h.write(table, m, body);
        if (body && typeof body === "object") rows = [{ id: "new", ...(body as object) }];
        return q;
      };
    }
    q.single = () => ((one = true), q);
    q.maybeSingle = () => ((one = true), q);
    q.then = (done: (r: unknown) => unknown, fail?: (e: unknown) => unknown) => {
      const result = h.failing.has(table)
        ? { data: null, error: { message: `relation "${table}" does not exist`, code: "42P01" }, count: null }
        : { data: head ? null : one ? rows[0] ?? null : rows, error: null, count: rows.length };
      return Promise.resolve(result).then(done, fail);
    };
    return q;
  };
  return {
    supabase: {
      from: (table: string) => query(table),
      rpc: (fn: string, args: unknown) => {
        h.rpc(fn, args);
        return Promise.resolve(fn in h.rpcs ? { data: h.rpcs[fn], error: null } : { data: null, error: null });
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
  useAuth: () => ({
    currentRole: "admin", isPlatformAdmin: false, user: { id: "u1", tenantId: "t1" }, hasPermission: () => h.permitted,
  }),
}));
// Radix's floating popover repositions itself in a loop that jsdom cannot settle (a click took ~16 s here); a plain
// stand-in keeps the open/close contract. The real one is checked in Chromium.
vi.mock("@/components/ui/popover", async () => {
  const React = await import("react");
  const Ctx = React.createContext<{ open: boolean; set: (o: boolean) => void }>({ open: false, set: () => {} });
  return {
    Popover: ({ open, onOpenChange, children }: { open?: boolean; onOpenChange?: (o: boolean) => void; children: React.ReactNode }) =>
      React.createElement(Ctx.Provider, { value: { open: !!open, set: onOpenChange ?? (() => {}) } }, children),
    PopoverTrigger: ({ children }: { children: React.ReactElement<{ onClick?: () => void }> }) => {
      const { open, set } = React.useContext(Ctx);
      return React.cloneElement(children, { onClick: () => set(!open) });
    },
    PopoverContent: ({ children, ...rest }: { children: React.ReactNode; "data-testid"?: string }) => {
      const { open } = React.useContext(Ctx);
      return open ? React.createElement("div", { role: "dialog", "data-testid": rest["data-testid"] }, children) : null;
    },
  };
});
vi.mock("@/hooks/useModules", () => ({ useModules: () => ({ hasModule: () => true, entitlements: { plan: "enterprise" } }) }));

import AlertRulesPage from "@/pages/AlertRulesPage";
import { NotificationBell } from "@/components/NotificationBell";
import { I18nProvider } from "@/contexts/I18nContext";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

function seed() {
  h.tables = {
    alert_rules: [
      { id: "r1", tenant_id: "t1", name: "Watchlist at an entrance", description: "", enabled: true, trigger: "watchlist_match",
        conditions: { group_ids: ["g1"] }, schedule: null, priority: "critical",
        actions: [{ type: "notify", roles: ["admin"] }, { type: "create_incident" }, { type: "channel", channel_id: "ch1" }],
        cooldown_seconds: 300, max_per_hour: 60, escalation: null, require_verification: true,
        created_at: ago(900), updated_at: ago(900), last_fired_at: ago(12) },
      { id: "r2", tenant_id: "t1", name: "Camera offline, out of hours", description: "", enabled: false, trigger: "camera_offline",
        conditions: {}, schedule: { timezone: "UTC", windows: [{ days: [1, 2, 3, 4, 5], from: "18:00", to: "07:00" }] }, priority: "medium",
        actions: [{ type: "notify" }], cooldown_seconds: 3600, max_per_hour: 60, escalation: null, require_verification: true,
        created_at: ago(900), updated_at: ago(900), last_fired_at: null },
    ],
    notification_channels: [
      { id: "ch1", tenant_id: "t1", name: "Access control", kind: "webhook", config: { url: "https://hooks.example.test/frs" },
        enabled: true, verified_at: null, last_error: null, created_at: ago(900), updated_at: ago(900) },
      { id: "ch2", tenant_id: "t1", name: "Duty desk", kind: "email", config: { to: ["desk@example.test"] },
        enabled: true, verified_at: ago(60), last_error: null, created_at: ago(900), updated_at: ago(900) },
    ],
    rule_firings: [
      { id: "f1", tenant_id: "t1", rule_id: "r1", rule_name: "Watchlist at an entrance", trigger: "watchlist_match", priority: "critical",
        subject_key: "p1", alert_id: "a1", incident_id: "i1", event_id: "e1", suppressed: 2, escalated_at: null,
        context: { person_name: "Jordan Vale", camera_name: "Main gate", similarity: 0.94 }, created_at: ago(12) },
    ],
    notification_outbox: [
      { id: "o1", tenant_id: "t1", channel_id: "ch1", firing_id: "f1", kind: "webhook", status: "held", attempts: 0, last_error: null,
        is_test: false, created_at: ago(12), sent_at: null, next_attempt_at: null },
      { id: "o2", tenant_id: "t1", channel_id: "ch1", firing_id: null, kind: "webhook", status: "dead", attempts: 1,
        last_error: "the host name was not found", is_test: true, created_at: ago(30), sent_at: null, next_attempt_at: null },
    ],
    user_notifications: [
      { id: "n1", user_id: "u1", tenant_id: "t1", title: "Potential watchlist match (unverified)", body: "Jordan Vale · Main gate",
        severity: "critical", link: "/alerts?alert=a1", read_at: null, created_at: ago(3) },
      { id: "n2", user_id: "u1", tenant_id: "t1", title: "Camera disconnected", body: "Yard", severity: "medium", link: "/alerts?alert=a2",
        read_at: ago(50), created_at: ago(55) },
    ],
    cameras: [{ id: "c1", name: "Main gate" }], camera_groups: [{ id: "g1", name: "Entrances" }], sites: [], gateways: [], persons: [], profiles: [],
  };
  h.rpcs = {
    notification_delivery_status: { sender_configured: false, waiting: 3, held: 1, oldest_waiting: ago(40), dead_24h: 1, sent_24h: 0 },
    alert_rule_simulate: [
      { at: ago(12), outcome: "would_fire", subject: "p1", title: "Potential watchlist match (unverified)", body: "Jordan Vale · Main gate", alert_id: "a1" },
      { at: ago(11), outcome: "cooldown", subject: "p1", title: "Potential watchlist match (unverified)", body: "Jordan Vale · Main gate", alert_id: "a1" },
      { at: ago(600), outcome: "outside_schedule", subject: "p2", title: "Potential watchlist match (unverified)", body: "Sam Poe · Lobby", alert_id: "a2" },
    ],
    notification_channel_test: "o9",
    rules_check: 0,
    alert_assignees: [{ user_id: "u1", name: "Ada Admin", role: "admin" }],
    incident_assignees: [],
  };
}

function show(ui: React.ReactNode, path = "/alert-rules") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  h.failing.clear();
  h.permitted = true;
  h.rpc.mockClear();
  h.write.mockClear();
  h.select.mockClear();
  seed();
});

describe("the rules", () => {
  it("lists each rule with its trigger, priority, state, last firing and cooldown", async () => {
    show(<AlertRulesPage />);
    const first = await screen.findByTestId("rule-r1");
    expect(within(first).getByText("Watchlist at an entrance")).toBeInTheDocument();
    expect(within(first).getByText("Potential watchlist match")).toBeInTheDocument();
    expect(within(first).getByText("Critical")).toBeInTheDocument();
    expect(within(first).getByText("5 min")).toBeInTheDocument();
    expect(within(first).getByTestId("rule-toggle-r1")).toBeChecked();
    const second = screen.getByTestId("rule-r2");
    expect(within(second).getByTestId("rule-last-r2")).toHaveTextContent("Never");
    expect(within(second).getByText("1 hr")).toBeInTheDocument();
    expect(within(second).getByTestId("rule-toggle-r2")).not.toBeChecked();
  });

  it("switches a rule off in the database", async () => {
    show(<AlertRulesPage />);
    fireEvent.click(await screen.findByTestId("rule-toggle-r1"));
    await waitFor(() => expect(h.write).toHaveBeenCalledWith("alert_rules", "update", { enabled: false }));
  });

  it("asks before deleting", async () => {
    show(<AlertRulesPage />);
    fireEvent.click(await screen.findByTestId("rule-delete-r2"));
    expect(h.write).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId("rule-delete-confirm"));
    await waitFor(() => expect(h.write).toHaveBeenCalledWith("alert_rules", "delete", undefined));
  });

  it("keeps people without the permission out", async () => {
    h.permitted = false;
    show(<AlertRulesPage />);
    await waitFor(() => expect(screen.queryByTestId("alert-rules-page")).not.toBeInTheDocument());
    expect(screen.queryByTestId("rule-r1")).not.toBeInTheDocument();
  });
});

describe("the editor", () => {
  it("has human verification on for a new rule, and says what it means", async () => {
    show(<AlertRulesPage />);
    fireEvent.click(await screen.findByTestId("rule-new"));
    expect(screen.getByTestId("rule-verify")).toBeChecked();
    expect(screen.getByTestId("rule-verification")).toHaveTextContent(/Webhooks wait until a person confirms the potential match/);
    expect(screen.getByTestId("rule-enabled")).not.toBeChecked();
  });

  it("will not save a rule without a name, and says why", async () => {
    show(<AlertRulesPage />);
    fireEvent.click(await screen.findByTestId("rule-new"));
    fireEvent.click(screen.getByTestId("rule-save"));
    expect(await screen.findByTestId("rule-problems")).toBeInTheDocument();
    expect(h.write).not.toHaveBeenCalled();
  });

  it("saves what the server accepts", async () => {
    show(<AlertRulesPage />);
    fireEvent.click(await screen.findByTestId("rule-new"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Front door" } });
    fireEvent.change(document.getElementById("rule-similarity")!, { target: { value: "85" } });
    fireEvent.change(document.getElementById("rule-cooldown")!, { target: { value: "120" } });
    fireEvent.click(screen.getByTestId("rule-save"));
    await waitFor(() => expect(h.write).toHaveBeenCalled());
    const [table, how, body] = h.write.mock.calls[0];
    expect([table, how]).toEqual(["alert_rules", "insert"]);
    expect(body).toMatchObject({
      tenant_id: "t1", name: "Front door", trigger: "watchlist_match", enabled: false, conditions: { min_similarity: 0.85 },
      schedule: null, actions: [{ type: "notify", roles: ["admin", "supervisor", "operator"] }],
      cooldown_seconds: 120, max_per_hour: 60, escalation: null, require_verification: true,
    });
  });

  it("opens a saved rule with what it holds, the overnight window explained", async () => {
    show(<AlertRulesPage />);
    fireEvent.click(await screen.findByTestId("rule-edit-r2"));
    expect(screen.getByLabelText("Name")).toHaveValue("Camera offline, out of hours");
    expect(document.getElementById("rule-from-0")).toHaveValue("18:00");
    expect(screen.getByTestId("rule-window-0-overnight")).toHaveTextContent(/next day/i);
    expect(screen.queryByTestId("rule-verification")).not.toBeInTheDocument();
  });

  it("simulates the draft and says that nothing is sent", async () => {
    show(<AlertRulesPage />);
    fireEvent.click(await screen.findByTestId("rule-edit-r1"));
    expect(screen.getByTestId("sim-nothing-sent")).toHaveTextContent(/Nothing is sent/);
    fireEvent.click(screen.getByTestId("sim-run"));
    await screen.findByTestId("sim-result");
    expect(screen.getByTestId("sim-count-would_fire")).toHaveTextContent("1");
    expect(screen.getByTestId("sim-count-cooldown")).toHaveTextContent("1");
    expect(screen.getByTestId("sim-count-rate_limited")).toHaveTextContent("0");
    expect(screen.getByTestId("sim-count-outside_schedule")).toHaveTextContent("1");
    const call = h.rpc.mock.calls.find(([fn]) => fn === "alert_rule_simulate")!;
    expect(call[1]).toMatchObject({ p_tenant: "t1", p_rule: { trigger: "watchlist_match", conditions: { group_ids: ["g1"] } } });
    expect(h.write).not.toHaveBeenCalled();
  });
});

describe("the channels", () => {
  it("calls a channel working only once a test has been delivered, and never reads the secret", async () => {
    show(<AlertRulesPage />, "/alert-rules?tab=channels");
    expect(await screen.findByTestId("channel-state-ch1")).toHaveTextContent("Not tested yet");
    expect(screen.getByTestId("channel-state-ch2")).not.toHaveTextContent("Not tested yet");
    const columns = h.select.mock.calls.filter(([t]) => t === "notification_channels").map(([, c]) => c as string);
    expect(columns.length).toBeGreaterThan(0);
    for (const c of columns) {
      expect(c).not.toBe("*");
      expect(c).not.toMatch(/\bsecret\b/);
    }
  });

  it("sends a test and follows what became of it", async () => {
    h.tables.notification_outbox = [h.tables.notification_outbox[1]];
    show(<AlertRulesPage />, "/alert-rules?tab=channels");
    fireEvent.click(await screen.findByTestId("channel-test-ch1"));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("notification_channel_test", { p_channel: "ch1" }));
    expect(await screen.findByTestId("channel-test-outcome")).toHaveTextContent(/not delivered.*the host name was not found/i);
  });

  it("offers to replace a stored secret, never showing it", async () => {
    show(<AlertRulesPage />, "/alert-rules?tab=channels");
    fireEvent.click(await screen.findByTestId("channel-edit-ch1"));
    const dialog = await screen.findByTestId("channel-dialog");
    expect(document.getElementById("channel-secret")).toHaveValue("");
    expect(dialog).toHaveTextContent(/never shown/i);
    fireEvent.click(within(dialog).getByTestId("channel-save"));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("notification_channel_save", expect.objectContaining({ p_id: "ch1", p_secret: null })));
  });
});

describe("the delivery log", () => {
  it("says that messages queue with no sender, and shows firings and messages", async () => {
    show(<AlertRulesPage />, "/alert-rules?tab=delivery");
    expect(await screen.findByTestId("delivery-no-sender")).toHaveTextContent(/no sender configured/i);
    expect(screen.getByTestId("delivery-waiting")).toHaveTextContent("3");
    expect(screen.getByTestId("delivery-held")).toHaveTextContent("1");
    expect(screen.getByTestId("delivery-dead")).toHaveTextContent("1");
    const firing = await screen.findByTestId("firing-f1");
    expect(firing).toHaveTextContent("Jordan Vale · Main gate");
    expect(firing).toHaveTextContent(/similarity score/i);
    expect(firing).not.toHaveTextContent(/confidence|probab/i);
    expect(await screen.findByTestId("outbox-status-o1")).toHaveTextContent("Held");
    expect(screen.getByTestId("outbox-status-o2")).toHaveTextContent("Dead");
    expect(screen.getByTestId("outbox-error-o2")).toHaveTextContent("the host name was not found");
  });

  it("has no warning when a sender is configured", async () => {
    h.rpcs.notification_delivery_status = { sender_configured: true, waiting: 0, held: 0, oldest_waiting: null, dead_24h: 0, sent_24h: 4 };
    show(<AlertRulesPage />, "/alert-rules?tab=delivery");
    expect(await screen.findByTestId("delivery-sent")).toHaveTextContent("4");
    expect(screen.queryByTestId("delivery-no-sender")).not.toBeInTheDocument();
  });
});

describe("the notification bell", () => {
  it("counts what is unread and links each notification", async () => {
    show(<NotificationBell />);
    const bell = await screen.findByTestId("notification-bell");
    expect(screen.getByTestId("notification-unread")).toHaveTextContent("1");
    fireEvent.click(bell);
    const item = await screen.findByTestId("notification-n1");
    expect(item).toHaveTextContent("Potential watchlist match (unverified)");
    expect(item).toHaveTextContent("Jordan Vale · Main gate");
    expect(within(item).getByRole("link")).toHaveAttribute("href", "/alerts?alert=a1");
    fireEvent.click(screen.getByTestId("notification-mark-all"));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("notifications_mark_read", { p_ids: null }));
  });

  it("shows nothing at all where the server has no such table", async () => {
    h.failing.add("user_notifications");
    const { container } = show(<NotificationBell />);
    await waitFor(() => expect(h.select).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(container).toBeEmptyDOMElement();
  });
});
