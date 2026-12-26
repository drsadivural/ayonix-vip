/**
 * The Cameras page from the mockup: stats (total, online, offline, gateways),
 * search, status and grid size, cards that say which face steps run for a
 * camera, a status bar, and Connect to VMS as a pop-up (Nx Witness read by
 * gateway-api POST /vms through supabase/functions/_shared/vms.ts). No real
 * VMS: the Nx answers are as its REST API v2 gives them (fictional addresses).
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CameraRow } from "@/hooks/useCameras";
import type { Gateway } from "@/hooks/useGateways";
import { nxBases, nxCamerasOf, nxStreamUrl, parseVmsRequest, readNx } from "../../supabase/functions/_shared/vms.ts";

const h = vi.hoisted(() => ({
  devices: [] as unknown[],
  cameras: [] as unknown[],
  api: [] as { path: string; body: Record<string, unknown> }[],
  apiAnswer: {} as Record<string, unknown>,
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
    api: async (path: string, opts: RequestInit = {}) => {
      h.api.push({ path, body: JSON.parse(String(opts.body ?? "{}")) });
      return h.apiAnswer;
    },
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

import Cameras, { cameraMatches, stepsDone } from "@/pages/Cameras";
import { sizesFor } from "@/components/cameras/GridSizePicker";
import { I18nProvider } from "@/contexts/I18nContext";

const GW = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const device = (id: string, name: string, extra: Partial<Gateway> = {}): Gateway => ({
  id, tenant_id: "t1", name, os: "linux", version: "1.0.100", status: "ONLINE", last_seen_at: null,
  created_at: "2026-12-01T00:00:00Z", kind: "aibox", ...extra,
});

const camera = (id: string, name: string, extra: Partial<CameraRow> = {}): CameraRow => ({
  id, tenant_id: "t1", name, type: "RTSP", ip: "192.0.2.10", port: 554, onvif_username: null, onvif_password: null,
  rtsp_url: null, status: "ONLINE", resolution: null, fps: null, last_seen_at: new Date().toISOString(), gateway_id: null,
  xaddr: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...extra,
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}><I18nProvider><MemoryRouter><Cameras /></MemoryRouter></I18nProvider></QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  h.api = [];
  h.apiAnswer = {};
  h.devices = [device(GW, "Front gateway"), device("dddddddd-dddd-4ddd-8ddd-dddddddddddd", "Spare", { status: "OFFLINE" })];
  h.cameras = [
    camera("c1", "Lobby", { gateway_id: GW, ip: "192.0.2.40", resolution: "1080p", fps: 30, edge_role: "detection" }),
    camera("c2", "Car park", { gateway_id: GW, ip: "192.0.2.41", status: "OFFLINE", last_seen_at: null }),
  ];
});

describe("the Cameras page", () => {
  it("counts cameras and gateways, and ends with the face steps", () => {
    renderPage();
    expect(screen.getByTestId("cameras-online")).toHaveTextContent("1 of 2 cameras online");
    const stats = screen.getByTestId("camera-stats");
    expect(stats).toHaveTextContent(/Total cameras\s*2/);
    expect(stats).toHaveTextContent(/Online\s*1/);
    expect(stats).toHaveTextContent(/Offline\s*1/);
    expect(stats).toHaveTextContent(/Gateways\s*1 \/ 2/);
    const bar = screen.getByTestId("camera-status-bar");
    expect(bar).toHaveTextContent("2 cameras · 2 gateways");
    expect(bar).toHaveTextContent(/Detection.*Feature extraction.*Face recognition/);
  });

  it("finds cameras by name or IP, and by status", () => {
    renderPage();
    expect(screen.getAllByTestId("camera-card")).toHaveLength(2);
    fireEvent.change(screen.getByTestId("camera-search"), { target: { value: "192.0.2.41" } });
    expect(screen.getAllByTestId("camera-card")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Car park" })).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("camera-search"), { target: { value: "" } });
    fireEvent.change(screen.getByTestId("camera-status-filter"), { target: { value: "online" } });
    expect(screen.getAllByTestId("camera-card")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Lobby" })).toBeInTheDocument();
  });

  it("shows the camera's stream and status, and lights the steps its device does", () => {
    renderPage();
    const lobby = screen.getByRole("button", { name: "Lobby" });
    expect(lobby).toHaveTextContent("1080p · 30 fps");
    expect(lobby).toHaveTextContent("Online");
    expect(lobby).toHaveTextContent("192.0.2.40");
    const steps = within(lobby).getByTestId("camera-steps").children;
    expect(steps[0]).toHaveAttribute("title", "Detection on the device");
    expect(steps[1].getAttribute("title")).toMatch(/not on this camera's device/);
    expect(stepsDone(null)).toBe(3);
    expect(stepsDone("extraction")).toBe(2);
  });

  const many = (n: number) => Array.from({ length: n }, (_, i) => camera(`c${i}`, `Cam ${i}`, { gateway_id: GW, ip: `192.0.2.${i + 1}` }));
  const sizes = () => within(screen.getByTestId("camera-grid-size")).getAllByRole("button").map((b) => b.getAttribute("aria-label"));

  it("offers only the grids the cameras can use, each as a drawing", () => {
    expect([1, 2, 3, 4, 5, 9, 17].map((n) => sizesFor([1, 2, 4, 8, 16, 32], n).at(-1))).toEqual([1, 2, 4, 4, 8, 16, 32]);
    renderPage(); // two cameras
    expect(sizes()).toEqual(["1x1", "2x2"]);
    expect(screen.getByTestId("camera-grid-size").querySelectorAll("svg")).toHaveLength(2);
    expect(screen.getByTestId("camera-grid").style.gridTemplateColumns).toBe("repeat(2, minmax(0, 1fr))");
  });

  it("offers no grid for one camera", () => {
    h.cameras = many(1);
    renderPage();
    expect(screen.queryByTestId("camera-grid-size")).toBeNull();
    expect(screen.getByTestId("camera-grid").style.gridTemplateColumns).toBe("repeat(1, minmax(0, 1fr))");
  });

  it("lays out the chosen number a row, pictures only from 8x8, and remembers it", () => {
    h.cameras = many(6);
    renderPage();
    const grid = screen.getByTestId("camera-grid");
    expect(grid.style.gridTemplateColumns).toBe("repeat(4, minmax(0, 1fr))");
    fireEvent.click(within(screen.getByTestId("camera-grid-size")).getByRole("button", { name: "8x8" }));
    expect(screen.getByTestId("camera-grid").style.gridTemplateColumns).toBe("repeat(8, minmax(0, 1fr))");
    expect(screen.queryByText("Open live view")).toBeNull();
    expect(localStorage.getItem("ayonix.cameras.gridSize")).toBe("8");
  });

  it("matches a camera by name, IP and status", () => {
    const c = camera("x", "Gate East", { ip: "10.0.0.9" });
    expect(cameraMatches(c, "east", "all")).toBe(true);
    expect(cameraMatches(c, "10.0.0", "online")).toBe(true);
    expect(cameraMatches(c, "", "offline")).toBe(false);
  });
});

describe("Connect to VMS", () => {
  it("asks each platform for the login it has, and sends it", async () => {
    renderPage();
    fireEvent.click(screen.getByTestId("open-vms"));
    const dialog = screen.getByTestId("vms-dialog");
    const pick = (value: string) => fireEvent.change(within(dialog).getByLabelText("VMS platform"), { target: { value } });
    pick("hikcentral");
    expect(within(dialog).getByLabelText("Partner key (AppKey)")).toBeInTheDocument();
    expect(within(dialog).getByTestId("vms-needs")).toHaveTextContent("Turn on OpenAPI in HikCentral");
    pick("milestone");
    expect(within(dialog).getByLabelText("Open Network Bridge (optional)")).toBeInTheDocument();
    pick("genetec");
    fireEvent.change(within(dialog).getByLabelText("IP address / hostname"), { target: { value: "192.0.2.30" } });
    fireEvent.change(within(dialog).getByLabelText("Username"), { target: { value: "sdk" } });
    expect(within(dialog).getByTestId("vms-status")).toHaveTextContent("Enter the application id");
    expect(within(dialog).getByTestId("vms-connect")).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Application ID"), { target: { value: "APP" } });
    h.apiAnswer = { ok: true, cameras: 1, note: "No Media Gateway role was found" };
    await act(async () => { fireEvent.click(within(dialog).getByTestId("vms-test")); });
    expect(h.api.at(-1)).toMatchObject({ path: "/vms", body: { platform: "genetec", app_id: "APP", test: true } });
    expect(within(dialog).getByTestId("vms-status")).toHaveTextContent("1 camera found. No Media Gateway role was found");
  });

  it("tests an Nx Witness login, then connects it through the chosen gateway", async () => {
    renderPage();
    fireEvent.click(screen.getByTestId("open-vms"));
    const dialog = screen.getByTestId("vms-dialog");
    fireEvent.change(within(dialog).getByLabelText("VMS platform"), { target: { value: "nx" } });
    fireEvent.change(within(dialog).getByLabelText("IP address / hostname"), { target: { value: "192.0.2.20" } });
    fireEvent.change(within(dialog).getByLabelText("Username"), { target: { value: "admin" } });
    const pw = within(dialog).getByLabelText("Password");
    fireEvent.change(pw, { target: { value: "s3cret" } });
    expect(pw).toHaveAttribute("type", "password");
    fireEvent.click(within(dialog).getByRole("button", { name: "Show password" }));
    expect(pw).toHaveAttribute("type", "text");

    h.apiAnswer = { ok: true, cameras: 3, online: 2 };
    await act(async () => { fireEvent.click(within(dialog).getByTestId("vms-test")); });
    expect(h.api[0]).toMatchObject({ path: "/vms", body: { platform: "nx", host: "192.0.2.20", username: "admin", test: true, gateway_id: GW, tenant_id: "t1" } });
    expect(within(dialog).getByTestId("vms-status")).toHaveTextContent("Connected: 3 cameras found, 2 online");

    h.apiAnswer = { ok: true, found: 3, added: 3, refused: [] };
    await act(async () => { fireEvent.click(within(dialog).getByTestId("vms-connect")); });
    expect(h.api[1].body).toMatchObject({ test: false, gateway_id: GW });
    expect(screen.queryByTestId("vms-dialog")).toBeNull();
  });
});

describe("reading an Nx Witness server", () => {
  it("checks the request", () => {
    expect(parseVmsRequest({ platform: "zoom" })).toEqual({ error: "platform must be nx, hikcentral, milestone or genetec" });
    expect(parseVmsRequest({ platform: "nx", host: "" })).toHaveProperty("error");
    expect(parseVmsRequest({ platform: "nx", host: "a b", username: "u" })).toEqual({ error: "host is not an address" });
    expect(parseVmsRequest({ platform: "nx", host: "192.0.2.20", username: "admin", password: "p", test: true }))
      .toMatchObject({ platform: "nx", host: "192.0.2.20", test: true });
  });

  it("tries https then http on port 7001, unless told", () => {
    expect(nxBases("192.0.2.20")).toEqual(["https://192.0.2.20:7001", "http://192.0.2.20:7001"]);
    expect(nxBases("vms.local:7443")).toEqual(["https://vms.local:7443", "http://vms.local:7443"]);
    expect(nxBases("http://vms.local:7001/")).toEqual(["http://vms.local:7001"]);
  });

  it("keeps cameras and encoders, not I/O modules", () => {
    const cams = nxCamerasOf([
      { id: "{1111-aaaa}", name: "Door", deviceType: "Camera", status: "Online", url: "rtsp://192.0.2.41:554/s1", vendor: "Axis" },
      { id: "{2222-bbbb}", name: "Relay", deviceType: "IOModule", status: "Online" },
      { id: "{3333-cccc}", name: "Dock", deviceType: "Encoder", status: "Offline", url: "not a url" },
    ]);
    expect(cams.map((c) => [c.id, c.name, c.ip, c.online])).toEqual([
      ["1111-aaaa", "Door", "192.0.2.41", true],
      ["3333-cccc", "Dock", null, false],
    ]);
    expect(nxStreamUrl("https://192.0.2.20:7001", "{1111-aaaa}", "ad min", "p@ss")).toBe("rtsp://ad%20min:p%40ss@192.0.2.20:7001/1111-aaaa");
  });

  it("falls back to http when https cannot be reached, and says a refused login", async () => {
    const calls: string[] = [];
    const fake = async (url: string) => {
      calls.push(url);
      if (url.startsWith("https://")) throw new Error("invalid peer certificate");
      if (url.endsWith("/login/sessions")) return new Response(JSON.stringify({ token: "tok" }), { status: 200 });
      return new Response(JSON.stringify([{ id: "{1}", name: "Door", deviceType: "Camera", status: "Online" }]), { status: 200 });
    };
    const read = await readNx("192.0.2.20", "admin", "p", fake);
    expect(read.base).toBe("http://192.0.2.20:7001");
    expect(read.cameras).toHaveLength(1);
    expect(calls).toEqual([
      "https://192.0.2.20:7001/rest/v2/login/sessions",
      "http://192.0.2.20:7001/rest/v2/login/sessions",
      "http://192.0.2.20:7001/rest/v2/devices",
    ]);
    const refusing = async () => new Response("{}", { status: 401 });
    await expect(readNx("192.0.2.20", "admin", "bad", refusing)).rejects.toThrow("refused the username or password");
  });
});
