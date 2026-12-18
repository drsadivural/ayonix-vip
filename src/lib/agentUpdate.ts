/**
 * Whether a connected device runs an older agent than the one on this server
 * (/edge/version.json), and how an update the console asked for is going.
 * The update button shows this (components/edge/AgentUpdateButton.tsx).
 *
 * A device that can update itself (capabilities.self_update) does so in one
 * click: it installs this server's agent again and restarts
 * (gateway/service/self_update.py). An older agent cannot do that yet. It is
 * updated once with its password (Modify → Update the agent), and the click
 * opens that.
 */
import { agentAtLeast, type AgentUpdateReport, type DeviceCapabilities, type DeviceStats } from "./edgeInstall";

/** The device has not reported the update it was asked for after this long: it did not get it. */
export const PENDING_LIMIT_MS = 3 * 60_000;
/** An update still running after this long has stopped somewhere (the device's own limit is 45 min). */
export const RUN_LIMIT_MS = 50 * 60_000;

export interface UpdatableDevice {
  status: string;
  version: string | null;
  capabilities?: DeviceCapabilities | null;
  stats?: DeviceStats | null;
}

export type AgentUpdateView =
  | { kind: "none" }
  /** A newer agent is on the server. `failed`: why the last attempt did not work. */
  | { kind: "available"; from: string | null; to: string; selfUpdate: boolean; failed: string | null }
  /** Asked for, and not over yet. */
  | { kind: "updating"; to: string; step: string };

const at = (r: AgentUpdateReport | undefined): number => {
  const t = r ? Date.parse(r.at) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** Whether the device's update is under way (for polling the devices more often meanwhile). */
export function updateInFlight(device: UpdatableDevice, now = Date.now()): boolean {
  const r = device.stats?.update;
  return !!r && (r.state === "requested" || r.state === "running") && now - at(r) < RUN_LIMIT_MS;
}

export function agentUpdateView(
  device: UpdatableDevice,
  latest: string | null | undefined,
  /** When this console asked for an update, if it did. */
  askedAt?: number,
  now = Date.now(),
): AgentUpdateView {
  if (!latest || device.status !== "ONLINE") return { kind: "none" };
  if (agentAtLeast(device.version, latest)) return { kind: "none" };
  const report = device.stats?.update;
  const reportAt = at(report);
  if (report && updateInFlight(device, now)) {
    return {
      kind: "updating",
      to: latest,
      step: report.state === "running" ? report.detail || "Installing the new agent" : "Waiting for the device to start the update",
    };
  }
  const failed = report?.state === "failed" ? report.detail || "The update did not finish" : null;
  if (askedAt && now - askedAt < PENDING_LIMIT_MS && !(failed && reportAt >= askedAt)) {
    return { kind: "updating", to: latest, step: "Asking the device" };
  }
  return {
    kind: "available",
    from: device.version,
    to: latest,
    selfUpdate: device.capabilities?.self_update === true,
    failed,
  };
}
