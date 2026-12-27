/** The Sites page's arithmetic (src/components/sites/present.ts) and that its text exists in every language. */
import { describe, expect, it } from "vitest";
import {
  buildTree,
  clamp01,
  coordinatesProblem,
  diffIds,
  fractionIn,
  isInside,
  normaliseHeading,
  parseCoordinate,
  placeLabel,
  planBox,
  planFileProblem,
  planObjectPath,
  scaleBar,
  scatter,
  statusOf,
  svgSize,
  unassigned,
  viewOf,
  wedgePath,
} from "@/components/sites/present";
import { DICTIONARIES } from "@/components/sites/strings";

describe("a camera on a plan", () => {
  it("reads any status, treating what it does not know as unknown", () => {
    expect(statusOf("ONLINE")).toBe("ONLINE");
    expect(statusOf("OFFLINE")).toBe("OFFLINE");
    expect(statusOf("ERROR")).toBe("ERROR");
    expect(statusOf("CONNECTING")).toBe("UNKNOWN");
    expect(statusOf(null)).toBe("UNKNOWN");
  });

  it("keeps positions on the plan and headings under a full turn", () => {
    expect(clamp01(-0.2)).toBe(0);
    expect(clamp01(1.4)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(normaliseHeading(360)).toBe(0);
    expect(normaliseHeading(-15)).toBe(345);
    expect(normaliseHeading(725)).toBe(5);
  });

  it("fills in a view nobody has set, and keeps a set one inside what the database accepts", () => {
    expect(viewOf({ map_heading: null, map_fov: null, map_range: null })).toEqual({ heading: 0, fov: 90, range: 0.15 });
    expect(viewOf({ map_heading: 45, map_fov: 70, map_range: 0.25 })).toEqual({ heading: 45, fov: 70, range: 0.25 });
    expect(viewOf({ map_heading: 400, map_fov: 0, map_range: 3 })).toEqual({ heading: 40, fov: 10, range: 1 });
  });

  it("draws in a space 1000 wide and as tall as the image's shape", () => {
    expect(planBox(1200, 800)).toEqual({ w: 1000, h: 667 });
    expect(planBox(null, null)).toEqual({ w: 1000, h: 750 });
  });

  it("draws the wedge from the heading (clockwise from the top), the width and the reach", () => {
    const box = { w: 1000, h: 1000 };
    // Looking right (90°), a quarter turn wide, 20% of the width: from up-right to down-right.
    const d = wedgePath(0.5, 0.5, { heading: 90, fov: 90, range: 0.2 }, box);
    expect(d).toBe("M 500 500 L 641.42 358.58 A 200 200 0 0 1 641.42 641.42 Z");
    // Looking up: the arc is above the camera.
    expect(wedgePath(0.5, 0.5, { heading: 0, fov: 180, range: 0.1 }, box)).toBe("M 500 500 L 400 500 A 100 100 0 0 1 600 500 Z");
    // Wider than half a turn takes the long way round.
    expect(wedgePath(0.5, 0.5, { heading: 0, fov: 270, range: 0.1 }, box)).toContain("A 100 100 0 1 1");
    // All the way round is a circle.
    expect(wedgePath(0.5, 0.5, { heading: 0, fov: 360, range: 0.1 }, box)).toBe("M 400 500 a 100 100 0 1 0 200 0 a 100 100 0 1 0 -200 0 Z");
  });

  it("turns a pointer into a place on the plan", () => {
    const rect = { left: 100, top: 50, width: 400, height: 200 };
    expect(fractionIn(rect, 300, 100)).toEqual({ x: 0.5, y: 0.25 });
    expect(fractionIn(rect, 0, 900)).toEqual({ x: 0, y: 1 });
    expect(fractionIn({ ...rect, width: 0 }, 300, 100)).toEqual({ x: 0.5, y: 0.5 });
    expect(isInside(rect, 300, 100)).toBe(true);
    expect(isInside(rect, 99, 100)).toBe(false);
  });
});

describe("a plan file", () => {
  it("is a PNG, JPEG, WebP or SVG of at most 20 MB", () => {
    expect(planFileProblem({ type: "image/png", size: 10 })).toBeNull();
    expect(planFileProblem({ type: "image/svg+xml", size: 10 })).toBeNull();
    expect(planFileProblem({ type: "application/pdf", size: 10 })).toBe("type");
    expect(planFileProblem({ type: "image/jpeg", size: 21 * 1024 * 1024 })).toBe("size");
  });

  it("is kept at <tenant>/<floor>/<file>, as the bucket's policies expect", () => {
    expect(planObjectPath("t1", "f1", "image/jpeg", 42)).toBe("t1/f1/plan-42.jpg");
    expect(planObjectPath("t1", "f1", "image/svg+xml", 42)).toBe("t1/f1/plan-42.svg");
  });

  it("reads an SVG's size from its width and height, or its viewBox", () => {
    expect(svgSize('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800">')).toEqual({ width: 1200, height: 800 });
    expect(svgSize('<?xml version="1.0"?><svg viewBox="0 0 640.5 480" xmlns="x">')).toEqual({ width: 641, height: 480 });
    expect(svgSize('<svg width="100%" height="100%" viewBox="0,0,300,150">')).toEqual({ width: 300, height: 150 });
    expect(svgSize("<svg>")).toBeNull();
    expect(svgSize("not an image")).toBeNull();
  });
});

describe("what is typed", () => {
  it("reads a latitude or longitude, empty meaning none", () => {
    expect(parseCoordinate("", "lat")).toBeNull();
    expect(parseCoordinate(" 35.6812 ", "lat")).toBe(35.6812);
    expect(parseCoordinate("139,7671", "lng")).toBe(139.7671);
    expect(parseCoordinate("-91", "lat")).toBeNaN();
    expect(parseCoordinate("181", "lng")).toBeNaN();
    expect(parseCoordinate("north", "lat")).toBeNaN();
  });

  it("wants both coordinates or neither", () => {
    expect(coordinatesProblem(null, null)).toBeNull();
    expect(coordinatesProblem(1, 2)).toBeNull();
    expect(coordinatesProblem(1, null)).toBe("pair");
    expect(coordinatesProblem(Number.NaN, 2)).toBe("invalid");
  });

  it("works out what to add and remove", () => {
    expect(diffIds(["a", "b"], ["b", "c"])).toEqual({ add: ["c"], remove: ["a"] });
    expect(diffIds([], [])).toEqual({ add: [], remove: [] });
  });
});

describe("the tree", () => {
  const sites = [
    { id: "s2", tenant_id: "t", name: "Warehouse", code: null, address: null, timezone: null, geo_lat: null, geo_lng: null },
    { id: "s1", tenant_id: "t", name: "Headquarters", code: null, address: null, timezone: null, geo_lat: null, geo_lng: null },
  ];
  const buildings = [{ id: "b1", tenant_id: "t", site_id: "s1", name: "Main" }];
  const floors = [
    { id: "f0", tenant_id: "t", building_id: "b1", name: "Ground", level: 0, plan_path: null, plan_width: null, plan_height: null },
    { id: "f1", tenant_id: "t", building_id: "b1", name: "First", level: 1, plan_path: null, plan_width: null, plan_height: null },
  ];
  const cameras = [
    { id: "c1", site_id: "s1", building_id: "b1", floor_id: "f0" },
    { id: "c2", site_id: "s1", building_id: "b1", floor_id: null },
    { id: "c3", site_id: "s2", building_id: null, floor_id: null },
    { id: "c4", site_id: null, building_id: null, floor_id: null },
  ];

  it("nests buildings and floors under sites by name, floors from the top down, with camera counts", () => {
    const tree = buildTree(sites, buildings, floors, cameras);
    expect(tree.map((s) => [s.name, s.cameras])).toEqual([["Headquarters", 2], ["Warehouse", 1]]);
    expect(tree[0].buildings[0].cameras).toBe(2);
    expect(tree[0].buildings[0].floors.map((f) => [f.name, f.cameras])).toEqual([["First", 0], ["Ground", 1]]);
    expect(tree[1].buildings).toEqual([]);
  });

  it("knows which cameras are nowhere, and says where the others are", () => {
    expect(unassigned(cameras).map((c) => c.id)).toEqual(["c4"]);
    expect(placeLabel(cameras[0], sites, buildings, floors)).toBe("Headquarters › Main › Ground");
    expect(placeLabel(cameras[2], sites, buildings, floors)).toBe("Warehouse");
    expect(placeLabel(cameras[3], sites, buildings, floors)).toBe("");
  });
});

describe("the overview without a map service", () => {
  it("puts one place in the middle", () => {
    expect(scatter([{ id: "a", lat: 35, lng: 139 }], 600, 400).plotted).toEqual([{ id: "a", x: 300, y: 200 }]);
    expect(scatter([], 600, 400).plotted).toEqual([]);
  });

  it("puts north up and east right, inside the margin, to one scale", () => {
    const { plotted, metresAcross } = scatter(
      [{ id: "sw", lat: 35.0, lng: 139.0 }, { id: "ne", lat: 35.001, lng: 139.001 }, { id: "mid", lat: 35.0005, lng: 139.0005 }],
      600, 400, 40,
    );
    const at = (id: string) => plotted.find((p) => p.id === id)!;
    expect(at("ne").x).toBeGreaterThan(at("sw").x);
    expect(at("ne").y).toBeLessThan(at("sw").y);
    expect(at("mid").x).toBeCloseTo(300, 0);
    expect(at("mid").y).toBeCloseTo(200, 0);
    for (const p of plotted) {
      expect(p.x).toBeGreaterThanOrEqual(40);
      expect(p.x).toBeLessThanOrEqual(560);
      expect(p.y).toBeGreaterThanOrEqual(40);
      expect(p.y).toBeLessThanOrEqual(360);
    }
    // 0.001° of latitude is about 110 m, and it fills the 320 px of height: 520 px across is about 180 m.
    expect(metresAcross).toBeGreaterThan(170);
    expect(metresAcross).toBeLessThan(190);
  });

  it("picks a round length for the scale bar", () => {
    expect(scaleBar(0)).toBe(0);
    expect(scaleBar(180)).toBe(20);
    expect(scaleBar(900)).toBe(200);
    expect(scaleBar(24_000)).toBe(5000);
  });
});

describe("the page's text", () => {
  it("has every string in all five languages, with the same placeholders", () => {
    const keys = Object.keys(DICTIONARIES.en).sort();
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const locale of ["ja", "ar", "es", "ru"] as const) {
      const dict = DICTIONARIES[locale] as Record<string, string>;
      expect(Object.keys(dict).sort()).toEqual(keys);
      for (const key of keys) {
        expect(dict[key].trim(), `${locale}.${key}`).not.toBe("");
        expect(holes(dict[key]), `${locale}.${key}`).toBe(holes((DICTIONARIES.en as Record<string, string>)[key]));
      }
    }
  });
});
