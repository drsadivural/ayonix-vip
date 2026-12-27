/**
 * The live camera grid worked out without a screen (src/lib/liveLayout.ts):
 * layouts, places, what is in view, how much picture a tile may ask for,
 * zoom, and the status icons' states.
 */
import { describe, expect, it } from "vitest";
import {
  cleanTiles, clampZoom, densityFor, dropCamera, GRID_SHAPES, gridGeometry, keepKnown, layoutFor, LAYOUT_ORDER,
  LIVE_STREAM_BUDGET, MAX_PLACES, MAX_ZOOM, moveTile, NO_ZOOM, offeredLayouts, openIds, placeCamera, placeCameras,
  placesInView, removeCamera, shownTiles, streamPlan, tileFunctions, zoomAbout,
} from "@/lib/liveLayout";
import { LIVE_DICTIONARIES, LIVE_KEYS } from "@/components/verification/live/strings";
import { saveErrorKey } from "@/components/verification/live/SavedLayouts";
import { toSavedLayout } from "@/components/verification/live/data";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);

describe("layouts", () => {
  it("has the grids of the brief, up to 32 by 32", () => {
    expect(LAYOUT_ORDER).toEqual(["1x1", "2x1", "2x2", "3x3", "4x4", "8x8", "16x16", "32x32"]);
    expect(GRID_SHAPES["32x32"]).toEqual({ cols: 32, rows: 32, places: 1024 });
    expect(MAX_PLACES).toBe(1024);
  });

  it("offers only the grids the cameras can use", () => {
    expect(offeredLayouts(1)).toEqual(["1x1"]);
    expect(offeredLayouts(2)).toEqual(["1x1", "2x1"]);
    expect(offeredLayouts(3)).toEqual(["1x1", "2x1", "2x2"]);
    expect(offeredLayouts(5)).toEqual(["1x1", "2x1", "2x2", "3x3"]);
    expect(offeredLayouts(17)).toEqual(["1x1", "2x1", "2x2", "3x3", "4x4", "8x8"]);
    expect(offeredLayouts(65)).toContain("16x16");
    expect(offeredLayouts(65)).not.toContain("32x32");
    expect(offeredLayouts(300)).toContain("32x32");
    // The one in use stays offered, whatever the cameras are now.
    expect(offeredLayouts(1, "4x4")).toEqual(["1x1", "4x4"]);
  });

  it("finds the smallest grid that holds a number of cameras", () => {
    expect([1, 2, 3, 4, 5, 9, 10, 16, 17, 64, 65, 256, 257, 5000].map(layoutFor))
      .toEqual(["1x1", "2x1", "2x2", "2x2", "3x3", "3x3", "4x4", "4x4", "8x8", "8x8", "16x16", "16x16", "32x32", "32x32"]);
  });
});

describe("places", () => {
  it("puts a camera in the first empty place and never twice", () => {
    expect(placeCamera([], "a")).toEqual(["a"]);
    expect(placeCamera(["a", null, "b"], "c")).toEqual(["a", "c", "b"]);
    const same = ["a", "b"];
    expect(placeCamera(same, "a")).toBe(same);
    expect(placeCamera(["a", "b"], "c", 2)).toEqual(["a", "b"]);
    expect(placeCameras(["a"], ["b", "a", "c", "d"], 3)).toEqual(["a", "b", "c"]);
  });

  it("removes a camera without moving the others", () => {
    expect(removeCamera(["a", "b", "c"], "b")).toEqual(["a", null, "c"]);
    expect(removeCamera(["a", null, "c"], "c")).toEqual(["a"]);
    const same = ["a"];
    expect(removeCamera(same, "x")).toBe(same);
  });

  it("moves a tile to another place, swapping with what is there", () => {
    expect(moveTile(["a", "b", "c"], 0, 2)).toEqual(["c", "b", "a"]);
    expect(moveTile(["a", "b"], 0, 3)).toEqual([null, "b", null, "a"]);
    expect(moveTile(["a", null, null, "b"], 3, 1)).toEqual(["a", "b"]);
    const same = ["a"];
    expect(moveTile(same, 0, 0)).toBe(same);
    expect(moveTile(same, 0, 5000)).toBe(same);
  });

  it("drops a camera on a place, from the grid or from outside it", () => {
    expect(dropCamera(["a", "b"], "a", 1)).toEqual(["b", "a"]);
    expect(dropCamera(["a", "b"], "c", 3)).toEqual(["a", "b", null, "c"]);
    // A camera from outside dropped on a taken place: the one there moves to the first free place.
    expect(dropCamera(["a", "b"], "c", 0)).toEqual(["c", "b", "a"]);
    expect(dropCamera(["a", null, "b"], "c", 0)).toEqual(["c", "a", "b"]);
  });

  it("makes what storage or a server held safe", () => {
    expect(cleanTiles(["a", null, "a", 7, "", "b", null])).toEqual(["a", null, null, null, null, "b"]);
    expect(cleanTiles("nope")).toEqual([]);
    expect(cleanTiles(ids(2000))).toHaveLength(1024);
    expect(cleanTiles(["a", "b", "c"], 2)).toEqual(["a", "b"]);
    expect(openIds(["a", null, "b"])).toEqual(["a", "b"]);
    expect(keepKnown(["a", "gone", "b", "gone2"], (id) => !id.startsWith("gone"))).toEqual(["a", null, "b"]);
  });

  it("shows an arrangement as arranged when the layout has room, and the first cameras when it does not", () => {
    expect(shownTiles(["a", null, "b"], "2x2")).toEqual({ tiles: ["a", null, "b", null], arranged: true });
    expect(shownTiles(["a", null, "b"], "2x1")).toEqual({ tiles: ["a", "b"], arranged: false });
    expect(shownTiles(["a", "b", "c"], "1x1", "c")).toEqual({ tiles: ["c"], arranged: false });
    expect(shownTiles(["a", "b", "c"], "2x1", "c")).toEqual({ tiles: ["a", "c"], arranged: false });
    expect(shownTiles([], "32x32").tiles).toHaveLength(1024);
  });
});

