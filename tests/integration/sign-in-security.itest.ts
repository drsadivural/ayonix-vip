/**
 * The second step at sign-in (20270110100000_sign_in_security.sql), with the
 * real sign-in service and real codes: a session that owes its code is shown
 * nothing, by any way in.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { ANON_KEY, URL_BASE, addCamera, addEvent, addPerson, makeCompany, must, service, signIn, type Company, type Member } from "./stack";
import { enrol, verify } from "./totp";

interface Row { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any
const policy = (m: Member, t: string, p: string, days = 0) => m.client.rpc("mfa_policy_save", { p_tenant: t, p_policy: p, p_grace_days: days });
const actions = async (t: string) => ((await must(service.from("audit_trail").select("action, details").eq("tenant_id", t).like("action", "security.%").order("seq"))) as Row[]);

describe("the second step at sign-in", () => {
  let a: Company, b: Company;
  let factor: { id: string; secret: string };

  beforeAll(async () => {
    [a, b] = await Promise.all([makeCompany("mfa-a"), makeCompany("mfa-b")]);
    const cam = await addCamera(a, "Gate");
    const p = await addPerson(a, "Ada");
    await addEvent(a, { cameraId: cam, personId: p });
    await must(service.from("user_notifications").insert({ tenant_id: a.tenantId, user_id: a.admin.id, title: "Ada seen", body: "", severity: "high" }).select("id"));
  });

  it("changes nothing for someone without an authenticator", async () => {
    expect(await must(a.admin.client.rpc("my_mfa"))).toEqual({ ok: true, enrolled: false, required_from: null });
    expect((await must(a.admin.client.from("cameras").select("id"))) as Row[]).toHaveLength(1);
  });

  it("shows a password-only session nothing once there is an authenticator", async () => {
    factor = await enrol(a.admin.client);
    expect((await must(a.admin.client.from("cameras").select("id"))) as Row[]).toHaveLength(1); // passed the step
    const half = await signIn(a.admin.email);
    expect(await must(half.rpc("my_mfa"))).toMatchObject({ ok: false, enrolled: true });

    // Every table the API serves, not a chosen few.
    const spec = (await (await fetch(`${URL_BASE}/rest/v1/`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${(await half.auth.getSession()).data.session!.access_token}` } })).json()) as { paths: Record<string, unknown> };
    const tables = Object.keys(spec.paths).filter((x) => /^\/\w+$/.test(x)).map((x) => x.slice(1));
    expect(tables.length).toBeGreaterThan(50);
    // The same for everyone who signs in (price list, releases, built-in tools), and one's own name and role.
    const open = new Set(["billing_plans", "billing_provider_plan_map", "external_service_types", "gateway_releases", "model_registry", "tool_registry", "profiles", "user_roles"]);
    const seen: string[] = [];
    await Promise.all(tables.filter((t) => !open.has(t)).map(async (t) => {
      const { data } = await half.from(t).select("*").limit(1);
      if (data?.length) seen.push(t);
    }));
    expect(seen).toEqual([]);
    expect(((await must(half.from("profiles").select("id"))) as Row[]).map((r) => r.id)).toEqual([a.admin.id]);
    expect(((await must(half.from("user_roles").select("user_id"))) as Row[]).map((r) => r.user_id)).toEqual([a.admin.id]);
  });

  it("lets it change nothing and call nothing either", async () => {
    const half = await signIn(a.admin.email);
    expect((await half.from("persons").insert({ tenant_id: a.tenantId, display_name: "X" })).error).toBeTruthy();
    expect((await must(half.from("profiles").update({ full_name: "Mallory" }).eq("id", a.admin.id).select("id"))) as Row[]).toEqual([]);
    const now = new Date().toISOString(), before = new Date(Date.now() - 86_400_000).toISOString();
    const calls: [string, Row][] = [
      ["security_overview", { p_tenant: a.tenantId, p_since: before, p_until: now }],
      ["security_report", { p_tenant: a.tenantId, p_since: before, p_until: now }],
      ["fleet_overview", { p_tenant: a.tenantId }],
      ["system_health", { p_tenant: a.tenantId }],
      ["sign_in_security", { p_tenant: a.tenantId }],
      ["mfa_policy_save", { p_tenant: a.tenantId, p_policy: "optional" }],
      ["audit_verify", { p_tenant: a.tenantId }],
    ];
    for (const [fn, args] of calls) expect((await half.rpc(fn, args)).error?.code, fn).toBe("42501");
    const up = await half.storage.from("incident-evidence").upload(`${a.tenantId}/x/y.txt`, "x");
    expect(up.error).toBeTruthy();
    // The authenticator cannot be taken off, nor the password changed, with the password alone.
    expect((await half.auth.mfa.unenroll({ factorId: factor.id })).error).toBeTruthy();
    expect((await half.auth.updateUser({ password: "Another-password-1!" })).error).toBeTruthy();
  });

  it("opens with the code, and not with a wrong one", async () => {
    const c = await signIn(a.admin.email);
    expect((await c.auth.mfa.challengeAndVerify({ factorId: factor.id, code: "000000" })).error).toBeTruthy();
    expect((await must(c.from("cameras").select("id"))) as Row[]).toEqual([]);
    await verify(c, factor.id, factor.secret);
    expect((await must(c.from("cameras").select("id"))) as Row[]).toHaveLength(1);
    // Still so after the token is renewed.
    await c.auth.refreshSession();
    expect((await must(c.from("cameras").select("id"))) as Row[]).toHaveLength(1);
  });

  it("is required only by someone who has it, and from the date given", async () => {
    expect((await policy(b.admin, b.tenantId, "everyone")).error?.message).toMatch(/your own account first/);
    const member = await a.add("viewer"), site = await a.add("site_admin");
    expect((await policy(member, a.tenantId, "optional")).error?.code).toBe("42501");
    expect((await policy(site, a.tenantId, "optional")).error?.code).toBe("42501");
    expect((await policy(b.admin, a.tenantId, "optional")).error?.code).toBe("42501");
    expect((await policy(a.admin, a.tenantId, "sometimes")).error?.code).toBe("22023");

    await must(policy(a.admin, a.tenantId, "everyone", 7));
    expect(await must(member.client.rpc("my_mfa"))).toMatchObject({ ok: true, enrolled: false, required_from: expect.any(String) });
    expect((await must(member.client.from("cameras").select("id"))) as Row[]).toHaveLength(1);

    await must(policy(a.admin, a.tenantId, "admins", 0));
    expect((await must(member.client.from("cameras").select("id"))) as Row[]).toHaveLength(1);
    expect((await must(site.client.from("cameras").select("id"))) as Row[]).toEqual([]);

    await must(policy(a.admin, a.tenantId, "everyone", 0));
    expect((await must(member.client.from("cameras").select("id"))) as Row[]).toEqual([]);
    await enrol(member.client); // what the console then asks of them
    expect((await must(member.client.from("cameras").select("id"))) as Row[]).toHaveLength(1);
    // Another company is not concerned.
    expect(await must(b.admin.client.rpc("my_mfa"))).toMatchObject({ ok: true, required_from: null });
  });

  it("lets an administrator reset a member who lost the phone, and nobody else", async () => {
    await must(policy(a.admin, a.tenantId, "optional"));
    const member = await a.add("operator"), dist = await a.add("distributor_admin");
    await enrol(member.client);
    const reset = (m: Member, id: string) => m.client.rpc("mfa_reset", { p_user: id });
    expect((await reset(b.admin, member.id)).error?.code).toBe("P0002");
    expect((await reset(await a.add("site_admin"), member.id)).error?.code).toBe("42501");
    expect((await reset(dist, a.admin.id)).error?.code).toBe("42501");
    expect((await reset(a.admin, a.admin.id)).error?.code).toBe("22023");
    expect(await must(reset(a.admin, member.id))).toBe(1);
    expect((await member.client.auth.refreshSession()).error).toBeTruthy(); // signed out everywhere
    const again = await signIn(member.email);
    expect((await must(again.from("cameras").select("id"))) as Row[]).toHaveLength(1);
  });

  it("lists who has it for those who manage people, and records it all without the secret", async () => {
    const list = (await must(a.admin.client.rpc("sign_in_security", { p_tenant: a.tenantId }))) as Row;
    expect(list.members.find((m: Row) => m.user_id === a.admin.id)).toMatchObject({ enrolled: true });
    const log = await actions(a.tenantId);
    expect(new Set(log.map((r) => r.action))).toEqual(new Set(["security.mfa_added", "security.mfa_policy", "security.mfa_removed", "security.mfa_reset"]));
    expect(JSON.stringify(log)).not.toContain(factor.secret);
  });

  it("refuses someone who belongs to no company, as it always should have", async () => {
    const orphan = await a.add("viewer");
    await must(service.from("profiles").update({ tenant_id: null }).eq("id", orphan.id).select("id"));
    const args = { p_tenant: a.tenantId, p_since: new Date(Date.now() - 86_400_000).toISOString(), p_until: new Date().toISOString() };
    expect((await orphan.client.rpc("security_overview", args)).error?.code).toBe("42501");
    expect(await must(orphan.client.rpc("caller_can", { p_tenant: a.tenantId, p_permission: "view_dashboard" }))).toBe(false);
    expect(await must(orphan.client.rpc("caller_can_access_tenant", { _tenant_id: a.tenantId }))).toBe(false);
  });

  const functions = process.env.DEV_STACK_FUNCTIONS_LOCAL_URL;
  it.skipIf(!functions)("is asked by every function that knows its caller", async () => {
    const half = await signIn(a.admin.email);
    const token = (await half.auth.getSession()).data.session!.access_token;
    const full = (await a.admin.client.auth.getSession()).data.session!.access_token;
    const base = `${URL_BASE}/functions/v1`;
    const call = async (path: string, t: string) => {
      const r = await fetch(`${base}/${path}`, { method: "POST", headers: { apikey: ANON_KEY, Authorization: `Bearer ${t}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "none", tenant_id: a.tenantId }) });
      return `${r.status} ${await r.text()}`;
    };
    for (const path of ["admin-actions", "billing-api", "create-user", "gateway-api/devices", "integrations-api", "license-api", "model-management", "verification-api/none", "watchlist-api/list"]) {
      expect(await call(path, token), path).toMatch(/authenticator app first/);
      expect(await call(path, full), path).not.toMatch(/authenticator app first/);
    }
    // Deleting expired trial companies is for the scheduler and platform administrators: not a company's own, nor the public key.
    for (const t of [token, full, ANON_KEY]) {
      const r = await fetch(`${base}/trial-cleanup`, { method: "POST", headers: { apikey: ANON_KEY, Authorization: `Bearer ${t}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "purge_expired" }) });
      expect(r.status).toBe(403);
    }
  });
});
