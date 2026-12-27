/**
 * Retention and legal holds (20270111100000_retention.sql). Nothing is
 * deleted unless a company chose to; what a case or a hold covers stays.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ANON_KEY, URL_BASE, addCamera, addEvent, addPerson, makeCompany, must, service, type Company, type Member } from "./stack";

interface Row { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
type Days = [number | null, number | null, number | null, number | null];
const save = (m: Member, t: string, [e, a, i, n]: Days) =>
  m.client.rpc("retention_save", { p_tenant: t, p_events: e, p_alerts: a, p_incidents: i, p_messages: n });
const start = (t: string) => must(service.from("retention_policies").update({ starts_at: ago(1) }).eq("tenant_id", t).select("tenant_id"));
const run = () => must(service.rpc("retention_run"));
const ids = async (table: string, t: string) => (((await must(service.from(table).select("id").eq("tenant_id", t))) as Row[]).map((r) => r.id as string)).sort();
const insert = async (table: string, row: Row) => ((await must(service.from(table).insert(row).select("id").single())) as Row).id as string;
const hold = (m: Member, t: string, extra: Row = {}) => m.client.rpc("legal_hold_create", { p_tenant: t, p_name: "Case 7", p_reason: "Court order", ...extra });
const photo = async (c: Company, event: string) => {
  const path = `match-captures/${c.tenantId}/${event}.jpg`;
  await must(service.storage.from("enrollment-images").upload(path, new Uint8Array([255, 216, 255, 217]), { contentType: "image/jpeg" }));
  await must(service.from("verification_logs").update({ metadata: { thumbnail_path: path } }).eq("id", event).select("id"));
  return path;
};
const stored = async (bucket: string, path: string) => !(await service.storage.from(bucket).download(path)).error;

describe("retention", () => {
  let a: Company, b: Company, cam: string, ada: string;
  beforeEach(async () => {
    [a, b] = await Promise.all([makeCompany("ret-a"), makeCompany("ret-b")]);
    cam = await addCamera(a, "Gate");
    ada = await addPerson(a, "Ada");
  });

  it("deletes nothing by itself, nor for a day after being switched on", async () => {
    const old = await addEvent(a, { cameraId: cam, at: ago(900) });
    await run();
    expect(await ids("verification_logs", a.tenantId)).toEqual([old]);
    const from = Date.parse((await must(save(a.admin, a.tenantId, [30, null, null, null]))) as string);
    expect(from - Date.now()).toBeGreaterThan(23 * 3_600_000);
    await run();
    expect(await ids("verification_logs", a.tenantId)).toEqual([old]);
    await start(a.tenantId);
    // Stricter again: another day. Milder: no wait, and nothing to wait for.
    await must(save(a.admin, a.tenantId, [10, null, null, null]));
    await run();
    expect(await ids("verification_logs", a.tenantId)).toEqual([old]);
    await start(a.tenantId);
    await run();
    expect(await ids("verification_logs", a.tenantId)).toEqual([]);
  });

  it("deletes old events of that company alone, their photographs, and keeps what is in use", async () => {
    const old = await addEvent(a, { cameraId: cam, personId: ada, at: ago(40) });
    const recent = await addEvent(a, { cameraId: cam, at: ago(5) });
    const inCase = await addEvent(a, { cameraId: cam, at: ago(40) });
    const alerted = await addEvent(a, { cameraId: cam, at: ago(40) });
    const learned = await addEvent(a, { cameraId: cam, personId: ada, at: ago(40) });
    const theirs = await addEvent(b, { at: ago(400) });
    const [oldPhoto, , , , learnedPhoto] = await Promise.all([old, recent, inCase, alerted, learned].map((e) => photo(a, e)));
    // A link that points at another company's file, or up a folder, deletes nothing there.
    const crafted = await addEvent(a, { at: ago(40) }), climbing = await addEvent(a, { at: ago(40) });
    const theirPhoto = await photo(b, theirs);
    await must(service.from("verification_logs").update({ metadata: { thumbnail_path: theirPhoto } }).eq("id", crafted).select("id"));
    await must(service.from("verification_logs").update({ metadata: { thumbnail_path: `match-captures/${a.tenantId}/../${b.tenantId}/x.jpg` } }).eq("id", climbing).select("id"));
    await must(a.admin.client.rpc("incident_create", { p_tenant: a.tenantId, p_title: "Theft", p_event_ids: [inCase] }));
    await insert("alerts", { tenant_id: a.tenantId, kind: "person_match", severity: "high", dedupe_key: randomUUID(), event_id: alerted, camera_id: cam, status: "under_review" });
    const template = await insert("face_embeddings", { tenant_id: a.tenantId, person_id: ada, embedding: Array(512).fill(0.044), model_version: "test" });
    await insert("face_captures", {
      tenant_id: a.tenantId, face_embedding_id: template, person_id: ada, embedding: Array(512).fill(0.044), model_version: "test",
      event_id: learned, photo_path: learnedPhoto, cosine: 0.7, confidence: 0.9, status: "approved",
    });

    const preview = (await must(a.admin.client.rpc("retention_preview", { p_tenant: a.tenantId, p_events: 30, p_alerts: null, p_incidents: null, p_messages: null }))) as Row;
    expect(preview.events).toMatchObject({ due: 4, kept: 2, total: 7 });
    expect(preview.alerts).toMatchObject({ due: 0 });
    await must(save(a.admin, a.tenantId, [30, null, null, null]));
    await start(a.tenantId);
    await run();

    expect(await ids("verification_logs", a.tenantId)).toEqual([recent, inCase, alerted].sort());
    expect(await ids("verification_logs", b.tenantId)).toEqual([theirs]);
    expect(await ids("face_captures", a.tenantId)).toHaveLength(1); // part of the enrolment
    const files = (await must(service.from("file_deletions").select("path").in("tenant_id", [a.tenantId, b.tenantId]))) as Row[];
    expect(files.map((f) => f.path)).toEqual([oldPhoto]);

    const status = (await must(a.admin.client.rpc("retention_status", { p_tenant: a.tenantId }))) as Row;
    expect(status).toMatchObject({ files_waiting: 1, scheduler: true, runs: [{ deleted: { events: 4, files: 1 }, error: null }] });
    const audit = (await must(service.from("audit_trail").select("action, details").eq("tenant_id", a.tenantId).like("action", "retention.%").order("seq"))) as Row[];
    expect(audit.map((x) => x.action)).toEqual(["retention.changed", "retention.deleted"]);
    expect(await must(a.admin.client.rpc("audit_verify", { p_tenant: a.tenantId }))).toMatchObject([{ ok: true }]);
    const report = (await must(a.admin.client.rpc("security_report", { p_tenant: a.tenantId, p_since: ago(7), p_until: new Date().toISOString() }))) as Row;
    expect(Date.parse(report.events_gone_before)).toBeLessThan(Date.parse(ago(29)));
    await must(service.from("file_deletions").delete().eq("tenant_id", a.tenantId).select("id"));
  });

  it("lets an alert nobody opened stay without keeping its event", async () => {
    await addEvent(a, { cameraId: cam, personId: ada, at: ago(40) }); // a match raises one
    const alerts = await ids("alerts", a.tenantId);
    expect(alerts).toHaveLength(1);
    await must(save(a.admin, a.tenantId, [30, 30, null, null]));
    await start(a.tenantId);
    await run();
    expect(await ids("verification_logs", a.tenantId)).toEqual([]);
    expect(await ids("alerts", a.tenantId)).toEqual(alerts);
  });

  it("deletes a finished case with its files, then what only the case kept; never an open one", async () => {
    const e = await addEvent(a, { cameraId: cam, at: ago(200) });
    const closed = ((await must(a.admin.client.rpc("incident_create", { p_tenant: a.tenantId, p_title: "Old", p_event_ids: [e] }))) as Row).id as string;
    const open = ((await must(a.admin.client.rpc("incident_create", { p_tenant: a.tenantId, p_title: "Open" }))) as Row).id as string;
    const path = `${a.tenantId}/${closed}/note.txt`;
    await insert("incident_evidence", { incident_id: closed, tenant_id: a.tenantId, kind: "document", storage_path: path, file_name: "note.txt", size_bytes: 1, sha256: "0".repeat(64) });
    await must(service.from("incidents").update({ status: "closed", closed_at: ago(100) }).eq("id", closed).select("id"));
    await must(save(a.admin, a.tenantId, [30, null, 90, null]));
    await start(a.tenantId);
    await run();
    expect(await ids("incidents", a.tenantId)).toEqual([open]);
    expect(await ids("verification_logs", a.tenantId)).toEqual([]);
    const files = (await must(service.from("file_deletions").select("bucket, path").eq("tenant_id", a.tenantId))) as Row[];
    expect(files).toEqual([{ bucket: "incident-evidence", path }]);
    await must(service.from("file_deletions").delete().eq("tenant_id", a.tenantId).select("id"));
  });

  it("deletes settled alerts and old messages, not those still waiting for someone", async () => {
    await must(service.from("alerts").delete().eq("tenant_id", a.tenantId).select("id"));
    const alert = (x: Row) => insert("alerts", { tenant_id: a.tenantId, kind: "person_match", severity: "high", dedupe_key: randomUUID(), ...x });
    await alert({ status: "resolved", resolution: "resolved", resolved_at: ago(50), created_at: ago(60) });
    const open = await alert({ status: "open", created_at: ago(500) });
    const lately = await alert({ status: "resolved", resolution: "resolved", resolved_at: ago(2), created_at: ago(500) });
    await insert("user_notifications", { tenant_id: a.tenantId, user_id: a.admin.id, title: "Old", created_at: ago(50) });
    const news = await insert("user_notifications", { tenant_id: a.tenantId, user_id: a.admin.id, title: "New" });
    const message = (status: string) => insert("notification_outbox", { tenant_id: a.tenantId, kind: "email", payload: {}, status, idempotency_key: randomUUID(), created_at: ago(50) });
    await message("sent");
    const held = await message("held");
    await must(save(a.admin, a.tenantId, [null, 30, null, 30]));
    await start(a.tenantId);
    await run();
    expect(await ids("alerts", a.tenantId)).toEqual([open, lately].sort());
    expect(await ids("user_notifications", a.tenantId)).toEqual([news]);
    expect(await ids("notification_outbox", a.tenantId)).toEqual([held]);
  });

  it("deletes nothing under a legal hold, whoever asks, until it is released", async () => {
    const bob = await addPerson(a, "Bob"), other = await addCamera(a, "Lobby");
    const mine = await addEvent(a, { cameraId: cam, personId: ada, at: ago(100) });
    const outside = await addEvent(a, { cameraId: cam, personId: ada, at: ago(300) });
    const bobs = await addEvent(a, { cameraId: other, personId: bob, at: ago(100) });
    const id = (await must(hold(a.admin, a.tenantId, { p_person: ada, p_since: ago(200) }))) as string;
    await must(save(a.admin, a.tenantId, [30, null, null, null]));
    await start(a.tenantId);
    expect(((await must(a.admin.client.rpc("retention_preview", { p_tenant: a.tenantId, p_events: 30, p_alerts: null, p_incidents: null, p_messages: null }))) as Row).events).toMatchObject({ due: 2, kept: 1 });
    await run();
    expect(await ids("verification_logs", a.tenantId)).toEqual([mine]);
    expect([outside, bobs]).toHaveLength(2);

    // By hand, and by the service itself.
    expect((await a.admin.client.from("persons").delete().eq("id", ada)).error?.code).toBe("55006");
    expect((await service.from("persons").delete().eq("id", ada)).error?.code).toBe("55006");
    expect((await service.from("verification_logs").delete().eq("id", mine)).error?.code).toBe("55006");
    await must(a.admin.client.from("persons").delete().eq("id", bob).select("id"));
    expect(await ids("persons", a.tenantId)).toEqual([ada]);

    expect((await a.admin.client.rpc("legal_hold_release", { p_id: id, p_reason: " " })).error?.code).toBe("22023");
    await must(a.admin.client.rpc("legal_hold_release", { p_id: id, p_reason: "Case closed" }));
    await run(); // not at once
    expect(await ids("verification_logs", a.tenantId)).toEqual([mine]);
    await start(a.tenantId);
    await run();
    expect(await ids("verification_logs", a.tenantId)).toEqual([]);
    await must(a.admin.client.from("persons").delete().eq("id", ada).select("id"));
  });

  it("holds a site, a camera, or everything; and the files", async () => {
    const site = await insert("sites", { tenant_id: a.tenantId, name: "North" });
    await must(service.from("cameras").update({ site_id: site }).eq("id", cam).select("id"));
    const other = await addCamera(a, "Lobby");
    const id = (await must(hold(a.admin, a.tenantId, { p_site: site }))) as string;
    expect((await a.admin.client.from("cameras").delete().eq("id", cam)).error?.code).toBe("55006");
    // Moved elsewhere, it is still what the hold is about.
    await must(service.from("cameras").update({ site_id: null }).eq("id", cam).select("id"));
    expect((await service.from("cameras").delete().eq("id", cam)).error?.code).toBe("55006");
    await must(service.from("cameras").delete().eq("id", other).select("id"));

    const e = await addEvent(a, { cameraId: cam });
    const incident = ((await must(a.admin.client.rpc("incident_create", { p_tenant: a.tenantId, p_title: "Held", p_event_ids: [e] }))) as Row).id as string;
    expect((await service.from("incidents").delete().eq("id", incident)).error?.code).toBe("55006");
    const file = `${a.tenantId}/${incident}/note.txt`;
    await must(a.admin.client.storage.from("incident-evidence").upload(file, "x", { contentType: "text/plain" }));
    await insert("incident_evidence", { incident_id: incident, tenant_id: a.tenantId, kind: "document", storage_path: file, file_name: "note.txt", size_bytes: 1, sha256: "0".repeat(64) });
    await a.admin.client.storage.from("incident-evidence").remove([file]);
    expect(await stored("incident-evidence", file)).toBe(true);

    await must(a.admin.client.rpc("legal_hold_release", { p_id: id, p_reason: "Done" }));
    await must(hold(a.admin, a.tenantId));
    expect((await service.from("persons").delete().eq("id", ada)).error?.code).toBe("55006");
    // The vendor removing the company altogether is another matter.
    await must(service.from("tenants").delete().eq("id", a.tenantId).select("id"));
    await must(service.from("persons").delete().eq("id", ada).select("id"));
    expect(await ids("persons", a.tenantId)).toEqual([]);
  });

  it("is for the company's administrators only", async () => {
    const others = [await a.add("site_admin"), await a.add("supervisor"), await a.add("support"), await a.add("viewer"), b.admin];
    const id = (await must(hold(a.admin, a.tenantId))) as string;
    for (const m of others) {
      expect((await save(m, a.tenantId, [1, 1, 30, 7])).error?.code).toBe("42501");
      expect((await hold(m, a.tenantId)).error?.code).toBe("42501");
      expect((await m.client.rpc("legal_hold_release", { p_id: id, p_reason: "x" })).error?.code).toMatch(/42501|P0002/);
      expect((await m.client.rpc("retention_status", { p_tenant: a.tenantId })).error?.code).toBe("42501");
      expect((await m.client.rpc("retention_preview", { p_tenant: a.tenantId, p_events: 1, p_alerts: 1, p_incidents: 30, p_messages: 7 })).error?.code).toBe("42501");
    }
    for (const t of ["retention_policies", "legal_holds", "retention_runs", "file_deletions"]) expect((await a.admin.client.from(t).select("*")).error?.code, t).toBe("42501");
    for (const f of ["retention_run", "file_deletions_claim"]) expect((await a.admin.client.rpc(f)).error?.code, f).toBe("42501");
    expect((await a.admin.client.rpc("retention_apply", { p_tenant: a.tenantId })).error).toBeTruthy();
    // Another company's person cannot be named, nor nonsense saved.
    expect((await hold(a.admin, a.tenantId, { p_person: await addPerson(b, "Eve") })).error?.code).toBe("P0002");
    expect((await hold(a.admin, a.tenantId, { p_since: ago(1), p_until: ago(2) })).error?.code).toBe("22023");
    for (const bad of [[0, null, null, null], [null, null, 29, null], [null, null, null, 6], [3651, null, null, null]] as Days[]) {
      expect((await save(a.admin, a.tenantId, bad)).error?.code).toBe("22023");
    }
  });
});

it.skipIf(!process.env.DEV_STACK_FUNCTIONS_LOCAL_URL)("deletes expired trials for nobody but the platform", async () => {
  const c = await makeCompany("trial");
  const call = async (token: string) => (await fetch(`${URL_BASE}/functions/v1/trial-cleanup`, {
    method: "POST", headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "purge_expired" }),
  })).status;
  expect(await call(ANON_KEY)).toBe(403);
  expect(await call((await c.admin.client.auth.getSession()).data.session!.access_token)).toBe(403);
});

const functionsUrl = process.env.DEV_STACK_FUNCTIONS_URL;
describe.skipIf(!functionsUrl)("deleting the files", () => {
  beforeAll(() => must(service.rpc("notify_dispatch_configure", { p_url: functionsUrl })));
  afterAll(async () => { await service.rpc("notify_dispatch_configure", { p_url: null }); });

  it("is done by the sender, which the database wakes for it", async () => {
    const c = await makeCompany("ret-files");
    const old = await addEvent(c, { at: ago(40) }), recent = await addEvent(c);
    const [gone, kept] = [await photo(c, old), await photo(c, recent)];
    expect(await stored("enrollment-images", gone)).toBe(true);
    await must(save(c.admin, c.tenantId, [30, null, null, null]));
    await start(c.tenantId);
    await run();
    await must(service.rpc("outbox_kick"));
    for (let i = 0; i < 50 && (await stored("enrollment-images", gone)); i++) await new Promise((r) => setTimeout(r, 200));
    expect(await stored("enrollment-images", gone)).toBe(false);
    expect(await stored("enrollment-images", kept)).toBe(true);
    expect((await must(service.from("file_deletions").select("id").eq("tenant_id", c.tenantId))) as Row[]).toEqual([]);
  });
});
