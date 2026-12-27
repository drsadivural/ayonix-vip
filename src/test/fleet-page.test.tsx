/**
 * The Devices & Health page with the database answered by the test. The
 * database's side is checked in tests/integration/fleet-health.itest.ts.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rpcs: {} as Record<string, unknown>, errors: {} as Record<string, { message: string }>, rpc: vi.fn(), permissions: new Set<string>(), modules: new Set<string>() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (name: string, args: unknown) => {
      h.rpc(name, args);
      return Promise.resolve(h.errors[name] ? { data: null, error: h.errors[name] } : { data: h.rpcs[name] ?? null, error: null });
    },
    from: () => ({ select: () => ({ eq: () => ({ order: () => Promise.resolve({ data: [{ id: "s1", name: "North" }], error: null }) }) }) }),
  },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { tenantId: "t1" }, hasPermission: (p: string) => h.permissions.has(p) }) }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ locale: "en", t: (k: string) => k }) }));
vi.mock("@/hooks/useModules", () => ({ useModules: () => ({ hasModule: (m: string) => h.modules.has(m), entitlements: { edition: "Standard" } }) }));

import FleetPage from "@/pages/FleetPage";
import { FLEET_DICTIONARIES } from "@/components/fleet/strings";
import { answerText, checkText, matches, segments, uptime } from "@/components/fleet/present";
import type { FleetDevice, HealthCheck, Sample } from "@/components/fleet/data";

const now = new Date().toISOString();
const device = (over: Partial<FleetDevice>): FleetDevice => ({
  id: "d1", name: "Gate box", kind: "aibox", platform: "linux", hostname: "gate", model: "Pi 5", state: "healthy", problems: [], last_seen_at: now,
  created_at: now, version: "1.0.96", outdated: false, site_id: "s1", site_name: "North", cameras: { total: 2, online: 2 },
  system: { cpu: 20.4, memory: 41, disk: 30 }, engine: {}, remote: ["DIAGNOSTICS", "COLLECT_LOGS"], self_update: true, update_state: null, ...over,
});
const fleetOf = (...devices: FleetDevice[]) => ({
  latest_version: null, checked_at: now, devices,
  totals: { devices: devices.length, outdated: 0, ...Object.fromEntries(["critical", "offline", "warning", "healthy", "never", "disabled"].map((s) => [s, devices.filter((d) => d.state === s).length])) },
});
const show = (at = "/fleet") => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[at]}><FleetPage /></MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => {
  vi.clearAllMocks();
  h.errors = {};
  h.permissions = new Set(["view_system_health", "manage_edge", "manage_settings"]);
  h.modules = new Set(["edge_fleet"]);
  h.rpcs = {
    fleet_overview: fleetOf(
      device({ id: "d2", name: "Dock box", state: "offline", site_id: null, site_name: null, system: {}, problems: [{ code: "offline", severity: "critical", since: new Date(Date.now() - 7_200_000).toISOString() }] }),
      device({}),
    ),
    system_health: { checked_at: now, checks: [{ key: "database", state: "ok" }, { key: "engine", state: "unknown", at: null }, { key: "devices", state: "critical", value: 1, of: 2, count: 1 }] },
    device_commands: [], device_health_history: [],
  };
});

describe("Devices & Health page", () => {
  it("shows each check with a state in words, and unknown as unknown", async () => {
    show();
    expect(await screen.findByTestId("check-devices")).toHaveTextContent("1 offline, 1 of 2 reporting.");
    expect(screen.getByTestId("check-database")).toHaveTextContent("Working");
    expect(screen.getByTestId("check-engine")).toHaveTextContent("Not known");
    expect(screen.getByTestId("check-engine")).toHaveTextContent("Not checked yet");
  });

  it("lists devices with the reason, and no figures for a silent one", async () => {
    show();
    const rows = await screen.findAllByTestId("fleet-device");
    expect(rows[0]).toHaveTextContent("Dock box");
    expect(rows[0]).toHaveTextContent("Last report 2 hr. ago.");
    expect(rows[0]).not.toHaveTextContent("%");
    expect(rows[1]).toHaveTextContent("20% / 41% / 30%");
    expect(screen.getByTestId("fleet-totals")).toHaveTextContent("Offline: 1 · Healthy: 1");
  });

  it("filters from the address and by words", async () => {
    show("/fleet?state=attention");
    await waitFor(() => expect(screen.getAllByTestId("fleet-device")).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("Search by name, model or version"), { target: { value: "gate box" } });
    expect(await screen.findByText("No device matches.")).toBeInTheDocument();
  });

  it("refuses a role without the permission, and asks the server nothing", () => {
    h.permissions = new Set();
    show();
    expect(screen.getByText("gate.roleTitle")).toBeInTheDocument();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("says the server's error rather than an empty list", async () => {
    h.errors.fleet_overview = { message: "timeout" };
    show();
    expect(await screen.findByText("Could not load: timeout")).toBeInTheDocument();
    expect(screen.queryByText(/No devices yet/)).toBeNull();
  });

  const openTab = async (at: string, tab: string) => {
    show(at);
    const sheet = await screen.findByTestId("device-sheet");
    const el = within(sheet).getByRole("tab", { name: tab });
    fireEvent.mouseDown(el); fireEvent.click(el);
    return sheet;
  };

  it("asks for diagnostics and shows the answer", async () => {
    h.rpcs.device_commands = [{ id: "c1", command_type: "DIAGNOSTICS", status: "DONE", result: { agent: { version: "9.9" } }, error: null, created_at: now, updated_at: now, requested_by_name: "Sam" }];
    const sheet = await openTab("/fleet?device=d1", "Diagnostics & logs");
    expect(await within(sheet).findByTestId("device-answer")).toHaveTextContent("9.9");
    fireEvent.click(within(sheet).getByTestId("ask-COLLECT_LOGS"));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("device_command_request", { p_gateway: "d1", p_type: "COLLECT_LOGS" }));
  });

  it("does not offer to ask a silent device, or one whose software cannot answer", async () => {
    const sheet = await openTab("/fleet?device=d2", "Diagnostics & logs");
    expect(within(sheet).getByTestId("ask-DIAGNOSTICS")).toBeDisabled();
    expect(within(sheet).getByTestId("ask-why")).toHaveTextContent("must be online");
  });

  it("says so for old software", async () => {
    h.rpcs.fleet_overview = fleetOf(device({ remote: [] }));
    const sheet = await openTab("/fleet?device=d1", "Diagnostics & logs");
    expect(within(sheet).getByTestId("ask-why")).toHaveTextContent("Update it first");
  });

  it("keeps requests to those who manage devices", async () => {
    h.permissions = new Set(["view_system_health"]);
    const sheet = await openTab("/fleet?device=d1", "Diagnostics & logs");
    expect(within(sheet).queryByTestId("ask-DIAGNOSTICS")).toBeNull();
    expect(h.rpc).not.toHaveBeenCalledWith("device_commands", expect.anything());
  });

  it("says when the licence does not cover the history", async () => {
    h.modules = new Set();
    const sheet = await openTab("/fleet?device=d1", "History");
    expect(within(sheet).getByText("gate.moduleTitle")).toBeInTheDocument();
  });
});

describe("how the page words things", () => {
  const plain = (k: string, v?: Record<string, unknown>) => `${k} ${JSON.stringify(v ?? {})}`;
  const check = (c: Partial<HealthCheck>) => checkText(c as HealthCheck, plain as never, "en");

  it("breaks the line where a device was silent", () => {
    const at = (min: number, cpu: number | null) => ({ at: new Date(min * 60_000).toISOString(), cpu }) as Sample;
    expect(segments([at(0, 1), at(5, 2), at(60, 3), at(65, null), at(70, 4)], "cpu").map((s) => s.map((p) => p.v))).toEqual([[1, 2], [3, 4]]);
  });
  it("never says a notification check passed with nothing sent", () => {
    expect(check({ key: "notifications", state: "unknown", value: 0, count: 0, late: 0 })).toMatch(/^check.notifications.none/);
    expect(check({ key: "notifications", state: "critical", value: 5, count: 0, late: 2 })).toMatch(/^check.notifications.late/);
    expect(check({ key: "scheduler", state: "warning", missing: true })).toMatch(/^check.scheduler.missing/);
    expect(check({ key: "engine", state: "unknown", stale: true, at: now })).toMatch(/^check.engine.stale/);
  });
  it("words uptimes, answers and filters", () => {
    expect([uptime(undefined), uptime(90), uptime(7260), uptime(273_600)]).toEqual(["—", "1 min", "2 h 1 min", "3 d 4 h"]);
    expect(answerText({ lines: ["a", "b"] })).toBe("a\nb");
    expect(answerText(null)).toBe("");
    expect(matches(device({ state: "warning" }), "attention", "s1", "pi")).toBe(true);
    expect(matches(device({}), "all", "s2", "")).toBe(false);
  });
  it("has every text in every language with the same placeholders", () => {
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const d of Object.values(FLEET_DICTIONARIES)) {
      for (const [k, v] of Object.entries(FLEET_DICTIONARIES.en)) expect(`${k} ${holes(d[k as keyof typeof d])}`).toBe(`${k} ${holes(v)}`);
    }
  });
});
