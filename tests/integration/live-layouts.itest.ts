/**
 * Saved layouts for the live camera view (20270106100000_live_layouts.sql):
 * whose they are, who may share and delete them, and that a layout never
 * shows a camera its reader may not see.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { addCamera, makeCompany, must, type Company, type Member } from "./stack";

interface Row { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any
const list = async (m: Member, tenant: string) => (await must(m.client.rpc("live_layout_list", { p_tenant: tenant }))) as Row[];
const save = (m: Member, tenant: string, name: string, layout: string, tiles: unknown, extra: Row = {}) =>
  m.client.rpc("live_layout_save", { p_tenant: tenant, p_id: null, p_name: name, p_layout: layout, p_tiles: tiles, ...extra });

describe("saved live layouts", () => {
  let a: Company, b: Company;
  let north: string, south: string, gate: string, lobby: string, dock: string, loose: string, foreign: string;
  let viewer: Member, operator: Member, northGuard: Member, support: Member, distributor: Member;

  beforeAll(async () => {
    [a, b] = await Promise.all([makeCompany("layouts-a"), makeCompany("layouts-b")]);
    [{ id: north }, { id: south }] = (await must(a.admin.client.from("sites").insert([{ tenant_id: a.tenantId, name: "North" }, { tenant_id: a.tenantId, name: "South" }]).select("id, name").order("name"))) as { id: string }[];
    [gate, lobby, dock, loose, foreign] = await Promise.all([
      addCamera(a, "Gate", { site_id: north }), addCamera(a, "Lobby", { site_id: north }), addCamera(a, "Dock", { site_id: south }),
      addCamera(a, "Loose"), addCamera(b, "Elsewhere"),
    ]);
    [viewer, operator, northGuard, support, distributor] = await Promise.all([a.add("viewer"), a.add("operator"), a.add("viewer"), a.add("support"), a.add("distributor_admin")]);
    await must(a.admin.client.from("user_site_access").insert({ user_id: northGuard.id, site_id: north, tenant_id: a.tenantId }).select());
  });

  it("keeps a layout to its owner until it is shared", async () => {
    const id = (await must(save(viewer, a.tenantId, "  My wall ", "2x2", [gate, null, "webcam", dock]))) as string;
    const mine = await list(viewer, a.tenantId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id, name: "My wall", layout: "2x2", shared: false, mine: true, tiles: [gate, null, "webcam", dock] });
    expect(await list(operator, a.tenantId)).toEqual([]);
    expect(await list(a.admin, a.tenantId)).toEqual([]);
  });

  it("lets its owner change it, and nobody else", async () => {
    const [mine] = await list(viewer, a.tenantId);
    await must(viewer.client.rpc("live_layout_save", { p_tenant: a.tenantId, p_id: mine.id, p_name: "My wall", p_layout: "3x3", p_tiles: [dock, gate] }));
    expect((await list(viewer, a.tenantId))[0]).toMatchObject({ layout: "3x3", tiles: [dock, gate] });
    const other = await operator.client.rpc("live_layout_save", { p_tenant: a.tenantId, p_id: mine.id, p_name: "Taken", p_layout: "1x1", p_tiles: [] });
    expect(other.error?.code).toBe("P0002");
    expect((await operator.client.rpc("live_layout_delete", { p_id: mine.id })).error?.code).toBe("P0002");
    expect((await list(viewer, a.tenantId))[0].name).toBe("My wall");
  });

  it("shares with the company only for someone who manages cameras", async () => {
    expect((await save(viewer, a.tenantId, "Everyone", "2x2", [gate], { p_shared: true })).error?.code).toBe("42501");
    const id = (await must(save(operator, a.tenantId, "Entrances", "2x1", [gate, dock], { p_shared: true }))) as string;
    const seen = (await list(viewer, a.tenantId)).find((l) => l.id === id);
    expect(seen).toMatchObject({ name: "Entrances", shared: true, mine: false, tiles: [gate, dock] });
    expect(typeof seen!.owner).toBe("string");
    // A viewer may use it, not remove it; an administrator may remove it.
    expect((await viewer.client.rpc("live_layout_delete", { p_id: id })).error?.code).toBe("42501");
    await must(a.admin.client.rpc("live_layout_delete", { p_id: id }));
    expect((await list(viewer, a.tenantId)).some((l) => l.id === id)).toBe(false);
  });

  it("shows a camera of another site as an empty place", async () => {
    const id = (await must(save(operator, a.tenantId, "Both sites", "2x2", [gate, dock, loose, lobby], { p_shared: true }))) as string;
    const seen = (await list(northGuard, a.tenantId)).find((l) => l.id === id)!;
    expect(seen.tiles).toEqual([gate, null, null, lobby]);
    // Someone limited to a site cannot put another site's camera in a layout of their own.
    expect((await save(northGuard, a.tenantId, "Sneaky", "1x1", [dock])).error?.code).toBe("22023");
    await must(save(northGuard, a.tenantId, "North only", "2x1", [gate, lobby]));
  });

  it("empties the place of a camera that has been removed", async () => {
    const gone = await addCamera(a, "Temporary");
    const id = (await must(save(a.admin, a.tenantId, "With temporary", "2x1", [gone, gate]))) as string;
    await must(a.admin.client.from("cameras").delete().eq("id", gone).select());
    expect((await list(a.admin, a.tenantId)).find((l) => l.id === id)!.tiles).toEqual([null, gate]);
  });

  it("refuses what is not a layout", async () => {
    const t = a.tenantId;
    expect((await save(viewer, t, "", "2x2", [])).error?.code).toBe("22023");
    expect((await save(viewer, t, "x".repeat(81), "2x2", [])).error?.code).toBe("22023");
    expect((await save(viewer, t, "Odd", "5x5", [])).error?.code).toBe("22023");
    expect((await save(viewer, t, "Too many", "1x1", [gate, dock])).error?.code).toBe("22023");
    expect((await save(viewer, t, "Twice", "2x2", [gate, gate])).error?.code).toBe("22023");
    expect((await save(viewer, t, "Numbers", "2x2", [1])).error?.code).toBe("22023");
    expect((await save(viewer, t, "Not a list", "2x2", { a: 1 })).error?.code).toBe("22023");
    expect((await save(viewer, t, "Unknown", "2x2", ["00000000-0000-4000-8000-000000000000"])).error?.code).toBe("22023");
    expect((await save(viewer, t, "Not theirs", "2x2", [foreign])).error?.code).toBe("22023");
    // The same name twice, whatever the capitals.
    expect((await save(viewer, t, "my WALL", "1x1", [])).error?.code).toBe("23505");
    // The biggest grid holds 1,024 places.
    await must(save(viewer, t, "Wall of everything", "32x32", [...Array.from({ length: 1023 }, () => null), gate]));
  });

  it("is closed to another company, to people who cannot see cameras, and to the table itself", async () => {
    expect((await b.admin.client.rpc("live_layout_list", { p_tenant: a.tenantId })).error?.code).toBe("42501");
    expect((await save(b.admin, a.tenantId, "Theirs", "1x1", [])).error?.code).toBe("42501");
    const [mine] = await list(viewer, a.tenantId);
    expect((await b.admin.client.rpc("live_layout_delete", { p_id: mine.id })).error?.code).toBe("P0002");
    expect((await distributor.client.rpc("live_layout_list", { p_tenant: a.tenantId })).error?.code).toBe("42501");
    expect(await list(support, a.tenantId)).toEqual(expect.any(Array));
    expect(await list(b.admin, b.tenantId)).toEqual([]);
    const direct = await viewer.client.from("live_layouts").select("id");
    expect(direct.error ?? direct.data).toSatisfy((r: unknown) => !Array.isArray(r) || r.length === 0);
    const write = await viewer.client.from("live_layouts").insert({ tenant_id: a.tenantId, owner_id: viewer.id, name: "Direct", layout: "1x1" });
    expect(write.error).not.toBeNull();
  });
});
