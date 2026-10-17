/**
 * Settings → Gateways tells an admin how to install the edge app and pair it.
 *
 * It used to say `git clone` the repository — which is private, so no customer
 * could — and "enter the code in the tray app". These pin what replaced it:
 * per-platform commands carrying the live pairing code and the release's own
 * file names, ready to paste.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const codes = vi.hoisted(() => ({ current: [] as unknown[] }));

vi.mock("@/hooks/useGateways", () => ({
  useGateways: () => ({ data: [], isLoading: false }),
  usePairingCodes: () => ({ data: codes.current }),
  useGeneratePairingCode: () => ({ mutate: vi.fn(), isPending: false }),
  useRenameGateway: () => ({ mutate: vi.fn() }),
  useRevokeGateway: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { company_name: "Acme" } }) }));

import GatewaysSettings from "@/pages/GatewaysSettings";

const manifest = {
  version: "1.0.97",
  releaseNotesUrl: null,
  artifacts: {
    windows: { url: "https://dl.test/w.exe", sha256: "", filename: "AyonixCameraGateway-Setup-1.0.97.exe" },
    macos: { url: "", sha256: "", filename: "AyonixCameraGateway-1.0.97.dmg" },
    linux: { url: "https://dl.test/l.tgz", sha256: "", filename: "ayonix-camera-gateway-1.0.97-linux-x86_64.tar.gz" },
  },
};

beforeEach(() => {
  codes.current = [];
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(manifest))));
});

describe("Gateways install instructions", () => {
  it("puts the live pairing code and the release's file names into the commands", async () => {
    codes.current = [{ id: "c1", code: "ABCD2345", claimed_at: null, expires_at: new Date(Date.now() + 600_000).toISOString() }];
    render(<GatewaysSettings />);
    expect(await screen.findByText("tar xzf ayonix-camera-gateway-1.0.97-linux-x86_64.tar.gz")).toBeInTheDocument();
    expect(screen.getByText("cd ayonix-camera-gateway-1.0.97-linux-x86_64")).toBeInTheDocument();
    expect(screen.getByText('sudo ./install.sh --code ABCD2345 --name "Front office"')).toBeInTheDocument();
    expect(
      screen.getByText('AyonixCameraGateway-Setup-1.0.97.exe /VERYSILENT /SUPPRESSMSGBOXES /CODE=ABCD2345 /NAME="Front office"'),
    ).toBeInTheDocument();
  });

  it("shows a placeholder until a code exists, and never the private repository", async () => {
    render(<GatewaysSettings />);
    expect(await screen.findByText('sudo ./install.sh --code <CODE> --name "Front office"')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/git clone/);
  });

  it("ignores codes that are used or expired", async () => {
    codes.current = [
      { id: "old", code: "USED1111", claimed_at: new Date().toISOString(), expires_at: new Date(Date.now() + 600_000).toISOString() },
      { id: "exp", code: "EXPD2222", claimed_at: null, expires_at: new Date(Date.now() - 1000).toISOString() },
    ];
    render(<GatewaysSettings />);
    expect(await screen.findByText('sudo ./install.sh --code <CODE> --name "Front office"')).toBeInTheDocument();
  });
});
