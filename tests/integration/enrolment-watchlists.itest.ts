/**
 * Enrolment and watchlists (20270107100000_enrolment_watchlists.sql):
 * approval, end dates, who is searched for, template updates under review,
 * named lists and where they apply, the company's own fields, import from a
 * file, photo quality and a person's history.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { addCamera, addPerson, makeCompany, must, service, type Company, type Member } from "./stack";

interface Row { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any

const FACE = [1, 0, 0, 0];
const OTHER = [0, 1, 0, 0];
const NEAR = [0.9, 0.1, 0, 0];

const template = async (c: Company, personId: string, embedding = FACE) =>
  ((await must(service.from("face_embeddings").insert({ tenant_id: c.tenantId, person_id: personId, embedding, model_version: "test-v1" }).select("id").single())) as Row).id as string;
const found = async (c: Company, embedding = FACE) =>
  ((await must(service.rpc("identify_face", { p_tenant_id: c.tenantId, p_embedding: embedding, p_threshold: 0.5, p_limit: 5 }))) as Row[]).map((r) => r.person_id as string);
const person = async (id: string) => (await must(service.from("persons").select("*").eq("id", id).single())) as Row;
const enrol = (m: Member, c: Company, name: string, extra: Row = {}) =>
  m.client.from("persons").insert({ tenant_id: c.tenantId, display_name: name, ...extra }).select("id, approval, requested_by").single();
const offer = (c: Company, templateId: string, embedding: number[], confidence: number, extra: Row = {}) =>
  must(service.rpc("learn_face_capture", {
    p_tenant_id: c.tenantId, p_template_id: templateId, p_embedding: embedding, p_model_version: "test-v1", p_weights: [1],
    p_shift: 0.05, p_keep: 3, p_gap_seconds: 60, p_camera_id: null, p_event_id: null, p_photo_path: null,
    p_cosine: confidence, p_confidence: confidence, p_min_card: 0, ...extra,
  })) as Promise<Row[]>;

describe("enrolment approval", () => {
  let a: Company, b: Company;
  let operator: Member, supervisor: Member, viewer: Member;

  beforeAll(async () => {
    [a, b] = await Promise.all([makeCompany("enrol-a"), makeCompany("enrol-b")]);
    [operator, supervisor, viewer] = await Promise.all([a.add("operator"), a.add("supervisor"), a.add("viewer")]);
  });

  it("approves a new person at once while approval is not required", async () => {
    const row = (await must(enrol(operator, a, "Free Entry", { approval: "pending" }))) as Row;
    expect(row.approval).toBe("approved");
    expect(row.requested_by).toBe(operator.id);
  });

  it("lets only someone who manages settings require approval", async () => {
    expect((await operator.client.rpc("enrolment_settings_set", { p_tenant: a.tenantId, p_require_approval: true })).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("enrolment_settings_set", { p_tenant: a.tenantId, p_require_approval: true })).error?.code).toBe("42501");
    expect(await must(a.admin.client.rpc("enrolment_settings_set", { p_tenant: a.tenantId, p_require_approval: true }))).toBe(true);
    // The switch for learning from cameras is left as it was.
    const s = (await must(service.from("recognition_settings").select("*").eq("tenant_id", a.tenantId).single())) as Row;
    expect(s).toMatchObject({ require_approval: true, learn_from_cameras: true });
  });

  it("holds a person enrolled by someone who may not approve, whatever they send", async () => {
    const held = (await must(enrol(operator, a, "Held Back", { approval: "approved", reviewed_by: operator.id }))) as Row;
    expect(held.approval).toBe("pending");
    expect((await person(held.id)).reviewed_by).toBeNull();
    const direct = (await must(enrol(supervisor, a, "Straight In"))) as Row;
    expect(direct.approval).toBe("approved");
    // Not by editing the record either.
    expect((await operator.client.from("persons").update({ approval: "approved" }).eq("id", held.id).select()).error?.code).toBe("42501");
    await must(operator.client.from("persons").update({ notes: "left gate" }).eq("id", held.id).select());
    expect((await person(held.id)).approval).toBe("pending");
  });

  it("is not searched for until approved, nor once refused", async () => {
    const held = (await must(enrol(operator, a, "Waiting Face"))) as Row;
    await template(a, held.id);
    expect(await found(a)).not.toContain(held.id);
    expect((await operator.client.rpc("person_review", { p_person: held.id, p_approve: true })).error?.code).toBe("42501");
    expect((await viewer.client.rpc("person_review", { p_person: held.id, p_approve: true })).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("person_review", { p_person: held.id, p_approve: true })).error?.code).toBe("P0002");

    expect(await must(supervisor.client.rpc("person_review", { p_person: held.id, p_approve: false, p_note: " wrong photo " }))).toBe("rejected");
    expect(await person(held.id)).toMatchObject({ approval: "rejected", approval_note: "wrong photo", reviewed_by: supervisor.id });
    expect(await found(a)).not.toContain(held.id);
    expect((await supervisor.client.rpc("person_review", { p_person: held.id, p_approve: false })).error?.code).toBe("22023");

    expect(await must(supervisor.client.rpc("person_review", { p_person: held.id, p_approve: true }))).toBe("approved");
    expect(await found(a)).toContain(held.id);
    expect((await supervisor.client.rpc("person_review", { p_person: held.id, p_approve: true })).error?.code).toBe("22023");
  });

  it("lists what awaits review, and says who may act", async () => {
    const held = (await must(enrol(operator, a, "In The Queue"))) as Row;
    const q = (await must(operator.client.rpc("enrolment_reviews", { p_tenant: a.tenantId }))) as Row;
    expect(q).toMatchObject({ can_review: false, require_approval: true });
    const mine = (q.people as Row[]).find((p) => p.id === held.id)!;
    expect(mine).toMatchObject({ display_name: "In The Queue", own: true, photos: 0 });
    expect(typeof mine.requested_by_name).toBe("string");
    expect(((await must(supervisor.client.rpc("enrolment_reviews", { p_tenant: a.tenantId }))) as Row).can_review).toBe(true);
    expect((await b.admin.client.rpc("enrolment_reviews", { p_tenant: a.tenantId })).error?.code).toBe("42501");
  });

  it("stops searching for a person past their end date, and keeps their record", async () => {
    const id = await addPerson(a, "Short Stay");
    await template(a, id, OTHER);
    expect(await found(a, OTHER)).toContain(id);
    await must(operator.client.from("persons").update({ valid_until: new Date(Date.now() - 60_000).toISOString() }).eq("id", id).select());
    expect(await found(a, OTHER)).not.toContain(id);
    expect(((await must(service.rpc("verify_face", { p_tenant_id: a.tenantId, p_person_id: id, p_embedding: OTHER, p_threshold: 0.5 }))) as Row[])[0].matched).toBe(false);
    await must(operator.client.from("persons").update({ valid_until: new Date(Date.now() + 3_600_000).toISOString() }).eq("id", id).select());
    expect(await found(a, OTHER)).toContain(id);
    expect((await person(id)).display_name).toBe("Short Stay");
  });
});

describe("template updates under review", () => {
  let a: Company, b: Company;
  let operator: Member, supervisor: Member;
  let who: string, tpl: string;
  const pending = async () => (((await must(supervisor.client.rpc("enrolment_reviews", { p_tenant: a.tenantId }))) as Row).updates as Row[]);
  const stored = async () => (await must(service.from("face_embeddings").select("embedding, card_embedding, score_shift, learned_at").eq("id", tpl).single())) as Row;

  beforeAll(async () => {
    [a, b] = await Promise.all([makeCompany("learn-a"), makeCompany("learn-b")]);
    [operator, supervisor] = await Promise.all([a.add("operator"), a.add("supervisor")]);
    who = await addPerson(a, "Camera Regular");
    tpl = await template(a, who);
  });

  it("does not change a template when a camera offers a face", async () => {
    const [res] = await offer(a, tpl, NEAR, 0.9);
    expect(res).toMatchObject({ learned: false, captures: 0, reason: "awaiting review" });
    expect(await stored()).toMatchObject({ embedding: FACE, card_embedding: null, score_shift: 0, learned_at: null });
    const q = await pending();
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ person_id: who, display_name: "Camera Regular", learned: 0 });
  });

  it("keeps one face of a visit: the surer one", async () => {
    expect((await offer(a, tpl, NEAR, 0.8))[0].reason).toBe("a face from this visit already awaits review");
    expect((await offer(a, tpl, NEAR, 0.95))[0].reason).toBe("awaiting review");
    const q = await pending();
    expect(q).toHaveLength(1);
    expect(q[0].confidence).toBeCloseTo(0.95, 5);
  });

  it("is approved only by someone who may approve enrolments, of that company", async () => {
    const [{ id }] = await pending();
    expect((await operator.client.rpc("template_update_review", { p_capture: id, p_approve: true })).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("template_update_review", { p_capture: id, p_approve: true })).error?.code).toBe("P0002");
    expect((await stored()).learned_at).toBeNull();
  });

  it("fuses an approved face into the template and keeps the enrolment template", async () => {
    const [{ id }] = await pending();
    expect(await must(supervisor.client.rpc("template_update_review", { p_capture: id, p_approve: true }))).toBe("approved");
    const t = await stored();
    expect(t.card_embedding).toEqual(FACE);
    expect(t.embedding).not.toEqual(FACE);
    expect(t.embedding[1]).toBeGreaterThan(0);
    expect(t.score_shift).toBeCloseTo(0.05, 5);
    expect(t.learned_at).not.toBeNull();
    expect(await pending()).toHaveLength(0);
    expect((await supervisor.client.rpc("template_update_review", { p_capture: id, p_approve: true })).error?.code).toBe("22023");
    const history = (await must(supervisor.client.rpc("person_history", { p_person: who }))) as Row[];
    expect(history.map((h) => h.action)).toContain("enrollment.template_update_approved");
    expect(history.find((h) => h.action === "enrollment.template_update_approved")!.actor_role).toBe("supervisor");
  });

  it("deletes a refused face and leaves the template alone", async () => {
    await must(service.from("face_captures").update({ created_at: new Date(Date.now() - 600_000).toISOString() }).eq("face_embedding_id", tpl).select("id"));
    await offer(a, tpl, [0.8, 0.2, 0, 0], 0.9);
    const before = await stored();
    const [{ id }] = await pending();
    expect(await must(supervisor.client.rpc("template_update_review", { p_capture: id, p_approve: false }))).toBe("rejected");
    expect(await stored()).toEqual(before);
    expect((await must(service.from("face_captures").select("id").eq("id", id))) as Row[]).toHaveLength(0);
  });

  it("puts the enrolment template back when learned faces are forgotten", async () => {
    await must(a.admin.client.rpc("forget_learned_faces", { p_person_id: who }));
    expect(await stored()).toMatchObject({ embedding: FACE, card_embedding: null, score_shift: 0, learned_at: null });
  });
});

describe("named watchlists", () => {
  let a: Company, b: Company;
  let operator: Member, viewer: Member;
  let north: string, south: string, gate: string, dock: string;
  let vip: string, barred: string, stranger: string;
  let everywhere: string, northOnly: string;
  const at = async (personId: string, site: string | null) => (await must(service.rpc("person_watchlists_at", { p_person: personId, p_site: site }))) as string[];
  const sighting = async (personId: string, cameraId: string) =>
    ((await must(service.from("verification_logs").insert({
      tenant_id: a.tenantId, camera_id: cameraId, person_id: personId, mode: "identify", matched: true, confidence: 0.9,
    }).select("id").single())) as Row).id as string;
  const alertFor = async (eventId: string) =>
    ((await must(service.from("alerts").select("kind, severity, details").eq("event_id", eventId))) as Row[])[0];

  beforeAll(async () => {
    [a, b] = await Promise.all([makeCompany("lists-a"), makeCompany("lists-b")]);
    [operator, viewer] = await Promise.all([a.add("operator"), a.add("viewer")]);
    [{ id: north }, { id: south }] = (await must(a.admin.client.from("sites").insert([{ tenant_id: a.tenantId, name: "North" }, { tenant_id: a.tenantId, name: "South" }]).select("id, name").order("name"))) as { id: string }[];
    [gate, dock] = await Promise.all([addCamera(a, "Gate", { site_id: north }), addCamera(a, "Dock", { site_id: south })]);
    [vip, barred] = await Promise.all([addPerson(a, "Very Important"), addPerson(a, "Barred Person")]);
    stranger = await addPerson(b, "Of Another Company");
  });

  it("is made by someone who manages watchlists, and read by the company only", async () => {
    expect((await viewer.client.from("watchlists").insert({ tenant_id: a.tenantId, name: "Nope" }).select()).error?.code).toBe("42501");
    expect((await b.admin.client.from("watchlists").insert({ tenant_id: a.tenantId, name: "Nope" }).select()).error?.code).toBe("42501");
    everywhere = ((await must(operator.client.from("watchlists").insert({ tenant_id: a.tenantId, name: "Banned" }).select("id").single())) as Row).id;
    northOnly = ((await must(operator.client.from("watchlists").insert({ tenant_id: a.tenantId, name: "North guests", site_ids: [north] }).select("id").single())) as Row).id;
    expect((await operator.client.from("watchlists").insert({ tenant_id: a.tenantId, name: " banned " }).select()).error?.code).toBe("23505");
    expect(((await must(viewer.client.from("watchlists").select("name").order("name"))) as Row[]).map((w) => w.name)).toEqual(["Banned", "North guests"]);
    expect((await must(b.admin.client.from("watchlists").select("id"))) as Row[]).toEqual([]);
  });

  it("takes people of its own company only", async () => {
    await must(operator.client.from("watchlist_members").insert([
      { watchlist_id: everywhere, person_id: barred, tenant_id: a.tenantId },
      { watchlist_id: northOnly, person_id: vip, tenant_id: a.tenantId },
    ]).select());
    expect((await operator.client.from("watchlist_members").insert({ watchlist_id: everywhere, person_id: stranger, tenant_id: a.tenantId }).select()).error?.code).toBe("22023");
    expect((await viewer.client.from("watchlist_members").insert({ watchlist_id: everywhere, person_id: vip, tenant_id: a.tenantId }).select()).error?.code).toBe("42501");
    expect((await must(b.admin.client.from("watchlist_members").select("person_id"))) as Row[]).toEqual([]);
    const m = ((await must(service.from("watchlist_members").select("added_by, tenant_id").eq("person_id", barred))) as Row[])[0];
    expect(m).toMatchObject({ added_by: operator.id, tenant_id: a.tenantId });
  });

  it("applies where it says: everywhere, or at its sites", async () => {
    expect(await at(barred, north)).toEqual([everywhere]);
    expect(await at(barred, null)).toEqual([everywhere]);
    expect(await at(vip, north)).toEqual([northOnly]);
    expect(await at(vip, south)).toEqual([]);
    expect(await at(vip, null)).toEqual([]);
  });

  it("raises a watchlist alert where the list applies, and an ordinary one elsewhere", async () => {
    const seenNorth = await alertFor(await sighting(vip, gate));
    expect(seenNorth).toMatchObject({ kind: "watchlist_match", severity: "high" });
    expect(seenNorth.details.watchlists).toEqual(["North guests"]);
    const seenSouth = await alertFor(await sighting(vip, dock));
    expect(seenSouth.kind).toBe("person_match");
    expect(seenSouth.details.watchlists).toBeUndefined();
  });

  it("stops applying when paused, past its date, or the membership is", async () => {
    await must(operator.client.from("watchlists").update({ status: "paused" }).eq("id", everywhere).select());
    expect(await at(barred, north)).toEqual([]);
    await must(operator.client.from("watchlists").update({ status: "active", valid_until: new Date(Date.now() - 1000).toISOString() }).eq("id", everywhere).select());
    expect(await at(barred, north)).toEqual([]);
    await must(operator.client.from("watchlists").update({ valid_until: null }).eq("id", everywhere).select());
    expect(await at(barred, north)).toEqual([everywhere]);
    await must(operator.client.from("watchlist_members").update({ valid_until: new Date(Date.now() - 1000).toISOString() }).eq("watchlist_id", everywhere).eq("person_id", barred).select());
    expect(await at(barred, north)).toEqual([]);
    await must(operator.client.from("watchlist_members").update({ valid_until: null }).eq("watchlist_id", everywhere).eq("person_id", barred).select());
  });

  it("can narrow an alert rule to chosen lists", async () => {
    const match = (conditions: Row, ctx: Row) => must(service.rpc("rule_conditions_match", { p_conditions: conditions, p_ctx: ctx }));
    expect(await match({ watchlist_ids: [everywhere] }, { person_id: barred, site_id: south })).toBe(true);
    expect(await match({ watchlist_ids: [northOnly] }, { person_id: barred, site_id: north })).toBe(false);
    expect(await match({ watchlist_ids: [northOnly] }, { person_id: vip, site_id: north })).toBe(true);
    expect(await match({ watchlist_ids: [northOnly] }, { person_id: vip, site_id: south })).toBe(false);
    expect(await match({ watchlist_ids: [northOnly] }, { camera_id: gate })).toBe(false);
    expect(await match({ watchlist_ids: [] }, { person_id: vip })).toBe(true);
  });

  it("writes joining and leaving into the person's history, and the list's changes into the audit trail", async () => {
    await must(operator.client.from("watchlist_members").delete().eq("watchlist_id", northOnly).eq("person_id", vip).select());
    const history = (await must(viewer.client.rpc("person_history", { p_person: vip }))) as Row[];
    expect(history.map((h) => h.action).slice(0, 2)).toEqual(["enrollment.list_removed", "enrollment.list_added"]);
    expect(history[0].details).toMatchObject({ watchlist: "North guests", watchlist_id: northOnly });
    const trail = (await must(a.admin.client.rpc("audit_list", { p_tenant: a.tenantId, p_since: null, p_until: null, p_action: null, p_actor: null, p_query: "Banned", p_limit: 50, p_before_seq: null }))) as Row[];
    expect(trail.map((t) => t.action)).toEqual(expect.arrayContaining(["watchlist.created", "watchlist.changed"]));
  });

  it("goes with its members when deleted, and leaves the people", async () => {
    await must(operator.client.from("watchlists").delete().eq("id", everywhere).select());
    expect((await must(service.from("watchlist_members").select("person_id").eq("watchlist_id", everywhere))) as Row[]).toEqual([]);
    expect((await must(service.from("persons").select("id").eq("id", barred))) as Row[]).toHaveLength(1);
  });
});

describe("the company's own fields and import from a file", () => {
  let a: Company, b: Company;
  let operator: Member, viewer: Member, support: Member;
  let list: string;
  const run = (m: Member, rows: unknown, commit = false) => m.client.rpc("persons_import", { p_tenant: a.tenantId, p_rows: rows, p_commit: commit });
  const count = async () => ((await must(service.from("persons").select("id").eq("tenant_id", a.tenantId))) as Row[]).length;

  beforeAll(async () => {
    [a, b] = await Promise.all([makeCompany("import-a"), makeCompany("import-b")]);
    [operator, viewer, support] = await Promise.all([a.add("operator"), a.add("viewer"), a.add("support")]);
    list = ((await must(operator.client.from("watchlists").insert({ tenant_id: a.tenantId, name: "Contractors" }).select("id").single())) as Row).id;
  });

  it("lets settings managers define fields, and everyone who sees enrolments read them", async () => {
    expect((await operator.client.from("person_fields").insert({ tenant_id: a.tenantId, key: "badge", label: "Badge" }).select()).error?.code).toBe("42501");
    await must(a.admin.client.from("person_fields").insert([
      { tenant_id: a.tenantId, key: "badge", label: "Badge number", kind: "number", options: [], required: true, position: 1 },
      { tenant_id: a.tenantId, key: "dept", label: "Department", kind: "choice", options: ["Ops", "IT"], required: false, position: 2 },
      { tenant_id: a.tenantId, key: "start", label: "Start date", kind: "date", options: [], required: false, position: 3 },
    ]).select());
    expect((await a.admin.client.from("person_fields").insert({ tenant_id: a.tenantId, key: "Bad Key", label: "x" }).select()).error?.code).toBe("23514");
    expect(((await must(viewer.client.from("person_fields").select("key").order("position"))) as Row[]).map((f) => f.key)).toEqual(["badge", "dept", "start"]);
    expect((await must(b.admin.client.from("person_fields").select("key"))) as Row[]).toEqual([]);
  });

  const rows = [
    { display_name: "Ada", surname: "Lovelace", external_id: "E-1", email: "ada@example.test", tags: ["employee"], valid_until: "2030-06-30", fields: { badge: "17", dept: "IT" }, lists: ["contractors"] },
    { display_name: "", external_id: "E-2", fields: { badge: "1" } },
    { display_name: "Grace", external_id: "E-1", fields: { badge: "2" } },
    { display_name: "Linus", tags: ["wizard"], email: "nope", valid_until: "soon", fields: { badge: "x", dept: "Sales", start: "1/2/2030", shoe: "44" }, lists: ["Nobody"] },
    { display_name: "Edsger", fields: {} },
    { display_name: "Barbara", external_id: "E-6", fields: { badge: "6" } },
  ];

  it("checks a file without writing anything", async () => {
    const before = await count();
    const res = (await must(run(operator, rows))) as Row;
    expect(res).toMatchObject({ committed: false, created: 2, updated: 0, failed: 4 });
    const byRow = (n: number) => (res.rows as Row[])[n - 1];
    expect(byRow(1)).toMatchObject({ action: "create", errors: [] });
    expect(byRow(2).errors).toEqual(["A name is needed."]);
    expect(byRow(3).errors).toEqual(["The same ID is in the file twice."]);
    expect(byRow(4).errors).toEqual([
      "The email address is not valid.", 'Unknown category "wizard".', '"soon" is not a date (use YYYY-MM-DD).', 'Unknown field "shoe".',
      '"Badge number" must be a number.', '"Department" must be one of the choices.', '"Start date" must be a date (YYYY-MM-DD).',
      'No watchlist named "Nobody".',
    ]);
    expect(byRow(5).errors).toEqual(['"Badge number" is needed.']);
    expect(await count()).toBe(before);
  });

  it("writes the rows without errors and leaves the others out", async () => {
    const res = (await must(run(operator, rows, true))) as Row;
    expect(res).toMatchObject({ committed: true, created: 2, updated: 0, failed: 4 });
    const ada = ((await must(service.from("persons").select("*").eq("tenant_id", a.tenantId).eq("external_id", "E-1"))) as Row[]);
    expect(ada).toHaveLength(1);
    expect(ada[0]).toMatchObject({
      display_name: "Ada", surname: "Lovelace", email: "ada@example.test", tags: ["Employee"], status: "pending", approval: "approved",
      metadata: { badge: "17", dept: "IT" }, requested_by: operator.id,
    });
    expect(new Date(ada[0].valid_until).toISOString()).toBe("2030-07-01T00:00:00.000Z");
    expect((await must(service.from("watchlist_members").select("watchlist_id").eq("person_id", ada[0].id))) as Row[]).toEqual([{ watchlist_id: list }]);
    expect((await must(service.from("persons").select("id").eq("tenant_id", a.tenantId).eq("display_name", "Linus"))) as Row[]).toEqual([]);
  });

  it("updates a person whose ID is already there, changing only the columns in the file", async () => {
    const res = (await must(run(operator, [{ display_name: "Ada", external_id: "E-1", fields: { dept: "Ops" } }], true))) as Row;
    expect(res).toMatchObject({ created: 0, updated: 1, failed: 0 });
    const ada = ((await must(service.from("persons").select("*").eq("tenant_id", a.tenantId).eq("external_id", "E-1"))) as Row[])[0];
    expect(ada).toMatchObject({ surname: "Lovelace", email: "ada@example.test", tags: ["Employee"], metadata: { badge: "17", dept: "Ops" } });
    expect(ada.valid_until).not.toBeNull();
    const history = (await must(viewer.client.rpc("person_history", { p_person: ada.id }))) as Row[];
    expect(history.map((h) => h.action)).toEqual(["enrollment.changed", "enrollment.list_added", "enrollment.created"]);
    expect(history[0].details.changed.metadata).toMatchObject({ from: { dept: "IT" }, to: { dept: "Ops" } });
  });

  it("is refused to someone who may not enrol, and for another company", async () => {
    expect((await run(viewer, rows)).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("persons_import", { p_tenant: a.tenantId, p_rows: rows, p_commit: true })).error?.code).toBe("42501");
    expect((await run(operator, [])).error?.code).toBe("22023");
    expect((await run(operator, Array.from({ length: 2001 }, () => ({ display_name: "x" })))).error?.code).toBe("22023");
  });

  it("holds imported people for approval when approval is required", async () => {
    await must(a.admin.client.rpc("enrolment_settings_set", { p_tenant: a.tenantId, p_require_approval: true }));
    await must(run(operator, [{ display_name: "Held", external_id: "E-9", fields: { badge: "9" } }], true));
    const held = ((await must(service.from("persons").select("approval").eq("tenant_id", a.tenantId).eq("external_id", "E-9"))) as Row[])[0];
    expect(held.approval).toBe("pending");
  });

  it("keeps a photo's quality report, written only by someone who may enrol", async () => {
    const who = await addPerson(a, "Photo Owner");
    const image = ((await must(service.from("enrollment_images").insert({ tenant_id: a.tenantId, person_id: who, image_url: "x/y.jpg" }).select("id").single())) as Row).id;
    const report = { width: 640, height: 480, score: 0.7, issues: ["blurred"] };
    expect((await viewer.client.rpc("enrollment_image_quality_set", { p_image: image, p_quality: report })).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("enrollment_image_quality_set", { p_image: image, p_quality: report })).error?.code).toBe("P0002");
    expect((await operator.client.rpc("enrollment_image_quality_set", { p_image: image, p_quality: [1] })).error?.code).toBe("22023");
    await must(operator.client.rpc("enrollment_image_quality_set", { p_image: image, p_quality: report }));
    expect(((await must(service.from("enrollment_images").select("quality").eq("id", image).single())) as Row).quality).toEqual(report);
    const history = (await must(viewer.client.rpc("person_history", { p_person: who }))) as Row[];
    expect(history.map((h) => h.action)).toContain("enrollment.photo_added");
    expect((await support.client.rpc("person_history", { p_person: who })).error?.code).toBe("42501");
    expect((await b.admin.client.rpc("person_history", { p_person: who })).error?.code).toBe("P0002");
  });
});
