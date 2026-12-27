/**
 * The live camera grid on screen: places and drag-and-drop, what is built and
 * streamed in a big grid, tile status icons, the toolbar's filters and
 * layouts, and the saved layouts menu.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import type { AnalyticsFrame } from "@/types/verification";

const h = vi.hoisted(() => ({
  layouts: [] as unknown[],
  loadError: false,
  save: vi.fn(),
  remove: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/components/verification/CameraTile", () => ({
  default: ({ cameraId, stream, density }: { cameraId: string; stream: string; density: string }) => (
    <div data-testid="camera-tile" data-camera={cameraId} data-stream={stream} data-density={density} />
  ),
}));
vi.mock("@/components/verification/WebcamTile", () => ({ default: () => <div data-testid="webcam-tile" /> }));
vi.mock("sonner", () => ({ toast: h.toast }));
// The menu's items, laid out in the page: the menu's own opening is the library's.
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div role="menu">{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({ children, onSelect, disabled }: { children: React.ReactNode; onSelect?: (e: Event) => void; disabled?: boolean }) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={(e) => onSelect?.(e.nativeEvent)}>{children}</button>
  ),
}));
// An open popover positions itself in a loop that never settles without a layout engine.
vi.mock("@/components/ui/popover", async () => {
  const React = await import("react");
  const Ctx = React.createContext<{ open: boolean; set: (o: boolean) => void }>({ open: false, set: () => {} });
  return {
    Popover: ({ open, onOpenChange, children }: { open?: boolean; onOpenChange?: (o: boolean) => void; children: React.ReactNode }) =>
      React.createElement(Ctx.Provider, { value: { open: !!open, set: onOpenChange ?? (() => {}) } }, children),
    PopoverTrigger: ({ children }: { children: React.ReactElement<{ onClick?: () => void }> }) => {
      const { open, set } = React.useContext(Ctx);
      return React.cloneElement(children, { onClick: () => set(!open) });
    },
    PopoverContent: ({ children, ...rest }: { children: React.ReactNode; "data-testid"?: string }) => {
      const { open } = React.useContext(Ctx);
      return open ? React.createElement("div", { role: "dialog", "data-testid": rest["data-testid"] }, children) : null;
    },
  };
});
vi.mock("@/components/verification/live/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/verification/live/data")>()),
  useSavedLayouts: () => ({ data: h.loadError ? undefined : h.layouts, isLoading: false, isError: h.loadError, refetch: vi.fn() }),
  useSaveLayout: () => ({ mutate: h.save, isPending: false }),
  useDeleteLayout: () => ({ mutate: h.remove, isPending: false }),
}));

import CameraGrid from "@/components/verification/CameraGrid";
import LiveCameraToolbar from "@/components/verification/LiveCameraToolbar";
import { TILE_DRAG_TYPE } from "@/components/verification/TileFrame";
import { SavedLayouts } from "@/components/verification/live/SavedLayouts";
import { LIVE_STREAM_BUDGET, tileFunctions, type Tiles } from "@/lib/liveLayout";

const wrap = (ui: React.ReactNode) => render(<I18nProvider>{ui}</I18nProvider>);
const cam = (id: string, status = "ONLINE") => ({ id, name: `Camera ${id}`, status: status as "ONLINE" | "OFFLINE", location: "", fps: 25, resolution: "1080p" });
const framesRef = { current: new Map<string, AnalyticsFrame>() };
const many = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);

/** Gives the grid's panel a size, as a browser would. */
function panel(width: number, height: number) {
  const w = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  const hh = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(height);
  return () => { w.mockRestore(); hh.mockRestore(); };
}

function grid(tiles: Tiles, preset: Parameters<typeof CameraGrid>[0]["preset"], extra: Partial<Parameters<typeof CameraGrid>[0]> = {}) {
  const ids = tiles.filter((t): t is string => !!t);
  return wrap(
    <CameraGrid selectedCameraIds={ids} tiles={tiles} cameras={ids.filter((i) => i !== "webcam").map((i) => cam(i))} preset={preset} framesRef={framesRef} {...extra} />,
  );
}

