/**
 * Settings, as the design draws it (src/pages/SettingsPage.tsx): the licence
 * at a glance, the search, the light and dark switch, the four cards of rows,
 * and the page each row opens.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  auth: { isTrial: false, currentRole: "admin", isPlatformAdmin: false, can: true },
  plan: "professional",
  license: {} as Record<string, unknown>,
  theme: "light" as string | undefined,
  setTheme: vi.fn(),
  learning: true,
  setLearning: vi.fn(),
  masked: { supported: true, templates: 12, prepared: 3, remaining: 9 },
  prepare: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ ...h.auth, hasPermission: () => h.auth.can }),
}));
vi.mock("@/contexts/TenantContext", () => ({
  useTenant: () => ({ currentTenant: { id: "t1", company_name: "Example Co", plan: h.plan } }),
}));
vi.mock("@/contexts/LicenseContext", () => ({ useLicense: () => ({ license: h.license }) }));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: h.theme, setTheme: h.setTheme }) }));
// The company's learning switch is on the server.
vi.mock("@/hooks/useLearnedFaces", () => ({
  useLearnSetting: () => ({ data: h.learning, isLoading: false }),
  useSetLearnSetting: () => ({
    isPending: false,
    mutate: (on: boolean, opts?: { onSuccess?: (v: boolean) => void }) => {
      h.setLearning(on);
      h.learning = on;
      opts?.onSuccess?.(on);
    },
  }),
}));

// So is preparing enrolment photos for masked faces.
vi.mock("@/hooks/useMaskedFaces", () => ({
  useMaskedFacesStatus: () => ({ data: h.masked }),
  usePrepareMaskedFaces: () => ({ start: h.prepare, cancel: vi.fn(), running: false, progress: null, error: null }),
}));

// Retention, holds and the sign-in rule are on the server too; they have their own test (security-settings.test.tsx).
vi.mock("@/components/security/RetentionPanel", () => ({ RetentionPanel: () => <div data-testid="retention" /> }));
vi.mock("@/components/security/MfaPolicyPanel", () => ({ MfaPolicyPanel: () => <div data-testid="mfa" /> }));

import SettingsPage from "@/pages/SettingsPage";
import { filterGroups } from "@/components/settings/search";
import { I18nProvider } from "@/contexts/I18nContext";
import { getSettings, resetSettings } from "@/stores/settingsStore";

// Radix's slider measures its handle; jsdom has no ResizeObserver.
class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = globalThis.ResizeObserver ?? (NoResizeObserver as unknown as typeof ResizeObserver);
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

function license(over: Record<string, unknown> = {}) {
  return {
    status: "active", payload: null, daysRemaining: 3650, expiryDate: "2036-12-15T00:00:00Z",
    cameras: { used: 1, max: 48 }, serverId: null, ...over,
  };
}

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

function renderAt(path: string) {
  return render(
    <I18nProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/settings/:section" element={<SettingsPage />} />
          <Route path="*" element={<p>another page</p>} />
        </Routes>
        <Where />
      </MemoryRouter>
    </I18nProvider>,
  );
}

const where = () => screen.getByTestId("where").textContent;
const row = (id: string) => screen.getByTestId(`settings-row-${id}`);
const search = () => screen.getByRole("searchbox", { name: "Search settings" });

beforeEach(() => {
  localStorage.clear();
  resetSettings();
  h.auth = { isTrial: false, currentRole: "admin", isPlatformAdmin: false, can: true };
  h.plan = "professional";
  h.license = license();
  h.theme = "light";
  h.setTheme.mockReset();
  h.learning = true;
  h.setLearning.mockReset();
});

describe("the Settings page", () => {
  it("has the design's title, search, theme switch and four cards of rows, the licence one of them", () => {
    renderAt("/settings");
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByText("Manage your Ayonix FRS system, devices and security.")).toBeInTheDocument();
    expect(search()).toHaveAttribute("placeholder", "Search settings");
    expect(screen.getByRole("button", { name: "Light theme" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Dark theme" })).toHaveAttribute("aria-pressed", "false");

    const groups = [
      ["system", "System & preferences", [["License", "3,650 days remaining"], ["System Settings", "General system configuration"], ["Language", "Interface language preference"]]],
      ["devices", "Devices & cameras", [["Camera Gateways", "Install, pair, and manage gateways"], ["Camera Defaults", "Default camera configuration"]]],
      ["recognition", "Recognition & privacy", [["Face Recognition", "Detection & matching thresholds"], ["Privacy & Data Retention", "Compliance settings"]]],
      ["access", "Access & security", [["Security", "Access control & compliance"], ["User Roles & Access", "Admin, Operator, Viewer"]]],
    ] as const;
    for (const [id, title, rows] of groups) {
      const card = screen.getByTestId(`settings-group-${id}`);
      expect(within(card).getByRole("heading", { level: 2, name: title })).toBeInTheDocument();
      const links = within(card).getAllByRole("link");
      expect(links.map((l) => l.textContent)).toEqual(rows.map(([t, s]) => expect.stringContaining(t + s)));
    }
    // Security is marked Enterprise when the company's plan is not.
    expect(row("security")).toHaveTextContent("Enterprise");
  });

  it("shows the licence as one row of System & preferences: Active, the days it has left, and the way to it", () => {
    renderAt("/settings");
    // No card of its own above the groups any more.
    expect(screen.queryByTestId("settings-license")).not.toBeInTheDocument();
    const licence = within(screen.getByTestId("settings-group-system")).getAllByRole("link")[0];
    expect(licence).toBe(row("license"));
    expect(licence).toHaveTextContent("License");
    expect(licence).toHaveTextContent("Active");
    expect(licence).toHaveTextContent("3,650 days remaining");
    // Active is drawn in the success colour, not the usual badge's.
    expect(within(licence).getAllByText("Active")[0]).toHaveClass("text-success");
    fireEvent.click(licence);
    expect(where()).toBe("/license");
  });

  it.each([
    [{ status: "trial", daysRemaining: 1 }, "Free test", "1 day remaining"],
    [{ status: "active", daysRemaining: Infinity }, "Active", "No expiry date"],
    [{ status: "expired", daysRemaining: 0, expiryDate: "2026-11-30T12:00:00Z" }, "Expired", "Expired on November 30, 2026"],
    [{ status: "not_activated", daysRemaining: 0, expiryDate: null }, "Not activated", "No license has been activated"],
    [{ status: "invalid", daysRemaining: 0 }, "Invalid", "This license key is not valid"],
    [{ status: "unreachable" }, "Could not be checked", "The server is checking it again"],
  ])("says what the licence is when it is %o", (over, status, days) => {
    h.license = license(over);
    renderAt("/settings");
    expect(row("license")).toHaveTextContent(status);
    expect(row("license")).toHaveTextContent(days);
    expect(row("license")).toHaveAttribute("href", "/license");
  });

  it("finds the licence by searching for it", () => {
    renderAt("/settings");
    fireEvent.change(search(), { target: { value: "licen" } });
    expect(row("license")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-row-system")).not.toBeInTheDocument();
  });

  it("opens each row's own page, and goes back", () => {
    renderAt("/settings");
    fireEvent.click(row("system"));
    expect(where()).toBe("/settings/system");
    expect(screen.getByRole("heading", { level: 1, name: "System Settings" })).toBeInTheDocument();
    expect(screen.getAllByRole("switch")).toHaveLength(4);
    expect(screen.getByLabelText("Auto-start on boot")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Back to Settings" }));
    expect(where()).toBe("/settings");

    for (const [id, to] of [
      ["language", "/settings/language"], ["camera-defaults", "/settings/camera-defaults"],
      ["face-recognition", "/settings/face-recognition"], ["privacy", "/settings/privacy"],
      ["security", "/settings/security"], ["roles", "/settings/roles"], ["gateways", "/gateway"],
    ]) {
      expect(row(id)).toHaveAttribute("href", to);
    }
  });

  it("sends an unknown section back to the list", () => {
    renderAt("/settings/nothing-here");
    expect(where()).toBe("/settings");
    expect(screen.getByTestId("settings-overview")).toBeInTheDocument();
  });

  it("leaves Camera Gateways out of a free test, as the menu does", () => {
    h.auth.isTrial = true;
    renderAt("/settings");
    expect(screen.queryByTestId("settings-row-gateways")).not.toBeInTheDocument();
    expect(row("camera-defaults")).toBeInTheDocument();
  });
});

describe("searching settings", () => {
  it("finds a row by a setting inside it, and Enter opens it", () => {
    renderAt("/settings");
    fireEvent.change(search(), { target: { value: "threshold" } });
    expect(screen.getAllByRole("link", { name: /Detection|Security|System|Language|Camera|Privacy|Roles/ })
      .map((l) => l.getAttribute("data-testid"))).toEqual(["settings-row-face-recognition"]);
    expect(where()).toBe("/settings?q=threshold");
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(where()).toBe("/settings/face-recognition");
  });

  it("keeps every row of a group whose title matches, and needs every word", () => {
    renderAt("/settings?q=privacy");
    expect(screen.getByTestId("settings-group-recognition")).toBeInTheDocument();
    expect(row("face-recognition")).toBeInTheDocument();
    expect(row("privacy")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-group-system")).not.toBeInTheDocument();

    fireEvent.change(search(), { target: { value: "mfa sso" } });
    expect(row("security")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-row-roles")).not.toBeInTheDocument();
  });

  it("says when nothing matches, and clears", () => {
    renderAt("/settings");
    fireEvent.change(search(), { target: { value: "xyzzy" } });
    expect(screen.getByTestId("settings-no-match")).toHaveTextContent("No settings match “xyzzy”.");
    fireEvent.click(within(screen.getByTestId("settings-no-match")).getByRole("button", { name: "Clear search" }));
    expect(search()).toHaveValue("");
    expect(screen.getAllByTestId(/^settings-group-/)).toHaveLength(4);
  });

  it("Escape empties the search", () => {
    renderAt("/settings?q=language");
    expect(row("language")).toBeInTheDocument();
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search()).toHaveValue("");
    expect(where()).toBe("/settings");
  });

  it("ignores accents and case", () => {
    const groups = [{ id: "g", icon: () => null, title: "Sistema", rows: [
      { id: "r", icon: () => null, title: "Configuración", subtitle: "", to: "/x", keywords: ["Retención"] },
    ] }] as never;
    expect(filterGroups(groups, "CONFIGURACION")).toHaveLength(1);
    expect(filterGroups(groups, "retencion")).toHaveLength(1);
    expect(filterGroups(groups, "otra")).toHaveLength(0);
  });
});

describe("the theme switch", () => {
  it("sets light or dark, and lights the one in use", () => {
    h.theme = "dark";
    renderAt("/settings");
    expect(screen.getByRole("button", { name: "Dark theme" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Light theme" }));
    expect(h.setTheme).toHaveBeenCalledWith("light");
  });
});

describe("a section's settings", () => {
  it("keeps a switch at once and a slider when it is let go", () => {
    renderAt("/settings/system");
    const before = getSettings().autoStart;
    fireEvent.click(screen.getByLabelText("Auto-start on boot"));
    expect(getSettings().autoStart).toBe(!before);

    fireEvent.click(screen.getByRole("link", { name: "Back to Settings" }));
    fireEvent.click(row("face-recognition"));
    const threshold = getSettings().matchThreshold;
    const handle = screen.getByRole("slider", { name: "Match Threshold" });
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(getSettings().matchThreshold).toBeCloseTo(threshold + 0.01, 5);
  });

  it("switches learning from cameras for the whole company, an administrator only", () => {
    h.learning = true;
    renderAt("/settings/face-recognition");
    const sw = screen.getByLabelText("Collect faces from sure camera matches for review");
    expect(sw).toBeChecked();
    fireEvent.click(sw);
    expect(h.setLearning).toHaveBeenCalledWith(false);
    h.auth = { ...h.auth, currentRole: "operator" };
    renderAt("/settings/face-recognition");
    expect(screen.getAllByLabelText("Collect faces from sure camera matches for review").at(-1)).toBeDisabled();
    expect(screen.getByText("Only an administrator can change this.")).toBeInTheDocument();
  });

  it("shows how many enrolment photos are ready for masked faces, and prepares the rest", () => {
    h.masked = { supported: true, templates: 12, prepared: 3, remaining: 9 };
    renderAt("/settings/face-recognition");
    const panel = screen.getByTestId("masked-faces");
    expect(within(panel).getByText("3 of 12 enrolment photos prepared")).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: "Prepare now" }));
    expect(h.prepare).toHaveBeenCalled();
  });

  it("says when every photo is ready, and when the engine cannot make them", () => {
    h.masked = { supported: true, templates: 12, prepared: 11, remaining: 0 };
    renderAt("/settings/face-recognition");
    expect(screen.getByText("All enrolment photos are prepared.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prepare now" })).not.toBeInTheDocument();
    h.masked = { supported: false, templates: 0, prepared: 0, remaining: 0 };
    renderAt("/settings/face-recognition");
    expect(screen.getByText(/does not make these versions yet/)).toBeInTheDocument();
  });

  it("leaves preparing to those who enrol", () => {
    h.masked = { supported: true, templates: 12, prepared: 3, remaining: 9 };
    h.auth = { ...h.auth, currentRole: "viewer", can: false };
    renderAt("/settings/face-recognition");
    expect(screen.getByText("3 of 12 enrolment photos prepared")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prepare now" })).not.toBeInTheDocument();
  });

  it("finds learning from cameras by searching for it", () => {
    renderAt("/settings");
    fireEvent.change(search(), { target: { value: "learn" } });
    expect(row("face-recognition")).toBeInTheDocument();
  });

  it("shows the three roles without invented counts, and the way to manage them", () => {
    renderAt("/settings/roles");
    for (const role of ["Tenant Admin", "Operator", "Viewer"]) expect(screen.getByText(role)).toBeInTheDocument();
    expect(screen.queryByText(/\d+ users/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Manage users" })).toHaveAttribute("href", "/users");
  });

  it("leaves managing users out for someone who may not", () => {
    h.auth = { ...h.auth, currentRole: "viewer", can: false };
    renderAt("/settings/roles");
    expect(screen.queryByRole("link", { name: "Manage users" })).not.toBeInTheDocument();
  });

  it("holds SSO and the IP allowlist for Enterprise, and opens the audit log for an administrator", () => {
    renderAt("/settings/security");
    expect(screen.getByLabelText("SSO / SAML")).toBeDisabled();
    expect(screen.getByLabelText("IP Allowlist")).toBeDisabled();
    expect(screen.getByText("SSO and IP Allowlist require Enterprise plan.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View Audit Logs" })).toHaveAttribute("href", "/admin/audit");
  });

  it("offers the rules the server keeps, and no switch that would only pretend to", () => {
    const first = renderAt("/settings/privacy");
    expect(screen.getByTestId("retention")).toBeInTheDocument();
    expect(screen.queryByLabelText("Auto-delete after retention period")).not.toBeInTheDocument();
    first.unmount();
    renderAt("/settings/security");
    expect(screen.getByTestId("mfa")).toBeInTheDocument();
    expect(screen.queryByLabelText("MFA for all users")).not.toBeInTheDocument();
  });

  it("lets an Enterprise company use them, without the badge", () => {
    h.plan = "enterprise";
    renderAt("/settings/security");
    expect(screen.getByLabelText("SSO / SAML")).toBeEnabled();
    expect(screen.queryByText("Enterprise")).not.toBeInTheDocument();
  });

  it("switches the console's language", () => {
    renderAt("/settings/language");
    const japanese = screen.getByRole("radio", { name: /日本語/ });
    expect(screen.getByRole("radio", { name: /English/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(japanese);
    expect(japanese).toHaveAttribute("aria-checked", "true");
    expect(localStorage.getItem("sentinel_locale")).toBe("ja");
    expect(screen.getByRole("heading", { level: 1, name: "言語" })).toBeInTheDocument();
  });
});

describe("in other languages", () => {
  it("writes the days in Russian, with its plural", () => {
    localStorage.setItem("sentinel_locale", "ru");
    renderAt("/settings");
    expect(screen.getByRole("heading", { level: 1, name: "Настройки" })).toBeInTheDocument();
    expect(row("license").textContent?.replace(/\s/g, " ")).toContain("3 650 дней осталось");
  });

  it("writes Arabic right to left, its chevrons turned", () => {
    localStorage.setItem("sentinel_locale", "ar");
    renderAt("/settings");
    expect(document.documentElement).toHaveAttribute("dir", "rtl");
    expect(screen.getByRole("heading", { level: 1, name: "الإعدادات" })).toBeInTheDocument();
    expect(row("system").querySelector("svg:last-of-type")).toHaveClass("rtl:rotate-180");
  });
});
