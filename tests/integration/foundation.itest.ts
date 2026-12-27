/**
 * Roles the server enforces, one company's data out of another's reach,
 * people limited to sites, and what a licence entitles a company to
 * (supabase/migrations/20261229100000_enterprise_foundation.sql).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { addCamera, addEvent, addPerson, anon, makeCompany, must, service, type Company, type Member } from "./stack";

let a: Company;
let b: Company;
let viewer: Member;
let operator: Member;
let support: Member;

beforeAll(async () => {
  [a, b] = await Promise.all([makeCompany("alpha"), makeCompany("beta")]);
  [viewer, operator, support] = await Promise.all([a.add("viewer"), a.add("operator"), a.add("support")]);
});

describe("writes need the permission, not only the company", () => {
  it("a viewer cannot add, change or remove a camera through the API", async () => {
    const cam = await addCamera(a, "Lobby");
    const ins = await viewer.client.from("cameras").insert({ tenant_id: a.tenantId, name: "Rogue", type: "RTSP" }).select();
    expect(ins.error?.code).toBe("42501");
    const upd = await viewer.client.from("cameras").update({ name: "Renamed" }).eq("id", cam).select();
    expect(upd.data ?? []).toEqual([]);
    const del = await viewer.client.from("cameras").delete().eq("id", cam).select();
    expect(del.data ?? []).toEqual([]);
    const still = await must(service.from("cameras").select("name").eq("id", cam).single());
    expect(still).toEqual({ name: "Lobby" });
  });

  it("a viewer cannot enrol or delete a person, or touch the watchlist", async () => {
    const person = await addPerson(a, "Ada");
    expect((await viewer.client.from("persons").insert({ tenant_id: a.tenantId, display_name: "X" }).select()).error?.code).toBe("42501");
    expect((await viewer.client.from("persons").delete().eq("id", person).select()).data ?? []).toEqual([]);
    expect((await viewer.client.from("watchlist_items").insert({ tenant_id: a.tenantId, person_id: person }).select()).error?.code).toBe("42501");
  });

  it("an operator still can, as before", async () => {
    const cam = await must(operator.client.from("cameras").insert({ tenant_id: a.tenantId, name: "Dock", type: "RTSP" }).select("id").single());
    expect((cam as { id: string }).id).toBeTruthy();
    const person = await must(operator.client.from("persons").insert({ tenant_id: a.tenantId, display_name: "Grace" }).select("id").single());
    await must(operator.client.from("watchlist_items").insert({ tenant_id: a.tenantId, person_id: (person as { id: string }).id }).select());
  });

  it("technical support manages cameras but cannot enrol people", async () => {
    await must(support.client.from("cameras").insert({ tenant_id: a.tenantId, name: "Service cam", type: "RTSP" }).select());
    expect((await support.client.from("persons").insert({ tenant_id: a.tenantId, display_name: "X" }).select()).error?.code).toBe("42501");
  });

  it("my_permissions tells the console what the server will allow", async () => {
    const mine = await must(viewer.client.rpc("my_permissions"));
    expect(mine).toHaveLength(1);
    expect(mine[0].role).toBe("viewer");
    expect(mine[0].permissions).toContain("view_events");
    expect(mine[0].permissions).not.toContain("manage_cameras");
  });
});

describe("one company cannot reach another's", () => {
  let siteB: string;
  beforeAll(async () => {
    siteB = ((await must(b.admin.client.from("sites").insert({ tenant_id: b.tenantId, name: "B HQ" }).select("id").single())) as { id: string }).id;
  });

  it("sites, buildings, floors and groups are invisible across companies", async () => {
    for (const table of ["sites", "buildings", "floors", "camera_groups", "camera_group_members", "user_site_access"]) {
      const rows = await must(a.admin.client.from(table).select("*"));
      expect((rows as { tenant_id: string }[]).every((r) => r.tenant_id === a.tenantId), table).toBe(true);
    }
    // An anonymous visitor is refused outright.
    expect((await anon().from("sites").select("*")).data ?? []).toEqual([]);
  });

  it("a site cannot be created in another company", async () => {
    const res = await a.admin.client.from("sites").insert({ tenant_id: b.tenantId, name: "Planted" }).select();
    expect(res.error?.code).toBe("42501");
  });

  it("a camera cannot be placed at another company's site", async () => {
    const cam = await addCamera(a, "Gate");
    const res = await a.admin.client.from("cameras").update({ site_id: siteB }).eq("id", cam).select();
    expect(res.error?.message).toMatch(/another company/);
  });

  it("a building cannot be hung under another company's site", async () => {
    const res = await a.admin.client.from("buildings").insert({ tenant_id: a.tenantId, site_id: siteB, name: "Annex" }).select();
    expect(res.error).toBeTruthy();
  });

  it("caller_can refuses another company whatever the role", async () => {
    expect(await must(a.admin.client.rpc("caller_can", { p_tenant: b.tenantId, p_permission: "view_dashboard" }))).toBe(false);
    expect(await must(a.admin.client.rpc("caller_can", { p_tenant: a.tenantId, p_permission: "manage_users" }))).toBe(true);
  });
});

describe("placing cameras", () => {
  it("a camera on a floor is in the floor's building and site, and leaves the plan with the floor", async () => {
    const site = (await must(a.admin.client.from("sites").insert({ tenant_id: a.tenantId, name: "Campus" }).select("id").single())) as { id: string };
    const building = (await must(a.admin.client.from("buildings").insert({ tenant_id: a.tenantId, site_id: site.id, name: "Tower" }).select("id").single())) as { id: string };
    const floor = (await must(a.admin.client.from("floors").insert({ tenant_id: a.tenantId, building_id: building.id, name: "1F", level: 1 }).select("id").single())) as { id: string };
    const cam = await addCamera(a, "Elevator");
    const placed = await must(a.admin.client.from("cameras").update({ floor_id: floor.id, map_x: 0.25, map_y: 0.5, map_heading: 90, map_fov: 70 }).eq("id", cam).select("site_id, building_id, map_x").single());
    expect(placed).toEqual({ site_id: site.id, building_id: building.id, map_x: 0.25 });
    const off = await must(a.admin.client.from("cameras").update({ floor_id: null }).eq("id", cam).select("map_x, map_y, site_id").single());
    expect(off).toEqual({ map_x: null, map_y: null, site_id: site.id });
    const bad = await a.admin.client.from("cameras").update({ floor_id: floor.id, map_x: 1.4 }).eq("id", cam).select();
    expect(bad.error?.code).toBe("23514");
  });

  it("deleting a building, or a site, with cameras on its floors takes the cameras off it and keeps them", async () => {
    const mk = async (table: string, row: Record<string, unknown>) =>
      ((await must(a.admin.client.from(table).insert({ tenant_id: a.tenantId, ...row }).select("id").single())) as { id: string }).id;
    const where = async (cam: string) => must(a.admin.client.from("cameras").select("site_id, building_id, floor_id, map_x").eq("id", cam).single());
    const site = await mk("sites", { name: "Depot" });
    const building = await mk("buildings", { site_id: site, name: "Shed" });
    const floor = await mk("floors", { building_id: building, name: "G", level: 0 });
    const cam = await addCamera(a, "Shed door");
    await must(a.admin.client.from("cameras").update({ floor_id: floor, map_x: 0.5, map_y: 0.5 }).eq("id", cam).select());
    await must(a.admin.client.from("buildings").delete().eq("id", building).select());
    expect(await where(cam)).toEqual({ site_id: site, building_id: null, floor_id: null, map_x: null });

    const b2 = await mk("buildings", { site_id: site, name: "Office" });
    const f2 = await mk("floors", { building_id: b2, name: "1", level: 1 });
    await must(a.admin.client.from("cameras").update({ floor_id: f2, map_x: 0.1, map_y: 0.1 }).eq("id", cam).select());
    await must(a.admin.client.from("sites").delete().eq("id", site).select());
    expect(await where(cam)).toEqual({ site_id: null, building_id: null, floor_id: null, map_x: null });
    // A floor that never existed is still refused.
    const ghost = await a.admin.client.from("cameras").update({ floor_id: "00000000-0000-4000-8000-000000000000" }).eq("id", cam).select();
    expect(ghost.error).toBeTruthy();
  });
});

describe("people limited to sites", () => {
  it("see only their sites' cameras and events; everyone else sees all", async () => {
    const c = await makeCompany("scoped");
    const [north, south] = (await must(c.admin.client.from("sites").insert([
      { tenant_id: c.tenantId, name: "North" }, { tenant_id: c.tenantId, name: "South" },
    ]).select("id, name"))) as { id: string; name: string }[];
    const camN = await addCamera(c, "N1", { site_id: north.id });
    const camS = await addCamera(c, "S1", { site_id: south.id });
    const camFree = await addCamera(c, "Unplaced");
    await Promise.all([addEvent(c, { cameraId: camN }), addEvent(c, { cameraId: camS }), addEvent(c, { cameraId: camFree })]);

    const guard = await c.add("operator");
    const seesAll = (await must(guard.client.from("cameras").select("id"))) as { id: string }[];
    expect(seesAll.map((r) => r.id).sort()).toEqual([camN, camS, camFree].sort());

    await must(c.admin.client.from("user_site_access").insert({ user_id: guard.id, site_id: north.id, tenant_id: c.tenantId }).select());
    const cams = (await must(guard.client.from("cameras").select("id"))) as { id: string }[];
    expect(cams.map((r) => r.id)).toEqual([camN]);
    const events = (await must(guard.client.from("verification_logs").select("camera_id"))) as { camera_id: string }[];
    expect(events.map((r) => r.camera_id)).toEqual([camN]);
    const sites = (await must(guard.client.from("sites").select("name"))) as { name: string }[];
    expect(sites.map((s) => s.name)).toEqual(["North"]);

    // The administrator is never limited.
    expect(((await must(c.admin.client.from("cameras").select("id"))) as unknown[]).length).toBe(3);
  });

  it("only who manages accounts grants site access, and only inside the company", async () => {
    const site = (await must(a.admin.client.from("sites").insert({ tenant_id: a.tenantId, name: "Depot" }).select("id").single())) as { id: string };
    expect((await operator.client.from("user_site_access").insert({ user_id: operator.id, site_id: site.id, tenant_id: a.tenantId }).select()).error?.code).toBe("42501");
    const foreign = await a.admin.client.from("user_site_access").insert({ user_id: b.admin.id, site_id: site.id, tenant_id: a.tenantId }).select();
    expect(foreign.error?.code).toBe("42501");
  });
});

describe("entitlements", () => {
  const modules = async (c: Company) => ((await must(c.admin.client.rpc("tenant_entitlements", { p_tenant: c.tenantId }))) as { modules: string[]; state: string; edition?: string });

  it("each edition has its modules", async () => {
    const c = await makeCompany("ed", "Standard");
    let e = await modules(c);
    expect(e.state).toBe("active");
    expect(e.modules).toEqual(expect.arrayContaining(["live", "enrollment", "events", "alerts"]));
    expect(e.modules).not.toContain("incidents");

    await c.license("Professional");
    e = await modules(c);
    expect(e.modules).toEqual(expect.arrayContaining(["incidents", "investigation", "alert_rules"]));
    expect(e.modules).not.toContain("maps");

    await c.license("Enterprise");
    expect((await modules(c)).modules).toEqual(expect.arrayContaining(["maps", "copilot", "multi_site", "edge_fleet"]));
  });

  it("a licence from before editions had modules keeps the whole product", async () => {
    const c = await makeCompany("legacy", "Local");
    expect((await modules(c)).modules).toEqual(expect.arrayContaining(["incidents", "maps", "copilot"]));
  });

  it("add-ons add to an edition, and a listed set of modules is exact", async () => {
    const c = await makeCompany("addon", "Standard");
    await c.license("Standard", { entitlements: { addons: ["maps"] } });
    let e = await modules(c);
    expect(e.modules).toContain("maps");
    expect(e.modules).not.toContain("incidents");
    await c.license("Enterprise", { entitlements: { modules: ["incidents"] } });
    e = await modules(c);
    expect(e.modules).toContain("incidents");
    expect(e.modules).not.toContain("maps");
    expect(e.modules).toContain("live");
  });

  it("an expired licence keeps its modules through the grace period, then falls back to Standard", async () => {
    const c = await makeCompany("grace", "Enterprise");
    await c.license("Enterprise", { expiresInDays: -3 });
    let e = await modules(c);
    expect(e.state).toBe("grace");
    expect(e.modules).toContain("incidents");
    await c.license("Enterprise", { expiresInDays: -30 });
    e = await modules(c);
    expect(e.state).toBe("expired");
    expect(e.modules).not.toContain("incidents");
    expect(e.modules).toContain("live");
  });

  it("no licence means Standard, and one company cannot read another's", async () => {
    const c = await makeCompany("none", null);
    const e = await modules(c);
    expect(e.state).toBe("none");
    expect(e.modules).not.toContain("incidents");
    const res = await a.admin.client.rpc("tenant_entitlements", { p_tenant: c.tenantId });
    expect(res.error?.code).toBe("42501");
  });

  it("the licence's site limit is enforced", async () => {
    const c = await makeCompany("sites", "Enterprise");
    await c.license("Enterprise", { entitlements: { maxSites: 1 } });
    await must(c.admin.client.from("sites").insert({ tenant_id: c.tenantId, name: "One" }).select());
    const second = await c.admin.client.from("sites").insert({ tenant_id: c.tenantId, name: "Two" }).select();
    expect(second.error?.message).toMatch(/allows 1 site/);
  });
});

describe("the console's copy of the permission matrix", () => {
  it("is the server's", async () => {
    // Read as text: importing the console's auth module here would start a browser client.
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/contexts/AuthContext.tsx", "utf8");
    const table = /export const ROLE_PERMISSIONS[^=]*= \{([\s\S]*?)\n\};/.exec(src)![1];
    const consoleSide: Record<string, string[]> = {};
    for (const m of table.matchAll(/^ {2}(\w+): \[([\s\S]*?)\n {2}\],/gm)) {
      consoleSide[m[1]] = [...m[2].matchAll(/"(\w+)"/g)].map((x) => x[1]).filter((x) => !x.startsWith("admin_")).sort();
    }
    const roles = ["admin", "site_admin", "supervisor", "operator", "investigator", "viewer", "support", "distributor_admin"];
    expect(Object.keys(consoleSide).sort()).toEqual([...roles].sort());
    for (const role of roles) {
      const { data, error } = await service.rpc("role_permissions", { p_role: role });
      expect(error).toBeNull();
      expect(consoleSide[role], role).toEqual([...(data as string[])].sort());
    }
  });
});
