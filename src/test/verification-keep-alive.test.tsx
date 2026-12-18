/**
 * Verification survives navigating away from it.
 *
 * Every licensed page used to be its own route element with its own copy of
 * the app shell, so leaving /verification unmounted the page, and the webcam
 * hook released the camera in its unmount cleanup. Coming back meant a fresh
 * page: ask for the camera again, start recognition again, matches gone.
 *
 * These assert the behaviour — one instance, mounted once, hidden while
 * another page shows — so any refactor that remounts it fails here.
 */
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const lifecycle = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));
const authState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => authState.current }));
vi.mock("@/contexts/LicenseContext", () => ({
  useLicense: () => ({ isLicensed: true, loading: false, license: { status: "active", daysRemaining: 300, cameras: { used: 0, max: 16 } } }),
}));
vi.mock("@/lib/offlineMode", () => ({ isOfflineMode: false }));
vi.mock("@/components/AppLayout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/pages/Verification", async () => {
  const { useEffect, useState } = await import("react");
  function FakeVerification() {
    // Stands in for the camera: state that only survives if the instance does.
    const [cameraOn, setCameraOn] = useState(false);
    useEffect(() => {
      lifecycle.mounts += 1;
      return () => {
        lifecycle.unmounts += 1;
      };
    }, []);
    return (
      <section aria-label="verification">
        <button onClick={() => setCameraOn(true)}>open camera</button>
        <span>{cameraOn ? "CAMERA ON" : "CAMERA OFF"}</span>
      </section>
    );
  }
  return { default: FakeVerification };
});

import { LicensedShell } from "@/components/RouteGuards";

let go: (path: string) => void = () => {};
function Nav() {
  const navigate = useNavigate();
  go = (p) => navigate(p);
  return null;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Nav />
      <Routes>
        <Route path="/login" element={<div>LOGIN PAGE</div>} />
        <Route element={<LicensedShell />}>
          <Route path="/cameras" element={<div>CAMERAS PAGE</div>} />
          <Route path="/verification" element={null} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const verification = () => screen.getByLabelText("verification", { selector: "section" });
const keptAliveWrapper = () => verification().closest("[data-keep-alive]") as HTMLElement;

beforeEach(() => {
  lifecycle.mounts = 0;
  lifecycle.unmounts = 0;
  authState.current = { session: { user: { id: "u1" } }, loading: false, profileLoaded: true, isTrial: false, isPlatformAdmin: false };
});

describe("Verification keep-alive", () => {
  it("comes back exactly as it was left", async () => {
    renderAt("/verification");
    await screen.findByText("CAMERA OFF");
    act(() => screen.getByText("open camera").click());
    expect(screen.getByText("CAMERA ON")).toBeInTheDocument();

    act(() => go("/cameras"));
    expect(await screen.findByText("CAMERAS PAGE")).toBeInTheDocument();

    act(() => go("/verification"));
    // Same instance: the camera is still on, and it was never torn down.
    expect(screen.getByText("CAMERA ON")).toBeInTheDocument();
    expect(lifecycle.mounts).toBe(1);
    expect(lifecycle.unmounts).toBe(0);
  });

  it("is hidden, not unmounted, while another page shows", async () => {
    renderAt("/verification");
    await screen.findByText("CAMERA OFF");
    act(() => go("/cameras"));
    await screen.findByText("CAMERAS PAGE");
    expect(keptAliveWrapper()).not.toBeVisible();
    expect(keptAliveWrapper().hidden).toBe(true);
    expect(lifecycle.unmounts).toBe(0);
  });

  it("is not mounted before it has been opened", async () => {
    renderAt("/cameras");
    await screen.findByText("CAMERAS PAGE");
    expect(screen.queryByLabelText("verification")).toBeNull();
    expect(lifecycle.mounts).toBe(0);
  });

  it("mounts on first visit even when arriving from another page", async () => {
    renderAt("/cameras");
    await screen.findByText("CAMERAS PAGE");
    act(() => go("/verification"));
    expect(await screen.findByText("CAMERA OFF")).toBeVisible();
    expect(screen.queryByText("CAMERAS PAGE")).toBeNull();
  });

  it("releases the camera when the user signs out", async () => {
    const { rerender } = renderAt("/verification");
    await screen.findByText("CAMERA OFF");
    authState.current = { ...authState.current, session: null };
    rerender(
      <MemoryRouter initialEntries={["/verification"]}>
        <Routes>
          <Route path="/login" element={<div>LOGIN PAGE</div>} />
          <Route element={<LicensedShell />}>
            <Route path="/verification" element={null} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("LOGIN PAGE")).toBeInTheDocument();
    expect(lifecycle.unmounts).toBe(1);
  });
});
