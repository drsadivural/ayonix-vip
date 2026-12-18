/**
 * The dashboard's gateways (src/components/dashboard/GatewayHealth.tsx): each
 * device's processor, memory, graphics or AI accelerator, disk and
 * temperature, as its heartbeat reported them.
 */
import { fireEvent, render as rtlRender, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  devices: [] as unknown[],
  release: null as null | { agent: string },
  admin: true,
  agentUpdates: [] as unknown[],
}));
vi.mock("@/hooks/useGateways", () => ({
  ApiError: class extends Error {},
  useGateways: () => ({ data: h.devices, isLoading: false }),
  useAgentRelease: () => ({ data: h.release }),
  useAgentUpdatePending: () => ({}),
  useAgentUpdate: () => ({ isPending: false, mutate: (v: unknown) => h.agentUpdates.push(v) }),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasPermission: () => h.admin }) }));

import { GatewayHealth } from "@/components/dashboard/GatewayHealth";

const render = (ui: ReactElement) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>);

const GB = 2 ** 30;
const now = () => new Date().toISOString();

function box(over: Record<string, unknown> = {}) {
  return {
    id: "b1", tenant_id: "t1", name: "Gate box", kind: "aibox", status: "ONLINE", version: "1.0.96",
    last_seen_at: now(), created_at: "", os: "linux",
    stats: { system: {
      cpu: { percent: 37.4, cores: 4, load1: 1.2 },
      memory: { total: 8 * GB, available: 5 * GB, used: 3 * GB, percent: 37.5 },
      disk: { path: "/var/lib/ayonix-gateway", total: 58 * GB, free: 40 * GB, used: 18 * GB, percent: 31 },
      accelerators: [{ name: "fdab0000.npu", kind: "npu", percent: 92 }, { name: "fb000000.gpu", kind: "gpu", percent: 12 }],
      temperature: 61.5, model: "Rockchip RK3588 EVB", machine: "aarch64", at: now(),
    } },
    ...over,
  };
}

beforeEach(() => {
  h.release = null;
  h.admin = true;
  h.agentUpdates = [];
  h.devices = [];
});

describe("the dashboard's gateways", () => {
  it("shows each device's processor, memory, accelerator, disk and temperature", () => {
    h.devices = [box()];
    render(<GatewayHealth />);
    const row = screen.getByTestId("gateway-health-row");
    expect(row).toHaveTextContent("Gate box");
    expect(row).toHaveTextContent("Online");
    expect(within(row).getByTestId("meter-cpu")).toHaveTextContent("37%");
    expect(within(row).getByTestId("meter-cpu")).toHaveTextContent("4 cores · load 1.2");
    expect(within(row).getByTestId("meter-memory")).toHaveTextContent("38%");
    expect(within(row).getByTestId("meter-memory")).toHaveTextContent("3.0 GB of 8.0 GB");
    // The busiest accelerator, and how many more there are.
    expect(within(row).getByTestId("meter-gpu")).toHaveTextContent("92%");
    expect(within(row).getByTestId("meter-gpu")).toHaveTextContent("AI accelerator · fdab0000.npu · +1 more");
    expect(within(within(row).getByTestId("meter-gpu")).getByRole("meter").firstChild).toHaveClass("bg-destructive");
    expect(within(row).getByTestId("meter-disk")).toHaveTextContent("31%");
    expect(within(row).getByTestId("meter-disk")).toHaveTextContent("40 GB free of 58 GB");
    expect(within(row).getByTestId("meter-temperature")).toHaveTextContent("62 °C");
    expect(within(row).getByTestId("meter-temperature")).toHaveTextContent("Rockchip RK3588 EVB");
    expect(screen.getByTestId("gateway-health")).toHaveTextContent("1 of 1 online");
  });

  it("says when a device has no accelerator, and when it went quiet", () => {
    const old = new Date(Date.now() - 20 * 60_000).toISOString();
    const quiet = box({ status: "OFFLINE", last_seen_at: old });
    (quiet.stats.system as Record<string, unknown>).accelerators = [];
    (quiet.stats.system as Record<string, unknown>).at = old;
    h.devices = [quiet];
    render(<GatewayHealth />);
    const row = screen.getByTestId("gateway-health-row");
    expect(row).toHaveTextContent("Offline · last report 20 min ago");
    expect(within(row).getByTestId("meter-gpu")).toHaveTextContent("No graphics or AI accelerator reported");
  });

  it("tells an older agent to update to report them", () => {
    h.devices = [box({ version: "1.0.95", stats: {} })];
    render(<GatewayHealth />);
    expect(screen.getByTestId("gateway-health-row")).toHaveTextContent(
      "This device's agent (1.0.95) does not report its processor, memory, GPU and disk yet: update it");
  });

  it("says when there are no gateways", () => {
    render(<GatewayHealth />);
    expect(screen.getByTestId("gateway-health")).toHaveTextContent("No gateways yet: add an AI box or NVR under Cameras → Devices.");
  });
});

describe("an update for a gateway", () => {
  it("shows its icon beside the agent's version, for administrators, and updates on a click", () => {
    h.release = { agent: "1.0.97" };
    h.devices = [box({ capabilities: { self_update: true } })];
    render(<GatewayHealth />);
    fireEvent.click(screen.getByRole("button", { name: "Update Gate box to agent 1.0.97" }));
    expect(h.agentUpdates).toEqual([{ id: "b1", version: "1.0.97" }]);
  });

  it("is not shown to others", () => {
    h.release = { agent: "1.0.97" };
    h.admin = false;
    h.devices = [box({ capabilities: { self_update: true } })];
    render(<GatewayHealth />);
    expect(screen.queryByRole("button", { name: /Update Gate box/ })).not.toBeInTheDocument();
  });
});
