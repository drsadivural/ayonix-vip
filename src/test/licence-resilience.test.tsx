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

import { LicenseProvider, MAX_FAILING_STEP_MS, UNREACHABLE_GRACE_MS, useLicense } from "@/contexts/LicenseContext";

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
  setPage("visible");
  setOnline(true);
});

/** The page in view or not, as the browser says. */
function setPage(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}
function setOnline(on: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => on });
}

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

  it("does not count the time a computer sleeps as the server failing", async () => {
    h.answers = ["active", "unreachable", "unreachable", "unreachable", "active"];
    render(<LicenseProvider><Probe /></LicenseProvider>);
    await pass(0);
    await pass(5 * 60 * 1000); // fails as the lid closes
    expect(h.calls).toBe(2);
    // Three hours asleep: the clock moves on, the timers do not run.
    await act(async () => {
      vi.setSystemTime(Date.now() + 3 * 3600 * 1000);
    });
    await pass(2_000); // awake, the network not back yet
    await pass(5_000);
    expect(h.calls).toBe(4);
    expect(MAX_FAILING_STEP_MS + 5_000).toBeLessThan(UNREACHABLE_GRACE_MS);
    expect(seen.some((s) => s.status === "unreachable")).toBe(false);
    await pass(10_000); // back
    expect(now()).toEqual({ status: "active", loading: false });
  });

  it("does not say so while the page is out of sight, and starts counting when it is back", async () => {
    h.answers = ["active", "unreachable"];
    render(<LicenseProvider><Probe /></LicenseProvider>);
    await pass(0);
    setPage("hidden");
    await pass(5 * 60 * 1000);
    await pass(15 * 60 * 1000);
    expect(h.calls).toBeGreaterThan(2);
    expect(now().status).toBe("active");
    setPage("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await pass(30_000);
    expect(now().status).toBe("active");
    await pass(UNREACHABLE_GRACE_MS + 30_000);
    expect(now().status).toBe("unreachable");
  });

  it("does not ask while the computer is offline, and asks as soon as it is back online", async () => {
    h.answers = ["active", "unreachable", "active"];
    render(<LicenseProvider><Probe /></LicenseProvider>);
    await pass(0);
    expect(h.calls).toBe(1);
    setOnline(false);
    await pass(5 * 60 * 1000);
    await pass(10 * 60 * 1000);
    expect(h.calls).toBe(1);
    expect(now().status).toBe("active");
    setOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await pass(0);
    expect(h.calls).toBe(2);
    expect(now().status).toBe("active");
  });
});
