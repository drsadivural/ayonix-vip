/**
 * The console's licence check through a server restart: a check that cannot
 * reach the server keeps the last answer and asks again within seconds; only
 * a failure that lasts is shown. Nothing here reaches beyond the server.
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LicenseState } from "@/lib/license";

const h = vi.hoisted(() => ({ answers: [] as string[], calls: 0 }));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, loading: false }) }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" }, loading: false }) }));
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false }));
vi.mock("@/lib/license", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/license")>();
  return {
    ...real,
    // Each check takes the next answer; the last one repeats.
    fetchLicense: async (): Promise<LicenseState> => {
      const status = h.answers[Math.min(h.calls, h.answers.length - 1)];
      h.calls += 1;
      return status === "active"
        ? { ...real.NO_LICENSE, status: "active", daysRemaining: 3650, cameras: { used: 0, max: 48 } }
        : { ...real.NO_LICENSE, status: "unreachable", errorMessage: "The licence service answered 502" };
    },
  };
});

import { LicenseProvider, UNREACHABLE_GRACE_MS, useLicense } from "@/contexts/LicenseContext";

let seen: { status: string; loading: boolean }[] = [];
function Probe() {
  const { license, loading } = useLicense();
  seen.push({ status: license.status, loading });
  return null;
}
const now = () => seen[seen.length - 1];
const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  seen = [];
  h.calls = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the licence check, when the server cannot be asked", () => {
  it("keeps a valid licence through a restart, and asks again within seconds", async () => {
    h.answers = ["active", "unreachable", "unreachable", "active"];
    render(<LicenseProvider><Probe /></LicenseProvider>);
    await pass(0);
    expect(now()).toEqual({ status: "active", loading: false });
    await pass(5 * 60 * 1000); // the regular check: the server is restarting
    await pass(2_000); // and again two seconds later
    expect(h.calls).toBe(3);
    expect(seen.some((s) => s.status === "unreachable")).toBe(false);
    await pass(5_000); // back
    expect(h.calls).toBe(4);
    expect(now()).toEqual({ status: "active", loading: false });
  });

  it("says so once the failure has lasted", async () => {
    h.answers = ["active", "unreachable"];
    render(<LicenseProvider><Probe /></LicenseProvider>);
    await pass(0);
    await pass(5 * 60 * 1000);
    expect(now().status).toBe("active");
    await pass(UNREACHABLE_GRACE_MS + 30_000);
    expect(now().status).toBe("unreachable");
  });

  it("waits for a server still starting before saying it could not check", async () => {
    h.answers = ["unreachable", "unreachable", "active"];
    render(<LicenseProvider><Probe /></LicenseProvider>);
    await pass(0);
    expect(now()).toEqual({ status: "not_activated", loading: true });
    await pass(2_000);
    await pass(5_000);
    expect(now()).toEqual({ status: "active", loading: false });
    expect(seen.some((s) => s.status === "unreachable")).toBe(false);
  });

  it("asks again when the page comes back into view", async () => {
    h.answers = ["active"];
    render(<LicenseProvider><Probe /></LicenseProvider>);
    await pass(0);
    expect(h.calls).toBe(1);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await pass(0);
    expect(h.calls).toBe(2);
  });
});
