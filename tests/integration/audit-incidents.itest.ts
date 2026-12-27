/**
 * The tamper-evident audit trail, a person's verdict on a match, and
 * incidents (supabase/migrations/20261230100000_audit_trail.sql,
 * 20261231100000_incidents.sql).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { addCamera, addEvent, addPerson, makeCompany, must, service, type Company, type Member } from "./stack";
import { execFileSync } from "node:child_process";

const psql = (sql: string) =>
  execFileSync("scripts/dev-stack/stack.sh", ["psql", "-tA", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

interface Row { [k: string]: unknown }
const rpc = async <T = Row>(m: Member, fn: string, args: Record<string, unknown>) => (await must(m.client.rpc(fn, args))) as T;

let a: Company;
let b: Company;
let viewer: Member;
let operator: Member;
let investigator: Member;

beforeAll(async () => {
  [a, b] = await Promise.all([makeCompany("audit-a"), makeCompany("audit-b")]);
  [viewer, operator, investigator] = await Promise.all([a.add("viewer"), a.add("operator"), a.add("investigator")]);
});

describe("audit trail", () => {
  it("records enrolment, deletion and role changes by themselves, with who did it", async () => {
    const person = (await must(operator.client.from("persons").insert({ tenant_id: a.tenantId, display_name: "Recorded" }).select("id").single())) as { id: string };
    await must(operator.client.from("persons").delete().eq("id", person.id).select());
    const rows = (await must(a.admin.client.from("audit_trail").select("action, summary, actor_id, actor_role").eq("entity_id", person.id).order("seq"))) as Row[];
    expect(rows.map((r) => r.action)).toEqual(["enrollment.created", "enrollment.deleted"]);
    expect(rows[0]).toMatchObject({ summary: "Recorded", actor_id: operator.id, actor_role: "operator" });
    const roles = (await must(a.admin.client.from("audit_trail").select("action, details").eq("entity_type", "role").eq("entity_id", operator.id))) as Row[];
    expect(roles.some((r) => r.action === "role.changed")).toBe(true);
  });

  it("never writes down a template, a password or a key", async () => {
    await must(service.rpc("audit_record", {
      p_tenant: a.tenantId, p_action: "test.scrub", p_entity_type: "test",
      p_details: { embedding: [0.1, 0.2], nested: { onvif_password: "hunter2", api_key: "sk-1", fine: "kept" }, long: Array.from({ length: 512 }, (_, i) => i) },
    }));
    const row = (await must(a.admin.client.from("audit_trail").select("details").eq("action", "test.scrub").single())) as { details: Row };
    const text = JSON.stringify(row.details);
    expect(text).not.toMatch(/hunter2|sk-1|0\.2/);
    expect(text).toMatch(/kept/);
    expect(text).toMatch(/512 values not recorded/);
  });

  it("is read by who may see audits, in their own company only", async () => {
    expect(await must(viewer.client.from("audit_trail").select("seq"))).toEqual([]);
    expect(await must(b.admin.client.from("audit_trail").select("seq").eq("tenant_id", a.tenantId))).toEqual([]);
    expect((await viewer.client.rpc("audit_verify", { p_tenant: a.tenantId })).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("audit_verify", { p_tenant: a.tenantId })).error?.code).toBe("42501");
  });

  it("cannot be written, changed or emptied through the API, even by the service role", async () => {
    expect((await a.admin.client.from("audit_trail").insert({ tenant_id: a.tenantId, seq: 999, action: "x", entity_type: "x", prev_hash: "0", hash: "0" }).select()).error).toBeTruthy();
    expect((await a.admin.client.rpc("audit_record", { p_tenant: a.tenantId, p_action: "forged", p_entity_type: "x" })).error).toBeTruthy();
    expect((await service.from("audit_trail").update({ summary: "edited" }).eq("tenant_id", a.tenantId).select()).error?.message).toMatch(/cannot be changed|permission denied/);
    expect((await service.from("audit_trail").delete().eq("tenant_id", a.tenantId).select()).error?.message).toMatch(/cannot be changed|permission denied/);
  });

  it("the console may report only the actions it is known to perform", async () => {
    await rpc(operator, "audit_log_action", { p_tenant: a.tenantId, p_action: "events.exported", p_entity_type: "events", p_summary: "42 events as CSV" });
    expect((await operator.client.rpc("audit_log_action", { p_tenant: a.tenantId, p_action: "license.changed", p_entity_type: "license" })).error?.code).toBe("22023");
    expect((await operator.client.rpc("audit_log_action", { p_tenant: b.tenantId, p_action: "events.exported", p_entity_type: "events" })).error?.code).toBe("42501");
  });

  it("verifies while intact, and says where it was altered or cut", async () => {
    const c = await makeCompany("chain");
    for (let i = 0; i < 5; i++) await must(service.rpc("audit_record", { p_tenant: c.tenantId, p_action: "test.step", p_entity_type: "test", p_summary: `step ${i}` }));
    const ok = (await rpc<Row[]>(c.admin, "audit_verify", { p_tenant: c.tenantId }))[0];
    expect(ok.ok).toBe(true);
    const total = Number(ok.checked);
    expect(total).toBeGreaterThanOrEqual(5);
    expect(ok.head_hash).toMatch(/^[0-9a-f]{64}$/);

    // Someone with the database's own password edits a row behind the triggers.
    const target = total - 2;
    psql(`alter table public.audit_trail disable trigger audit_trail_no_update;
          update public.audit_trail set summary = 'rewritten' where tenant_id = '${c.tenantId}' and seq = ${target};
          alter table public.audit_trail enable trigger audit_trail_no_update;`);
    const edited = (await rpc<Row[]>(c.admin, "audit_verify", { p_tenant: c.tenantId }))[0];
    expect(edited).toMatchObject({ ok: false, broken_seq: target });

    // And removes one.
    const d = await makeCompany("cut");
    for (let i = 0; i < 4; i++) await must(service.rpc("audit_record", { p_tenant: d.tenantId, p_action: "test.step", p_entity_type: "test" }));
    psql(`alter table public.audit_trail disable trigger audit_trail_no_update;
          delete from public.audit_trail where tenant_id = '${d.tenantId}' and seq = 2;
          alter table public.audit_trail enable trigger audit_trail_no_update;`);
    const cut = (await rpc<Row[]>(d.admin, "audit_verify", { p_tenant: d.tenantId }))[0];
    expect(cut).toMatchObject({ ok: false, broken_seq: 2 });
  });

  it("keeps one unbroken chain when many things are recorded at once", async () => {
    const c = await makeCompany("race");
    await Promise.all(Array.from({ length: 25 }, (_, i) => service.rpc("audit_record", { p_tenant: c.tenantId, p_action: "test.race", p_entity_type: "test", p_summary: String(i) })));
    const v = (await rpc<Row[]>(c.admin, "audit_verify", { p_tenant: c.tenantId }))[0];
    expect(v.ok).toBe(true);
    expect(Number(v.checked)).toBeGreaterThanOrEqual(25);
  });
});

describe("a person's verdict on a match", () => {
  it("is set by who may review, recorded, and can be taken back", async () => {
    const person = await addPerson(a, "Subject");
    const event = await addEvent(a, { cameraId: await addCamera(a, "Door"), personId: person, confidence: 0.91 });
    expect((await viewer.client.rpc("event_review_set", { p_event: event, p_status: "confirmed" })).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("event_review_set", { p_event: event, p_status: "confirmed" })).error?.code).toBe("P0002");
    expect((await operator.client.rpc("event_review_set", { p_event: event, p_status: "certain" })).error?.code).toBe("22023");

    const r = await rpc(operator, "event_review_set", { p_event: event, p_status: "rejected", p_note: "different person" });
    expect(r).toMatchObject({ status: "rejected", reviewed_by: operator.id, note: "different person" });
    await rpc(investigator, "event_review_set", { p_event: event, p_status: "confirmed" });
    const now = (await must(viewer.client.from("event_reviews").select("status, reviewed_by").eq("event_id", event).single())) as Row;
    expect(now).toEqual({ status: "confirmed", reviewed_by: investigator.id });
    const trail = (await must(a.admin.client.from("audit_trail").select("action").eq("entity_id", event).order("seq"))) as Row[];
    expect(trail.map((t) => t.action)).toEqual(["match.rejected", "match.confirmed"]);

    await rpc(operator, "event_review_set", { p_event: event, p_status: null });
    expect(await must(viewer.client.from("event_reviews").select("status").eq("event_id", event))).toEqual([]);
    // A viewer cannot write a verdict past the function either.
    expect((await viewer.client.from("event_reviews").insert({ event_id: event, tenant_id: a.tenantId, status: "confirmed" }).select()).error).toBeTruthy();
  });
});

describe("incidents", () => {
  let camera: string;
  let event: string;
  let incident: Row;

  beforeAll(async () => {
    camera = await addCamera(a, "Loading bay");
    event = await addEvent(a, { cameraId: camera, personId: await addPerson(a, "Seen"), confidence: 0.88 });
    incident = await rpc(operator, "incident_create", {
      p_tenant: a.tenantId, p_title: "Unknown person at loading bay", p_description: "Seen twice", p_priority: "high", p_event_ids: [event],
    });
  });

  it("are numbered per company and year, and start from their events", async () => {
    expect(incident.number).toMatch(new RegExp(`^INC-${new Date().getFullYear()}-\\d{6}$`));
    expect(incident).toMatchObject({ status: "new", priority: "high", camera_id: camera, created_by: operator.id });
    const second = await rpc(operator, "incident_create", { p_tenant: a.tenantId, p_title: "Second" });
    expect(Number(String(second.number).slice(-6))).toBe(Number(String(incident.number).slice(-6)) + 1);
    const first = await rpc(b.admin, "incident_create", { p_tenant: b.tenantId, p_title: "B's first" });
    expect(String(first.number).endsWith("000001")).toBe(true);
    const links = (await must(operator.client.from("incident_links").select("kind, event_id, snapshot").eq("incident_id", incident.id))) as Row[];
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ kind: "event", event_id: event, snapshot: { person_name: "Seen", camera_name: "Loading bay" } });
  });

  it("a viewer looks but does not change; another company sees nothing", async () => {
    expect(((await must(viewer.client.from("incidents").select("id").eq("id", incident.id))) as Row[]).length).toBe(1);
    expect((await viewer.client.rpc("incident_create", { p_tenant: a.tenantId, p_title: "No" })).error?.code).toBe("42501");
    expect((await viewer.client.rpc("incident_act", { p_incident: incident.id, p_action: "comment", p_note: "hi" })).error?.code).toBe("42501");
    expect(await must(b.admin.client.from("incidents").select("id").eq("id", incident.id))).toEqual([]);
    expect((await b.admin.client.rpc("incident_act", { p_incident: incident.id, p_action: "comment", p_note: "hi" })).error?.code).toBe("P0002");
    expect((await b.admin.client.rpc("incident_export", { p_incident: incident.id })).error?.code).toBe("P0002");
    expect((await b.admin.client.rpc("incident_create", { p_tenant: a.tenantId, p_title: "Planted" })).error?.code).toBe("42501");
    // Nothing is written past the functions.
    expect((await operator.client.from("incidents").update({ status: "closed" }).eq("id", incident.id).select()).error).toBeTruthy();
    expect((await operator.client.from("incident_activity").insert({ incident_id: incident.id, tenant_id: a.tenantId, action: "comment" }).select()).error).toBeTruthy();
  });

  it("another company's events and alerts cannot be pulled into a case", async () => {
    const foreign = await addEvent(b, { cameraId: await addCamera(b, "B cam") });
    expect((await operator.client.rpc("incident_link", { p_incident: incident.id, p_event: foreign })).error?.code).toBe("P0002");
    const made = await rpc(operator, "incident_create", { p_tenant: a.tenantId, p_title: "With foreign", p_event_ids: [foreign] });
    expect(await must(operator.client.from("incident_links").select("id").eq("incident_id", made.id))).toEqual([]);
  });

  it("moves only along the allowed steps, and a person confirms", async () => {
    expect((await operator.client.rpc("incident_act", { p_incident: incident.id, p_action: "status", p_status: "closed" })).error?.code).toBe("22023");
    await rpc(operator, "incident_act", { p_incident: incident.id, p_action: "status", p_status: "under_investigation", p_note: "looking" });
    await rpc(operator, "incident_act", { p_incident: incident.id, p_action: "assign", p_assignee: investigator.id });
    expect((await operator.client.rpc("incident_act", { p_incident: incident.id, p_action: "assign", p_assignee: viewer.id })).error?.code).toBe("22023");
    expect((await operator.client.rpc("incident_act", { p_incident: incident.id, p_action: "assign", p_assignee: b.admin.id })).error?.code).toBe("22023");
    await rpc(investigator, "incident_act", { p_incident: incident.id, p_action: "comment", p_note: "Footage reviewed" });
    await rpc(investigator, "incident_act", { p_incident: incident.id, p_action: "status", p_status: "confirmed" });
    await rpc(investigator, "incident_act", { p_incident: incident.id, p_action: "status", p_status: "resolved" });
    const closed = await rpc(investigator, "incident_act", { p_incident: incident.id, p_action: "status", p_status: "closed" });
    expect(closed.status).toBe("closed");
    expect(closed.closed_at).toBeTruthy();
    const reopened = await rpc(operator, "incident_act", { p_incident: incident.id, p_action: "status", p_status: "under_investigation" });
    expect(reopened.closed_at).toBeNull();

    const history = (await must(viewer.client.from("incident_activity").select("action, actor_id, note, details").eq("incident_id", incident.id).order("created_at"))) as Row[];
    expect(history.map((h) => h.action)).toEqual(["created", "status", "assigned", "comment", "status", "status", "status", "status"]);
    expect(history[1]).toMatchObject({ actor_id: operator.id, note: "looking", details: { from: "new", to: "under_investigation" } });
  });

  it("history cannot be rewritten, even by the service role", async () => {
    const res = await service.from("incident_activity").update({ note: "rewritten" }).eq("incident_id", incident.id).select();
    expect(res.error?.message).toMatch(/cannot be changed/);
  });

  it("evidence carries its hash, lives in the case's own folder, and an export is recorded", async () => {
    const bytes = new TextEncoder().encode("frame bytes for the test");
    const sha = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
    const path = `${a.tenantId}/${incident.id}/frame.jpg`;
    const up = await operator.client.storage.from("incident-evidence").upload(path, bytes, { contentType: "image/jpeg" });
    expect(up.error).toBeNull();

    const args = { p_incident: incident.id, p_kind: "image", p_storage_path: path, p_file_name: "frame.jpg", p_mime_type: "image/jpeg", p_size_bytes: bytes.length, p_sha256: sha };
    const ev = await rpc(operator, "incident_add_evidence", args);
    expect(ev).toMatchObject({ sha256: sha, added_by: operator.id });
    expect((await operator.client.rpc("incident_add_evidence", { ...args, p_storage_path: `${b.tenantId}/x/frame.jpg` })).error?.code).toBe("22023");
    expect((await operator.client.rpc("incident_add_evidence", { ...args, p_sha256: "not-a-hash" })).error).toBeTruthy();

    // The file: the company's people read it, a viewer cannot add one, nobody else reaches it.
    const got = await viewer.client.storage.from("incident-evidence").download(path);
    expect(Buffer.from(await got.data!.arrayBuffer()).toString()).toBe("frame bytes for the test");
    expect((await viewer.client.storage.from("incident-evidence").upload(`${a.tenantId}/${incident.id}/v.jpg`, bytes)).error).toBeTruthy();
    expect((await b.admin.client.storage.from("incident-evidence").download(path)).error).toBeTruthy();
    expect((await b.admin.client.storage.from("incident-evidence").upload(`${a.tenantId}/${incident.id}/planted.jpg`, bytes)).error).toBeTruthy();

    // Operators may not export; investigators may.
    expect((await operator.client.rpc("incident_export", { p_incident: incident.id })).error?.code).toBe("42501");
    const doc = await rpc<{ incident: Row; evidence: Row[]; activity: Row[]; links: Row[] }>(investigator, "incident_export", { p_incident: incident.id, p_format: "pdf" });
    expect(doc.incident.number).toBe(incident.number);
    expect(doc.evidence[0]).toMatchObject({ sha256: sha, file_name: "frame.jpg" });
    expect(doc.links).toHaveLength(1);
    expect(doc.activity.at(-1)).toMatchObject({ action: "exported" });
    const trail = (await must(a.admin.client.from("audit_trail").select("action, actor_id").eq("entity_id", incident.id).eq("action", "evidence.exported"))) as Row[];
    expect(trail).toEqual([{ action: "evidence.exported", actor_id: investigator.id }]);
  });

  it("an export says how each linked match stands now, not only how it stood when linked", async () => {
    type Doc = { reviews: Row[] };
    await rpc(operator, "event_review_set", { p_event: event, p_status: null });
    expect((await rpc<Doc>(investigator, "incident_export", { p_incident: incident.id })).reviews).toEqual([]);
    await rpc(investigator, "event_review_set", { p_event: event, p_status: "rejected", p_note: "a different person" });
    const doc = await rpc<Doc>(investigator, "incident_export", { p_incident: incident.id });
    expect(doc.reviews).toHaveLength(1);
    expect(doc.reviews[0]).toMatchObject({ event_id: event, status: "rejected", note: "a different person" });
    expect(doc.reviews[0].reviewer_name).toBeTruthy();
    await rpc(operator, "event_review_set", { p_event: event, p_status: null });
  });

  it("lists with filters and counts, and summarises", async () => {
    const all = await rpc<Row[]>(viewer, "incident_list", { p_tenant: a.tenantId });
    expect(all.length).toBeGreaterThanOrEqual(2);
    const mine = all.find((r) => r.id === incident.id)!;
    expect(mine).toMatchObject({ camera_name: "Loading bay", events: 1, evidence: 1, assigned_name: expect.stringContaining("investigator") });
    const found = await rpc<Row[]>(viewer, "incident_list", { p_tenant: a.tenantId, p_query: "LOADING bay" });
    expect(found.map((r) => r.id)).toEqual([incident.id]);
    expect(await rpc<Row[]>(viewer, "incident_list", { p_tenant: a.tenantId, p_status: ["closed"] })).toEqual([]);
    // Asking for another company's list returns nothing: the rows are not the caller's to see.
    expect(await rpc<Row[]>(viewer, "incident_list", { p_tenant: b.tenantId })).toEqual([]);
    const s = (await rpc<Row[]>(viewer, "incident_summary", { p_tenant: a.tenantId }))[0];
    expect(Number(s.total)).toBe(all.length);
    expect(Number(s.open)).toBeGreaterThanOrEqual(1);
  });

  it("need the incidents module of the licence, but nothing already recorded is hidden", async () => {
    const c = await makeCompany("std", "Enterprise");
    const made = await rpc(c.admin, "incident_create", { p_tenant: c.tenantId, p_title: "Before downgrade" });
    await c.license("Standard");
    const res = await c.admin.client.rpc("incident_create", { p_tenant: c.tenantId, p_title: "After" });
    expect(res.error?.code).toBe("PT402");
    expect(res.error?.message).toMatch(/does not include incidents/);
    expect((await c.admin.client.rpc("incident_act", { p_incident: made.id, p_action: "comment", p_note: "x" })).error?.code).toBe("PT402");
    expect(((await must(c.admin.client.from("incidents").select("id"))) as Row[]).length).toBe(1);
  });

  it("someone limited to a site sees and opens incidents only there", async () => {
    const c = await makeCompany("inc-sites");
    const [north, south] = (await must(c.admin.client.from("sites").insert([{ tenant_id: c.tenantId, name: "North" }, { tenant_id: c.tenantId, name: "South" }]).select("id"))) as { id: string }[];
    const guard = await c.add("operator");
    await must(c.admin.client.from("user_site_access").insert({ user_id: guard.id, site_id: north.id, tenant_id: c.tenantId }).select());
    const atSouth = await rpc(c.admin, "incident_create", { p_tenant: c.tenantId, p_title: "South gate", p_site: south.id });
    const atNorth = await rpc(guard, "incident_create", { p_tenant: c.tenantId, p_title: "North gate", p_site: north.id });
    expect(((await must(guard.client.from("incidents").select("id"))) as Row[]).map((r) => r.id)).toEqual([atNorth.id]);
    expect((await guard.client.rpc("incident_create", { p_tenant: c.tenantId, p_title: "Elsewhere", p_site: south.id })).error?.code).toBe("42501");
    expect((await guard.client.rpc("incident_act", { p_incident: atSouth.id, p_action: "comment", p_note: "x" })).error?.code).toBe("P0002");
  });
});
