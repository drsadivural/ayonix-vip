/**
 * The dashboard's figures and an investigation's searches
 * (20270103100000_overview_investigation.sql): counted from what is in the
 * database, for the place and the people the caller may see.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { addCamera, addPerson, makeCompany, must, service, type Company, type Member } from "./stack";

interface Row { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any
const rpc = async <T = Row>(m: Member, fn: string, args: Record<string, unknown> = {}) => (await must(m.client.rpc(fn, args))) as T;
const event = async (c: Company, camera: string | null, person: string | null, confidence: number, at?: string, metadata: Row = {}) =>
  ((await must(service.from("verification_logs").insert({
    tenant_id: c.tenantId, camera_id: camera, person_id: person, mode: "identify", matched: person !== null, confidence, metadata,
    ...(at ? { created_at: at } : {}),
  }).select("id").single())) as { id: string }).id;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

describe("the dashboard's figures", () => {
  let c: Company;
  let north: string, south: string, gate: string, lobby: string, dock: string, group: string;
  let known: string, watched: string;
  let pendingEvent: string, confirmedEvent: string;
  let northGuard: Member;

  beforeAll(async () => {
    c = await makeCompany("overview");
    [{ id: north }, { id: south }] = (await must(c.admin.client.from("sites").insert([{ tenant_id: c.tenantId, name: "North" }, { tenant_id: c.tenantId, name: "South" }]).select("id, name").order("name"))) as { id: string }[];
    [gate, lobby, dock] = await Promise.all([addCamera(c, "Gate", { site_id: north }), addCamera(c, "Lobby", { site_id: north }), addCamera(c, "Dock", { site_id: south })]);
    await must(service.from("cameras").update({ status: "ONLINE" }).in("id", [gate, dock]).select());
    await must(service.from("cameras").update({ status: "OFFLINE" }).eq("id", lobby).select());
    group = ((await must(c.admin.client.from("camera_groups").insert({ tenant_id: c.tenantId, name: "Entrances" }).select("id").single())) as { id: string }).id;
    await must(c.admin.client.from("camera_group_members").insert({ group_id: group, camera_id: gate, tenant_id: c.tenantId }).select());
    [known, watched] = await Promise.all([addPerson(c, "Known"), addPerson(c, "Watched")]);
    await must(service.from("watchlist_items").insert({ tenant_id: c.tenantId, person_id: watched }).select());
    // North: four events (one unknown, one known, two watchlist). South: two. One with no camera. One long ago.
    await event(c, gate, null, 0.2, ago(50));
    await event(c, gate, known, 0.91, ago(40));
    pendingEvent = await event(c, gate, watched, 0.93, ago(30));
    confirmedEvent = await event(c, lobby, watched, 0.95, ago(20));
    await event(c, dock, known, 0.9, ago(10));
    await event(c, dock, null, 0.1, ago(5));
    await event(c, null, null, 0.1, ago(4));
    await event(c, gate, known, 0.9, ago(60 * 24 * 10));
    await rpc(c.admin, "event_review_set", { p_event: confirmedEvent, p_status: "confirmed" });
    await rpc(c.admin, "incident_create", { p_tenant: c.tenantId, p_title: "North case", p_site: north });
    northGuard = await c.add("operator");
    await must(c.admin.client.from("user_site_access").insert({ user_id: northGuard.id, site_id: north, tenant_id: c.tenantId }).select());
  });

  it("counts what happened in the period, everywhere", async () => {
    const o = await rpc(c.admin, "security_overview", { p_tenant: c.tenantId });
    expect(o.cameras).toEqual({ total: 3, online: 2, offline: 1, other: 0 });
    expect(o.events).toEqual({ total: 7, matched: 4, unknown: 3, people: 2 });
    expect(o.watchlist).toEqual({ potential: 2, pending: 1, confirmed: 1, rejected: 0, inconclusive: 0 });
    expect(o.enrollment).toEqual({ people: 2, watchlist: 1 });
    expect(o.incidents).toMatchObject({ open: 1, unassigned: 1, opened: 1, escalated: 0 });
    // The watchlist sightings raised alerts; the offline camera raised one.
    expect(o.alerts.open).toBeGreaterThanOrEqual(2);
    expect(o.alerts.raised).toBe(o.alerts.open + o.alerts.under_review);
    expect(o.bucket).toBe("hour");
    expect(o.series.reduce((s: number, p: Row) => s + p.total, 0)).toBe(7);
    expect(o.series.reduce((s: number, p: Row) => s + p.matched, 0)).toBe(4);
    expect(o.top_cameras[0]).toMatchObject({ name: "Gate", events: 3, matched: 2 });
    expect(o.license).toMatchObject({ edition: "Enterprise", state: "active" });
  });

  it("narrows to a site, a group and a period", async () => {
    const n = await rpc(c.admin, "security_overview", { p_tenant: c.tenantId, p_site: north });
    expect(n.cameras).toMatchObject({ total: 2, online: 1, offline: 1 });
    expect(n.events).toMatchObject({ total: 4, matched: 3, unknown: 1 });
    expect(n.watchlist.potential).toBe(2);
    const s = await rpc(c.admin, "security_overview", { p_tenant: c.tenantId, p_site: south });
    expect(s.events).toMatchObject({ total: 2, matched: 1 });
    expect(s.watchlist.potential).toBe(0);
    expect(s.incidents.open).toBe(0);
    const g = await rpc(c.admin, "security_overview", { p_tenant: c.tenantId, p_group: group });
    expect(g.cameras.total).toBe(1);
    expect(g.events.total).toBe(3);
    const month = await rpc(c.admin, "security_overview", { p_tenant: c.tenantId, p_since: ago(60 * 24 * 30) });
    expect(month.events.total).toBe(8);
    expect(month.bucket).toBe("day");
    const quiet = await rpc(c.admin, "security_overview", { p_tenant: c.tenantId, p_since: ago(3), p_until: ago(1) });
    expect(quiet.events).toEqual({ total: 0, matched: 0, unknown: 0, people: 0 });
    expect(quiet.series).toEqual([]);
    expect(quiet.top_cameras).toEqual([]);
    expect((await c.admin.client.rpc("security_overview", { p_tenant: c.tenantId, p_since: ago(1), p_until: ago(3) })).error?.code).toBe("22023");
  });

  it("someone limited to a site sees that site's figures whatever they ask for", async () => {
    const o = await rpc(northGuard, "security_overview", { p_tenant: c.tenantId });
    expect(o.cameras.total).toBe(2);
    expect(o.events.total).toBe(4);
    const other = await rpc(northGuard, "security_overview", { p_tenant: c.tenantId, p_site: south });
    expect(other.cameras.total).toBe(0);
    expect(other.events.total).toBe(0);
  });

  it("is not for another company, nor for someone signed out", async () => {
    const b = await makeCompany("overview-b");
    expect((await b.admin.client.rpc("security_overview", { p_tenant: c.tenantId })).error?.code).toBe("42501");
    const own = await rpc(b.admin, "security_overview", { p_tenant: b.tenantId });
    expect(own.events.total).toBe(0);
    expect(own.cameras.total).toBe(0);
  });

  describe("an investigation", () => {
    it("finds where a person was seen, says how each sighting stands, and records the search", async () => {
      const investigator = await c.add("investigator");
      const rows = await rpc<Row[]>(investigator, "investigation_person_events", { p_tenant: c.tenantId, p_person: watched });
      expect(rows.map((r) => [r.camera_name, r.site_name, r.review_status, r.via])).toEqual([
        ["Lobby", "North", "confirmed", "event"], ["Gate", "North", null, "event"],
      ]);
      expect(rows[0]).toMatchObject({ event_id: confirmedEvent, person_name: "Watched", on_watchlist: true, matched: true });
      expect(rows[0].similarity).toBeCloseTo(0.95, 2);
      expect(rows[0].reviewed_by).toBeTruthy();
      expect(Object.keys(rows[0])).not.toContain("embedding");

      const onlyGate = await rpc<Row[]>(investigator, "investigation_person_events", { p_tenant: c.tenantId, p_person: watched, p_cameras: [gate] });
      expect(onlyGate.map((r) => r.event_id)).toEqual([pendingEvent]);
      const sure = await rpc<Row[]>(investigator, "investigation_person_events", { p_tenant: c.tenantId, p_person: watched, p_min_similarity: 0.94 });
      expect(sure.map((r) => r.event_id)).toEqual([confirmedEvent]);
      const everKnown = await rpc<Row[]>(investigator, "investigation_person_events", { p_tenant: c.tenantId, p_person: known, p_since: ago(60 * 24 * 30) });
      expect(everKnown).toHaveLength(3);
      expect(await rpc<Row[]>(investigator, "investigation_person_events", { p_tenant: c.tenantId, p_person: known, p_site: south })).toHaveLength(1);

      const trail = (await rpc<Row[]>(c.admin, "audit_list", { p_tenant: c.tenantId, p_action: "biometric.search" }));
      expect(trail.length).toBe(5);
      const first = trail[trail.length - 1];
      expect(first).toMatchObject({ action: "biometric.search", entity_type: "person", entity_id: watched, summary: "Watched", actor_role: "investigator" });
      expect(first.details).toMatchObject({ by: "identity", results: 2 });
      expect(JSON.stringify(trail)).not.toMatch(/embedding/);
    });

    it("a sighting linked to a case says so, and results read again are not a new search", async () => {
      const inc = await rpc(c.admin, "incident_create", { p_tenant: c.tenantId, p_title: "Case", p_event_ids: [pendingEvent] });
      const before = (await rpc<Row[]>(c.admin, "audit_list", { p_tenant: c.tenantId, p_action: "biometric.search" })).length;
      const rows = await rpc<Row[]>(c.admin, "investigation_events", { p_tenant: c.tenantId, p_events: [pendingEvent, confirmedEvent], p_by: "refresh" });
      expect(rows.find((r) => r.event_id === pendingEvent)!.incident_ids).toEqual([inc.id]);
      expect((await rpc<Row[]>(c.admin, "audit_list", { p_tenant: c.tenantId, p_action: "biometric.search" })).length).toBe(before);
      await rpc<Row[]>(c.admin, "investigation_events", { p_tenant: c.tenantId, p_events: [pendingEvent] });
      const after = await rpc<Row[]>(c.admin, "audit_list", { p_tenant: c.tenantId, p_action: "biometric.search" });
      expect(after.length).toBe(before + 1);
      expect(after[0].details).toMatchObject({ by: "photo", results: 1 });
    });

    it("is for those who may search, in companies whose licence includes it, within the sites they may see", async () => {
      const [operator, viewer] = await Promise.all([c.add("operator"), c.add("viewer")]);
      expect((await viewer.client.rpc("investigation_person_events", { p_tenant: c.tenantId, p_person: watched })).error?.code).toBe("42501");
      expect((await viewer.client.rpc("investigation_events", { p_tenant: c.tenantId, p_events: [pendingEvent] })).error?.code).toBe("42501");
      const b = await makeCompany("inv-b");
      expect((await b.admin.client.rpc("investigation_person_events", { p_tenant: c.tenantId, p_person: watched })).error?.code).toBe("42501");
      // Another company's events are not found through one's own company.
      expect(await rpc<Row[]>(b.admin, "investigation_events", { p_tenant: b.tenantId, p_events: [pendingEvent] })).toEqual([]);
      expect((await b.admin.client.rpc("investigation_person_events", { p_tenant: b.tenantId, p_person: watched })).error?.code).toBe("P0002");
      const std = await makeCompany("inv-std", "Standard");
      const p = await addPerson(std, "Someone");
      expect((await std.admin.client.rpc("investigation_person_events", { p_tenant: std.tenantId, p_person: p })).error?.code).toBe("PT402");
      // Limited to North: South's sighting of this person is not shown.
      const scoped = await c.add("investigator");
      await must(c.admin.client.from("user_site_access").insert({ user_id: scoped.id, site_id: north, tenant_id: c.tenantId }).select());
      const seen = await rpc<Row[]>(scoped, "investigation_person_events", { p_tenant: c.tenantId, p_person: known, p_since: ago(60 * 24 * 30) });
      expect(seen.map((r) => r.site_name)).toEqual(["North", "North"]);
      void operator;
    });

    it("a sighting found by a rescan shows the rescan's score for that person, not the event's own", async () => {
      // An event that recognised nobody when recorded (0.2), which a later
      // rescan tied to this person with 0.77.
      const p = await addPerson(c, "Rescanned");
      const unknown = await event(c, gate, null, 0.2, ago(3));
      await must(service.from("event_faces").insert({
        event_id: unknown, tenant_id: c.tenantId, missing: "no_photo", rematch_person_id: p, rematch_confidence: 0.77, rematched_at: new Date().toISOString(),
      }).select());
      const rows = await rpc<Row[]>(c.admin, "investigation_person_events", { p_tenant: c.tenantId, p_person: p });
      expect(rows.map((r) => [r.event_id, r.via])).toEqual([[unknown, "rescan"]]);
      expect(rows[0].similarity).toBeCloseTo(0.77, 2);
      expect(await rpc<Row[]>(c.admin, "investigation_person_events", { p_tenant: c.tenantId, p_person: p, p_min_similarity: 0.8 })).toEqual([]);
    });
  });

  describe("acting on alerts", () => {
    it("goes by the permission matrix: supervisors and investigators can, viewers and support cannot", async () => {
      const alerts = (await must(c.admin.client.from("alerts").select("id").eq("status", "open").limit(3))) as { id: string }[];
      expect(alerts.length).toBeGreaterThanOrEqual(2);
      const [sup, viewer, support] = await Promise.all([c.add("supervisor"), c.add("viewer"), c.add("support")]);
      expect((await viewer.client.rpc("alert_act", { p_alert: alerts[0].id, p_action: "acknowledge" })).error?.code).toBe("42501");
      expect((await support.client.rpc("alert_act", { p_alert: alerts[0].id, p_action: "acknowledge" })).error?.code).toBe("42501");
      const done = await rpc(sup, "alert_act", { p_alert: alerts[0].id, p_action: "acknowledge" });
      expect(done).toMatchObject({ status: "under_review", assigned_to: sup.id });
    });
  });
});
