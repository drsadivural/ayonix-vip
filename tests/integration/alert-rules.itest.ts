/**
 * Alert rules (supabase/migrations/20270101100000_alert_rules.sql): what
 * sets a rule off, what it does, what it holds back until a person has
 * looked, and how its messages are delivered.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { addCamera, addEvent, addPerson, makeCompany, must, service, type Company, type Member } from "./stack";

const psql = (sql: string) =>
  execFileSync("scripts/dev-stack/stack.sh", ["psql", "-tA", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

interface Row { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any
const rpc = async <T = Row>(m: Member, fn: string, args: Record<string, unknown> = {}) => (await must(m.client.rpc(fn, args))) as T;

/** A person on the watchlist, seen by a camera: the database raises the alert, and the alert sets off the rules. */
async function sighting(c: Company, cameraId: string, personId: string, confidence = 0.9, metadata: Row = {}) {
  const ev = (await must(service.from("verification_logs").insert({
    tenant_id: c.tenantId, camera_id: cameraId, person_id: personId, mode: "identify", matched: true, confidence, metadata,
  }).select("id").single())) as { id: string };
  return ev.id;
}
async function watch(c: Company, name: string) {
  const id = await addPerson(c, name);
  await must(service.from("watchlist_items").insert({ tenant_id: c.tenantId, person_id: id }).select());
  return id;
}
async function rule(m: Member, c: Company, fields: Row) {
  return (await must(m.client.from("alert_rules").insert({ tenant_id: c.tenantId, enabled: true, cooldown_seconds: 0, ...fields }).select("*").single())) as Row;
}
const firings = async (c: Company, ruleId: string) =>
  (await must(c.admin.client.from("rule_firings").select("*").eq("rule_id", ruleId).order("created_at"))) as Row[];

let a: Company;
let b: Company;
let operator: Member;
let viewer: Member;

beforeAll(async () => {
  [a, b] = await Promise.all([makeCompany("rules-a"), makeCompany("rules-b")]);
  [operator, viewer] = await Promise.all([a.add("operator"), a.add("viewer")]);
});

