/**
 * A company to look at: fills the development stack with sites, cameras,
 * people, events, alerts, an incident and a rule, and prints how to sign in.
 * For developing and checking the console by eye; never run against a real
 * server (it only knows the development stack's address and keys).
 *
 *   DEV_STACK_URL=http://127.0.0.1:54321 npx vite-node scripts/dev-stack/seed.ts
 */
import { addCamera, addPerson, makeCompany, must, service } from "../../tests/integration/stack";

const email = process.env.SEED_EMAIL || `demo-${Date.now().toString(36)}@example.test`;
const c = await makeCompany("Harbour Logistics", "Enterprise", { email });
const t = c.tenantId;
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const sites = (await must(c.admin.client.from("sites").insert([
  { tenant_id: t, name: "Headquarters", address: "1 Harbour Road", timezone: "Asia/Tokyo" },
  { tenant_id: t, name: "Warehouse East", address: "22 Dock Street", timezone: "Asia/Tokyo" },
]).select("id, name").order("name"))) as { id: string; name: string }[];
const hq = sites.find((s) => s.name === "Headquarters")!.id;
const wh = sites.find((s) => s.name === "Warehouse East")!.id;
const building = ((await must(c.admin.client.from("buildings").insert({ tenant_id: t, site_id: hq, name: "Main building" }).select("id").single())) as { id: string }).id;
const floors = (await must(c.admin.client.from("floors").insert([
  { tenant_id: t, building_id: building, name: "Ground floor", level: 0 },
  { tenant_id: t, building_id: building, name: "First floor", level: 1 },
]).select("id, level").order("level"))) as { id: string }[];

const cams = {
  gate: await addCamera(c, "Main gate", { site_id: hq, building_id: building, floor_id: floors[0].id, map_x: 0.2, map_y: 0.75, map_heading: 45, map_fov: 70, map_range: 0.25 }),
  lobby: await addCamera(c, "Lobby", { site_id: hq, building_id: building, floor_id: floors[0].id, map_x: 0.55, map_y: 0.4, map_heading: 180, map_fov: 90, map_range: 0.2 }),
  lift: await addCamera(c, "Lift hall", { site_id: hq, building_id: building, floor_id: floors[1].id }),
  dock: await addCamera(c, "Loading dock", { site_id: wh }),
  yard: await addCamera(c, "Yard", { site_id: wh }),
};
await must(service.from("cameras").update({ status: "OFFLINE" }).eq("id", cams.yard).select());
const group = ((await must(c.admin.client.from("camera_groups").insert({ tenant_id: t, name: "Entrances" }).select("id").single())) as { id: string }).id;
await must(c.admin.client.from("camera_group_members").insert([
  { group_id: group, camera_id: cams.gate, tenant_id: t }, { group_id: group, camera_id: cams.dock, tenant_id: t },
]).select());

const people = {
  staff: await addPerson(c, "Aiko Tanaka"),
  visitor: await addPerson(c, "Marco Bianchi"),
  watched: await addPerson(c, "Jordan Vale"),
};
await must(service.from("watchlist_items").insert({ tenant_id: t, person_id: people.watched, notes: "Banned from site" }).select());

const hook = (await must(c.admin.client.rpc("notification_channel_save", {
  p_tenant: t, p_id: null, p_name: "Access control", p_kind: "webhook", p_config: { url: "https://hooks.example.test/frs" }, p_secret: "demo",
}))) as string;
await must(c.admin.client.from("alert_rules").insert([
  { tenant_id: t, name: "Watchlist at an entrance", trigger: "watchlist_match", priority: "critical", enabled: true, cooldown_seconds: 300,
    conditions: { group_ids: [group] }, schedule: null,
    actions: [{ type: "notify", roles: ["admin", "operator", "supervisor"] }, { type: "create_incident" }, { type: "channel", channel_id: hook }],
    escalation: { after_minutes: 10, notify_roles: ["supervisor"], raise_priority: true } },
  { tenant_id: t, name: "Camera offline, out of hours", trigger: "camera_offline", priority: "medium", enabled: true, cooldown_seconds: 300,
    conditions: {}, escalation: null,
    schedule: { timezone: "Asia/Tokyo", windows: [{ days: [1, 2, 3, 4, 5], from: "19:00", to: "07:00" }] }, actions: [{ type: "notify" }] },
]).select());

// A gateway writes the camera's name into each event, and the console's
// lists read it from there.
const camName = new Map<string, string>([[cams.gate, "Main gate"], [cams.lobby, "Lobby"], [cams.lift, "Lift hall"], [cams.dock, "Loading dock"], [cams.yard, "Yard"]]);
const ev = async (camera: string, person: string | null, confidence: number, min: number, quality = 0.8) =>
  ((await must(service.from("verification_logs").insert({
    tenant_id: t, camera_id: camera, person_id: person, mode: "identify", matched: person !== null, confidence,
    metadata: { quality, camera_name: camName.get(camera) }, created_at: ago(min),
  }).select("id").single())) as { id: string }).id;
for (let i = 0; i < 40; i++) {
  const cam = [cams.gate, cams.lobby, cams.lift, cams.dock][i % 4];
  const person = i % 5 === 0 ? null : i % 3 === 0 ? people.visitor : people.staff;
  await ev(cam, person, person ? 0.86 + (i % 10) / 100 : 0.21, 15 + i * 31);
}
const sighting = await ev(cams.gate, people.watched, 0.94, 9, 0.88);
await ev(cams.lobby, people.watched, 0.91, 6, 0.74);
await ev(cams.dock, people.watched, 0.9, 60 * 26, 0.7);

const incident = (await must(c.admin.client.rpc("incident_create", {
  p_tenant: t, p_title: "Tailgating at the loading dock", p_description: "Two people entered on one badge.",
  p_priority: "high", p_site: wh, p_camera: cams.dock,
}))) as { id: string; number: string };
await must(c.admin.client.rpc("incident_act", { p_incident: incident.id, p_action: "comment", p_note: "Reviewed the footage; second person not identified." }));
for (const role of ["operator", "supervisor", "investigator", "viewer"] as const) await c.add(role);

console.log(JSON.stringify({ email, password: "Integration-test-1!", tenant: t, sighting, incident: incident.number }, null, 1));
