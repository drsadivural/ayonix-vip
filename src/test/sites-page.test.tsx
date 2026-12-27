/**
 * Sites & maps (src/pages/SitesPage.tsx): the tree, a floor's plan with its
 * cameras, what they see and what is open for them, placing and moving for who
 * may, groups and site access. The database's side is
 * supabase/migrations/20261229100000_enterprise_foundation.sql.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  permissions: [] as string[],
  modules: [] as string[],
  cameras: [] as Record<string, unknown>[],
  saveCamera: vi.fn(),
  deleteNode: vi.fn(),
  saveBuilding: vi.fn(),
  saveSite: vi.fn(),
  upload: vi.fn(),
  indicatorsWith: vi.fn(),
}));

const site = (id: string, name: string, extra = {}) => ({ id, tenant_id: "t1", name, code: null, address: null, timezone: "Asia/Tokyo", geo_lat: null, geo_lng: null, ...extra });
const structure = {
  sites: [site("s1", "Headquarters", { address: "1 Harbour Road", geo_lat: 35.68, geo_lng: 139.76 }), site("s2", "Warehouse East")],
  buildings: [{ id: "b1", tenant_id: "t1", site_id: "s1", name: "Main building" }],
  floors: [
    { id: "f0", tenant_id: "t1", building_id: "b1", name: "Ground floor", level: 0, plan_path: "t1/f0/plan-1.png", plan_width: 1200, plan_height: 800 },
    { id: "f1", tenant_id: "t1", building_id: "b1", name: "First floor", level: 1, plan_path: null, plan_width: null, plan_height: null },
  ],
};
const camera = (id: string, name: string, status: string, extra = {}) => ({
  id, name, status, site_id: null, building_id: null, floor_id: null, map_x: null, map_y: null, map_heading: null, map_fov: null, map_range: null, geo_lat: null, geo_lng: null, ...extra,
});
const sampleCameras = () => [
  camera("c1", "Main gate", "ONLINE", { site_id: "s1", building_id: "b1", floor_id: "f0", map_x: 0.2, map_y: 0.75, map_heading: 45, map_fov: 70, map_range: 0.25, geo_lat: 35.6806, geo_lng: 139.766 }),
  camera("c2", "Lobby", "OFFLINE", { site_id: "s1", building_id: "b1", floor_id: "f0", map_x: 0.55, map_y: 0.4, map_heading: 180, map_fov: 90, map_range: 0.2 }),
  camera("c3", "Lift hall", "ERROR", { site_id: "s1", building_id: "b1", floor_id: "f1" }),
  camera("c4", "Yard", "UNKNOWN", { site_id: "s2" }),
  camera("c5", "Spare", "ONLINE"),
];

vi.mock("@/components/sites/data", async (actual) => {
  const real = await actual<typeof import("@/components/sites/data")>();
  const mutation = (fn: (...a: unknown[]) => unknown) => () => ({
    mutate: (v: unknown, opts?: { onSuccess?: (r: unknown) => void; onError?: (e: unknown) => void }) => {
      try {
        const r = fn(v);
        opts?.onSuccess?.(r ?? { id: "new" });
      } catch (e) {
        opts?.onError?.(e);
      }
    },
    mutateAsync: async (v: unknown) => fn(v),
    isPending: false,
  });
  const ok = <T,>(data: T) => ({ data, isLoading: false, isError: false, error: null });
  return {
    ...real,
    useStructure: () => ok(structure),
    useMapCameras: () => ok(h.cameras),
    useIndicators: (withIncidents: boolean) => {
      h.indicatorsWith(withIncidents);
      return ok({ alerts: { c2: 1, c1: 2 }, incidents: withIncidents ? { c1: 1 } : {} });
    },
    usePlanUrl: (path: string | null) => ok(path ? `https://storage.test/${path}?token=x` : undefined),
    useGroups: () => ok([{ id: "g1", tenant_id: "t1", name: "Entrances", description: "Doors and gates", camera_ids: ["c1", "c4"] }]),
    useSiteAccess: () => ok({
      people: [{ id: "u1", full_name: "Ada Admin", email: "ada@example.test" }, { id: "u2", full_name: "Omar Operator", email: "omar@example.test" }],
      access: [{ user_id: "u2", site_id: "s2" }],
    }),
    useSaveSite: mutation((v) => h.saveSite(v)),
    useSaveBuilding: mutation((v) => h.saveBuilding(v)),
    useSaveFloor: mutation(() => ({ id: "f9" })),
    useDeleteNode: mutation((v) => h.deleteNode(v)),
    useSaveCamera: mutation((v) => h.saveCamera(v)),
    useUploadPlan: mutation((v) => h.upload(v)),
    useRemovePlan: mutation(() => undefined),
    useSaveGroup: mutation(() => undefined),
    useDeleteGroup: mutation(() => undefined),
    useSaveSiteAccess: mutation(() => undefined),
  };
});
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1", tenantId: "t1" }, hasPermission: (p: string) => h.permissions.includes(p) }),
}));
vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ entitlements: { edition: "enterprise" }, loading: false, hasModule: (m: string) => h.modules.includes(m) }),
}));
// The menus, laid open: Radix's take seconds to open in jsdom.
vi.mock("@/components/ui/dropdown-menu", async () => {
  const React = await import("react");
  type P = { children?: React.ReactNode; onSelect?: () => void; asChild?: boolean };
  return {
    DropdownMenu: ({ children }: P) => {
      const label = React.Children.toArray(children).map((c) => (React.isValidElement(c) ? (c.props as { children?: React.ReactElement<{ "aria-label"?: string }> }).children?.props?.["aria-label"] : null)).find(Boolean);
      return <div data-testid={`menu-${label ?? ""}`}>{children}</div>;
    },
    DropdownMenuTrigger: ({ children }: P) => <>{children}</>,
    DropdownMenuContent: ({ children }: P) => <div role="menu">{children}</div>,
    DropdownMenuItem: ({ children, onSelect }: P) => <button type="button" role="menuitem" onClick={onSelect}>{children}</button>,
    DropdownMenuSeparator: () => <hr />,
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import SitesPage from "@/pages/SitesPage";
import { I18nProvider } from "@/contexts/I18nContext";
import { ServerError } from "@/components/sites/data";

function renderAt(path = "/sites") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <MemoryRouter initialEntries={[path]}>
          <SitesPage />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

/** jsdom has no PointerEvent: a mouse event of that name carries the position React hands on. */
const pointer = (el: Element, type: string, x: number, y: number) =>
  fireEvent(el, new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));