describe("writing rules", () => {
  it("only who manages rules writes them, and only what the engine understands", async () => {
    const base = { tenant_id: a.tenantId, name: "Draft", trigger: "camera_offline" };
    expect((await viewer.client.from("alert_rules").insert(base).select()).error?.code).toBe("42501");
    expect((await operator.client.from("alert_rules").insert(base).select()).error?.code).toBe("42501");
    expect((await b.admin.client.from("alert_rules").insert(base).select()).error?.code).toBe("42501");
    const bad = async (extra: Row) => (await a.admin.client.from("alert_rules").insert({ ...base, name: `x-${Math.random()}`, ...extra }).select()).error;
    expect((await bad({ trigger: "open_the_doors" }))?.code).toBe("23514");
    expect((await bad({ actions: [{ type: "unlock_door" }] }))?.message).toMatch(/unknown action/);
    expect((await bad({ conditions: { hair_colour: "red" } }))?.message).toMatch(/unknown condition/);
    expect((await bad({ enabled: true }))?.message).toMatch(/at least one action/);
    expect((await bad({ schedule: { timezone: "Mars/Olympus", windows: [{ days: [1], from: "09:00", to: "17:00" }] } }))?.message).toMatch(/time zone/);
    expect((await bad({ schedule: { windows: [{ days: [1], from: "9am", to: "17:00" }] } }))?.message).toMatch(/HH:MM/);
  });

  it("a rule cannot send to another company's channel, and a channel's secret is never read back", async () => {
    const theirs = await rpc<string>(b.admin, "notification_channel_save", { p_tenant: b.tenantId, p_id: null, p_name: "B hook", p_kind: "webhook", p_config: { url: "https://b.example.test/hook" }, p_secret: "b-signing-secret" });
    const res = await a.admin.client.from("alert_rules").insert({ tenant_id: a.tenantId, name: "Leak", trigger: "camera_offline", actions: [{ type: "channel", channel_id: theirs }] }).select();
    expect(res.error?.message).toMatch(/this company's channels/);
    expect(await must(a.admin.client.from("notification_channels").select("id").eq("id", theirs))).toEqual([]);
    expect((await b.admin.client.from("notification_channels").select("secret").eq("id", theirs)).error?.code).toBe("42501");
    expect((await b.admin.client.from("notification_channels").select("*").eq("id", theirs)).error?.code).toBe("42501");
    const row = (await must(b.admin.client.from("notification_channels").select("id, name, kind, config, verified_at").eq("id", theirs).single())) as Row;
    expect(row).toMatchObject({ name: "B hook", verified_at: null });
    expect((await a.admin.client.rpc("notification_channel_save", { p_tenant: a.tenantId, p_id: null, p_name: "Plain", p_kind: "webhook", p_config: { url: "http://insecure.example.test" } })).error?.message).toMatch(/https/);
    expect((await a.admin.client.rpc("notification_channel_save", { p_tenant: a.tenantId, p_id: null, p_name: "Mail", p_kind: "email", p_config: { to: ["not-an-address"] } })).error?.message).toMatch(/valid address/);
    expect((await operator.client.rpc("notification_channel_save", { p_tenant: a.tenantId, p_id: null, p_name: "Op", p_kind: "email", p_config: { to: ["x@example.test"] } })).error?.code).toBe("42501");
  });

  it("needs the alert rules module", async () => {
    const c = await makeCompany("rules-std", "Standard");
    const res = await c.admin.client.from("alert_rules").insert({ tenant_id: c.tenantId, name: "No", trigger: "camera_offline" }).select();
    expect(res.error?.code).toBe("PT402");
  });
});

describe("a potential watchlist match", () => {
  it("tells the right people, opens an incident, and holds actions on other systems until a person confirms", async () => {
    const c = await makeCompany("match");
    const [guard, sup, onlooker] = await Promise.all([c.add("operator"), c.add("supervisor"), c.add("viewer")]);
    const hook = await rpc<string>(c.admin, "notification_channel_save", { p_tenant: c.tenantId, p_id: null, p_name: "Access control", p_kind: "webhook", p_config: { url: "https://hooks.example.test/frs" }, p_secret: "s3cret" });
    const mail = await rpc<string>(c.admin, "notification_channel_save", { p_tenant: c.tenantId, p_id: null, p_name: "Security desk", p_kind: "email", p_config: { to: ["desk@example.test"] } });
    const r = await rule(c.admin, c, {
      name: "Watchlist at the gate", trigger: "watchlist_match", priority: "critical",
      actions: [{ type: "notify", roles: ["operator", "supervisor"] }, { type: "create_incident" }, { type: "channel", channel_id: hook }, { type: "channel", channel_id: mail }],
    });
    const cam = await addCamera(c, "Gate");
    const person = await watch(c, "Jordan Vale");
    const event = await sighting(c, cam, person, 0.93);

    const [f] = await firings(c, r.id);
    expect(f).toMatchObject({ trigger: "watchlist_match", event_id: event, subject: `person:${person}` });
    expect(f.alert_id).toBeTruthy();
    expect(f.incident_id).toBeTruthy();

    // People are told at once, and told it is unverified.
    for (const m of [guard, sup]) {
      const mine = (await must(m.client.from("user_notifications").select("title, body, severity, link"))) as Row[];
      expect(mine).toHaveLength(1);
      expect(mine[0].title).toBe("Potential watchlist match (unverified)");
      expect(mine[0]).toMatchObject({ severity: "critical", link: `/incidents?incident=${f.incident_id}` });
    }
    expect(await must(onlooker.client.from("user_notifications").select("id"))).toEqual([]);
    expect(await must(c.admin.client.from("user_notifications").select("id"))).toEqual([]);

    // The incident a rule opens is nobody's, holds the alert and the event, and says what it is.
    const inc = (await must(c.admin.client.from("incidents").select("*").eq("id", f.incident_id).single())) as Row;
    expect(inc).toMatchObject({ source: "rule", priority: "critical", camera_id: cam, created_by: null, status: "new" });
    expect(inc.description).toMatch(/camera's opinion until a person confirms/);
    const links = (await must(c.admin.client.from("incident_links").select("kind").eq("incident_id", inc.id))) as Row[];
    expect(links.map((l) => l.kind).sort()).toEqual(["alert", "event"]);

    // The email goes out, marked unverified and without the name; the webhook waits.
    const out = (await must(c.admin.client.from("notification_outbox").select("kind, status, payload").eq("firing_id", f.id).order("kind"))) as Row[];
    expect(out.map((o) => [o.kind, o.status])).toEqual([["email", "pending"], ["webhook", "held"]]);
    expect(out[0].payload).toMatchObject({ unverified: true, text: expect.stringContaining("identity withheld") });
    expect(JSON.stringify(out[0].payload)).not.toMatch(/Jordan/);
    expect(out[0].payload.notice).toMatch(/Not a confirmed identity/);

    // Held rows are not delivered.
    const claimed = ((await must(service.rpc("outbox_claim", { p_limit: 100 }))) as Row[]).filter((o) => o.tenant_id === c.tenantId);
    expect(claimed.map((o) => o.kind)).toEqual(["email"]);

    // A person confirms: the webhook is released, and says who verified.
    await rpc(sup, "event_review_set", { p_event: event, p_status: "confirmed" });
    const released = (await must(c.admin.client.from("notification_outbox").select("status, payload").eq("firing_id", f.id).eq("kind", "webhook").single())) as Row;
    expect(released.status).toBe("pending");
    expect(released.payload).toMatchObject({ unverified: false, verified_by: expect.stringContaining("supervisor") });
    expect(released.payload.notice).toBeUndefined();
  });

  it("a rejected match drops what was held", async () => {
    const c = await makeCompany("reject");
    const hook = await rpc<string>(c.admin, "notification_channel_save", { p_tenant: c.tenantId, p_id: null, p_name: "Hook", p_kind: "webhook", p_config: { url: "https://hooks.example.test/x", include_identity: true }, p_secret: "s" });
    const r = await rule(c.admin, c, { name: "Hold", trigger: "watchlist_match", actions: [{ type: "channel", channel_id: hook }] });
    const event = await sighting(c, await addCamera(c, "Door"), await watch(c, "Sam Reed"));
    const [f] = await firings(c, r.id);
    const held = (await must(c.admin.client.from("notification_outbox").select("status, payload").eq("firing_id", f.id).single())) as Row;
    expect(held.status).toBe("held");
    // This channel was told it may carry the name.
    expect(held.payload.subject.person_name).toBe("Sam Reed");
    await rpc(c.admin, "event_review_set", { p_event: event, p_status: "rejected" });
    const after = (await must(c.admin.client.from("notification_outbox").select("status, last_error").eq("firing_id", f.id).single())) as Row;
    expect(after.status).toBe("skipped");
    expect(after.last_error).toMatch(/rejected by/);
  });

  it("with verification not required, the webhook goes at once but still says unverified", async () => {
    const c = await makeCompany("noverify");
    const hook = await rpc<string>(c.admin, "notification_channel_save", { p_tenant: c.tenantId, p_id: null, p_name: "Hook", p_kind: "webhook", p_config: { url: "https://hooks.example.test/x" } });
    const r = await rule(c.admin, c, { name: "Fast", trigger: "watchlist_match", require_verification: false, actions: [{ type: "channel", channel_id: hook }] });
    await sighting(c, await addCamera(c, "Door"), await watch(c, "P"));
    const [f] = await firings(c, r.id);
    const o = (await must(c.admin.client.from("notification_outbox").select("status, payload").eq("firing_id", f.id).single())) as Row;
    expect(o.status).toBe("pending");
    expect(o.payload.unverified).toBe(true);
  });

  it("conditions choose which matches count: camera, group, similarity, quality", async () => {
    const c = await makeCompany("cond");
    const [gate, lobby] = await Promise.all([addCamera(c, "Gate"), addCamera(c, "Lobby")]);
    const group = (await must(c.admin.client.from("camera_groups").insert({ tenant_id: c.tenantId, name: "Perimeter" }).select("id").single())) as { id: string };
    await must(c.admin.client.from("camera_group_members").insert({ group_id: group.id, camera_id: gate, tenant_id: c.tenantId }).select());
    const n = [{ type: "notify" }];
    const [byCamera, byGroup, bySim, byQuality] = await Promise.all([
      rule(c.admin, c, { name: "Lobby only", trigger: "watchlist_match", conditions: { camera_ids: [lobby] }, actions: n }),
      rule(c.admin, c, { name: "Perimeter", trigger: "watchlist_match", conditions: { group_ids: [group.id] }, actions: n }),
      rule(c.admin, c, { name: "Sure", trigger: "watchlist_match", conditions: { min_similarity: 0.95 }, actions: n }),
      rule(c.admin, c, { name: "Sharp", trigger: "watchlist_match", conditions: { min_quality: 0.7 }, actions: n }),
    ]);
    await sighting(c, gate, await watch(c, "One"), 0.9);                     // perimeter only
    await sighting(c, lobby, await watch(c, "Two"), 0.97, { quality: 0.8 }); // lobby, sure, sharp
    await sighting(c, lobby, await watch(c, "Three"), 0.96, { quality: 0.4 }); // lobby, sure
    const count = async (r: Row) => (await firings(c, r.id)).length;
    expect([await count(byCamera), await count(byGroup), await count(bySim), await count(byQuality)]).toEqual([2, 1, 2, 1]);
  });

  it("someone limited to another site is not told", async () => {
    const c = await makeCompany("sitescope");
    const [north, south] = (await must(c.admin.client.from("sites").insert([{ tenant_id: c.tenantId, name: "North" }, { tenant_id: c.tenantId, name: "South" }]).select("id"))) as { id: string }[];
    const [nGuard, sGuard] = await Promise.all([c.add("operator"), c.add("operator")]);
    await must(c.admin.client.from("user_site_access").insert([
      { user_id: nGuard.id, site_id: north.id, tenant_id: c.tenantId }, { user_id: sGuard.id, site_id: south.id, tenant_id: c.tenantId },
    ]).select());
    await rule(c.admin, c, { name: "All sites", trigger: "watchlist_match", actions: [{ type: "notify", roles: ["operator"] }] });
    await sighting(c, await addCamera(c, "N gate", { site_id: north.id }), await watch(c, "P"));
    expect(((await must(nGuard.client.from("user_notifications").select("id"))) as Row[]).length).toBe(1);
    expect(await must(sGuard.client.from("user_notifications").select("id"))).toEqual([]);
  });
});

describe("not a storm", () => {
  it("the same person within the cooldown is counted, not sent again; one happening fires a rule once", async () => {
    const c = await makeCompany("cool");
    const r = await rule(c.admin, c, { name: "Cool", trigger: "watchlist_match", cooldown_seconds: 600, actions: [{ type: "notify" }] });
    const cam = await addCamera(c, "Door");
    const person = await watch(c, "Repeat");
    await sighting(c, cam, person);
    // The alert is closed and the person is seen again: a new alert, inside the cooldown.
    const first = (await firings(c, r.id))[0];
    await rpc(c.admin, "alert_act", { p_alert: first.alert_id, p_action: "resolve" });
    await sighting(c, cam, person);
    await sighting(c, cam, await watch(c, "Someone else"));
    const fs = await firings(c, r.id);
    expect(fs).toHaveLength(2);
    expect(fs[0].suppressed).toBe(1);
    // Dispatching the same happening again does nothing.
    const again = await must(service.rpc("rule_dispatch", { p_tenant: c.tenantId, p_trigger: "watchlist_match", p_ctx: first.context, p_dedupe: first.dedupe_key, p_subject: "person:other" }));
    expect(again).toBe(0);
    expect(await firings(c, r.id)).toHaveLength(2);
  });

  it("a rule stops at its ceiling for the hour", async () => {
    const c = await makeCompany("ceiling");
    const r = await rule(c.admin, c, { name: "Ceiling", trigger: "camera_offline", max_per_hour: 3, actions: [{ type: "notify" }] });
    for (let i = 0; i < 6; i++) {
      await must(service.rpc("rule_dispatch", { p_tenant: c.tenantId, p_trigger: "camera_offline", p_ctx: { camera_name: `C${i}` }, p_dedupe: `d${i}`, p_subject: `camera:${i}` }));
    }
    const fs = await firings(c, r.id);
    expect(fs).toHaveLength(3);
    expect(fs.reduce((s, f) => s + f.suppressed, 0)).toBe(3);
    expect(((await must(c.admin.client.from("user_notifications").select("id"))) as Row[]).length).toBe(3);
  });

  it("a disabled rule, and a company without the module, fire nothing", async () => {
    const c = await makeCompany("off");
    const r = await rule(c.admin, c, { name: "Off", trigger: "camera_offline", enabled: false, actions: [{ type: "notify" }] });
    await must(service.rpc("rule_dispatch", { p_tenant: c.tenantId, p_trigger: "camera_offline", p_ctx: {}, p_dedupe: "x", p_subject: "" }));
    expect(await firings(c, r.id)).toEqual([]);
    await must(c.admin.client.from("alert_rules").update({ enabled: true }).eq("id", r.id).select());
    await c.license("Standard");
    expect(await must(service.rpc("rule_dispatch", { p_tenant: c.tenantId, p_trigger: "camera_offline", p_ctx: {}, p_dedupe: "y", p_subject: "" }))).toBe(0);
  });
});

describe("schedules", () => {
  const inSchedule = async (schedule: Row | null, at: string) => must(service.rpc("rule_in_schedule", { p_schedule: schedule, p_at: at }));
  it("apply in the rule's own time zone, across midnight, on the day a window starts", async () => {
    const night = { timezone: "Asia/Tokyo", windows: [{ days: [1, 2, 3, 4, 5], from: "22:00", to: "06:00" }] };
    // Monday 4 January 2027, 23:30 in Tokyo is 14:30 UTC.
    expect(await inSchedule(night, "2027-01-04T14:30:00Z")).toBe(true);
    // Saturday 02:00 in Tokyo belongs to Friday's night shift.
    expect(await inSchedule(night, "2027-01-08T17:00:00Z")).toBe(true);
    // Monday 02:00 in Tokyo would belong to Sunday's, which is not a shift.
    expect(await inSchedule(night, "2027-01-03T17:00:00Z")).toBe(false);
    expect(await inSchedule(night, "2027-01-04T03:00:00Z")).toBe(false); // Monday noon
    expect(await inSchedule(null, "2027-01-04T03:00:00Z")).toBe(true);
  });
});

describe("other triggers", () => {
  it("a camera going offline and coming back", async () => {
    const c = await makeCompany("cam");
    const [down, up] = await Promise.all([
      rule(c.admin, c, { name: "Down", trigger: "camera_offline", actions: [{ type: "notify" }] }),
      rule(c.admin, c, { name: "Up", trigger: "camera_online", actions: [{ type: "notify" }] }),
    ]);
    const cam = await addCamera(c, "Dock");
    await must(service.from("cameras").update({ status: "OFFLINE" }).eq("id", cam).select());
    expect(await firings(c, down.id)).toHaveLength(1);
    expect(await firings(c, up.id)).toHaveLength(0);
    await must(service.from("cameras").update({ status: "ONLINE" }).eq("id", cam).select());
    const ups = await firings(c, up.id);
    expect(ups).toHaveLength(1);
    expect(ups[0].context).toMatchObject({ camera_name: "Dock" });
  });

  it("an incident changing status", async () => {
    const c = await makeCompany("incstat");
    const r = await rule(c.admin, c, { name: "Escalated cases", trigger: "incident_status", conditions: { statuses: ["escalated"] }, actions: [{ type: "notify", roles: ["admin"] }] });
    const inc = await rpc(c.admin, "incident_create", { p_tenant: c.tenantId, p_title: "Case" });
    expect(await firings(c, r.id)).toHaveLength(0);
    await rpc(c.admin, "incident_act", { p_incident: inc.id, p_action: "status", p_status: "escalated" });
    const fs = await firings(c, r.id);
    expect(fs).toHaveLength(1);
    const mine = (await must(c.admin.client.from("user_notifications").select("title, link"))) as Row[];
    expect(mine[0]).toMatchObject({ title: `Incident ${inc.number}`, link: `/incidents?incident=${inc.id}` });
  });

  it("a configuration change by someone who is not expected to make one", async () => {
    const c = await makeCompany("conf");
    const op = await c.add("operator");
    const r = await rule(c.admin, c, { name: "Changes not by admins", trigger: "config_change", conditions: { actor_roles_except: ["admin", "system"], entities: ["camera"] }, actions: [{ type: "notify", roles: ["admin"] }] });
    await must(c.admin.client.from("cameras").insert({ tenant_id: c.tenantId, name: "By admin", type: "RTSP" }).select());
    expect(await firings(c, r.id)).toHaveLength(0);
    await must(op.client.from("cameras").insert({ tenant_id: c.tenantId, name: "By operator", type: "RTSP" }).select());
    const fs = await firings(c, r.id);
    expect(fs).toHaveLength(1);
    expect(fs[0].context).toMatchObject({ action: "camera.created", actor_role: "operator", summary: "By operator" });
  });

  it("a licence nearing its end, once per day counted", async () => {
    const c = await makeCompany("lic");
    await c.license("Enterprise", { expiresInDays: 7 });
    const r = await rule(c.admin, c, { name: "Renewal", trigger: "license_expiring", conditions: { days_before: [30, 7, 1] }, actions: [{ type: "notify", roles: ["admin"] }] });
    expect(await rpc<number>(c.admin, "rules_check", { p_tenant: c.tenantId })).toBe(1);
    expect(await rpc<number>(c.admin, "rules_check", { p_tenant: c.tenantId })).toBe(0);
    expect((await firings(c, r.id))[0].context).toMatchObject({ days_left: 7 });
    expect((await b.admin.client.rpc("rules_check", { p_tenant: c.tenantId })).error?.code).toBe("42501");
  });

  it("a device running out of room", async () => {
    const c = await makeCompany("res");
    const r = await rule(c.admin, c, { name: "Disk", trigger: "resource_warning", conditions: { metric: "disk", above: 90 }, actions: [{ type: "notify" }] });
    await must(service.from("gateways").insert({ tenant_id: c.tenantId, name: "AI box 1", status: "ONLINE", kind: "aibox", last_seen_at: new Date().toISOString(), stats: { system: { cpu: { percent: 97 }, disk: { percent: 93 } } } }).select());
    expect(await rpc<number>(c.admin, "rules_check", { p_tenant: c.tenantId })).toBe(1);
    expect((await firings(c, r.id))[0].context).toMatchObject({ metric: "disk", value: 93, gateway_name: "AI box 1" });
  });
});

describe("escalation", () => {
  it("an alert nobody acknowledges in time is escalated once; an acknowledged one is not", async () => {
    const c = await makeCompany("esc");
    const sup = await c.add("supervisor");
    const r = await rule(c.admin, c, {
      name: "Escalate", trigger: "watchlist_match", actions: [{ type: "notify", roles: ["operator"] }],
      escalation: { after_minutes: 10, notify_roles: ["supervisor"], raise_priority: true },
    });
    const cam = await addCamera(c, "Door");
    await sighting(c, cam, await watch(c, "Ignored"));
    await sighting(c, cam, await watch(c, "Handled"));
    const [ignored, handled] = await firings(c, r.id);
    await rpc(c.admin, "alert_act", { p_alert: handled.alert_id, p_action: "acknowledge" });
    expect(await rpc<number>(c.admin, "rules_check", { p_tenant: c.tenantId })).toBe(0);
    psql(`update public.rule_firings set created_at = now() - interval '11 minutes' where rule_id = '${r.id}'`);
    expect(await rpc<number>(c.admin, "rules_check", { p_tenant: c.tenantId })).toBe(1);
    expect(await rpc<number>(c.admin, "rules_check", { p_tenant: c.tenantId })).toBe(0);
    const told = (await must(sup.client.from("user_notifications").select("title, severity, firing_id"))) as Row[];
    expect(told).toEqual([{ title: "Escalated: Potential watchlist match (unverified)", severity: "critical", firing_id: ignored.id }]);
    const alert = (await must(c.admin.client.from("alerts").select("severity").eq("id", ignored.alert_id).single())) as Row;
    expect(alert.severity).toBe("critical");
  });
});

describe("delivery", () => {
  it("retries with growing waits, gives up after the sixth attempt, and at once when retrying cannot help", async () => {
    const c = await makeCompany("deliver");
    const hook = await rpc<string>(c.admin, "notification_channel_save", { p_tenant: c.tenantId, p_id: null, p_name: "Hook", p_kind: "webhook", p_config: { url: "https://hooks.example.test/x" }, p_secret: "sign" });
    const test = await rpc<string>(c.admin, "notification_channel_test", { p_channel: hook });
    const mine = async () => ((await must(service.rpc("outbox_claim", { p_limit: 100 }))) as Row[]).filter((o) => o.tenant_id === c.tenantId);

    let [job] = await mine();
    expect(job).toMatchObject({ id: test, kind: "webhook", attempts: 1, is_test: true, channel_secret: "sign", channel_config: { url: "https://hooks.example.test/x" } });
    expect(await mine()).toEqual([]); // taken: nobody else gets it

    const waits: number[] = [];
    for (let attempt = 1; attempt <= 6; attempt++) {
      const status = await must(service.rpc("outbox_complete", { p_id: test, p_ok: false, p_response_status: 503, p_error: "unavailable" }));
      const row = (await must(service.from("notification_outbox").select("status, attempts, next_attempt_at").eq("id", test).single())) as Row;
      if (attempt < 6) {
        expect(status).toBe("failed");
        waits.push(Math.round((new Date(row.next_attempt_at).getTime() - Date.now()) / 60_000));
        expect(await mine()).toEqual([]); // not due yet
        psql(`update public.notification_outbox set next_attempt_at = now() where id = '${test}'`);
        [job] = await mine();
        expect(job.attempts).toBe(attempt + 1);
      } else {
        expect(status).toBe("dead");
      }
    }
    expect(waits).toEqual([1, 5, 15, 60, 240]);
    const ch = (await must(c.admin.client.from("notification_channels").select("verified_at, last_error").eq("id", hook).single())) as Row;
    expect(ch).toEqual({ verified_at: null, last_error: "unavailable" });

    // A receiver that says the request is wrong is not asked again.
    const t2 = await rpc<string>(c.admin, "notification_channel_test", { p_channel: hook });
    await mine();
    expect(await must(service.rpc("outbox_complete", { p_id: t2, p_ok: false, p_response_status: 400, p_error: "bad request", p_retry: false }))).toBe("dead");

    // A delivered test marks the channel as working.
    const t3 = await rpc<string>(c.admin, "notification_channel_test", { p_channel: hook });
    await mine();
    expect(await must(service.rpc("outbox_complete", { p_id: t3, p_ok: true, p_response_status: 200 }))).toBe("sent");
    const ok = (await must(c.admin.client.from("notification_channels").select("verified_at, last_error").eq("id", hook).single())) as Row;
    expect(ok.verified_at).toBeTruthy();
    expect(ok.last_error).toBeNull();
    // Changing where it goes makes it untested again.
    await rpc(c.admin, "notification_channel_save", { p_tenant: c.tenantId, p_id: hook, p_name: "Hook", p_kind: "webhook", p_config: { url: "https://hooks.example.test/moved" } });
    expect(((await must(c.admin.client.from("notification_channels").select("verified_at").eq("id", hook).single())) as Row).verified_at).toBeNull();
  });

  it("two workers never take the same message, and a worker that died gives its message back", async () => {
    const c = await makeCompany("workers");
    const hook = await rpc<string>(c.admin, "notification_channel_save", { p_tenant: c.tenantId, p_id: null, p_name: "Hook", p_kind: "webhook", p_config: { url: "https://hooks.example.test/x" } });
    const ids = await Promise.all(Array.from({ length: 12 }, () => rpc<string>(c.admin, "notification_channel_test", { p_channel: hook })));
    const taken = (await Promise.all(Array.from({ length: 6 }, () => service.rpc("outbox_claim", { p_limit: 5 })))).flatMap((r) => (r.data as Row[]).filter((o) => o.tenant_id === c.tenantId).map((o) => o.id));
    expect(new Set(taken).size).toBe(taken.length);
    expect(taken.sort()).toEqual([...ids].sort());
    psql(`update public.notification_outbox set claimed_at = now() - interval '6 minutes' where id = '${ids[0]}'`);
    const back = ((await must(service.rpc("outbox_claim", { p_limit: 100 }))) as Row[]).filter((o) => o.tenant_id === c.tenantId);
    expect(back.map((o) => o.id)).toEqual([ids[0]]);
    // The API cannot claim or complete: only the delivery function's role can.
    expect((await c.admin.client.rpc("outbox_claim", { p_limit: 1 })).error).toBeTruthy();
    expect((await c.admin.client.rpc("outbox_complete", { p_id: ids[1], p_ok: true })).error).toBeTruthy();
  });

  it("a channel a rule still uses cannot be deleted", async () => {
    const c = await makeCompany("chdel");
    const hook = await rpc<string>(c.admin, "notification_channel_save", { p_tenant: c.tenantId, p_id: null, p_name: "Hook", p_kind: "webhook", p_config: { url: "https://hooks.example.test/x" } });
    const r = await rule(c.admin, c, { name: "Uses it", trigger: "camera_offline", actions: [{ type: "channel", channel_id: hook }] });
    expect((await c.admin.client.rpc("notification_channel_delete", { p_channel: hook })).error?.message).toMatch(/still sends/);
    await must(c.admin.client.from("alert_rules").delete().eq("id", r.id).select());
    await rpc(c.admin, "notification_channel_delete", { p_channel: hook });
  });
});

describe("simulation", () => {
  it("replays the past through a rule and changes nothing", async () => {
    const c = await makeCompany("sim");
    const cam = await addCamera(c, "Door");
    const [p1, p2] = await Promise.all([watch(c, "First"), watch(c, "Second")]);
    await sighting(c, cam, p1, 0.9);
    await sighting(c, cam, p2, 0.7);
    const draft = { trigger: "watchlist_match", conditions: { min_similarity: 0.8 }, cooldown_seconds: 300, max_per_hour: 60, actions: [{ type: "notify" }] };
    const rows = await rpc<Row[]>(c.admin, "alert_rule_simulate", { p_tenant: c.tenantId, p_rule: draft });
    expect(rows.map((r) => [r.outcome, r.body])).toEqual([["would_fire", expect.stringContaining("First")]]);
    const all = await rpc<Row[]>(c.admin, "alert_rule_simulate", { p_tenant: c.tenantId, p_rule: { ...draft, conditions: {} } });
    expect(all.map((r) => r.outcome)).toEqual(["would_fire", "would_fire"]);
    const never = await rpc<Row[]>(c.admin, "alert_rule_simulate", { p_tenant: c.tenantId, p_rule: { ...draft, conditions: {}, schedule: { timezone: "UTC", windows: [{ days: [], from: "00:00", to: "23:59" }] } } });
    expect(never.map((r) => r.outcome)).toEqual(["outside_schedule", "outside_schedule"]);
    expect(await must(c.admin.client.from("rule_firings").select("id"))).toEqual([]);
    expect(await must(c.admin.client.from("user_notifications").select("id"))).toEqual([]);
    expect(await must(c.admin.client.from("notification_outbox").select("id"))).toEqual([]);
    expect((await b.admin.client.rpc("alert_rule_simulate", { p_tenant: c.tenantId, p_rule: draft })).error?.code).toBe("42501");
  });
});

describe("the bell", () => {
  it("is each person's own, and marks as read", async () => {
    const c = await makeCompany("bell");
    const [one, two] = await Promise.all([c.add("operator"), c.add("operator")]);
    await rule(c.admin, c, { name: "Any", trigger: "camera_offline", actions: [{ type: "notify", roles: ["operator"] }] });
    await must(service.rpc("rule_dispatch", { p_tenant: c.tenantId, p_trigger: "camera_offline", p_ctx: { camera_name: "X" }, p_dedupe: "1", p_subject: "camera:1" }));
    await must(service.rpc("rule_dispatch", { p_tenant: c.tenantId, p_trigger: "camera_offline", p_ctx: { camera_name: "Y" }, p_dedupe: "2", p_subject: "camera:2" }));
    expect(((await must(one.client.from("user_notifications").select("user_id"))) as Row[]).every((r) => r.user_id === one.id)).toBe(true);
    expect(await rpc<number>(one, "notifications_mark_read")).toBe(2);
    expect(((await must(two.client.from("user_notifications").select("read_at"))) as Row[]).every((r) => r.read_at === null)).toBe(true);
    expect((await one.client.from("user_notifications").insert({ tenant_id: c.tenantId, user_id: two.id, title: "Forged" }).select()).error).toBeTruthy();
  });
});
