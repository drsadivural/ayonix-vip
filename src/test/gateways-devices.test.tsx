/**
 * Gateways: adding a device by its address and login (the server installs
 * the agent), what can be done with a device and its cameras once added
 * (rename, modify, remove; check, edit, remove), and checking cameras with
 * a snapshot before adding them.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  available: { available: true } as { available: boolean; reason?: string },
  start: null as null | { ok: boolean; value: unknown },
  startCalls: [] as unknown[],
  job: undefined as unknown,
  updates: [] as unknown[],
  removals: [] as unknown[],
  cameraUpdates: [] as unknown[],
  cameraDeletes: [] as unknown[],
  checks: [] as { gw: string; params: unknown }[],
  commands: {} as Record<string, unknown>,
  devices: [] as unknown[],
  cameras: [] as unknown[],
  added: [] as Record<string, unknown>[],
  licence: null as null | { cameras: { used: number; max: number | null } },
  gallery: undefined as unknown,
  release: null as null | { agent: string },
  pending: {} as Record<string, number>,
  agentUpdates: [] as unknown[],
  agentUpdateError: null as unknown,
}));

vi.mock("@/hooks/useGateways", () => {
  // Named apart from the import below: the mock hoisting would rewrite it.
  class FakeApiError extends Error {
    constructor(message: string, public status: number, public data: Record<string, unknown>) {
      super(message);
    }
  }
  type Cb = { onSuccess?: (x: unknown) => void; onError?: (e: unknown) => void };
  return {
    ApiError: FakeApiError,
    useGateways: () => ({ data: h.devices, isLoading: false }),
    useEdgeGallery: () => ({ data: h.gallery }),
    useCreateConnectionCode: () => ({ isPending: false, mutate: vi.fn() }),
    useInstallerAvailable: () => ({ data: h.available }),
    useUpdateGateway: () => ({ isPending: false, mutate: (c: unknown, cb?: Cb) => { h.updates.push(c); cb?.onSuccess?.(c); } }),
    useRemoveGateway: () => ({ isPending: false, mutate: (c: unknown, cb?: Cb) => { h.removals.push(c); cb?.onSuccess?.(c); } }),
    useUpdateEdgeCamera: () => ({ isPending: false, mutate: (c: unknown, cb?: Cb) => { h.cameraUpdates.push(c); cb?.onSuccess?.(c); } }),
    useAddEdgeCamera: () => ({ isPending: false, mutateAsync: async (c: Record<string, unknown>) => { h.added.push(c); return { id: "new" }; } }),
    // The scan: it finds one camera.
    useCreateCommand: () => ({ isPending: false, mutate: (_c: unknown, cb?: Cb) => cb?.onSuccess?.({ id: "scan-1" }) }),
    usePollCommand: (id: string | null) => ({ data: id ? h.commands[id] : undefined }),
    useStartCheck: () => (gw: string, params: unknown) => {
      h.checks.push({ gw, params });
      return Promise.resolve(`check-${h.checks.length}`);
    },
    useAgentRelease: () => ({ data: h.release }),
    useAgentUpdatePending: () => h.pending,
    useAgentUpdate: () => ({
      isPending: false,
      mutate: (v: unknown, cb?: Cb) => {
        h.agentUpdates.push(v);
        if (h.agentUpdateError) cb?.onError?.(h.agentUpdateError);
        else cb?.onSuccess?.({ id: "cmd-1" });
      },
    }),
  };
});
vi.mock("@/hooks/useDeviceInstall", () => {
  type Cb = { onSuccess?: (x: unknown) => void; onError?: (e: unknown) => void };
  return {
    useStartDeviceInstall: () => ({
      isPending: false,
      mutate: (req: unknown, cb?: Cb) => {
        h.startCalls.push(req);
        if (h.start?.ok) cb?.onSuccess?.(h.start.value);
        else if (h.start) cb?.onError?.(h.start.value);
      },
    }),
    useDeviceInstall: (jobId: string | null) => ({ data: jobId ? h.job : undefined }),
  };
});
vi.mock("@/hooks/useCameras", () => ({
  useCameras: () => ({ data: h.cameras }),
  useDeleteCamera: () => ({ mutate: (id: string) => h.cameraDeletes.push(id) }),
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1", company_name: "Acme" } }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasPermission: () => true }) }));
vi.mock("@/contexts/LicenseContext", () => ({
  useLicense: () => (h.licence ? { license: h.licence, recheck: async () => {} } : null),
}));

import GatewaysSettings from "@/pages/GatewaysSettings";
import { ApiError } from "@/hooks/useGateways";
import { checkError, describeProbe, installOutcome } from "@/components/edge/helpers";
import { describeStream, distinctStreams, sameStream, streamLabel } from "@/components/edge/streamChoice";
import { jobProgress } from "@/components/edge/jobProgress";
import { updatedDeviceBack } from "@/lib/deviceJobs";
import type { InstallJob } from "@/hooks/useGateways";

const BOX = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DOOR = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function job(over: Partial<InstallJob>): InstallJob {
  return {
    id: "job-1", action: "install", host: "192.168.1.50", port: 22, username: "pi",
    state: "installing", step: null, log: [], error: null, host_key: "SHA256:abc", device: { os: "Linux", arch: "aarch64" },
    exit_code: null, started_at: "", finished_at: null, gateway: null, ...over,
  };
}

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={["/gateway"]}>
      <GatewaysSettings />
    </MemoryRouter>,
  );

beforeEach(() => {
  Object.assign(h, {
    available: { available: true }, start: null, startCalls: [], job: undefined, updates: [], removals: [],
    cameraUpdates: [], cameraDeletes: [], checks: [], commands: {}, devices: [], cameras: [], added: [], licence: null, gallery: undefined,
    release: null, pending: {}, agentUpdates: [], agentUpdateError: null,
  });
});

describe("Add automatically", () => {
  const fill = () => {
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Entrance box" } });
    fireEvent.change(screen.getByLabelText("IP address"), { target: { value: "192.168.1.50" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "pi" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "raspberry" } });
  };

  it("is where adding starts when the server reaches the devices", () => {
    renderPage();
    expect(screen.getByRole("tab", { name: "Add automatically" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByText("Create connection code")).not.toBeInTheDocument();
  });

  it("signs in to the device with its address and login, and follows the install", () => {
    h.start = { ok: true, value: { id: "job-1", pairing_id: "pc-1", host_key: "SHA256:abc", device: { os: "Linux", arch: "aarch64" } } };
    h.job = job({ step: "Installing the packages" });
    const { rerender } = renderPage();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Add device" }));
    expect(h.startCalls).toEqual([
      { action: "install", host: "192.168.1.50", port: 22, username: "pi", password: "raspberry", name: "Entrance box", kind: "aibox" },
    ]);
    // The password is not kept once the server has signed in with it.
    expect(screen.getByLabelText("Password")).toHaveValue("");
    const progress = screen.getByTestId("install-progress");
    expect(within(progress).getByText("Sign in to 192.168.1.50 and check it")).toBeInTheDocument();
    expect(within(progress).getByText("Installing the packages")).toBeInTheDocument();

    h.job = job({ state: "succeeded", exit_code: 0, gateway: { id: BOX, name: "Entrance box", status: "ONLINE", version: "2.1.0", last_seen_at: null } });
    rerender(
      <MemoryRouter initialEntries={["/gateway"]}>
        <GatewaysSettings />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Entrance box is online/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add its cameras" })).toBeInTheDocument();
  });

  it("says what went wrong signing in", () => {
    h.start = { ok: false, value: new ApiError("The username or password is wrong.", 422, {}) };
    renderPage();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Add device" }));
    expect(screen.getByRole("alert")).toHaveTextContent("The username or password is wrong.");
  });

  it("says so when the device kept a pairing it had", () => {
    h.start = { ok: true, value: { id: "job-1", pairing_id: "pc-1", host_key: "SHA256:abc", device: null } };
    h.job = job({ state: "succeeded", exit_code: 0, kept_pairing: true });
    renderPage();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Add device" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/192\.168\.1\.50 was already paired.*sudo ayonix-gateway unpair/);
    expect(screen.queryByText(/is online/)).not.toBeInTheDocument();
    // Ready for another try once it is unpaired: the password is asked again.
    expect(screen.getByLabelText("Password")).toBeEnabled();
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("gives the install command where the server cannot reach the devices", () => {
    h.available = { available: false, reason: "not on the devices' network" };
    renderPage();
    expect(screen.getByRole("tab", { name: "Add automatically" })).toBeDisabled();
    expect(screen.getByRole("tab", { name: "Install command" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(/not on the devices' network/)).toBeInTheDocument();
    expect(screen.getByText("Create connection code")).toBeInTheDocument();
  });
});

describe("a device and its cameras, once added", () => {
  beforeEach(() => {
    h.devices = [{
      id: BOX, tenant_id: "t1", name: "Gate box", kind: "aibox", status: "ONLINE", os: "linux", version: "2.1.0",
      last_seen_at: null, created_at: "", address: "192.168.1.50", ssh_user: "pi", ssh_port: 22, ssh_host_key: "SHA256:abc",
      capabilities: { roles: ["detection"] }, stats: {},
    }];
    h.cameras = [{ id: DOOR, tenant_id: "t1", name: "Door", gateway_id: BOX, edge_role: "detection", ip: "192.168.1.64", port: 80 }];
  });

  it("shows where the device is, and renames it in place", () => {
    renderPage();
    expect(screen.getByText(/192\.168\.1\.50/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rename Gate box" }));
    const input = screen.getByLabelText("New name for Gate box");
    fireEvent.change(input, { target: { value: "Lobby box" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(h.updates).toEqual([{ id: BOX, name: "Lobby box" }]);
  });

  it("renames, removes and checks a camera", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Rename Door" }));
    fireEvent.change(screen.getByLabelText("New name for Door"), { target: { value: "Front door" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the name" }));
    expect(h.cameraUpdates).toEqual([{ id: DOOR, name: "Front door" }]);

    fireEvent.click(screen.getByRole("button", { name: "Remove Door" }));
    expect(h.cameraDeletes).toEqual([DOOR]);

    h.commands["check-1"] = {
      status: "DONE",
      result: {
        snapshot: "data:image/jpeg;base64,AA==", width: 1920, height: 1080, codec: "H.264",
        fps: 12.5, fps_source: "stream", bitrate_kbps: 2300, connect_ms: 800, stream: "rtsp://192.168.1.64:554/live",
      },
    };
    fireEvent.click(screen.getByRole("button", { name: "Check Door" }));
    await waitFor(() => expect(h.checks).toEqual([{ gw: BOX, params: { camera_id: DOOR } }]));
    const check = await screen.findByTestId("camera-check");
    expect(within(check).getByRole("img", { name: "What the camera sees now" })).toHaveAttribute("src", "data:image/jpeg;base64,AA==");
    expect(check).toHaveTextContent("1920 × 1080 · H.264");
    expect(check).toHaveTextContent("12.5 fps");
    expect(check).toHaveTextContent("2.3 Mbit/s");
    expect(check).toHaveTextContent("0.8 s");
  });

  it("modifies only what changed", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "NVR" }));
    fireEvent.change(within(dialog).getByLabelText("IP address"), { target: { value: "192.168.1.60" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(h.updates).toEqual([{ id: BOX, kind: "nvr", address: "192.168.1.60" }]);
  });

  it("updates the agent by signing in again", () => {
    h.start = { ok: true, value: { id: "job-2", pairing_id: "pc-2", host_key: "SHA256:abc", device: null } };
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "raspberry" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Update the agent" }));
    expect(h.startCalls).toEqual([{
      action: "update", gateway_id: BOX, host: "192.168.1.50", port: 22, username: "pi", password: "raspberry",
      // Its id, made here: the console follows the job while the server signs in.
      job_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
    }]);
  });

  describe("the update's steps", () => {
    const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
    /** Each step: its words, and done, doing, failed or todo. */
    const steps = () =>
      within(screen.getByTestId("install-progress")).getAllByRole("listitem").map((li) => [
        li.children[1].children[0].textContent,
        li.getAttribute("data-state"),
      ]);
    const startUpdate = () => {
      renderPage();
      fireEvent.click(screen.getByRole("button", { name: "Modify" }));
      const dialog = screen.getByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "raspberry" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Update the agent" }));
      return dialog;
    };

    it("go: connect to the device, sign in, update, then update completed with the version it runs", () => {
      h.release = { agent: "1.0.98" };
      startUpdate();
      expect(steps()).toEqual([
        ["Connect to “Gate box”", "doing"], ["Signing in", "todo"], ["Updating", "todo"], ["Update completed", "todo"],
      ]);
      expect(within(screen.getByTestId("install-progress")).getByText("192.168.1.50")).toBeInTheDocument();
    });

    it("show each stage as the server reaches it", () => {
      h.release = { agent: "1.0.98" };
      h.job = job({ state: "signing_in", device: null });
      startUpdate();
      expect(steps()).toEqual([
        ["Connect to “Gate box”", "done"], ["Signing in", "doing"], ["Updating", "todo"], ["Update completed", "todo"],
      ]);

      h.job = job({ state: "installing", step: "Installing face processing" });
      // The next poll: any change draws the dialog again.
      fireEvent.click(screen.getByRole("radio", { name: "NVR" }));
      expect(steps()).toEqual([
        ["Connect to “Gate box”", "done"], ["Signing in", "done"], ["Updating", "doing"], ["Update completed", "todo"],
      ]);
      const progress = screen.getByTestId("install-progress");
      expect(progress).toHaveTextContent("Linux, aarch64");
      expect(progress).toHaveTextContent("Installing face processing");
    });

    it("complete once the device is back on the agent this server installs", () => {
      h.release = { agent: "1.0.98" };
      h.job = job({
        state: "succeeded", exit_code: 0, finished_at: ago(20),
        gateway: { id: BOX, name: "Gate box", status: "ONLINE", version: "1.0.98", last_seen_at: ago(25) },
      });
      startUpdate();
      expect(steps()).toEqual([
        ["Connect to “Gate box”", "done"], ["Signing in", "done"], ["Updating", "done"], ["Update completed (v1.0.98)", "done"],
      ]);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("wait for the device to restart before the update is complete", () => {
      h.release = { agent: "1.0.98" };
      h.job = job({
        state: "succeeded", exit_code: 0, finished_at: ago(5),
        gateway: { id: BOX, name: "Gate box", status: "ONLINE", version: "2.1.0", last_seen_at: ago(40) },
      });
      startUpdate();
      expect(steps()[3]).toEqual(["Update completed", "doing"]);
      expect(screen.getByTestId("install-progress")).toHaveTextContent("Waiting for Gate box to restart on the new agent");
    });

    it("say so when the device has not come back", () => {
      h.release = { agent: "1.0.98" };
      h.job = job({
        state: "succeeded", exit_code: 0, finished_at: ago(4 * 60),
        gateway: { id: BOX, name: "Gate box", status: "OFFLINE", version: "2.1.0", last_seen_at: ago(5 * 60) },
      });
      startUpdate();
      expect(steps()[3]).toEqual(["Update completed", "failed"]);
      expect(screen.getByRole("alert")).toHaveTextContent("Gate box has not reported since the update");
    });

    it("stop at signing in on a wrong password, with the reason", () => {
      h.start = { ok: false, value: new ApiError("The username or password is wrong.", 422, { failed_in: "signing_in" }) };
      startUpdate();
      expect(steps()).toEqual([
        ["Connect to “Gate box”", "done"], ["Signing in", "failed"], ["Updating", "todo"], ["Update completed", "todo"],
      ]);
      expect(screen.getByRole("alert")).toHaveTextContent("The username or password is wrong.");
    });

    it("stop at connecting when the device does not answer", () => {
      h.start = {
        ok: false,
        value: new ApiError("192.168.1.50 does not answer on port 22: check the address, that the device is on, and that SSH is on.", 422, { failed_in: "connecting" }),
      };
      startUpdate();
      expect(steps()).toEqual([
        ["Connect to “Gate box”", "failed"], ["Signing in", "todo"], ["Updating", "todo"], ["Update completed", "todo"],
      ]);
    });

    it("stop at updating when the install fails", () => {
      h.start = { ok: true, value: { id: "job-2", pairing_id: "pc-2", host_key: "SHA256:abc", device: null } };
      h.job = job({ state: "failed", failed_in: "installing", error: "No space left on the device" });
      startUpdate();
      expect(steps()).toEqual([
        ["Connect to “Gate box”", "done"], ["Signing in", "done"], ["Updating", "failed"], ["Update completed", "todo"],
      ]);
      expect(screen.getByRole("alert")).toHaveTextContent("No space left on the device");
    });
  });

  it("asks for the address, username, password and port, in that order, then updates and shows how it goes", () => {
    h.start = { ok: true, value: { id: "job-2", pairing_id: "pc-2", host_key: "SHA256:P722VzBVjxJO8T0pF0wUq4AHdJQ0VpwR/C8+WvA/bx0", device: null } };
    h.job = job({ state: "installing", step: "Installing face processing", host_key: "SHA256:P722VzBVjxJO8T0pF0wUq4AHdJQ0VpwR/C8+WvA/bx0" });
    h.devices = [{ ...(h.devices[0] as object), ssh_host_key: "SHA256:P722VzBVjxJO8T0pF0wUq4AHdJQ0VpwR/C8+WvA/bx0" }];
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));
    const dialog = screen.getByRole("dialog");
    const login = within(dialog).getByTestId("device-login");
    expect(Array.from(login.querySelectorAll("label > span")).map((x) => x.textContent)).toEqual(["IP address", "Username", "Password", "SSH port"]);
    // Neither the device's SSH key nor the long explanations.
    expect(dialog).not.toHaveTextContent("SSH key");
    expect(dialog).not.toHaveTextContent("Signs in to the device");
    expect(dialog).not.toHaveTextContent("cannot update itself yet");

    fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "raspberry" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Update the agent" }));
    // The button, then how the update goes, after the fields.
    const update = within(dialog).getByTestId("update-the-agent");
    expect(login.compareDocumentPosition(update) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(update).getByTestId("install-progress")).toHaveTextContent("Installing face processing");
    expect(dialog).not.toHaveTextContent("SSH key");
    expect(dialog).not.toHaveTextContent("later sign-ins");
  });

  it("removes the device with its cameras, or keeps them", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    let dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("checkbox", { name: /Also remove its 1 camera/ })).toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(h.removals).toEqual([{ id: BOX, removeCameras: true }]);

    h.removals = [];
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Also remove its 1 camera/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(h.removals).toEqual([{ id: BOX, removeCameras: false }]);
  });

  const SCAN = {
    status: "DONE",
    result: { devices: [{ ip: "192.168.1.64", port: 80, vendor: "Hikvision", model: "DS-2CD2143", onvif_xaddr: "http://192.168.1.64/onvif/device_service" }] },
  };

  it("configures cameras as the mockup lays it out", () => {
    h.commands["scan-1"] = SCAN;
    h.cameras = [];
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Add cameras" }));
    const dialog = screen.getByTestId("configure-cameras");
    expect(within(dialog).getByRole("heading", { name: "Configure cameras" })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Gate box");
    expect(dialog).toHaveTextContent("Online");
    expect(within(dialog).getByRole("tab", { name: "Discover cameras" })).toHaveAttribute("aria-selected", "true");
    expect(within(dialog).getByRole("tab", { name: "Add stream address" })).toHaveAttribute("aria-selected", "false");
    expect(dialog).toHaveTextContent("1 camera found");
    // What the device has said it can do, and why not the rest.
    const modes = within(dialog).getByRole("radiogroup", { name: "Face processing mode" });
    expect(within(modes).getByRole("radio", { name: "Face detection" })).toBeChecked();
    expect(within(modes).getByText("Available")).toBeInTheDocument();
    expect(within(modes).queryByText("Capability unconfirmed")).toBeNull();
    expect(within(modes).getAllByText("Off")).toHaveLength(2);
    expect(within(modes).getByRole("radio", { name: "Face recognition" })).toBeDisabled();
    expect(within(modes).getByTestId("mode-extraction")).toHaveTextContent("The server has no face engine for devices yet");
    expect(within(dialog).getByTestId("selected-count")).toHaveTextContent("0 cameras selected");
    expect(within(dialog).getByRole("button", { name: /^Add cameras$/ })).toBeDisabled();
  });

  it("checks new cameras with their login, then adds them with the chosen mode", async () => {
    h.commands["scan-1"] = SCAN;
    h.cameras = [];
    h.devices = [{ ...(h.devices[0] as object), version: "1.0.96", capabilities: {
      roles: ["detection", "extraction", "recognition"],
      engine: { state: "available", builtin: true, model_version: "arcface-v1.0" },
    } }];
    h.gallery = { faces: 1058, recognition_limit: 1_000_000, recognition_allowed: true, recognition_reason: null,
      engines: ["ayonix-frs-003", "arcface-v1.0"], device_engine: "arcface-v1.0", device_templates: { photos: 1058, missing: 0, unreadable: 0 } };
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Add cameras" }));
    const dialog = screen.getByTestId("configure-cameras");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Add 192.168.1.64" }));
    fireEvent.change(within(dialog).getByLabelText("Camera username"), { target: { value: "admin" } });
    fireEvent.change(within(dialog).getByLabelText("Camera password"), { target: { value: "pw" } });
    expect(within(dialog).getByTestId("selected-count")).toHaveTextContent("1 camera selected");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Check 1 camera" }));
    });
    expect(h.checks).toEqual([{
      gw: BOX,
      params: {
        ip: "192.168.1.64", port: 80, vendor: "Hikvision", model: "DS-2CD2143",
        xaddr: "http://192.168.1.64/onvif/device_service", username: "admin", password: "pw",
      },
    }]);
    h.commands["check-1"] = { status: "DONE", result: { snapshot: "data:image/jpeg;base64,AA==", width: 2560, height: 1440, fps: 20 } };
    // The device answered: the next poll brings the snapshot.
    fireEvent.change(within(dialog).getByLabelText("Name for 192.168.1.64"), { target: { value: "Gate camera" } });
    expect(await within(dialog).findByTestId("camera-check")).toHaveTextContent("2560 × 1440");
    expect(await within(dialog).findByRole("button", { name: "Check again" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("radio", { name: "Face recognition" }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: /^Add cameras$/ }));
    });
    expect(h.added).toEqual([expect.objectContaining({
      name: "Gate camera", gateway_id: BOX, edge_role: "recognition", ip: "192.168.1.64", username: "admin", password: "pw",
    })]);
  });

  it("runs feature extraction and recognition on a device with its own engine; recognition is off above a million faces", () => {
    h.commands["scan-1"] = SCAN;
    h.cameras = [];
    h.devices = [{ ...(h.devices[0] as object), version: "1.0.96", capabilities: {
      roles: ["detection", "extraction", "recognition"],
      engine: { state: "available", builtin: true, model_version: "arcface-v1.0" },
    } }];
    h.gallery = { faces: 1_000_001, recognition_limit: 1_000_000, recognition_allowed: false,
      recognition_reason: "the face database has 1,000,001 faces, more than the 1,000,000 a device can hold; the server matches them instead",
      engines: ["ayonix-frs-003", "arcface-v1.0"], device_engine: "arcface-v1.0" };
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Add cameras" }));
    const modes = within(screen.getByTestId("configure-cameras")).getByRole("radiogroup", { name: "Face processing mode" });
    expect(within(modes).getByRole("radio", { name: "Face feature extraction" })).toBeEnabled();
    expect(within(modes).getByTestId("mode-extraction")).toHaveTextContent("the device fetches its face engine from the server (about 190 MB)");
    expect(within(modes).getByRole("radio", { name: "Face recognition" })).toBeDisabled();
    expect(within(modes).getByTestId("mode-recognition")).toHaveTextContent(
      "Off: The face database has 1,000,001 faces, more than the 1,000,000 a device can hold; the server matches them instead.");
    fireEvent.click(within(modes).getByRole("radio", { name: "Face feature extraction" }));
    expect(within(modes).getByRole("radio", { name: "Face feature extraction" })).toBeChecked();
  });

  it("tells a device with an old agent to update it for the modes that run on the device", () => {
    h.commands["scan-1"] = SCAN;
    h.devices = [{ ...(h.devices[0] as object), version: "1.0.95", capabilities: { roles: ["detection"], engine: { state: "none" } } }];
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Add cameras" }));
    const modes = within(screen.getByTestId("configure-cameras")).getByRole("radiogroup", { name: "Face processing mode" });
    expect(within(modes).getByTestId("mode-recognition")).toHaveTextContent(
      "This device's agent (1.0.95) has no face engine of its own: update the agent (Modify → Update the agent)");
  });

  it("adds a camera by its stream address", async () => {
    h.commands["scan-1"] = SCAN;
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Add cameras" }));
    const dialog = screen.getByTestId("configure-cameras");
    fireEvent.click(within(dialog).getByRole("tab", { name: "Add stream address" }));
    fireEvent.change(within(dialog).getByPlaceholderText("e.g. Lobby entrance"), { target: { value: "Lobby" } });
    fireEvent.change(within(dialog).getByPlaceholderText(/rtsp:\/\//), { target: { value: "rtsp://192.168.1.70/live" } });
    expect(within(dialog).getByTestId("selected-count")).toHaveTextContent("1 stream address");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Add camera" }));
    });
    expect(h.added).toEqual([{ name: "Lobby", gateway_id: BOX, edge_role: "detection", rtsp_url: "rtsp://192.168.1.70/live" }]);
  });

  it("adds no more cameras than the licence allows", () => {
    h.commands["scan-1"] = SCAN;
    h.cameras = [];
    h.licence = { cameras: { used: 16, max: 16 } };
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Add cameras" }));
    const dialog = screen.getByTestId("configure-cameras");
    expect(within(dialog).getByTestId("selected-count")).toHaveTextContent("0 more allowed by the licence");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Add 192.168.1.64" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("The licence allows 16 cameras and all are in use");
    expect(within(dialog).getByRole("button", { name: /^Add cameras$/ })).toBeDisabled();
  });

  describe("the camera's stream", () => {
    const MAIN = "rtsp://192.168.1.64:554/Streaming/Channels/101?transportmode=unicast&profile=Profile_1";
    const SUB = "rtsp://192.168.1.64:554/Streaming/Channels/102?transportmode=unicast&profile=Profile_2";
    const STREAMS = [
      { token: "Profile_1", name: "mainStream", codec: "H.264", width: 3840, height: 2160, fps: 25, bitrate_kbps: 8192, stream: MAIN, default: true },
      { token: "Profile_2", name: "subStream", codec: "H.264", width: 640, height: 360, fps: 15, bitrate_kbps: 512, stream: SUB, default: false },
    ];
    const SHOT = { snapshot: "data:image/jpeg;base64,AA==", codec: "H.264" };

    /** The dialog with the camera picked, its login in, and its check asked for. */
    async function checking(version?: string) {
      h.commands["scan-1"] = SCAN;
      h.cameras = [];
      if (version) h.devices = [{ ...(h.devices[0] as object), version }];
      renderPage();
      fireEvent.click(screen.getByRole("button", { name: "Add cameras" }));
      const dialog = screen.getByTestId("configure-cameras");
      fireEvent.click(within(dialog).getByRole("checkbox", { name: "Add 192.168.1.64" }));
      fireEvent.change(within(dialog).getByLabelText("Camera username"), { target: { value: "admin" } });
      fireEvent.change(within(dialog).getByLabelText("Camera password"), { target: { value: "pw" } });
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Check 1 camera" }));
      });
      return dialog;
    }
    /** A poll: the device's answers so far are read again. */
    let polls = 0;
    const poll = (dialog: HTMLElement) =>
      fireEvent.change(within(dialog).getByLabelText("Name for 192.168.1.64"), { target: { value: `Gate camera ${++polls}` } });

    it("is chosen from the streams the check lists, checked again, and kept when the camera is added", async () => {
      const dialog = await checking();
      h.commands["check-1"] = { status: "DONE", result: { ...SHOT, width: 3840, height: 2160, stream: MAIN, streams: STREAMS } };
      poll(dialog);
      const picker = await within(dialog).findByRole("group", { name: "Stream for 192.168.1.64" });
      expect(within(picker).getByRole("radio", { name: /Main stream/ })).toBeChecked();
      expect(picker).toHaveTextContent("Main stream3840 × 2160 · H.264 · 25 fps · 8.2 Mbit/s");
      expect(picker).toHaveTextContent("Sub stream640 × 360 · H.264 · 15 fps · 512 kbit/s");

      await act(async () => {
        fireEvent.click(within(picker).getByRole("radio", { name: /Sub stream/ }));
      });
      // The chosen stream is checked by its address, with the login.
      expect(h.checks[1]).toEqual({ gw: BOX, params: expect.objectContaining({ rtsp_url: SUB, username: "admin", password: "pw" }) });
      h.commands["check-2"] = { status: "DONE", result: { ...SHOT, width: 640, height: 360, stream: SUB } };
      poll(dialog);
      expect(await within(dialog).findByTestId("camera-check")).toHaveTextContent("640 × 360");
      expect(within(dialog).getByRole("radio", { name: /Sub stream/ })).toBeChecked();

      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: /^Add cameras$/ }));
      });
      expect(h.added).toEqual([expect.objectContaining({ ip: "192.168.1.64", rtsp_url: SUB, username: "admin", password: "pw" })]);
    });

    it("is the device's default unless another is chosen", async () => {
      const dialog = await checking();
      h.commands["check-1"] = { status: "DONE", result: { ...SHOT, width: 3840, height: 2160, stream: MAIN, streams: STREAMS } };
      poll(dialog);
      const picker = await within(dialog).findByRole("group", { name: "Stream for 192.168.1.64" });
      await act(async () => {
        fireEvent.click(within(picker).getByRole("radio", { name: /Sub stream/ }));
      });
      await act(async () => {
        fireEvent.click(within(picker).getByRole("radio", { name: /Main stream/ }));
      });
      // Back on the default: checked as the device would run it, with its streams listed again.
      expect(h.checks[2].params).not.toHaveProperty("rtsp_url");
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: /^Add cameras$/ }));
      });
      expect(h.added).toHaveLength(1);
      expect(h.added[0]).not.toHaveProperty("rtsp_url");
    });

    it("can still be chosen when the default stream gives no picture", async () => {
      const dialog = await checking();
      h.commands["check-1"] = {
        status: "ERROR", error: "The camera's stream opened but sent no picture", result: { stream: MAIN, streams: STREAMS },
      };
      poll(dialog);
      expect(await within(dialog).findByRole("alert")).toHaveTextContent("sent no picture");
      const picker = within(dialog).getByRole("group", { name: "Stream for 192.168.1.64" });
      await act(async () => {
        fireEvent.click(within(picker).getByRole("radio", { name: /Sub stream/ }));
      });
      expect(h.checks[1].params).toEqual(expect.objectContaining({ rtsp_url: SUB }));
    });

    it("lists each stream once, under a plain name", async () => {
      const dialog = await checking();
      const twin = { ...STREAMS[0], token: "hdwitnessP", name: "hdwitnessP", stream: MAIN.replace("Profile_1", "hdwitnessP") };
      h.commands["check-1"] = { status: "DONE", result: { ...SHOT, width: 3840, height: 2160, stream: MAIN, streams: [...STREAMS, twin] } };
      poll(dialog);
      const picker = await within(dialog).findByRole("group", { name: "Stream for 192.168.1.64" });
      expect(within(picker).getAllByRole("radio")).toHaveLength(2);
      expect(picker).not.toHaveTextContent("hdwitness");
    });

    it("needs an agent that lists streams: an older one says to update it", async () => {
      const dialog = await checking("1.0.99");
      h.commands["check-1"] = { status: "DONE", result: { ...SHOT, width: 3840, height: 2160, stream: MAIN } };
      poll(dialog);
      expect(await within(dialog).findByText(/update Gate box's agent: Modify → Update the agent/)).toBeInTheDocument();
      expect(within(dialog).queryByRole("group", { name: /Stream for/ })).toBeNull();
    });
  });
});

