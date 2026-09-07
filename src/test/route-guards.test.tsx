/**
 * Regression tests for the license gate.
 *
 * The guard existed and was correct for a long time, but was never rendered by
 * the router — so no route was ever blocked. These tests assert the behaviour
 * rather than the wiring, so the gate going inert again fails the suite.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";

const authState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const licenseState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const offline = vi.hoisted(() => ({ current: false }));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => authState.current,
}));
vi.mock("@/contexts/LicenseContext", () => ({
  useLicense: () => licenseState.current,
}));
vi.mock("@/lib/offlineMode", () => ({
  get isOfflineMode() {
    return offline.current;
  },
}));
vi.mock("@/components/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { LicensedRoute } from "@/components/RouteGuards";

function renderAt(path = "/cameras") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/cameras"
          element={
            <LicensedRoute>
              <div>CAMERAS</div>
            </LicensedRoute>
          }
        />
        <Route path="/license" element={<div>LICENSE PAGE</div>} />
        <Route path="/login" element={<div>LOGIN PAGE</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const signedIn = {
  session: { user: { id: "u1" } },
  loading: false,
  profileLoaded: true,
  isTrial: false,
  isPlatformAdmin: false,
};

beforeEach(() => {
  offline.current = false;
  authState.current = { ...signedIn };
  licenseState.current = { isLicensed: true, loading: false };
});

describe("LicensedRoute", () => {
  it("renders the page for a signed-in, licensed user", () => {
    renderAt();
    expect(screen.getByText("CAMERAS")).toBeInTheDocument();
  });

  it("redirects an unlicensed user to /license", () => {
    licenseState.current = { isLicensed: false, loading: false };
    renderAt();
    expect(screen.getByText("LICENSE PAGE")).toBeInTheDocument();
    expect(screen.queryByText("CAMERAS")).not.toBeInTheDocument();
  });

  it("lets trial users through without a license", () => {
    authState.current = { ...signedIn, isTrial: true };
    licenseState.current = { isLicensed: false, loading: false };
    renderAt();
    expect(screen.getByText("CAMERAS")).toBeInTheDocument();
  });

  it("lets platform admins through without a license", () => {
    authState.current = { ...signedIn, isPlatformAdmin: true };
    licenseState.current = { isLicensed: false, loading: false };
    renderAt();
    expect(screen.getByText("CAMERAS")).toBeInTheDocument();
  });

  it("waits for the profile before deciding, so a trial user is never bounced", () => {
    // AuthContext clears `loading` before the profile lands, leaving isTrial
    // false. Deciding in that window would redirect a real trial user.
    authState.current = { ...signedIn, profileLoaded: false, isTrial: false };
    licenseState.current = { isLicensed: false, loading: false };
    renderAt();
    expect(screen.queryByText("LICENSE PAGE")).not.toBeInTheDocument();
    expect(screen.queryByText("CAMERAS")).not.toBeInTheDocument();
  });

  it("waits while the license check is still in flight", () => {
    licenseState.current = { isLicensed: false, loading: true };
    renderAt();
    expect(screen.queryByText("LICENSE PAGE")).not.toBeInTheDocument();
  });

  it("sends a signed-out visitor to /login, not /license", () => {
    authState.current = { ...signedIn, session: null };
    licenseState.current = { isLicensed: false, loading: false };
    renderAt();
    expect(screen.getByText("LOGIN PAGE")).toBeInTheDocument();
  });

  it("bypasses the gate entirely in offline mode", () => {
    offline.current = true;
    authState.current = { session: null, loading: false, profileLoaded: false, isTrial: false, isPlatformAdmin: false };
    licenseState.current = { isLicensed: false, loading: false };
    renderAt();
    expect(screen.getByText("CAMERAS")).toBeInTheDocument();
  });
});