/** jsdom lays nothing out: say where the plan is on the screen. */
function layOut(stage: HTMLElement) {
  stage.getBoundingClientRect = () => ({ left: 100, top: 100, width: 600, height: 400, right: 700, bottom: 500, x: 100, y: 100, toJSON: () => ({}) });
}

// Radix measures its sliders and menus; jsdom has nothing to measure with.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;

const ALL = ["view_cameras", "manage_cameras", "manage_sites", "manage_users", "view_incidents"];

beforeEach(() => {
  localStorage.clear();
  h.permissions = [...ALL];
  h.modules = ["multi_site", "maps"];
  h.cameras = sampleCameras();
  h.saveCamera.mockReset();
  h.deleteNode.mockReset();
  h.saveBuilding.mockReset().mockReturnValue({ id: "b9" });
  h.saveSite.mockReset().mockReturnValue({ id: "s9" });
  h.upload.mockReset();
  h.indicatorsWith.mockReset();
});

describe("the gate", () => {
  it("keeps the page from someone whose role or licence does not include it", () => {
    h.permissions = [];
    const { unmount } = renderAt();
    expect(screen.queryByTestId("sites-page")).toBeNull();
    expect(screen.getByRole("status")).toBeTruthy();
    unmount();
    h.permissions = [...ALL];
    h.modules = ["maps"];
    renderAt();
    expect(screen.queryByTestId("sites-page")).toBeNull();
  });
});

