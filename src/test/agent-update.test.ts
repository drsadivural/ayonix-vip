/**
 * When a device's update icon shows, and what it says (src/lib/agentUpdate.ts).
 */
import { describe, expect, it } from "vitest";
import { PENDING_LIMIT_MS, RUN_LIMIT_MS, agentUpdateView, updateInFlight, type UpdatableDevice } from "@/lib/agentUpdate";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function device(over: Partial<UpdatableDevice> = {}): UpdatableDevice {
  return { status: "ONLINE", version: "1.0.96", capabilities: { self_update: true }, stats: {}, ...over };
}

describe("the update icon", () => {
  it("shows for a connected device with an older agent than the server's", () => {
    expect(agentUpdateView(device(), "1.0.97", undefined, NOW)).toEqual({
      kind: "available", from: "1.0.96", to: "1.0.97", selfUpdate: true, failed: null,
    });
  });

  it("does not show for the same or a newer agent, an unknown server version, or a device not connected", () => {
    expect(agentUpdateView(device({ version: "1.0.97" }), "1.0.97", undefined, NOW).kind).toBe("none");
    expect(agentUpdateView(device({ version: "1.1.0" }), "1.0.97", undefined, NOW).kind).toBe("none");
    expect(agentUpdateView(device(), null, undefined, NOW).kind).toBe("none");
    expect(agentUpdateView(device({ status: "OFFLINE" }), "1.0.97", undefined, NOW).kind).toBe("none");
    expect(agentUpdateView(device({ status: "REVOKED" }), "1.0.97", undefined, NOW).kind).toBe("none");
  });

  it("counts a device that never said its version as old", () => {
    expect(agentUpdateView(device({ version: null }), "1.0.97", undefined, NOW)).toMatchObject({ kind: "available", from: null });
  });

  it("knows an agent that cannot update itself", () => {
    expect(agentUpdateView(device({ version: "1.0.95", capabilities: {} }), "1.0.97", undefined, NOW)).toMatchObject({
      kind: "available", selfUpdate: false,
    });
  });

  it("turns while the device updates, with what it is doing", () => {
    const running = device({ stats: { update: { state: "running", detail: "Installing the new agent", at: ago(30_000) } } });
    expect(agentUpdateView(running, "1.0.97", undefined, NOW)).toEqual({ kind: "updating", to: "1.0.97", step: "Installing the new agent" });
    const requested = device({ stats: { update: { state: "requested", at: ago(2_000) } } });
    expect(agentUpdateView(requested, "1.0.97", undefined, NOW)).toMatchObject({ kind: "updating", step: "Waiting for the device to start the update" });
    expect(updateInFlight(running, NOW)).toBe(true);
  });

  it("turns from the click until the device reports, for a few minutes at most", () => {
    expect(agentUpdateView(device(), "1.0.97", NOW - 5_000, NOW)).toMatchObject({ kind: "updating", step: "Asking the device" });
    expect(agentUpdateView(device(), "1.0.97", NOW - PENDING_LIMIT_MS - 1, NOW).kind).toBe("available");
  });

  it("offers it again, with why, after an update that failed", () => {
    const failed = device({ stats: { update: { state: "failed", detail: "Could not download the agent", at: ago(60_000) } } });
    expect(agentUpdateView(failed, "1.0.97", undefined, NOW)).toMatchObject({ kind: "available", failed: "Could not download the agent" });
    // A failure that came after the click ends the waiting.
    expect(agentUpdateView(failed, "1.0.97", NOW - 90_000, NOW)).toMatchObject({ kind: "available", failed: "Could not download the agent" });
  });

  it("does not wait forever for an update that stopped", () => {
    const stuck = device({ stats: { update: { state: "running", at: ago(RUN_LIMIT_MS + 1) } } });
    expect(updateInFlight(stuck, NOW)).toBe(false);
    expect(agentUpdateView(stuck, "1.0.97", undefined, NOW).kind).toBe("available");
  });

  it("is gone once the device runs the new agent, whatever its last report said", () => {
    const done = device({ version: "1.0.97", stats: { update: { state: "running", at: ago(5_000) } } });
    expect(agentUpdateView(done, "1.0.97", NOW - 60_000, NOW).kind).toBe("none");
  });
});
