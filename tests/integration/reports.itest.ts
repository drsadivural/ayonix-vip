/**
 * Reports (20270109100000_reports.sql): the figures are counted right, in the
 * reader's time zone and sites; schedules make one report a period and
 * announce it; and nobody reads another company's.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { addCamera, addEvent, addPerson, makeCompany, must, service, type Company, type Member } from "./stack";

interface Row { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any
const D = "2026-06-10", E = "2026-06-12";
const report = (m: Member, t: string, over: Row = {}) => m.client.rpc("security_report", { p_tenant: t, p_since: `${D}T00:00:00Z`, p_until: `${E}T00:00:00Z`, p_tz: "UTC", ...over });
const saveArgs = (t: string, over: Row = {}) => ({ p_tenant: t, p_id: null, p_name: "Daily", p_cadence: "daily", p_hour: 7, p_tz: "Asia/Tokyo", ...over });

describe("reports", () => {
  let a: Company, b: Company, std: Company;
  let investigator: Member, viewer: Member, northAdmin: Member;
  let north: string, south: string, gate: string, dock: string, channel: string;

  beforeAll(async () => {
    [a, b, std] = await Promise.all([makeCompany("rep-a"), makeCompany("rep-b"), makeCompany("rep-std", "Standard")]);
    [{ id: north }, { id: south }] = (await must(a.admin.client.from("sites").insert([{ tenant_id: a.tenantId, name: "North" }, { tenant_id: a.tenantId, name: "South" }]).select("id, name").order("name"))) as { id: string }[];
    [investigator, viewer, northAdmin, gate, dock] = await Promise.all([a.add("investigator"), a.add("viewer"), a.add("site_admin"),
      addCamera(a, "Gate", { site_id: north }), addCamera(a, "Dock", { site_id: south })]);
    await addCamera(a, "Quiet", { site_id: south });
    await must(a.admin.client.from("user_site_access").insert({ user_id: northAdmin.id, site_id: north, tenant_id: a.tenantId }).select());
    const [p, q] = await Promise.all([addPerson(a, "Ada"), addPerson(a, "Bo")]);
    const ids = [
      await addEvent(a, { cameraId: gate, personId: p, at: `${D}T01:30:00Z` }),
      await addEvent(a, { cameraId: gate, personId: p, at: `${D}T16:00:00Z` }), // the 11th in Tokyo
      await addEvent(a, { cameraId: dock, personId: q, at: `2026-06-11T10:00:00Z` }),
    ];
    await addEvent(a, { cameraId: gate, matched: false, at: `2026-06-11T10:59:00Z` });
    await addEvent(a, { cameraId: gate, matched: false, at: `${E}T00:00:00Z` }); // the end itself is outside
    await addEvent(a, { cameraId: gate, matched: false, at: `2026-06-09T05:00:00Z` }); // the period before
    await addEvent(b, { matched: false, at: `${D}T05:00:00Z` });
    await must(service.from("event_reviews").insert([{ event_id: ids[0], tenant_id: a.tenantId, status: "confirmed" }, { event_id: ids[1], tenant_id: a.tenantId, status: "unsure" }]).select("event_id"));
    await must(service.from("alerts").delete().eq("tenant_id", a.tenantId).select("id"));
    const al = (over: Row) => ({ tenant_id: a.tenantId, kind: "camera_offline", severity: "high", status: "resolved", dedupe_key: crypto.randomUUID(), camera_id: gate, created_at: `${D}T02:00:00Z`, resolution: "resolved", resolved_at: null, ...over });
    await must(service.from("alerts").insert([
      al({ resolved_at: `${D}T02:10:00Z` }), al({ resolved_at: `${D}T02:30:00Z` }),
      al({ resolved_at: `${D}T02:00:01Z`, resolution: "auto" }),
      al({ status: "open", resolution: null, kind: "watchlist_match", severity: "critical", camera_id: dock }),
    ]).select("id"));
    channel = ((await must(service.from("notification_channels").insert({ tenant_id: a.tenantId, name: "Hook", kind: "webhook", config: { url: "https://hooks.example.test/x" } }).select("id"))) as Row[])[0].id;
  });

  it("counts a period, and the one before it", async () => {
    const r = (await must(report(a.admin, a.tenantId))) as Row;
    expect(r.events).toEqual({ total: 4, matched: 3, unknown: 1, people: 2 });
    expect(r.previous).toMatchObject({ events: 1, matched: 0, alerts: 0 });
    expect(r.days).toEqual([{ day: D, total: 2, matched: 2 }, { day: "2026-06-11", total: 2, matched: 1 }]);
    expect(r.hours).toHaveLength(24);
    expect([r.hours[1], r.hours[10], r.hours[16]]).toEqual([1, 2, 1]);
    expect(r.cameras).toEqual([{ name: "Gate", site: "North", events: 3, matched: 2 }, { name: "Dock", site: "South", events: 1, matched: 1 }]);
    expect(r).toMatchObject({ cameras_silent: 1, cameras_total: 3 });
    expect(r.reviews).toEqual({ confirmed: 1, rejected: 0, unsure: 1, none: 1 });
  });

  it("times only what people handled", async () => {
    const { alerts } = (await must(report(a.admin, a.tenantId))) as Row;
    expect(alerts).toEqual({ raised: 4, still_open: 1, handled: 2, median_minutes: 20, by_kind: { camera_offline: 3, watchlist_match: 1 }, by_severity: { high: 3, critical: 1 } });
    const quiet = (await must(report(b.admin, b.tenantId))) as Row;
    expect(quiet.alerts.median_minutes).toBeNull();
  });

  it("puts events on the reader's day", async () => {
    const r = (await must(report(a.admin, a.tenantId, { p_since: "2026-06-09T15:00:00Z", p_until: "2026-06-11T15:00:00Z", p_tz: "Asia/Tokyo" }))) as Row;
    expect(r.days).toEqual([{ day: "2026-06-10", total: 1, matched: 1 }, { day: "2026-06-11", total: 3, matched: 2 }]);
    expect((await report(a.admin, a.tenantId, { p_tz: "Mars/Base" })).error?.code).toBe("22023");
  });

  it("stays within the reader's sites and permissions", async () => {
    const r = (await must(report(northAdmin, a.tenantId))) as Row;
    expect(r.events.total).toBe(3);
    expect(r.cameras.map((c: Row) => c.name)).toEqual(["Gate"]);
    expect(r.enrolment).toBeNull();
    expect(((await must(report(a.admin, a.tenantId, { p_site: south }))) as Row).events.total).toBe(1);
    expect((await report(northAdmin, a.tenantId, { p_site: south })).error?.code).toBe("P0002");
    expect((await report(viewer, a.tenantId)).error?.code).toBe("42501");
    expect((await report(b.admin, a.tenantId)).error?.code).toBe("42501");
    expect((await report(std.admin, std.tenantId)).error?.code).toBe("PT402");
    expect((await report(investigator, a.tenantId)).error).toBeNull();
    expect((await a.admin.client.rpc("report_build", { p_tenant: b.tenantId, p_since: D, p_until: E, p_tz: "UTC", p_scope: null, p_incidents: true })).error).toBeTruthy();
  });

  it("refuses a period that is backwards or too long", async () => {
    expect((await report(a.admin, a.tenantId, { p_until: `${D}T00:00:00Z` })).error?.code).toBe("22023");
    expect((await report(a.admin, a.tenantId, { p_since: "2024-01-01T00:00:00Z" })).error?.code).toBe("22023");
  });

  it("knows when a schedule is next due, and which period it covers", async () => {
    const next = async (c: string, after: string, tz = "Asia/Tokyo") => new Date((await must(service.rpc("report_next", { p_cadence: c, p_hour: 7, p_tz: tz, p_after: after }))) as string).toISOString();
    expect(await next("daily", "2026-06-10T00:00:00Z")).toBe("2026-06-10T22:00:00.000Z");
    expect(await next("weekly", "2026-06-10T00:00:00Z")).toBe("2026-06-14T22:00:00.000Z");
    expect(await next("monthly", "2026-06-10T00:00:00Z")).toBe("2026-06-30T22:00:00.000Z");
    const period = async (c: string, at: string, tz: string) => { const x = (await must(service.rpc("report_period", { p_cadence: c, p_tz: tz, p_at: at }))) as Row; const r = Array.isArray(x) ? x[0] : x; return [r.since, r.until].map((d) => new Date(d).toISOString()); };
    expect(await period("weekly", "2026-06-14T22:00:00Z", "Asia/Tokyo")).toEqual(["2026-06-07T15:00:00.000Z", "2026-06-14T15:00:00.000Z"]);
    // The day the clocks change has 23 hours.
    expect(await period("daily", "2026-03-30T06:00:00Z", "Europe/Madrid")).toEqual(["2026-03-28T23:00:00.000Z", "2026-03-29T22:00:00.000Z"]);
  });

  it("makes one report a period, keeps it and announces it", async () => {
    const id = (await must(a.admin.client.rpc("report_schedule_save", saveArgs(a.tenantId, { p_channels: [channel], p_site: north })))) as string;
    const due = () => must(service.from("report_schedules").update({ next_run_at: new Date(Date.now() - 1000).toISOString() }).eq("id", id).select("id"));
    await due(); await must(service.rpc("report_schedules_run"));
    await due(); await must(service.rpc("report_schedules_run"));
    const runs = (await must(investigator.client.from("report_runs").select("*").eq("schedule_id", id))) as Row[];
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ name: "Daily", site_name: "North", cadence: "daily" });
    expect(runs[0].data.events).toMatchObject({ total: 0 });
    const out = (await must(service.from("notification_outbox").select("kind, payload").eq("tenant_id", a.tenantId).like("idempotency_key", "report:%"))) as Row[];
    expect(out).toHaveLength(1);
    expect(out[0].payload).toMatchObject({ trigger: "report", title: "Daily", link: `/reports?run=${runs[0].id}` });
    const [s] = (await must(a.admin.client.from("report_schedules").select("next_run_at, last_error").eq("id", id))) as Row[];
    expect(new Date(s.next_run_at).getTime()).toBeGreaterThan(Date.now());
    expect(s.last_error).toBeNull();
    // Deleting the schedule keeps what it made.
    await must(a.admin.client.rpc("report_schedule_delete", { p_id: id }));
    expect((await must(a.admin.client.from("report_runs").select("id").eq("id", runs[0].id))) as Row[]).toHaveLength(1);
    expect((await must(viewer.client.from("report_runs").select("id"))) as Row[]).toEqual([]);
    expect((await must(b.admin.client.from("report_runs").select("id"))) as Row[]).toEqual([]);
  });

  it("keeps a whole-company report from someone who sees one site", async () => {
    const id = (await must(a.admin.client.rpc("report_schedule_save", saveArgs(a.tenantId, { p_name: "Everything" })))) as string;
    await must(service.from("report_schedules").update({ next_run_at: new Date(0).toISOString() }).eq("id", id).select("id"));
    await must(service.rpc("report_schedules_run"));
    const names = async (m: Member) => ((await must(m.client.from("report_runs").select("name"))) as Row[]).map((r) => r.name).sort();
    expect(await names(a.admin)).toEqual(["Daily", "Everything"]);
    expect(await names(northAdmin)).toEqual(["Daily"]);
    expect((await northAdmin.client.rpc("report_schedule_delete", { p_id: id })).error?.code).toBe("P0002");
    expect((await northAdmin.client.rpc("report_schedule_save", saveArgs(a.tenantId))).error?.code).toBe("22023");
  });

  it("refuses schedules it should not make", async () => {
    const save = (m: Member, over: Row = {}, t = a.tenantId) => m.client.rpc("report_schedule_save", saveArgs(t, over));
    expect((await save(investigator)).error?.code).toBe("42501");
    expect((await save(b.admin)).error?.code).toBe("42501");
    expect((await save(a.admin, { p_name: " " })).error?.code).toBe("22023");
    expect((await save(a.admin, { p_cadence: "hourly" })).error?.code).toBe("22023");
    expect((await save(a.admin, { p_tz: "Nowhere" })).error?.code).toBe("22023");
    expect((await save(b.admin, { p_channels: [channel] }, b.tenantId)).error?.code).toBe("P0002");
    expect((await a.admin.client.from("report_schedules").insert({ tenant_id: a.tenantId, name: "x", cadence: "daily", next_run_at: new Date().toISOString() })).error).toBeTruthy();
    expect((await a.admin.client.rpc("report_schedules_run")).error).toBeTruthy();
  });

  it("says on the schedule when the licence stops it", async () => {
    const c = await makeCompany("rep-lapsed");
    const id = (await must(c.admin.client.rpc("report_schedule_save", saveArgs(c.tenantId)))) as string;
    await c.license("Standard");
    await must(service.from("report_schedules").update({ next_run_at: new Date(0).toISOString() }).eq("id", id).select("id"));
    await must(service.rpc("report_schedules_run"));
    const [s] = (await must(service.from("report_schedules").select("last_error, next_run_at").eq("id", id))) as Row[];
    expect(s.last_error).toMatch(/licence/);
    expect(new Date(s.next_run_at).getTime()).toBeGreaterThan(Date.now());
    expect((await must(service.from("report_runs").select("id").eq("tenant_id", c.tenantId))) as Row[]).toEqual([]);
  });

  it("corrects the dashboard: unsure reviews counted, rejected incidents not open", async () => {
    const [p] = (await must(service.from("persons").select("id").eq("tenant_id", a.tenantId).eq("display_name", "Ada"))) as Row[];
    await must(service.from("watchlist_items").insert({ tenant_id: a.tenantId, person_id: p.id, status: "active" }).select("id"));
    await must(service.from("incidents").insert({ tenant_id: a.tenantId, number: "R-1", title: "Wrong", priority: "low", status: "rejected", source: "manual" }).select("id"));
    const o = (await must(a.admin.client.rpc("security_overview", { p_tenant: a.tenantId, p_since: `${D}T00:00:00Z`, p_until: `${E}T00:00:00Z` }))) as Row;
    expect(o.watchlist).toMatchObject({ confirmed: 1, inconclusive: 1, pending: 0 });
    expect(o.incidents.open).toBe(0);
  });
});