describe("the structure", () => {
  it("shows sites, buildings and floors with how many cameras each has, and the unassigned ones", () => {
    renderAt();
    const tree = within(screen.getByTestId("site-tree"));
    expect(tree.getByTestId("tree-site-Headquarters").textContent).toContain("3");
    expect(tree.getByTestId("tree-building-Main building").textContent).toContain("3");
    expect(tree.getByTestId("tree-floor-Ground floor").textContent).toContain("2");
    expect(tree.getByTestId("tree-floor-First floor").textContent).toContain("1");
    expect(tree.getByTestId("tree-site-Warehouse East").textContent).toContain("1");
    expect(tree.getByTestId("tree-unassigned").textContent).toContain("1");
    // The first site is shown to begin with.
    expect(within(screen.getByTestId("site-details")).getByText("1 Harbour Road")).toBeTruthy();
  });

  it("lists the cameras that are nowhere, with a way to give them a location", () => {
    renderAt("/sites?show=unassigned");
    const panel = within(screen.getByTestId("unassigned-details"));
    expect(panel.getByTestId("camera-row-Spare")).toBeTruthy();
    expect(panel.queryByTestId("camera-row-Yard")).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Change location: Spare" }));
    expect(screen.getByRole("dialog").textContent).toContain("Location of Spare");
  });

  it("asks before deleting, and shows the server's words when it refuses", async () => {
    h.deleteNode.mockImplementation(() => {
      throw new ServerError("that floor belongs to another company", "23514");
    });
    renderAt();
    fireEvent.click(within(screen.getByTestId("menu-Actions for Main building")).getByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Delete Main building?");
    expect(h.deleteNode).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("that floor belongs to another company"));
    // The plan of its floor goes with it, and the cameras on its floors are taken off them first.
    expect(h.deleteNode).toHaveBeenCalledWith({ level: "building", id: "b1", planPaths: ["t1/f0/plan-1.png"], cameraIds: ["c1", "c2", "c3"] });
  });

  it("hides creating and deleting from someone who cannot manage sites", () => {
    h.permissions = ["view_cameras"];
    renderAt();
    expect(screen.queryByRole("button", { name: "Add site" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Actions for Headquarters" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit details" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Site access" })).toBeNull();
  });

  it("checks a new site's form, and says so in the server's words when the licence allows no more sites", () => {
    h.saveSite.mockImplementation(() => {
      throw new ServerError("The licence allows 2 sites, and all are in use.", "PT402");
    });
    renderAt();
    fireEvent.click(screen.getByRole("button", { name: "Add site" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert").textContent).toBe("Enter a name.");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: " Depot " } });
    fireEvent.change(within(dialog).getByLabelText("Latitude"), { target: { value: "35.1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert").textContent).toBe("Enter both a latitude and a longitude, or neither.");
    expect(h.saveSite).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText("Longitude"), { target: { value: "139.2" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(h.saveSite).toHaveBeenCalledWith({ id: undefined, input: expect.objectContaining({ name: "Depot", geo_lat: 35.1, geo_lng: 139.2, code: null }) });
    expect(within(dialog).getByRole("alert").textContent).toBe("The licence does not allow this: The licence allows 2 sites, and all are in use.");
  });
});

describe("a floor's plan", () => {
  it("shows the image by its signed link, and each placed camera coloured by status with what it sees", () => {
    renderAt("/sites?show=floor&id=f0");
    expect((screen.getByAltText("Plan of Ground floor") as HTMLImageElement).src).toBe("https://storage.test/t1/f0/plan-1.png?token=x");
    const gate = screen.getByTestId("marker-Main gate");
    expect(gate.dataset.status).toBe("ONLINE");
    expect(gate.style.left).toBe("20%");
    expect(gate.style.top).toBe("75%");
    expect(gate.querySelector(".bg-success")).toBeTruthy();
    expect(screen.getByTestId("marker-Lobby").querySelector(".bg-destructive")).toBeTruthy();
    // 1200x800 is drawn 1000x667: the wedge starts at the camera.
    expect(screen.getByTestId("wedge-Main gate").getAttribute("d")).toMatch(/^M 200 500\.25 L /);
    // Cameras not on this plan are not drawn on it.
    expect(screen.queryByTestId("marker-Lift hall")).toBeNull();
  });

  it("marks a camera with an open alert, and one with an open incident for who may see incidents", () => {
    renderAt("/sites?show=floor&id=f0");
    expect(within(screen.getByTestId("marker-Lobby")).getByTestId("alert-badge")).toBeTruthy();
    expect(within(screen.getByTestId("marker-Lobby")).queryByTestId("incident-badge")).toBeNull();
    expect(within(screen.getByTestId("marker-Main gate")).getByTestId("incident-badge")).toBeTruthy();
    expect(h.indicatorsWith).toHaveBeenLastCalledWith(true);
  });

  it("does not ask for incidents for someone who may not see them", () => {
    h.permissions = ["view_cameras"];
    renderAt("/sites?show=floor&id=f0");
    expect(h.indicatorsWith).toHaveBeenLastCalledWith(false);
    expect(within(screen.getByTestId("marker-Main gate")).queryByTestId("incident-badge")).toBeNull();
    fireEvent.click(screen.getByTestId("marker-Main gate"));
    expect(within(screen.getByTestId("camera-card")).queryByRole("link", { name: /incident/i })).toBeNull();
  });

  it("shows a clicked camera's name, status and links to its alerts and incidents", () => {
    renderAt("/sites?show=floor&id=f0");
    fireEvent.click(screen.getByTestId("marker-Main gate"));
    const card = within(screen.getByTestId("camera-card"));
    expect(card.getByText("Main gate")).toBeTruthy();
    expect(card.getByText("Online")).toBeTruthy();
    expect(card.getByRole("link", { name: "Open alerts: 2" }).getAttribute("href")).toBe("/alerts?camera=c1&range=all");
    expect(card.getByRole("link", { name: "Open incidents: 1" }).getAttribute("href")).toBe("/incidents?camera=c1");
  });

  it("moves a camera when it is dragged, and saves where it was dropped", () => {
    renderAt("/sites?show=floor&id=f0");
    layOut(screen.getByTestId("plan-stage"));
    const gate = screen.getByTestId("marker-Main gate");
    pointer(gate, "pointerdown", 220, 400);
    pointer(gate, "pointermove", 300, 300);
    expect(gate.style.left).toMatch(/^33\.33/);
    pointer(gate, "pointermove", 400, 200);
    pointer(gate, "pointerup", 400, 200);
    expect(h.saveCamera).toHaveBeenCalledWith({ id: "c1", patch: { map_x: 0.5, map_y: 0.25 } });
  });

  it("places a camera carried from the list where it is dropped, on this floor, with a view to start from", () => {
    renderAt("/sites?show=floor&id=f0");
    layOut(screen.getByTestId("plan-stage"));
    const row = screen.getByTestId("place-Yard");
    pointer(row, "pointerdown", 900, 600);
    pointer(row, "pointermove", 800, 500);
    pointer(row, "pointermove", 250, 200);
    pointer(row, "pointerup", 250, 200);
    expect(h.saveCamera).toHaveBeenCalledWith({
      id: "c4",
      patch: { floor_id: "f0", map_x: 0.25, map_y: 0.25, map_heading: 0, map_fov: 90, map_range: 0.15 },
    });
  });

  it("does not place a camera let go outside the plan, and offers a button instead of dragging", () => {
    renderAt("/sites?show=floor&id=f0");
    layOut(screen.getByTestId("plan-stage"));
    const row = screen.getByTestId("place-Yard");
    pointer(row, "pointerdown", 900, 600);
    pointer(row, "pointermove", 850, 650);
    pointer(row, "pointerup", 850, 650);
    expect(h.saveCamera).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Place: Lift hall" }));
    expect(h.saveCamera).toHaveBeenCalledWith({ id: "c3", patch: expect.objectContaining({ floor_id: "f0", map_x: 0.5, map_y: 0.5 }) });
  });

  it("moves a camera with the arrow keys", () => {
    renderAt("/sites?show=floor&id=f0");
    fireEvent.keyDown(screen.getByTestId("marker-Lobby"), { key: "ArrowRight" });
    const { patch } = h.saveCamera.mock.calls[0][0] as { patch: { map_x: number; map_y: number } };
    expect(patch.map_x).toBeCloseTo(0.56);
    expect(patch.map_y).toBeCloseTo(0.4);
  });

  it("turns, widens and lengthens what a camera sees, redrawing it, and saves when asked", () => {
    renderAt("/sites?show=floor&id=f0");
    fireEvent.click(screen.getByTestId("marker-Main gate"));
    const before = screen.getByTestId("wedge-Main gate").getAttribute("d");
    expect((screen.getByRole("button", { name: "Save field of view" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Turn right 15°" }));
    expect(screen.getByTestId("view-heading").textContent).toBe("60°");
    fireEvent.keyDown(screen.getByRole("slider", { name: "Width" }), { key: "ArrowRight" });
    expect(screen.getByTestId("view-fov").textContent).toBe("75°");
    fireEvent.keyDown(screen.getByRole("slider", { name: "Reach" }), { key: "ArrowRight" });
    expect(screen.getByTestId("view-range").textContent).toBe("26% of the plan's width");
    expect(screen.getByTestId("wedge-Main gate").getAttribute("d")).not.toBe(before);
    expect(h.saveCamera).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save field of view" }));
    expect(h.saveCamera).toHaveBeenCalledWith({ id: "c1", patch: { map_heading: 60, map_fov: 75, map_range: 0.26 } });
  });

  it("takes a camera off the plan", () => {
    renderAt("/sites?show=floor&id=f0");
    fireEvent.click(screen.getByTestId("marker-Lobby"));
    fireEvent.click(screen.getByRole("button", { name: "Remove from plan" }));
    expect(h.saveCamera).toHaveBeenCalledWith({ id: "c2", patch: { map_x: null, map_y: null } });
  });

  it("is view-only for someone who cannot manage cameras or sites", () => {
    h.permissions = ["view_cameras"];
    renderAt("/sites?show=floor&id=f0");
    layOut(screen.getByTestId("plan-stage"));
    expect(screen.queryByTestId("to-place")).toBeNull();
    expect(screen.queryByTestId("plan-file")).toBeNull();
    expect(screen.getByText(/View only/)).toBeTruthy();
    const gate = screen.getByTestId("marker-Main gate");
    pointer(gate, "pointerdown", 220, 400);
    pointer(gate, "pointermove", 400, 200);
    pointer(gate, "pointerup", 400, 200);
    fireEvent.keyDown(gate, { key: "ArrowRight" });
    expect(h.saveCamera).not.toHaveBeenCalled();
    fireEvent.click(gate);
    expect(screen.getByTestId("camera-card")).toBeTruthy();
    expect(screen.queryByTestId("view-editor")).toBeNull();
  });

  it("refuses a file that is not an image, and uploads one that is", () => {
    renderAt("/sites?show=floor&id=f1");
    expect(screen.getByText(/No plan image yet/)).toBeTruthy();
    const input = screen.getByTestId("plan-file");
    fireEvent.change(input, { target: { files: [new File(["x"], "plan.pdf", { type: "application/pdf" })] } });
    expect(screen.getByRole("alert").textContent).toBe("Choose a PNG, JPEG, SVG or WebP image.");
    expect(h.upload).not.toHaveBeenCalled();
    const png = new File(["x"], "plan.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [png] } });
    expect(h.upload).toHaveBeenCalledWith({ floor: expect.objectContaining({ id: "f1" }), file: png });
  });

  it("says plans are not in the licence when the maps module is missing, and still lists the floor's cameras", () => {
    h.modules = ["multi_site"];
    renderAt("/sites?show=floor&id=f0");
    expect(screen.getByTestId("maps-not-licensed").textContent).toContain("not included in this licence");
    expect(screen.queryByTestId("floor-plan")).toBeNull();
    expect(screen.getByTestId("camera-row-Main gate")).toBeTruthy();
  });
});

describe("a site without a plan", () => {
  it("draws its cameras that have a position, relative to it, with their status", () => {
    renderAt("/sites?show=site&id=s1");
    const overview = within(screen.getByTestId("site-overview"));
    expect(overview.getByTestId("geo-Main gate").dataset.status).toBe("ONLINE");
    expect(overview.queryByTestId("geo-Lobby")).toBeNull();
    // Nothing is fetched from a map service: the drawing is the page's own.
    expect(document.querySelector("iframe, script[src*='map'], img[src*='tile']")).toBeNull();
    fireEvent.click(overview.getByTestId("geo-Main gate"));
    expect(within(screen.getByTestId("camera-card")).getByRole("link", { name: "Open alerts: 2" })).toBeTruthy();
  });

  it("asks for a position when the site has none", () => {
    renderAt("/sites?show=site&id=s2");
    expect(screen.getByText("Give this site a latitude and longitude to draw its cameras here.")).toBeTruthy();
  });
});

describe("groups and site access", () => {
  it("lists camera groups with their cameras", () => {
    renderAt("/sites?tab=groups");
    const group = within(screen.getByTestId("group-Entrances"));
    expect(group.getByText("Doors and gates")).toBeTruthy();
    expect(group.getByText("Main gate")).toBeTruthy();
    expect(group.getByText("Yard")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit group: Entrances" }));
    expect(within(screen.getByRole("dialog")).getByText("Selected: 2")).toBeTruthy();
  });

  it("shows who is limited to which sites, and that nobody chosen means all", () => {
    renderAt("/sites?tab=access");
    const panel = within(screen.getByTestId("site-access"));
    expect(panel.getByText(/A person with no sites chosen sees every site/)).toBeTruthy();
    expect(within(screen.getByTestId("access-ada@example.test")).getByText("All sites")).toBeTruthy();
    expect(within(screen.getByTestId("access-omar@example.test")).getByText("Warehouse East")).toBeTruthy();
  });

  it("writes the page in the console's language", () => {
    localStorage.setItem("sentinel_locale", "ar");
    renderAt("/sites?tab=access");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("المواقع والخرائط");
    expect(screen.getByRole("tab", { name: "مجموعات الكاميرات" })).toBeTruthy();
    expect(document.documentElement.getAttribute("dir")).toBe("rtl");
  });
});
