/**
 * Gateways → Add NVR / AI box: pick the device type and its operating
 * system, make a connection code, and get the command (Linux, Mac) or the
 * installer (Windows) for it. The old "Download Gateway" list is gone.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const created = vi.hoisted(() => ({ current: null as unknown, calls: [] as unknown[] }));

vi.mock("@/hooks/useGateways", () => ({
  useGateways: () => ({ data: [], isLoading: false }),
  useEdgeGallery: () => ({ data: undefined }),
  useCreateConnectionCode: () => ({
    isPending: false,
    mutate: (opts: unknown, cb?: { onSuccess?: (c: unknown) => void }) => {
      created.calls.push(opts);
      cb?.onSuccess?.(created.current);
    },
  }),
  // This server cannot reach the devices: adding is by the install command.
  useInstallerAvailable: () => ({ data: { available: false } }),
  useUpdateGateway: () => ({ mutate: vi.fn(), isPending: false }),
  useRemoveGateway: () => ({ mutate: vi.fn(), isPending: false }),
  useStartCheck: () => vi.fn(),
  useUpdateEdgeCamera: () => ({ mutate: vi.fn(), isPending: false }),
  useAddEdgeCamera: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateCommand: () => ({ mutate: vi.fn(), isPending: false }),
  usePollCommand: () => ({ data: undefined }),
  useAgentRelease: () => ({ data: null }),
  useAgentUpdatePending: () => ({}),
  useAgentUpdate: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/useDeviceInstall", () => ({
  useStartDeviceInstall: () => ({ mutate: vi.fn(), isPending: false }),
  useDeviceInstall: () => ({ data: undefined }),
}));
vi.mock("@/hooks/useCameras", () => ({ useCameras: () => ({ data: [] }), useDeleteCamera: () => ({ mutate: vi.fn() }) }));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { company_name: "Acme" } }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasPermission: () => true }) }));

import GatewaysSettings from "@/pages/GatewaysSettings";

const KEY = "ayx_" + "A".repeat(43);

function code(tls: "public" | "internal") {
  return {
    id: "c1",
    name: "Gate 3",
    kind: "aibox",
    platform: "linux",
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    code: "QKYW-SGGR-3UW7",
    key: KEY,
    server: {
      url: tls === "public" ? "https://frs.example.com" : "https://192.168.3.10:9443",
      tls,
      ca_sha256: tls === "internal" ? "ab".repeat(32) : null,
    },
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/gateway"]}>
      <GatewaysSettings />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  created.current = code("public");
  created.calls = [];
});

describe("Add NVR / AI box", () => {
  it("has no Download Gateway list", () => {
    renderPage();
    expect(screen.queryByText("Download Gateway")).not.toBeInTheDocument();
    expect(screen.getByText("Add NVR / AI box")).toBeInTheDocument();
  });

  it("makes a code for the chosen kind, system and name, and shows the Linux command", () => {
    renderPage();
    fireEvent.click(screen.getByRole("radio", { name: "NVR" }));
    fireEvent.click(screen.getByRole("tab", { name: "Linux" }));
    fireEvent.change(screen.getByPlaceholderText(/Warehouse NVR/), { target: { value: "Gate 3" } });
    fireEvent.click(screen.getByText("Create connection code"));
    expect(created.calls).toEqual([{ name: "Gate 3", kind: "nvr", platform: "linux" }]);
    expect(screen.getByTestId("connection-code")).toHaveTextContent("QKYW-SGGR-3UW7");
    expect(screen.getByTestId("install-command")).toHaveTextContent(
      `curl -fsSL https://frs.example.com/edge/install.sh -o ayonix-edge.sh && sudo AYX_KEY='${KEY}' AYX_URL=https://frs.example.com bash ayonix-edge.sh`,
    );
    expect(screen.getByText(/Valid for 24 hours/)).toBeInTheDocument();
  });

  it("checks a self-signed server's certificate by its fingerprint first", () => {
    created.current = code("internal");
    renderPage();
    fireEvent.click(screen.getByRole("tab", { name: "Linux" }));
    fireEvent.click(screen.getByText("Create connection code"));
    const cmd = screen.getByTestId("install-command").textContent ?? "";
    expect(cmd.startsWith("curl -fsSLk https://192.168.3.10:9443/edge/ca.crt -o ayx-ca.crt && ")).toBe(true);
    expect(cmd).toContain(`echo "${"ab".repeat(32)}  ayx-ca.crt" | sha256sum -c -`);
    expect(cmd).toContain("curl -fsSL --cacert ayx-ca.crt https://192.168.3.10:9443/edge/install.sh");
    expect(cmd).toContain("AYX_CA=ayx-ca.crt bash ayonix-edge.sh");
  });

  it("uses shasum on a Mac, and offers the installer on Windows with the preview note", () => {
    created.current = code("internal");
    renderPage();
    fireEvent.click(screen.getByRole("tab", { name: "Mac" }));
    fireEvent.click(screen.getByText("Create connection code"));
    expect(screen.getByTestId("install-command").textContent).toContain("shasum -a 256 -c -");
    expect(screen.getByText(/have not yet been verified/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Windows" }));
    expect(screen.getByText("Download installer for Windows")).toBeInTheDocument();
    expect(screen.queryByTestId("install-command")).not.toBeInTheDocument();
    expect(screen.getByText(/The code is already filled in/)).toBeInTheDocument();
    expect(screen.getByText("Copy")).toBeInTheDocument();
  });
});