describe("what is in view", () => {
  it("fills the panel up to four columns and scrolls beyond", () => {
    const small = gridGeometry(1200, 700, GRID_SHAPES["4x4"]);
    expect(small.scrolls).toBe(false);
    expect(small.tileW).toBeCloseTo((1200 - 16 - 24) / 4);
    const wall = gridGeometry(1200, 700, GRID_SHAPES["32x32"]);
    expect(wall.scrolls).toBe(true);
    expect(wall.tileW).toBe(96);
    expect(wall.tileH).toBe(54);
    expect(wall.width).toBe(32 * 96 + 31 * 8 + 16);
  });

  it("builds a screenful of a thousand places, not all of them", () => {
    const shape = GRID_SHAPES["32x32"];
    const geo = gridGeometry(1200, 700, shape);
    const atStart = placesInView(0, 0, 1200, 700, geo, shape);
    expect(atStart.has(0)).toBe(true);
    expect(atStart.has(1023)).toBe(false);
    expect(atStart.size).toBeLessThan(200);
    const atEnd = placesInView(geo.width - 1200, geo.height - 700, 1200, 700, geo, shape);
    expect(atEnd.has(1023)).toBe(true);
    expect(atEnd.has(0)).toBe(false);
    // Nothing measured: nothing in view, rather than everything.
    expect(placesInView(0, 0, 0, 0, { tileW: 0, tileH: 0 }, shape).size).toBe(0);
  });

  it("shows less in a smaller tile", () => {
    expect([640, 300, 299, 150, 149, 96].map(densityFor)).toEqual(["full", "full", "compact", "compact", "micro", "micro"]);
  });
});

describe("how much picture a tile asks for", () => {
  it("gives a few big tiles the full stream", () => {
    expect(streamPlan(["a", "b", null, "c"], null, 500, 4)).toEqual(["main", "main", "none", "main"]);
  });

  it("gives smaller tiles the second stream and tiny ones a still", () => {
    expect(streamPlan(ids(9), null, 320, 9)).toEqual(Array(9).fill("sub"));
    expect(streamPlan(ids(9), null, 700, 9)).toEqual(Array(9).fill("main"));
    expect(new Set(streamPlan(ids(64), null, 120, 64))).toEqual(new Set(["still"]));
  });

  it("asks nothing of a camera out of view", () => {
    expect(streamPlan(ids(4), new Set([1, 2]), 320, 16)).toEqual(["none", "sub", "sub", "none"]);
  });

  it("never decodes more moving pictures than the budget, serving the chosen tile first", () => {
    const plan = streamPlan(ids(64), null, 200, 64, "c63");
    expect(plan.filter((m) => m === "sub")).toHaveLength(LIVE_STREAM_BUDGET);
    expect(plan.filter((m) => m === "still")).toHaveLength(64 - LIVE_STREAM_BUDGET);
    expect(plan[63]).toBe("sub");
    expect(plan[LIVE_STREAM_BUDGET - 1]).toBe("still");
    // A wall of a thousand, a screenful in view: still within the budget.
    const wall = streamPlan(ids(1024), new Set(Array.from({ length: 150 }, (_, i) => i)), 200, 1024);
    expect(wall.filter((m) => m === "main" || m === "sub")).toHaveLength(LIVE_STREAM_BUDGET);
    expect(wall.filter((m) => m === "none")).toHaveLength(1024 - 150);
  });
});