beforeEach(() => {
  h.layouts = [];
  h.loadError = false;
  h.save.mockReset();
  h.remove.mockReset();
  h.toast.success.mockReset();
  h.toast.error.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe("places", () => {
  it("shows each camera in its place and an empty place to fill where there is none", () => {
    const onAddCamera = vi.fn();
    grid(["a", null, "b"], "2x2", { onAddCamera });
    const places = screen.getByTestId("camera-grid").children;
    expect(places).toHaveLength(4);
    expect(places[0]).toHaveAttribute("data-tile-id", "a");
    expect(places[2]).toHaveAttribute("data-tile-id", "b");
    expect(screen.getAllByTestId("tile-frame")).toHaveLength(2);
    const empty = screen.getAllByTestId("add-camera-slot");
    expect(empty).toHaveLength(2);
    fireEvent.click(empty[0]);
    expect(onAddCamera).toHaveBeenCalled();
  });

  it("moves a tile when it is dropped on another place", () => {
    const onPlace = vi.fn();
    grid(["a", null, "b"], "2x2", { onPlace });
    const header = within(screen.getAllByTestId("tile-frame")[0]).getByTestId("tile-header");
    expect(header).toHaveAttribute("draggable", "true");
    const data = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? "", get types() { return [...data.keys()]; }, effectAllowed: "", dropEffect: "" };
    fireEvent.dragStart(header, { dataTransfer });
    expect(data.get(TILE_DRAG_TYPE)).toBe("a");
    const target = screen.getByTestId("camera-grid").children[3];
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    expect(onPlace).toHaveBeenCalledWith("a", 3);
  });

  it("ignores a drop that is not a tile", () => {
    const onPlace = vi.fn();
    grid(["a"], "2x1", { onPlace });
    fireEvent.drop(screen.getByTestId("camera-grid").children[1], { dataTransfer: { getData: () => "", types: ["Files"] } });
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("moves a tile one place at a time from its menu, for a keyboard or a touch screen", () => {
    const onPlace = vi.fn();
    grid(["a", "b"], "2x2", { onPlace });
    fireEvent.click(within(screen.getAllByTestId("tile-frame")[0]).getByRole("menuitem", { name: "Move one place forward" }));
    expect(onPlace).toHaveBeenCalledWith("a", 1);
    fireEvent.click(within(screen.getAllByTestId("tile-frame")[0]).getByRole("menuitem", { name: "Move one place back" }));
    expect(onPlace).toHaveBeenLastCalledWith("a", 0);
  });

  it("does not offer dragging when a smaller layout shows only some of the cameras", () => {
    grid(["a", "b", "c"], "1x1", { onPlace: vi.fn() });
    expect(within(screen.getByTestId("tile-frame")).getByTestId("tile-header")).toHaveAttribute("draggable", "false");
  });
});

describe("a big grid", () => {
  it("builds only the tiles in view of a 32 by 32 wall", () => {
    const restore = panel(1200, 700);
    const onLiveChange = vi.fn();
    grid(many(1024), "32x32", { onLiveChange });
    const g = screen.getByTestId("camera-grid");
    expect(g.children).toHaveLength(1024);
    expect(g).toHaveAttribute("data-density", "micro");
    const built = screen.getAllByTestId("camera-tile");
    expect(built.length).toBeGreaterThan(50);
    expect(built.length).toBeLessThan(200);
    // Tiles this small show stills: no moving picture, and nothing to analyse live.
    expect(new Set(built.map((b) => b.getAttribute("data-stream")))).toEqual(new Set(["still"]));
    expect(onLiveChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("camera-grid-scroll").className).toContain("overflow-auto");
    restore();
  });

  it("brings the tiles of another part of the wall into being when scrolled there", async () => {
    const restore = panel(1200, 700);
    grid(many(1024), "32x32");
    expect(screen.getByTestId("camera-grid").children[1023].children).toHaveLength(0);
    const scroller = screen.getByTestId("camera-grid-scroll");
    // The far corner: the grid is 3336 by 1992, the panel 1200 by 700.
    scroller.scrollLeft = 3336 - 1200;
    scroller.scrollTop = 1992 - 700;
    await act(async () => {
      fireEvent.scroll(scroller);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(screen.getByTestId("camera-grid").children[1023].children).toHaveLength(1);
    expect(screen.getByTestId("camera-grid").children[0].children).toHaveLength(0);
    restore();
  });

  it("gives an 8 by 8 grid the smaller stream, to no more tiles than the budget, and reports them", () => {
    const restore = panel(1700, 900);
    const onLiveChange = vi.fn();
    grid(many(64), "8x8", { onLiveChange, focusedId: "c63" });
    expect(screen.getByTestId("camera-grid")).toHaveAttribute("data-density", "compact");
    const streams = screen.getAllByTestId("camera-tile").map((b) => b.getAttribute("data-stream"));
    expect(streams.filter((s) => s === "sub")).toHaveLength(LIVE_STREAM_BUDGET);
    expect(streams.filter((s) => s === "main")).toHaveLength(0);
    const live = onLiveChange.mock.calls.at(-1)![0] as string[];
    expect(live).toHaveLength(LIVE_STREAM_BUDGET);
    expect(live).toContain("c63");
    restore();
  });

  it("gives up to four tiles the full stream and the full tile", () => {
    const restore = panel(1200, 700);
    grid(["a", "b", "c"], "2x2");
    expect(screen.getByTestId("camera-grid")).toHaveAttribute("data-density", "full");
    expect(screen.getAllByTestId("camera-tile").map((b) => b.getAttribute("data-stream"))).toEqual(["main", "main", "main"]);
    expect(screen.getByTestId("camera-grid-scroll").className).toContain("overflow-hidden");
    restore();
  });
});

describe("tile status icons", () => {
  const functions = {
    a: tileFunctions({ edgeRole: "recognition", online: true, enrolled: 0 }),
    b: tileFunctions({ online: true, enrolled: 0 }),
  };

  it("shows each function's state, and why recognition is unavailable", () => {
    grid(["a", "b"], "2x1", { functions, noEnrolled: true });
    const [a, b] = screen.getAllByTestId("tile-functions");
    expect(within(a).getByRole("img", { name: "Face detection: on" })).toHaveAttribute("data-state", "on");
    expect(within(a).getByRole("img", { name: "Feature extraction: on" })).toBeInTheDocument();
    expect(within(a).getByRole("img", { name: "Face recognition: unavailable, nobody is enrolled" })).toHaveAttribute("data-state", "unavailable");
    expect(within(a).getByRole("img", { name: "Recording: off, this system does not record cameras" })).toHaveAttribute("data-state", "off");
    expect(within(b).getByRole("img", { name: "Face detection: off" }).className).toContain("text-muted-foreground");
    expect(screen.getAllByRole("img", { name: "Connected" })).toHaveLength(2);
  });

  it("leaves the viewer's own webcam without them", () => {
    grid(["webcam"], "1x1", { functions });
    expect(screen.queryByTestId("tile-functions")).toBeNull();
  });
});

describe("digital zoom", () => {
  it("zooms a tile from its menu and resets from the level shown", () => {
    grid(["a"], "1x1");
    expect(screen.getByRole("menuitem", { name: "Reset zoom" })).toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Zoom in" }));
    expect(screen.getByTestId("tile-zoom").style.transform).toContain("scale(1.500)");
    const level = screen.getByTestId("tile-zoom-level");
    expect(level).toHaveTextContent("1.5×");
    fireEvent.click(level);
    expect(screen.getByTestId("tile-zoom").style.transform).toBe("");
    expect(screen.queryByTestId("tile-zoom-level")).toBeNull();
  });
});

describe("toolbar", () => {
  const cams = [
    { id: "webcam", name: "Local Webcam", online: true },
    { id: "c1", name: "Gate", online: true, siteId: "s1" },
    { id: "c2", name: "Lobby", online: false, siteId: "s1" },
    { id: "c3", name: "Dock", online: true, siteId: "s2" },
    { id: "c4", name: "Yard", online: false, siteId: null },
    { id: "c5", name: "Roof", online: true, siteId: null },
  ];
  const places = { sites: [{ id: "s1", name: "North" }, { id: "s2", name: "South" }], groups: [{ id: "g1", name: "Entrances", cameraIds: ["c1", "c3"] }] };
  const bar = (extra: Partial<Parameters<typeof LiveCameraToolbar>[0]> = {}) =>
    wrap(<LiveCameraToolbar cameras={cams} selectedIds={[]} onToggle={() => {}} preset="1x1" onPresetChange={() => {}} onFullscreen={() => {}} pickerOpen onPickerOpenChange={() => {}} places={places} {...extra} />);
  const listed = () => within(screen.getByRole("listbox")).getAllByRole("option").map((o) => o.textContent);

  it("filters the cameras by status, site and group, and adds all those shown", () => {
    const onAddMany = vi.fn();
    bar({ onAddMany });
    expect(listed()).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Offline" }));
    expect(listed().join()).toBe("Lobby,Yard");
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.change(screen.getByLabelText("Site"), { target: { value: "s1" } });
    expect(listed().join()).toBe("Gate,Lobby");
    fireEvent.change(screen.getByLabelText("Site"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Camera group"), { target: { value: "g1" } });
    expect(listed().join()).toBe("Gate,Dock");
    fireEvent.click(screen.getByTestId("live-add-shown"));
    expect(onAddMany).toHaveBeenCalledWith(["c1", "c3"]);
  });

  it("offers bigger grids only once there are cameras for them", () => {
    const onPresetChange = vi.fn();
    bar({ pickerOpen: false, onPresetChange });
    const layouts = within(screen.getByTestId("live-layouts"));
    expect(layouts.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim())).toEqual(["1-view", "2-view", "2×2", "3×3"]);
    fireEvent.click(layouts.getByRole("button", { name: "3×3" }));
    expect(onPresetChange).toHaveBeenCalledWith("3x3");
  });

  it("counts the open cameras instead of listing them when there are many, and can clear them", () => {
    const onClear = vi.fn();
    bar({ pickerOpen: false, selectedIds: ["c1", "c2", "c3", "c4", "c5"], onClear });
    expect(screen.queryByTestId("live-camera-chip")).toBeNull();
    expect(screen.getByTestId("live-camera-count")).toHaveTextContent("5 cameras in view");
    expect(screen.getByTestId("live-online-count")).toHaveTextContent("3/5 online");
    fireEvent.click(screen.getByRole("button", { name: "Remove all from view" }));
    expect(onClear).toHaveBeenCalled();
  });
});

describe("saved layouts", () => {
  const mine = { id: "l1", name: "Night shift", layout: "2x2", tiles: ["a", null, "b"], shared: false, mine: true, owner: "Me", updated_at: "" };
  const theirs = { id: "l2", name: "Entrances", layout: "3x3", tiles: ["a"], shared: true, mine: false, owner: "Ana", updated_at: "" };
  const menu = (extra: Partial<Parameters<typeof SavedLayouts>[0]> = {}) => {
    const onOpen = vi.fn();
    wrap(<SavedLayouts preset="2x2" tiles={["a", "b"]} canShare={false} onOpen={onOpen} {...extra} />);
    fireEvent.click(screen.getByTestId("saved-layouts-button"));
    return onOpen;
  };

  it("lists mine and those shared with the company, and opens one", () => {
    h.layouts = [mine, theirs];
    const onOpen = menu();
    const rows = screen.getAllByTestId("saved-layout");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Night shift");
    expect(rows[0]).toHaveTextContent("2×2 · 2 cameras");
    expect(rows[1]).toHaveTextContent("Shared by Ana");
    fireEvent.click(screen.getByRole("button", { name: "Open Entrances" }));
    expect(onOpen).toHaveBeenCalledWith(theirs);
    expect(h.toast.success).toHaveBeenCalledWith("Layout “Entrances” opened.");
  });

  it("saves the current view under a name", () => {
    menu();
    expect(screen.getByText(/No saved layouts yet/)).toBeInTheDocument();
    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(saveButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Save this view"), { target: { value: "  Front doors " } });
    fireEvent.click(saveButton);
    expect(h.save.mock.calls[0][0]).toEqual({ name: "Front doors", shared: false, layout: "2x2", tiles: ["a", "b"] });
  });

  it("offers sharing only to someone who manages cameras", () => {
    menu();
    expect(screen.queryByLabelText("Share with everyone in the company")).toBeNull();
  });

  it("shares when asked, replaces one of mine, and says why a save failed", () => {
    h.layouts = [mine];
    menu({ canShare: true });
    fireEvent.change(screen.getByLabelText("Save this view"), { target: { value: "Wall" } });
    fireEvent.click(screen.getByLabelText("Share with everyone in the company"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(h.save.mock.calls[0][0]).toMatchObject({ name: "Wall", shared: true });
    h.save.mock.calls[0][1].onError({ code: "23505" });
    expect(h.toast.error).toHaveBeenCalledWith("You already have a layout with that name.");
    fireEvent.click(screen.getByRole("button", { name: "Replace “Night shift” with this view" }));
    expect(h.save.mock.calls[1][0]).toEqual({ id: "l1", name: "Night shift", shared: false, layout: "2x2", tiles: ["a", "b"] });
  });

  it("deletes only after a second press, and only what the person may delete", () => {
    h.layouts = [mine, theirs];
    menu();
    expect(screen.queryByRole("button", { name: "Delete Entrances" })).toBeNull();
    const del = screen.getByRole("button", { name: "Delete Night shift" });
    fireEvent.click(del);
    expect(h.remove).not.toHaveBeenCalled();
    expect(del).toHaveTextContent("Delete?");
    fireEvent.click(del);
    expect(h.remove.mock.calls[0][0]).toBe("l1");
  });

  it("lets someone who manages cameras delete a shared layout", () => {
    h.layouts = [theirs];
    menu({ canShare: true });
    expect(screen.getByRole("button", { name: "Delete Entrances" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Replace “Entrances”/ })).toBeNull();
  });

  it("says when the layouts could not be loaded, and when a view cannot be saved", () => {
    h.loadError = true;
    menu({ preset: "1+2" });
    expect(screen.getByRole("alert")).toHaveTextContent("Saved layouts could not be loaded.");
    expect(screen.getByText(/cannot be saved/)).toBeInTheDocument();
  });
});
