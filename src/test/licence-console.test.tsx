/**
 * The console's side of licences: the License page (activate, replace,
 * remove, camera use) and the banner every page shows when the licence needs
 * attention. The server does the checking (licence.test.ts).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LicenseState } from "@/lib/license";

const h = vi.hoisted(() => ({
  license: null as unknown as LicenseState,
  isLicensed: false,
  activateResult: null as unknown,
  activated: [] as string[],
  role: "admin",
  platformAdmin: false,
  trial: false,
}));

vi.mock("@/contexts/LicenseContext", () => ({
  useLicense: () => ({
    license: h.license,
    isLicensed: h.isLicensed,
    loading: false,
    activate: async (k: string) => { h.activated.push(k); return h.activateResult; },
    deactivate: async () => {},
    recheck: async () => {},
  }),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ currentRole: h.role, isPlatformAdmin: h.platformAdmin, isTrial: h.trial }),
}));
vi.mock("@/components/BrandLogo", () => ({ BrandLogo: () => null }));
vi.mock("@/components/ui/sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn() }) }));

import LicensePage from "@/pages/LicensePage";
import { LicenceBanner } from "@/components/LicenceBanner";

const none: LicenseState = { status: "not_activated", payload: null, daysRemaining: 0, expiryDate: null, cameras: { used: 0, max: 0 }, serverId: "AB12C-DE34F-0A1B2-C3D4E" };
const active = (over: Partial<LicenseState> = {}): LicenseState => ({
  status: "active",
  payload: { licenseId: "lic-42", customerName: "Microtech BD", edition: "Enterprise", expiryUtc: "2027-12-31T23:59:59Z", features: { maxCameras: 16, onvif: true, rtsp: true, faceRecognition: true } },
  daysRemaining: 300,
  expiryDate: "2027-12-31T23:59:59Z",
  cameras: { used: 3, max: 16 },
  serverId: "AB12C-DE34F-0A1B2-C3D4E",
  ...over,
});

const page = () => render(<MemoryRouter><LicensePage /></MemoryRouter>);
const banner = () => render(<MemoryRouter><LicenceBanner /></MemoryRouter>);

beforeEach(() => {
  Object.assign(h, { license: none, isLicensed: false, activateResult: null, activated: [], role: "admin", platformAdmin: false, trial: false });
});

describe("the License page, for a licence bound to this machine", () => {
  const machine = { code: "FRS2-AgEDAQEjRWeJq83vBf7cuph2VDIQCAARIjNEVWZ3_wAAAAA", platform: "linux", enough: true, note: null };

  it("shows this machine's code to send to Ayonix, not the earlier server ID", () => {
    h.license = { ...none, machine, strict: true };
    page();
    expect(screen.getByTestId("machine-code")).toHaveTextContent(machine.code);
    expect(screen.getByRole("button", { name: "Copy this machine's code" })).toBeInTheDocument();
    expect(screen.queryByTestId("server-id")).toBeNull();
  });

  it("says when too little of the machine can be read to license it", () => {
    h.license = { ...none, machine: { ...machine, enough: false, note: "Windows has not said which PC this is." } };
    page();
    expect(screen.getByRole("status")).toHaveTextContent("Too little of this machine's hardware can be read");
    expect(screen.getByRole("status")).toHaveTextContent("Windows has not said which PC this is.");
  });

  it("shows what the licence is bound to and how much of the machine matches", () => {
    h.license = active({
      machine,
      payload: { ...active().payload!, binding: "machine" },
      match: { ok: true, score: 11, total: 13, need: 8, matched: ["uuid"], missing: ["nic"] },
    });
    h.isLicensed = true;
    page();
    expect(screen.getByText("This machine (11 of 13 points match)")).toBeInTheDocument();
  });

  it("with the clock set back: says to put it right, and offers a clock code for a reset", () => {
    h.license = {
      ...none, status: "invalid", problem: "clock", machine,
      errorMessage: "The clock is set to 2025-01-01 00:00 UTC, earlier than this server has already run (2026-12-21 09:00 UTC). Set the correct date and time: the licence works again as soon as it is.",
      clock: { trusted: "2026-12-21T09:00:00Z", behind: 60_000_000, problem: "clock", code: "FRSC-eyJtIjoiRlJTMi0uLi4iLCJoIjoxfQ" },
    };
    page();
    expect(screen.getByText(/Set the correct date and time/)).toBeInTheDocument();
    expect(screen.getByText(/Face detection and recognition wait until then/)).toBeInTheDocument();
    expect(screen.getByTestId("clock-code")).toHaveTextContent("FRSC-eyJtIjoiRlJTMi0uLi4iLCJoIjoxfQ");
  });

  it("expired only by a date seen ahead: offers the clock code too", () => {
    h.license = {
      ...none, status: "expired", problem: "expired", machine,
      errorMessage: "This licence expired on 2026-12-22: renew it to carry on.",
      clock: { trusted: "2026-12-31T13:00:00Z", behind: 864_000, problem: "clock", code: "FRSC-eyJtIjoiRlJTMi0uLi4iLCJoIjoyfQ" },
    };
    page();
    expect(screen.getByTestId("clock-code")).toHaveTextContent("FRSC-eyJtIjoiRlJTMi0uLi4iLCJoIjoyfQ");
    expect(screen.getByTestId("clock-code")).toHaveTextContent(/seen a later date than its clock shows/);
  });

  it("expired, with the clock as it should be: no clock code", () => {
    h.license = {
      ...none, status: "expired", problem: "expired", machine,
      errorMessage: "This licence expired on 2026-12-22: renew it to carry on.",
      clock: null,
    };
    page();
    expect(screen.queryByTestId("clock-code")).toBeNull();
  });

  it("takes a clock reset in the same box and says what it did", async () => {
    const { toast } = await import("@/components/ui/sonner");
    h.activateResult = { ...active(), message: "The clock's mark is back at 2026-12-21T09:00:00Z." };
    page();
    fireEvent.change(screen.getByLabelText("License key"), { target: { value: "reset.key" } });
    fireEvent.click(screen.getByRole("button", { name: "Activate" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The clock's mark is back at 2026-12-21T09:00:00Z."));
  });
});

describe("the License page", () => {
  it("takes a key from an administrator, and says why the server refused it", async () => {
    h.activateResult = { ...none, status: "invalid", errorMessage: "This licence key was not issued by Ayonix: its signature does not check." };
    page();
    expect(screen.getByText("Activate License")).toBeInTheDocument();
    expect(screen.getByText("Paste your license key below")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("License key"), { target: { value: "  abc.def \n" } });
    fireEvent.click(screen.getByRole("button", { name: "Activate" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("signature does not check"));
    expect(h.activated).toEqual(["abc.def"]);
  });

  it("tells a pasted licence ID from a key", () => {
    page();
    fireEvent.change(screen.getByLabelText("License key"), { target: { value: "013181ea-20b7-48d2-8b67-a3785dbec514" } });
    fireEvent.click(screen.getByRole("button", { name: "Activate" }));
    expect(screen.getByRole("alert")).toHaveTextContent("That is the licence's ID, not its key");
    expect(h.activated).toEqual([]);
  });

  it("shows what the licence allows and how many cameras are in use", () => {
    h.license = active();
    h.isLicensed = true;
    page();
    expect(screen.getByText("Microtech BD")).toBeInTheDocument();
    expect(screen.getByText("lic-42")).toBeInTheDocument();
    expect(screen.getByTestId("licence-cameras")).toHaveTextContent("3 of 16 in use");
    expect(screen.getByTestId("server-id")).toHaveTextContent("AB12C-DE34F-0A1B2-C3D4E");
    expect(screen.queryByLabelText("License key")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove the licence" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Replace with another key" }));
    expect(screen.getByLabelText("License key")).toBeInTheDocument();
    expect(screen.getByText("Replace the licence")).toBeInTheDocument();
  });

  it("says when more cameras are in use than the licence allows", () => {
    h.license = active({ cameras: { used: 18, max: 16 } });
    h.isLicensed = true;
    page();
    expect(screen.getByTestId("licence-cameras")).toHaveTextContent("The 2 cameras added last are not processed");
  });

  it("sends someone who is not an administrator to one", () => {
    h.role = "operator";
    page();
    expect(screen.queryByLabelText("License key")).not.toBeInTheDocument();
    expect(screen.getByText("Ask your administrator to activate the company's licence.")).toBeInTheDocument();
  });
});

describe("the licence banner", () => {
  it("says that faces are not processed without a licence", () => {
    h.license = { ...none, errorMessage: "This company has no licence: an administrator activates one under License." };
    banner();
    expect(screen.getByRole("alert")).toHaveTextContent("Face detection and recognition are stopped until one is activated.");
    expect(screen.getByRole("link", { name: "License" })).toHaveAttribute("href", "/license");
  });

  it("does not lock anyone out when the licence could not be checked", () => {
    h.license = { ...none, status: "unreachable" };
    banner();
    expect(screen.getByRole("status")).toHaveTextContent("could not be checked just now");
  });

  it("warns of cameras beyond the licence, and of its end", () => {
    h.isLicensed = true;
    h.license = active({ cameras: { used: 17, max: 16 } });
    const { unmount } = banner();
    expect(screen.getByRole("status")).toHaveTextContent("17 cameras, and the licence allows 16: the 1 added last are not processed");
    unmount();
    h.license = active({ daysRemaining: 5 });
    banner();
    expect(screen.getByRole("status")).toHaveTextContent("The licence ends in 5 days");
  });

  it("stays out of the way of a valid licence and a free test", () => {
    h.isLicensed = true;
    h.license = active();
    const { container, unmount } = banner();
    expect(container).toBeEmptyDOMElement();
    unmount();
    h.trial = true;
    h.license = { ...none, status: "trial", cameras: { used: 0, max: null } };
    expect(banner().container).toBeEmptyDOMElement();
  });
});