describe("the update icon of a connected device", () => {
  const device = (over: Record<string, unknown> = {}) => ({
    id: BOX, tenant_id: "t1", name: "Gate box", kind: "aibox", status: "ONLINE", os: "linux", version: "1.0.96",
    last_seen_at: null, created_at: "", address: "192.168.1.50", ssh_user: "pi", ssh_port: 22, ssh_host_key: "SHA256:abc",
    capabilities: { roles: ["detection"], self_update: true }, stats: {}, ...over,
  });
  const renderAt = (url: string) =>
    render(
      <MemoryRouter initialEntries={[url]}>
        <GatewaysSettings />
      </MemoryRouter>,
    );
  beforeEach(() => {
    h.release = { agent: "1.0.97" };
  });

  it("shows when the server has a newer agent, and one click updates the device", () => {
    h.devices = [device()];
    renderPage();
    const button = screen.getByRole("button", { name: "Update Gate box to agent 1.0.97" });
    expect(button).toHaveTextContent("Update to 1.0.97");
    expect(button).toHaveAttribute("title", expect.stringContaining("agent 1.0.96 → 1.0.97"));
    fireEvent.click(button);
    expect(h.agentUpdates).toEqual([{ id: BOX, version: "1.0.97" }]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("is not there for a device that is up to date or not connected", () => {
    h.devices = [device({ version: "1.0.97" })];
    const { unmount } = renderPage();
    expect(screen.queryByTestId(`agent-update-${BOX}`)).not.toBeInTheDocument();
    unmount();
    h.devices = [device({ status: "OFFLINE" })];
    renderPage();
    expect(screen.queryByTestId(`agent-update-${BOX}`)).not.toBeInTheDocument();
  });

  it("is not there when the server does not say which agent it has", () => {
    h.release = null;
    h.devices = [device()];
    renderPage();
    expect(screen.queryByTestId(`agent-update-${BOX}`)).not.toBeInTheDocument();
  });

  it("turns while the device updates, and cannot be clicked twice", () => {
    h.devices = [device({ stats: { update: { state: "running", detail: "Installing the new agent", at: new Date().toISOString() } } })];
    renderPage();
    const status = screen.getByRole("status", { name: "Updating Gate box to agent 1.0.97" });
    expect(status).toHaveTextContent("Updating to 1.0.97…");
    expect(status).toHaveAttribute("title", expect.stringContaining("Installing the new agent"));
    expect(screen.queryByRole("button", { name: /Update Gate box/ })).not.toBeInTheDocument();
  });

  it("turns from the click until the device reports", () => {
    h.devices = [device()];
    h.pending = { [BOX]: Date.now() };
    renderPage();
    expect(screen.getByRole("status", { name: "Updating Gate box to agent 1.0.97" })).toBeInTheDocument();
  });

  it("says why the last update failed, and tries again", () => {
    h.devices = [device({ stats: { update: { state: "failed", detail: "Could not download the agent", at: new Date().toISOString() } } })];
    renderPage();
    const button = screen.getByRole("button", { name: "Try the update of Gate box again" });
    expect(button).toHaveTextContent("Update again");
    expect(button).toHaveAttribute("title", expect.stringContaining("Could not download the agent"));
    fireEvent.click(button);
    expect(h.agentUpdates).toHaveLength(1);
  });

  it("opens Modify to update, once with the password, an agent that cannot update itself", () => {
    h.devices = [device({ version: "1.0.95", capabilities: { roles: ["detection"] } })];
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Update Gate box to agent 1.0.97" }));
    expect(h.agentUpdates).toEqual([]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Update the agent" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Password")).toHaveFocus();
  });

  it("opens Modify the same way when the server says the agent needs its password", () => {
    h.devices = [device()];
    h.agentUpdateError = new ApiError("Gate box's agent cannot update itself yet", 409, { needs_password: true });
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Update Gate box to agent 1.0.97" }));
    expect(within(screen.getByRole("dialog")).getByLabelText("Password")).toHaveFocus();
  });

  it("opens Modify for the update when another page sent the device here", async () => {
    // jsdom does not scroll.
    Element.prototype.scrollIntoView = vi.fn();
    h.devices = [device({ version: "1.0.95", capabilities: { roles: ["detection"] } })];
    renderAt(`/gateway?device=${BOX}&update=1`);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Password")).toHaveFocus();
  });
});

describe("words for jobs and checks", () => {
  it("says where a job is, and where it stopped", () => {
    expect(jobProgress({ job: undefined, startError: null })).toEqual({ stage: 0, failed: false });
    expect(jobProgress({ job: job({ state: "connecting" }), startError: null })).toEqual({ stage: 0, failed: false });
    expect(jobProgress({ job: job({ state: "checking" }), startError: null })).toEqual({ stage: 1, failed: false });
    // The server answered that it signed in: the job view may lag behind.
    expect(jobProgress({ job: job({ state: "checking" }), signedIn: true, startError: null })).toEqual({ stage: 2, failed: false });
    expect(jobProgress({ job: job({ state: "succeeded" }), startError: null })).toEqual({ stage: 3, failed: false });
    expect(jobProgress({ job: null, startError: "No", failedIn: "checking" })).toEqual({ stage: 1, failed: true });
    expect(jobProgress({ job: job({ state: "failed", failed_in: "installing" }), startError: null })).toEqual({ stage: 2, failed: true });
    // A server that does not say where: by the refusal's words.
    expect(jobProgress({ job: null, startError: "The username or password is wrong." })).toEqual({ stage: 1, failed: true });
    expect(jobProgress({ job: null, startError: "Nothing answers SSH at 10.0.0.9:22: turn on SSH on the device" })).toEqual({ stage: 0, failed: true });
  });

  it("an update's device is back once it runs the new agent, or has been heard from since the update", () => {
    const done = (version: string, seen: string, status = "ONLINE") =>
      job({ state: "succeeded", finished_at: "2026-12-18T10:00:00Z", gateway: { id: BOX, name: "Gate box", status, version, last_seen_at: seen } });
    expect(updatedDeviceBack(done("1.0.98", "2026-12-18T09:59:58Z"), "1.0.98")).toBe(true);
    expect(updatedDeviceBack(done("1.0.97", "2026-12-18T09:59:58Z"), "1.0.98")).toBe(false);
    expect(updatedDeviceBack(done("1.0.97", "2026-12-18T10:00:20Z"), null)).toBe(true);
    expect(updatedDeviceBack(done("1.0.98", "2026-12-18T10:00:20Z", "OFFLINE"), "1.0.98")).toBe(false);
    expect(updatedDeviceBack(job({ state: "installing" }), "1.0.98")).toBe(false);
  });

  it("an install is done once its device is online; an update or removal once it ends", () => {
    expect(installOutcome("install", job({ state: "succeeded" }), null)).toBe("running");
    expect(installOutcome("install", job({ state: "succeeded", gateway: { id: BOX, name: "x", status: "ONLINE", version: null, last_seen_at: null } }), null)).toBe("done");
    expect(installOutcome("update", job({ state: "succeeded" }), null)).toBe("done");
    expect(installOutcome("uninstall", job({ state: "failed" }), null)).toBe("failed");
    expect(installOutcome("install", undefined, "wrong password")).toBe("failed");
    expect(installOutcome("install", job({ state: "succeeded", kept_pairing: true }), null)).toBe("failed");
  });

  it("says a frame rate the device could only decode, and the camera's own setting", () => {
    expect(describeProbe({ fps: 8.2, fps_source: "decoded", declared_fps: 25 })).toEqual([
      { label: "Frame rate", value: "8.2 fps (set to 25), as the device reads it" },
    ]);
    expect(describeProbe({ bitrate_kbps: 640 })).toEqual([{ label: "Bitrate", value: "640 kbit/s" }]);
  });

  it("tells an old agent to update", () => {
    expect(checkError({ status: "ERROR", error: "Unknown command type: CAMERA_PROBE" } as never)).toMatch(/too old.*Update the agent/);
  });
});

describe("a camera's streams in words", () => {
  it("are named as the camera names them, made plain where it says which they are", () => {
    expect(streamLabel({ name: "mainStream" })).toBe("Main stream");
    expect(streamLabel({ name: "subStream" })).toBe("Sub stream");
    expect(streamLabel({ name: "thirdStream" })).toBe("Third stream");
    expect(streamLabel({ name: "secondStream" })).toBe("Second stream");
    expect(streamLabel({ name: "MediaProfile_Channel1_SubStream1" })).toBe("Sub stream");
    expect(streamLabel({ name: "MediaProfile00001" })).toBe("MediaProfile00001");
  });

  it("say what they give, as far as the camera said", () => {
    expect(describeStream({ name: "x", stream: "rtsp://a/1", width: 3840, height: 2160, codec: "H.265", fps: 25, bitrate_kbps: 6144 }))
      .toBe("3840 × 2160 · H.265 · 25 fps · 6.1 Mbit/s");
    expect(describeStream({ name: "Sub stream", stream: "rtsp://a/2" })).toBe("");
  });

  it("are listed once: profiles a video system added to the camera, on its own streams, are left out", () => {
    // As a camera with HD Witness profiles lists them (fictional address).
    const at = (ch: number, profile: string) => `rtsp://192.0.2.10:554/Streaming/Channels/${ch}?transportmode=unicast&profile=${profile}`;
    const s = (name: string, ch: number, w: number, h: number, fps: number, dflt = false) =>
      ({ name, stream: at(ch, name), width: w, height: h, codec: "H.264", fps, default: dflt });
    const listed = distinctStreams([
      s("mainStream", 101, 3840, 2160, 23, true), s("secondStream", 102, 720, 480, 7), s("thirdStream", 103, 720, 480, 7),
      s("hdwitnessS", 102, 720, 480, 7), s("hdwitnessP", 101, 3840, 2160, 23, true),
    ]);
    expect(listed.map((x) => [x.name, x.default])).toEqual([["mainStream", true], ["secondStream", false], ["thirdStream", false]]);
    // A twin that was the default makes the stream kept the default.
    expect(distinctStreams([s("mainStream", 101, 3840, 2160, 23), s("hdwitnessP", 101, 3840, 2160, 23, true)])[0].default).toBe(true);
  });

  it("are not merged when they differ: a maker's main and sub stream, or one profile's other picture", () => {
    const dahua = (subtype: number, w: number, h: number) =>
      ({ name: `MediaProfile0000${subtype}`, stream: `rtsp://192.0.2.11:554/cam/realmonitor?channel=1&subtype=${subtype}&unicast=true`, width: w, height: h, codec: "H.264", fps: 15 });
    expect(distinctStreams([dahua(0, 2560, 1440), dahua(1, 640, 480)])).toHaveLength(2);
    const axis = (profile: string, w: number, h: number) =>
      ({ name: profile, stream: `rtsp://192.0.2.12/onvif-media/media.amp?profile=${profile}`, width: w, height: h, codec: "H.264", fps: 25 });
    expect(distinctStreams([axis("profile_1_h264", 1920, 1080), axis("profile_2_h264", 640, 360)])).toHaveLength(2);
  });

  it("are known by their address, as the device knows them", () => {
    expect(sameStream("rtsp://192.168.1.64:554/Streaming/Channels/101", "rtsp://192.168.1.64/Streaming/Channels/101?transportmode=unicast")).toBe(true);
    expect(sameStream("rtsp://10.0.0.5/cam/realmonitor?channel=1&subtype=0", "rtsp://10.0.0.5/cam/realmonitor?channel=1&subtype=1")).toBe(false);
    expect(sameStream("rtsp://10.0.0.5:8554/live", "rtsp://10.0.0.5/live")).toBe(false);
    expect(sameStream(null, "rtsp://10.0.0.5/live")).toBe(false);
  });
});
