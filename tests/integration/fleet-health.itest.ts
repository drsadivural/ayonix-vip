/**
 * Device and system health (20270108100000_fleet_health.sql): what each
 * device's state is and why, its history, what may be asked of it and by
 * whom, and that a check nobody made is never called healthy.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { addCamera, makeCompany, must, service, type Company, type Member } from "./stack";

interface Row { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any
const REMOTE = { remote: ["DIAGNOSTICS", "COLLECT_LOGS"] };
const sys = (cpu: number, memory: number, disk: number, temperature?: number) =>
  ({ system: { cpu: { percent: cpu }, memory: { percent: memory }, disk: { percent: disk }, ...(temperature ? { temperature } : {}) } });

async function addDevice(c: Company, name: string, extra: Row = {}): Promise<string> {
  const row = (await must(service.from("gateways").insert({
    tenant_id: c.tenantId, name, status: "ONLINE", kind: "aibox", last_seen_at: new Date().toISOString(),
    capabilities: REMOTE, stats: sys(20, 40, 30), ...extra,
  }).select("id").single())) as Row;
  return row.id;
}
const fleet = async (m: Member, t: string) => (await must(m.client.rpc("fleet_overview", { p_tenant: t }))) as Row;
const health = async (m: Member, t: string) => {
  const r = (await must(m.client.rpc("system_health", { p_tenant: t }))) as Row;
  return Object.fromEntries((r.checks as Row[]).map((c) => [c.key, c])) as Record<string, Row>;
};
const codes = (d: Row) => (d.problems as Row[]).map((p) => `${p.code}:${p.severity}`).sort();

describe("fleet and system health", () => {
  let a: Company, b: Company, plain: Company;
  let support: Member, supervisor: Member, viewer: Member, northAdmin: Member;
  let north: string, south: string;
  const id: Record<string, string> = {};

  beforeAll(async () => {
    [a, b, plain] = await Promise.all([makeCompany("fleet-a"), makeCompany("fleet-b"), makeCompany("fleet-pro", "Professional")]);
    [{ id: north }, { id: south }] = (await must(a.admin.client.from("sites").insert([{ tenant_id: a.tenantId, name: "North" }, { tenant_id: a.tenantId, name: "South" }]).select("id, name").order("name"))) as { id: string }[];
    [support, supervisor, viewer, northAdmin] = await Promise.all([a.add("support"), a.add("supervisor"), a.add("viewer"), a.add("site_admin")]);
    await must(a.admin.client.from("user_site_access").insert({ user_id: northAdmin.id, site_id: north, tenant_id: a.tenantId }).select());
    id.good = await addDevice(a, "Good", { site_id: north });
    id.full = await addDevice(a, "Full", { site_id: south, stats: sys(99, 92, 97, 80) });
    id.gone = await addDevice(a, "Gone", { site_id: south, status: "OFFLINE", last_seen_at: new Date(Date.now() - 3_600_000).toISOString(), stats: sys(99, 99, 99) });
    id.fresh = await addDevice(a, "Fresh", { status: "OFFLINE", last_seen_at: null, stats: {} });
    id.revoked = await addDevice(a, "Revoked", { status: "REVOKED" });
    id.old = await addDevice(a, "Old agent", { capabilities: {}, site_id: north });
    id.cams = await addDevice(a, "Cameras", { site_id: north, stats: { ...sys(1, 1, 1), cameras: { x: { state: "running" }, y: { state: "error", last_error: "no route" } } } });
    id.other = await addDevice(b, "Elsewhere");
  });

  it("gives each device a state and the reasons for it", async () => {
    const f = await fleet(a.admin, a.tenantId);
    const by = Object.fromEntries((f.devices as Row[]).map((d) => [d.name, d]));
    expect(Object.keys(by).sort()).toEqual(["Cameras", "Fresh", "Full", "Gone", "Good", "Old agent", "Revoked"]);
    expect(by.Good.state).toBe("healthy");
    expect(by.Full.state).toBe("critical");
    expect(codes(by.Full).filter((c) => !c.startsWith("outdated"))).toEqual(["cpu:warning", "disk:critical", "memory:warning", "temperature:warning"]);
    expect(by.Cameras.state).toBe("warning");
    expect(codes(by.Cameras)).toContain("cameras:warning");
    expect(by.Fresh.state).toBe("never");
    expect(by.Revoked).toMatchObject({ state: "disabled", problems: [] });
    expect(f.totals).toMatchObject({ devices: 7, healthy: 2, critical: 1, warning: 1, offline: 1, never: 1, disabled: 1 });
    // What needs somebody comes first.
    expect((f.devices as Row[])[0].name).toBe("Full");
  });

  it("does not repeat a silent device's old figures as current", async () => {
    const gone = ((await fleet(a.admin, a.tenantId)).devices as Row[]).find((d) => d.name === "Gone")!;
    expect(gone.state).toBe("offline");
    expect(codes(gone)).toEqual(["offline:critical"]);
    expect(gone.system).toEqual({});
  });

  it("compares versions by number, not by letter", async () => {
    const older = async (have: string | null, latest: string | null) => must(service.rpc("version_older", { p_have: have, p_latest: latest }));
    expect(await older("1.0.9", "1.0.10")).toBe(true);
    expect(await older("1.0.10", "1.0.9")).toBe(false);
    expect(await older("v1.2.0", "1.2.0")).toBe(false);
    expect(await older(null, "1.0.0")).toBe(true);
    expect(await older("1.0.0", null)).toBe(false);
  });

  it("is for roles that may see system health, in their own company and sites", async () => {
    expect((await viewer.client.rpc("fleet_overview", { p_tenant: a.tenantId })).error?.code).toBe("42501");
    expect((await viewer.client.rpc("system_health", { p_tenant: a.tenantId })).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("fleet_overview", { p_tenant: a.tenantId })).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("system_health", { p_tenant: a.tenantId })).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("device_health_history", { p_gateway: id.good })).error?.code).toBe("P0002");
    const mine = await fleet(northAdmin, a.tenantId);
    expect((mine.devices as Row[]).map((d) => d.name).sort()).toEqual(["Cameras", "Good", "Old agent"]);
    expect((await northAdmin.client.rpc("device_health_history", { p_gateway: id.full })).error?.code).toBe("P0002");
    expect((await health(northAdmin, a.tenantId)).devices).toMatchObject({ state: "ok", of: 3 });
  });

  it("keeps a sample at most every five minutes, for seven days", async () => {
    const beat = (stats: Row) => must(service.from("gateways").update({ status: "ONLINE", last_seen_at: new Date().toISOString(), stats }).eq("id", id.good).select("id"));
    await must(service.from("device_health_samples").insert({ tenant_id: a.tenantId, gateway_id: id.good, at: new Date(Date.now() - 9 * 86_400_000).toISOString(), cpu: 5 }).select("id"));
    await beat(sys(21, 41, 31, 50));
    await beat(sys(77, 77, 77));
    const rows = (await must(service.from("device_health_samples").select("*").eq("gateway_id", id.good))) as Row[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ cpu: 21, memory: 41, disk: 31, temperature: 50, cameras_running: 0 });
    const seen = (await must(supervisor.client.rpc("device_health_history", { p_gateway: id.good, p_hours: 24 }))) as Row[];
    expect(seen).toHaveLength(1);
    // The table itself is not readable, only the function.
    expect((await a.admin.client.from("device_health_samples").select("*")).error).toBeTruthy();
  });

  it("never lets odd figures stop a heartbeat", async () => {
    const odd = await addDevice(a, "Odd", { site_id: south });
    await must(service.from("gateways").update({ stats: { system: { cpu: "hot", memory: { percent: "x" } }, cameras: [1, 2] } }).eq("id", odd).select("id"));
    const d = ((await fleet(a.admin, a.tenantId)).devices as Row[]).find((x) => x.name === "Odd")!;
    expect(d.state).toBe("healthy");
    expect(d.system).toEqual({});
    await must(service.from("gateways").delete().eq("id", odd).select("id"));
  });

  it("asks a device for diagnostics once, records who asked, and returns the answer", async () => {
    const first = (await must(support.client.rpc("device_command_request", { p_gateway: id.good, p_type: "DIAGNOSTICS" }))) as string;
    expect(await must(a.admin.client.rpc("device_command_request", { p_gateway: id.good, p_type: "DIAGNOSTICS" }))).toBe(first);
    await must(service.from("gateway_commands").update({ status: "DONE", result: { agent: { version: "9" } } }).eq("id", first).select("id"));
    const list = (await must(support.client.rpc("device_commands", { p_gateway: id.good }))) as Row[];
    expect(list[0]).toMatchObject({ id: first, status: "DONE", result: { agent: { version: "9" } } });
    expect(list[0].requested_by_name).toMatch(/^support/);
    const trail = (await must(service.from("audit_trail").select("action, actor_id").eq("tenant_id", a.tenantId).eq("action", "device.diagnostics"))) as Row[];
    expect(trail).toEqual([{ action: "device.diagnostics", actor_id: support.id }]);
  });

  it("refuses the wrong role, a silent device, old software and anything else", async () => {
    const ask = (m: Member, g: string, t = "COLLECT_LOGS") => m.client.rpc("device_command_request", { p_gateway: g, p_type: t });
    expect((await ask(supervisor, id.good)).error?.code).toBe("42501");
    expect((await ask(b.admin, id.good)).error?.code).toBe("P0002");
    expect((await ask(northAdmin, id.full)).error?.code).toBe("P0002");
    expect((await ask(a.admin, id.gone)).error).toMatchObject({ code: "22023", hint: "offline" });
    expect((await ask(a.admin, id.old)).error).toMatchObject({ code: "22023", hint: "unsupported" });
    expect((await ask(a.admin, id.good, "REBOOT")).error?.code).toBe("22023");
  });

  it("keeps what a device answered to those who manage devices", async () => {
    const read = async (m: Member) => (await must(m.client.from("gateway_commands").select("id").eq("gateway_id", id.good).eq("command_type", "DIAGNOSTICS"))) as Row[];
    expect(await read(viewer)).toEqual([]);
    expect(await read(supervisor)).toEqual([]);
    expect(await read(support)).toHaveLength(1);
    // Other commands stay readable as before.
    await must(service.from("gateway_commands").insert({ tenant_id: a.tenantId, gateway_id: id.good, command_type: "CAMERA_PROBE", params: {} }).select("id"));
    expect((await must(viewer.client.from("gateway_commands").select("id").eq("command_type", "CAMERA_PROBE"))) as Row[]).toHaveLength(1);
  });

  it("does not let the browser forge a request around the checks", async () => {
    const write = (m: Member, command_type: string) => m.client.from("gateway_commands").insert({ tenant_id: a.tenantId, gateway_id: id.good, command_type, params: {} });
    for (const type of ["COLLECT_LOGS", "DIAGNOSTICS", "AGENT_UPDATE"]) {
      expect((await write(viewer, type)).error?.code).toBe("42501");
      expect((await write(a.admin, type)).error?.code).toBe("42501");
    }
    // Nor turn a harmless command into one.
    const [probe] = (await must(service.from("gateway_commands").insert({ tenant_id: a.tenantId, gateway_id: id.good, command_type: "ONVIF_DISCOVER", params: {} }).select("id"))) as Row[];
    await viewer.client.from("gateway_commands").update({ command_type: "AGENT_UPDATE" }).eq("id", probe.id);
    expect(((await must(service.from("gateway_commands").select("command_type").eq("id", probe.id))) as Row[])[0].command_type).toBe("ONVIF_DISCOVER");
  });

  it("lets only those who manage devices change, remove or place them", async () => {
    await viewer.client.from("gateways").update({ name: "Mine" }).eq("id", id.cams);
    await supervisor.client.from("gateways").delete().eq("id", id.cams);
    expect(((await must(service.from("gateways").select("name").eq("id", id.cams))) as Row[])).toEqual([{ name: "Cameras" }]);
    const place = (m: Member, g: string, site: string | null) => m.client.rpc("device_place", { p_gateway: g, p_site: site });
    expect((await place(supervisor, id.fresh, south)).error?.code).toBe("42501");
    const [foreign] = (await must(service.from("sites").insert({ tenant_id: b.tenantId, name: "Theirs" }).select("id"))) as Row[];
    expect((await place(a.admin, id.fresh, foreign.id)).error?.code).toBe("P0002");
    expect((await place(northAdmin, id.good, south)).error?.code).toBe("P0002");
    expect((await place(northAdmin, id.good, null)).error?.code).toBe("42501");
    await must(place(support, id.fresh, south));
    const d = ((await fleet(a.admin, a.tenantId)).devices as Row[]).find((x) => x.name === "Fresh")!;
    expect(d.site_name).toBe("South");
  });

  it("says a request nobody collected has expired", async () => {
    const [c] = (await must(service.from("gateway_commands").insert({ tenant_id: a.tenantId, gateway_id: id.cams, command_type: "COLLECT_LOGS", params: {}, created_at: new Date(Date.now() - 600_000).toISOString() }).select("id"))) as Row[];
    const list = (await must(a.admin.client.rpc("device_commands", { p_gateway: id.cams }))) as Row[];
    expect(list.find((x) => x.id === c.id)!.status).toBe("EXPIRED");
  });

  it("needs the fleet module for history and requests, not for the overview", async () => {
    const g = await addDevice(plain, "Box");
    expect((await fleet(plain.admin, plain.tenantId)).totals.devices).toBe(1);
    expect((await plain.admin.client.rpc("device_health_history", { p_gateway: g })).error?.code).toBe("PT402");
    expect((await plain.admin.client.rpc("device_command_request", { p_gateway: g, p_type: "DIAGNOSTICS" })).error?.code).toBe("PT402");
  });

  it("calls what was never checked unknown", async () => {
    const h = await health(plain.admin, plain.tenantId);
    expect(h.database.state).toBe("ok");
    expect(h.engine.state).toBe("unknown");
    expect(h.cameras.state).toBe("unknown");
    expect(h.notifications.state).toBe("unknown");
    expect(h.licence).toMatchObject({ state: "ok", edition: "Professional" });
  });

  it("reports the recognition service from its last check, and only while that is recent", async () => {
    const report = (up: boolean) => must(service.rpc("engine_state_report", { p_tenant: a.tenantId, p_up: up, p_detail: up ? null : "No answer." }));
    await report(true);
    expect((await health(a.admin, a.tenantId)).engine.state).toBe("ok");
    await report(false);
    expect((await health(a.admin, a.tenantId)).engine).toMatchObject({ state: "critical", detail: "No answer." });
    const open = (await must(service.from("alerts").select("kind").eq("tenant_id", a.tenantId).eq("kind", "engine_offline"))) as Row[];
    expect(open).toHaveLength(1);
    await must(service.from("health_marks").update({ at: new Date(Date.now() - 1_200_000).toISOString() }).eq("tenant_id", a.tenantId).select("key"));
    expect((await health(a.admin, a.tenantId)).engine).toMatchObject({ state: "unknown", stale: true });
    expect((await a.admin.client.rpc("engine_state_report", { p_tenant: a.tenantId, p_up: true })).error).toBeTruthy();
  });

  it("counts silent devices, failing cameras and the licence", async () => {
    await addCamera(a, "Up", { site_id: north });
    await addCamera(a, "Down", { site_id: north, status: "OFFLINE" });
    let h = await health(a.admin, a.tenantId);
    expect(h.devices).toMatchObject({ state: "critical", count: 1 });
    expect(h.cameras).toMatchObject({ state: "warning", value: 1, of: 2, count: 1 });
    await plain.license("Professional", { expiresInDays: -1, maxCameras: 1 });
    await addCamera(plain, "Only").catch(() => undefined);
    h = await health(plain.admin, plain.tenantId);
    expect(h.licence.state).toBe("warning");
    await plain.license("Professional", { expiresInDays: -400 });
    expect((await health(plain.admin, plain.tenantId)).licence.state).toBe("critical");
  });
});
