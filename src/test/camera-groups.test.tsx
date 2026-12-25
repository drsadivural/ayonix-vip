/**
 * Cameras: the list by camera says on each camera which device manages it;
 * by gateway it puts each camera under its device (an NVR's channels under
 * the NVR); the choice is remembered. Live view has a Back button, and
 * Escape and the browser's Back return to the cameras as well.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CameraRow } from "@/hooks/useCameras";
import type { Gateway } from "@/hooks/useGateways";

const h = vi.hoisted(() => ({
  devices: [] as unknown[],
  cameras: [] as unknown[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: () => Promise.resolve({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: () => ({ select: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }) }),
    channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
    removeChannel: () => {},
  },
}));
vi.mock("@/contexts/TenantContext", () => ({ useTenant: () => ({ currentTenant: { id: "t1" } }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasPermission: () => true }) }));
vi.mock("@/hooks/useGateways", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useGateways")>();
  return {
    ...real,
    useGateways: () => ({ data: h.devices, isLoading: false }),
    useCreateCommand: () => ({ isPending: false, mutateAsync: vi.fn() }),
    usePollCommand: () => ({ data: undefined }),
  };
});
vi.mock("@/hooks/useCameras", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useCameras")>();
  return {
    ...real,
    useCameras: () => ({ data: h.cameras, isLoading: false }),
    useAddCamera: () => ({ isPending: false, mutateAsync: vi.fn() }),
    useDeleteCamera: () => ({ mutate: vi.fn() }),
  };
});
vi.mock("@/hooks/useCameraThumbnails", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/useCameraThumbnails")>();
  return { ...real, useCameraThumbnails: () => ({}) };
});
// The players open sockets; what plays is not what these tests are about.
vi.mock("@/components/cameras/RelayPlayer", () => ({ RelayPlayer: ({ cam }: { cam: { name: string } }) => <div>playing {cam.name}</div> }));
vi.mock("@/components/cameras/CameraFaces", () => ({ CameraFaces: () => null }));

import Cameras from "@/pages/Cameras";
import { LiveGrid } from "@/components/cameras/LiveGrid";
import { I18nProvider } from "@/contexts/I18nContext";
import {
  CAMERA_GROUPING_KEY, SERVER_SECTION, actionGatewayId, camerasIn, flatCameras, gatewayScopes, groupByDevice, managers,
  readGrouping, saveGrouping, sectionsIn,
} from "@/lib/cameraGroups";

const BOX = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GW = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const GONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const device = (id: string, name: string, extra: Partial<Gateway> = {}): Gateway => ({
  id, tenant_id: "t1", name, os: "linux", version: "1.0.100", status: "ONLINE", last_seen_at: null,
  created_at: "2026-12-01T00:00:00Z", kind: "aibox", ...extra,
});

const camera = (id: string, name: string, extra: Partial<CameraRow> = {}): CameraRow => ({
  id, tenant_id: "t1", name, type: "RTSP", ip: "192.0.2.10", port: 554, onvif_username: null, onvif_password: null,
  rtsp_url: null, status: "ONLINE", resolution: null, fps: null, last_seen_at: new Date().toISOString(), gateway_id: null,
  xaddr: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...extra,
});

const DEVICES = [
  device(BOX, "Lobby AI box"),
  device(GW, "Annex gateway", { kind: "gateway", status: "OFFLINE" }),
  device(GONE, "Old box", { status: "REVOKED" }),
];
const CAMERAS = [
  camera("c-door", "Front door", { gateway_id: BOX, edge_role: "recognition" }),
  camera("c-nvr", "Recorder", { kind: "NVR", gateway_id: BOX, vendor: "hikvision" }),
  camera("c-ch10", "Recorder CH 10", { parent_camera_id: "c-nvr", channel_number: 10, gateway_id: BOX }),
  // A channel the device did not stamp: it goes with its NVR all the same.
  camera("c-ch2", "Recorder CH 2", { parent_camera_id: "c-nvr", channel_number: 2 }),
  camera("c-web", "Desk webcam", { type: "WEBCAM" }),
  camera("c-old", "Car park", { gateway_id: GONE }),
  // Its NVR is not in the list: it is listed as a camera of its own.
  camera("c-orphan", "Loading bay", { parent_camera_id: "c-missing", gateway_id: GW }),
];

describe("the cameras under their devices", () => {
  it("are the server's first, then every device by name, revoked ones left out", () => {
    const sections = groupByDevice(DEVICES, CAMERAS);
    expect(sections.map((s) => s.name)).toEqual(["Server", "Annex gateway", "Lobby AI box"]);
    const [server, annex, lobby] = sections;
    expect(server.id).toBe(SERVER_SECTION);
    // A webcam, and a camera whose device was revoked.
    expect(server.set.cameras.map((c) => c.name)).toEqual(["Car park", "Desk webcam"]);
    expect(annex.set.cameras.map((c) => c.name)).toEqual(["Loading bay"]);
    expect(lobby.set.cameras.map((c) => c.name)).toEqual(["Front door"]);
    expect(lobby.set.nvrs).toHaveLength(1);
    expect(lobby.set.nvrs[0].channels.map((c) => c.name)).toEqual(["Recorder CH 2", "Recorder CH 10"]);
    // The NVR is not counted as a camera; its channels are.
    expect(lobby.count).toBe(3);
  });

  it("list a device with no cameras yet, and no server when it reads none", () => {
    const sections = groupByDevice([device(BOX, "Lobby AI box"), device(GW, "Annex gateway")], [
      camera("c-door", "Front door", { gateway_id: BOX }),
    ]);
    expect(sections.map((s) => [s.name, s.count])).toEqual([["Annex gateway", 0], ["Lobby AI box", 1]]);
  });
});

describe("the gateway chosen at the top", () => {
  it("offers the server's own cameras, then every device, offline ones too", () => {
    expect(gatewayScopes(groupByDevice(DEVICES, CAMERAS))).toEqual([
      { id: SERVER_SECTION, name: "Server", online: true },
      { id: GW, name: "Annex gateway", online: false },
      { id: BOX, name: "Lobby AI box", online: true },
    ]);
  });

  it("shows only its cameras, an NVR's channels with the NVR", () => {
    const ids = (scope: string) => camerasIn(scope, DEVICES, CAMERAS).map((c) => c.id).sort();
    expect(ids("")).toHaveLength(CAMERAS.length);
    expect(ids(BOX)).toEqual(["c-ch10", "c-ch2", "c-door", "c-nvr"]);
    expect(ids(GW)).toEqual(["c-orphan"]);
    // A webcam, and a camera whose device was revoked, are the server's.
    expect(ids(SERVER_SECTION)).toEqual(["c-old", "c-web"]);
    const sections = groupByDevice(DEVICES, CAMERAS);
    expect(sectionsIn("", sections)).toHaveLength(3);
    expect(sectionsIn(GW, sections).map((s) => s.name)).toEqual(["Annex gateway"]);
  });

  it("runs the scans when it is online, none when offline, the first online otherwise", () => {
    const online = [{ id: BOX }];
    expect(actionGatewayId(BOX, online)).toBe(BOX);
    expect(actionGatewayId(GW, online)).toBe("");
    expect(actionGatewayId("", online)).toBe(BOX);
    expect(actionGatewayId(SERVER_SECTION, online)).toBe(BOX);
    expect(actionGatewayId("", [])).toBe("");
  });
});

describe("which device manages a camera", () => {
  it("is its device, its NVR's device for a channel, or the server", () => {
    const m = managers(DEVICES, CAMERAS);
    expect(m.get("c-door")?.device?.name).toBe("Lobby AI box");
    expect(m.get("c-ch2")?.device?.name).toBe("Lobby AI box");
    expect(m.get("c-ch2")?.nvr?.name).toBe("Recorder");
    expect(m.get("c-web")?.device).toBeNull();
    expect(m.get("c-old")?.device).toBeNull();
    expect(m.get("c-orphan")).toEqual({ device: expect.objectContaining({ name: "Annex gateway" }), nvr: null });
  });

  it("is asked of cameras, not of NVRs, in one list by name", () => {
    expect(flatCameras(CAMERAS).map((c) => c.name)).toEqual([
      "Car park", "Desk webcam", "Front door", "Loading bay", "Recorder CH 2", "Recorder CH 10",
    ]);
  });
});

describe("the list's grouping", () => {
  afterEach(() => localStorage.removeItem(CAMERA_GROUPING_KEY));

  it("is by camera at first, and as last chosen after that", () => {
    expect(readGrouping()).toBe("cameras");
    saveGrouping("gateways");
    expect(readGrouping()).toBe("gateways");
    localStorage.setItem(CAMERA_GROUPING_KEY, "nonsense");
    expect(readGrouping()).toBe("cameras");
  });

  it("is by camera when the browser keeps nothing", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    expect(readGrouping()).toBe("cameras");
    expect(() => saveGrouping("gateways")).not.toThrow();
    get.mockRestore();
    set.mockRestore();
  });
});

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{loc.pathname + loc.search}</output>;
}

function renderPage(path = "/cameras") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider>
        <MemoryRouter initialEntries={["/", path]} initialIndex={1}>
          <Cameras />
          <Where />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("the Cameras page", () => {
  beforeEach(() => {
    h.devices = DEVICES;
    h.cameras = CAMERAS;
    localStorage.removeItem(CAMERA_GROUPING_KEY);
  });

  it("says on each camera which device manages it", () => {
    renderPage();
    expect(screen.getByRole("button", { name: "Cameras", pressed: true })).toBeInTheDocument();
    const door = screen.getByRole("button", { name: "Front door" });
    expect(within(door).getByText("Managed by")).toBeInTheDocument();
    expect(within(door).getByText("Lobby AI box")).toBeInTheDocument();
    const channel = screen.getByRole("button", { name: "Recorder CH 2" });
    expect(within(channel).getByText("Lobby AI box")).toBeInTheDocument();
    expect(within(channel).getByText("NVR")).toBeInTheDocument();
    expect(within(channel).getByText("Recorder")).toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: "Desk webcam" })).getByText("Server")).toBeInTheDocument();
    // The NVR itself is not a camera in this list.
    expect(screen.queryByRole("button", { name: "Recorder" })).not.toBeInTheDocument();
  });

  it("puts the cameras under their devices, and remembers it", () => {
    const first = renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Gateways" }));
    expect(screen.getByRole("button", { name: "Gateways", pressed: true })).toBeInTheDocument();
    expect(localStorage.getItem(CAMERA_GROUPING_KEY)).toBe("gateways");

    const lobby = screen.getByRole("region", { name: "Lobby AI box" });
    expect(within(lobby).getByText("3 cameras")).toBeInTheDocument();
    expect(within(lobby).getByRole("button", { name: "Front door" })).toBeInTheDocument();
    expect(within(lobby).getByText("Recorder")).toBeInTheDocument();
    expect(within(lobby).getByRole("button", { name: "Recorder CH 10" })).toBeInTheDocument();
    // No "Managed by" under a device: the device says it.
    expect(within(lobby).queryByText("Managed by")).not.toBeInTheDocument();

    const annex = screen.getByRole("region", { name: "Annex gateway" });
    expect(within(annex).getByText("1 camera")).toBeInTheDocument();
    expect(within(annex).getByText("Offline")).toBeInTheDocument();
    const server = screen.getByRole("region", { name: "Server" });
    expect(within(server).getByRole("button", { name: "Desk webcam" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Old box" })).not.toBeInTheDocument();

    // A device closes and opens again.
    fireEvent.click(within(lobby).getByRole("button", { expanded: true, name: /Lobby AI box/ }));
    expect(within(lobby).queryByRole("button", { name: "Front door" })).not.toBeInTheDocument();
    fireEvent.click(within(lobby).getByRole("button", { expanded: false, name: /Lobby AI box/ }));
    expect(within(lobby).getByRole("button", { name: "Front door" })).toBeInTheDocument();

    first.unmount();
    renderPage();
    expect(screen.getByRole("button", { name: "Gateways", pressed: true })).toBeInTheDocument();
  });

  it("lists only the chosen gateway's cameras, and scans with it", () => {
    renderPage();
    const choose = (value: string) =>
      fireEvent.change(screen.getByRole("combobox", { name: "Gateway" }), { target: { value } });
    const scan = () => screen.getByRole("button", { name: /Auto-Scan/ });
    // The camera tiles listed, by their names (one look at the page, not a
    // role query per camera: those compute every button's name each time).
    const names = ["Front door", "Recorder CH 2", "Recorder CH 10", "Desk webcam", "Loading bay", "Car park"];
    const listed = () => {
      const shown = new Set(Array.from(document.querySelectorAll("[aria-label]"), (el) => el.getAttribute("aria-label")));
      return names.filter((name) => shown.has(name));
    };

    // Every camera at first; the scans run on the online device.
    expect((screen.getByRole("combobox", { name: "Gateway" }) as HTMLSelectElement).value).toBe("");
    expect(listed()).toHaveLength(6);
    expect(scan().getAttribute("title")).toBe("Runs on Lobby AI box");

    choose(BOX);
    expect(listed()).toEqual(["Front door", "Recorder CH 2", "Recorder CH 10"]);
    expect(screen.getByText(/of 3/)).toBeInTheDocument();
    expect(scan()).not.toBeDisabled();
    expect(scan().getAttribute("title")).toBe("Runs on Lobby AI box");

    // An offline gateway: its cameras, but nothing can be run on it.
    choose(GW);
    expect(listed()).toEqual(["Loading bay"]);
    expect(scan()).toBeDisabled();
    expect(scan().getAttribute("title")).toBe("Annex gateway is offline: choose an online gateway");

    choose(SERVER_SECTION);
    expect(listed()).toEqual(["Desk webcam", "Car park"]);

    choose("");
    expect(listed()).toHaveLength(6);
  });

  it("shows only the chosen gateway's section, by gateway, and its cameras in live view", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Gateways" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Gateway" }), { target: { value: BOX } });
    expect(screen.getByRole("region", { name: "Lobby AI box" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Annex gateway" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Server" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Live View/ }));
    const live = screen.getByRole("dialog", { name: "Live View" });
    expect(within(live).queryByText(/Desk webcam/)).not.toBeInTheDocument();
    expect(within(live).queryByText(/Loading bay/)).not.toBeInTheDocument();
  });

  it("returns from live view with its Back button, to where it was", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /Live View/ }));
    expect(screen.getByRole("dialog", { name: "Live View" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/cameras?view=live");
    fireEvent.click(screen.getByRole("button", { name: "Back to cameras" }));
    expect(screen.queryByRole("dialog", { name: "Live View" })).not.toBeInTheDocument();
    expect(screen.getByTestId("where").textContent).toBe("/cameras");
  });

  it("returns from live view on Escape, and opened from its address", () => {
    renderPage("/cameras?view=live");
    expect(screen.getByRole("dialog", { name: "Live View" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Live View" })).not.toBeInTheDocument();
    expect(screen.getByTestId("where").textContent).toBe("/cameras");
  });
});

describe("live view", () => {
  const streamable = [
    camera("c-door", "Front door", { gateway_id: BOX, edge_role: "recognition" }),
    camera("c-yard", "Yard", { gateway_id: BOX, edge_role: "detection" }),
  ];

  it("restores a maximised camera on Escape before it closes", () => {
    const onClose = vi.fn();
    render(<I18nProvider><LiveGrid cameras={streamable} onClose={onClose} /></I18nProvider>);
    const cells = screen.getAllByText(/^playing /);
    expect(cells).toHaveLength(2);
    // Maximise the first camera (its button shows on hover).
    const maximise = cells[0].parentElement!.querySelector("button")!;
    fireEvent.click(maximise);
    expect(screen.getByRole("button", { name: /Restore/ })).toBeInTheDocument();
    act(() => { fireEvent.keyDown(window, { key: "Escape" }); });
    expect(screen.queryByRole("button", { name: /Restore/ })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    act(() => { fireEvent.keyDown(window, { key: "Escape" }); });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Back to cameras" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