describe("digital zoom", () => {
  it("zooms about the pointer, which stays where it is", () => {
    const z = zoomAbout(NO_ZOOM, 2, 0.75, 0.5);
    expect(z.scale).toBe(2);
    // The picture point under the pointer before and after: (p - x) / scale.
    expect((0.25 - z.x) / z.scale).toBeCloseTo(0.25);
    expect(z.y).toBeCloseTo(0);
  });

  it("never shows past the picture's edge, and stops at its limits", () => {
    expect(clampZoom({ scale: 2, x: 5, y: -5 })).toEqual({ scale: 2, x: 0.5, y: -0.5 });
    expect(clampZoom({ scale: 0.2, x: 1, y: 1 })).toEqual({ scale: 1, x: 0, y: 0 });
    expect(zoomAbout({ scale: MAX_ZOOM, x: 0, y: 0 }, 2).scale).toBe(MAX_ZOOM);
    expect(zoomAbout({ scale: 1.2, x: 0.1, y: 0.1 }, 0.5)).toEqual(NO_ZOOM);
  });
});

describe("status icons", () => {
  it("shows a camera with nothing set up as off", () => {
    expect(tileFunctions({ online: true, enrolled: 5 })).toEqual({ detection: "off", extraction: "off", recognition: "off", recording: "off" });
  });

  it("follows what the camera's edge device does", () => {
    expect(tileFunctions({ edgeRole: "detection", online: true, enrolled: 5 })).toMatchObject({ detection: "on", extraction: "off", recognition: "off" });
    expect(tileFunctions({ edgeRole: "extraction", online: true, enrolled: 5 })).toMatchObject({ detection: "on", extraction: "on", recognition: "off" });
    expect(tileFunctions({ edgeRole: "recognition", online: true, enrolled: 5 })).toMatchObject({ detection: "on", extraction: "on", recognition: "on" });
  });

  it("shows all three on while the recognition server analyses the camera", () => {
    expect(tileFunctions({ analysing: true, online: true, enrolled: 1 })).toMatchObject({ detection: "on", extraction: "on", recognition: "on" });
  });

  it("shows recognition as unavailable when nobody is enrolled, and not when that is unknown", () => {
    expect(tileFunctions({ edgeRole: "recognition", online: true, enrolled: 0 })).toMatchObject({ detection: "on", extraction: "on", recognition: "unavailable" });
    expect(tileFunctions({ edgeRole: "recognition", online: true, enrolled: null }).recognition).toBe("on");
  });

  it("shows what is set up as unavailable while the camera is not connected", () => {
    expect(tileFunctions({ edgeRole: "recognition", online: false, enrolled: 5 })).toMatchObject({ detection: "unavailable", extraction: "unavailable", recognition: "unavailable" });
  });

  it("never claims a camera is recorded", () => {
    expect(tileFunctions({ edgeRole: "recognition", analysing: true, online: true, enrolled: 5 }).recording).toBe("off");
  });
});

describe("text and server answers", () => {
  it("has every text in all five languages, with the same placeholders", () => {
    const vars = (s: string) => (s.match(/\{[a-z]+\}/g) ?? []).sort().join();
    for (const locale of ["ja", "ar", "es", "ru"] as const) {
      for (const key of LIVE_KEYS) {
        const there = LIVE_DICTIONARIES[locale][key];
        expect(there, `${locale} ${key}`).toBeTruthy();
        expect(vars(there!), `${locale} ${key}`).toBe(vars(LIVE_DICTIONARIES.en[key]!));
      }
    }
  });

  it("says why a layout was not saved", () => {
    expect(saveErrorKey({ code: "23505" })).toBe("saved.nameTaken");
    expect(saveErrorKey({ code: "42501" })).toBe("saved.notAllowed");
    expect(saveErrorKey({ code: "22023", message: "no more than 50 saved layouts each" })).toBe("saved.tooMany");
    expect(saveErrorKey({ code: "22023", message: "unknown layout" })).toBe("saved.saveError");
    expect(saveErrorKey(new Error("network"))).toBe("saved.saveError");
  });

  it("reads a saved layout from the server, dropping one it does not understand", () => {
    expect(toSavedLayout({ id: "l1", name: "Wall", layout: "2x2", tiles: ["a", null, "a", "b", "c", "d"], shared: true, mine: false, owner: "Ana", updated_at: "x" }))
      .toEqual({ id: "l1", name: "Wall", layout: "2x2", tiles: ["a", null, null, "b"], shared: true, mine: false, owner: "Ana", updated_at: "x" });
    expect(toSavedLayout({ id: "l2", name: "Odd", layout: "7x7", tiles: [] })).toBeNull();
    expect(toSavedLayout({ name: "No id", layout: "1x1" })).toBeNull();
  });
});
