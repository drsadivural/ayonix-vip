/**
 * A company's licence: what it allows, its activation and its removal.
 *
 *   GET  /status?tenant_id=     any member: the licence, its days left, and
 *                               how many of its cameras are in use
 *   POST /activate              {tenant_id, license_key}: an administrator;
 *                               the key's signature is checked here first
 *   POST /deactivate            {tenant_id}: an administrator
 *
 * The key is stored with what it says (cameras, expiry), which the database
 * enforces when cameras are added; the functions check the key itself before
 * detecting or recognising faces (_shared/license.ts).
 *
 * A version 2 key is bound to this machine: the engine reads which machine
 * this is (its machine code, shown on the License page for the vendor) and
 * checks the key here, against the licence's clock, which setting the date
 * back does not move. The same box takes a clock reset from the vendor, for a
 * clock that was once set far ahead by mistake.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import {
  STRICT_LICENCE, checkLicenseKey, clockMark, companyLicence, engineLicence, forgetLicence, machineBound, observeClock,
  serverIdFrom, type CompanyLicence, type LicensePayload,
  licenceEntitlements,
} from "../_shared/license.ts";
import { secondStep } from "../_shared/mfa.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const publicKey = STRICT_LICENCE ? undefined : Deno.env.get("AYONIX_LICENSE_PUBLIC_KEY") || undefined;
// This server, for licences bound to one: the License page shows it.
const SERVER_ID = await serverIdFrom(serviceKey ?? "");
// The engine: which machine this is, and the licence's clock.
const engine = engineLicence(Deno.env.get("INFERENCE_SERVER_URL"), Deno.env.get("INFERENCE_SERVER_TOKEN"));

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

function err(message: string, status = 400) {
  return json({ error: message }, status);
}

/** What the console shows of a licence: never the key. */
function shown(p: LicensePayload | undefined | null) {
  if (!p) return null;
  return {
    licenseId: p.licenseId,
    customerName: p.customerName ?? null,
    edition: p.edition ?? null,
    issuedUtc: p.issuedUtc ?? null,
    expiryUtc: p.expiryUtc,
    maxCameras: p.features?.maxCameras ?? null,
    features: p.features ?? null,
    entitlements: licenceEntitlements(p),
    serverId: !machineBound(p) && p.machineBinding?.enabled ? p.machineBinding.machineId ?? null : null,
    // What it is bound to: this machine (version 2), one installation (version 1), or nothing.
    binding: machineBound(p) ? "machine" : p.machineBinding?.enabled ? "server" : null,
  };
}

/** What the License page shows of the licence's binding and clock. */
async function machineFacts(lic: CompanyLicence) {
  const machine = await engine.machine();
  // A licence seen as expired may be expired only by a date this server saw
  // ahead (its clock set forward once, then put right): the engine's clock
  // says so, and its clock code is shown for a reset.
  const problem = lic.ok ? null : lic.problem;
  const asked = problem === "clock" || problem === "expired" ? await engine.clock() : null;
  const clock = asked && (problem === "clock" || asked.problem === "clock") ? asked : null;
  return {
    machine: machine
      ? { code: machine.code, platform: machine.platform, enough: machine.enough, note: machine.note ?? null }
      : null,
    match: lic.machine ?? null,
    checked: lic.ok ? lic.checked : !!lic.machine || !!lic.clock,
    clock: clock
      ? { trusted: clock.trusted, behind: clock.behind, problem: clock.problem, code: clock.code ?? null }
      : lic.clock ?? null,
    strict: STRICT_LICENCE,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/license-api/, "") || "/";
  const method = req.method;
  const sb = createClient(supabaseUrl, serviceKey);

  // Who is asking, and for which company.
  const authHeader = req.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return err("Unauthorized", 401);
  const userClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return err("Unauthorized", 401);
  const second = await secondStep(authHeader);
  if (second) return err(second.error, second.status);
  const { data: profile } = await sb.from("profiles").select("tenant_id, is_platform_admin").eq("id", user.id).maybeSingle();
  const { data: roles } = await sb.from("user_roles").select("role").eq("user_id", user.id);
  const platformAdmin = !!profile?.is_platform_admin;
  const admin = platformAdmin || (roles ?? []).some((r: { role: string }) => r.role === "admin");

  function company(requested: unknown): string | Response {
    const id = typeof requested === "string" && requested ? requested : profile?.tenant_id ?? null;
    if (!id) return err("tenant_id required");
    if (!platformAdmin && id !== profile?.tenant_id) return err("Forbidden: tenant mismatch", 403);
    return id;
  }

  async function status(tenantId: string) {
    const lic = await companyLicence(sb, tenantId, { publicKey, serverId: SERVER_ID, fresh: true, engine });
    const { data: used } = await sb.rpc("licence_cameras_used", { p_tenant: tenantId });
    const cameras = { used: typeof used === "number" ? used : 0, max: lic.ok ? lic.maxCameras : null };
    const facts = await machineFacts(lic);
    if (lic.ok && lic.trial) return { status: "trial", license: null, days_remaining: null, cameras, server_id: SERVER_ID, ...facts };
    if (lic.ok) {
      // Days left by the licence's clock: setting the date back does not add any.
      const trusted = Date.parse(lic.clock?.trusted ?? "");
      const now = Math.max(Date.now(), Number.isFinite(trusted) ? trusted : 0);
      const left = Math.max(0, Math.ceil((Date.parse(lic.expiresAt!) - now) / 86_400_000));
      return { status: "active", license: shown(lic.payload), days_remaining: left, cameras, server_id: SERVER_ID, ...facts };
    }
    return {
      status: lic.problem === "none" ? "not_activated" : lic.problem === "expired" ? "expired" : "invalid",
      problem: lic.problem,
      error: lic.error,
      license: shown(lic.payload),
      days_remaining: 0,
      cameras,
      server_id: SERVER_ID,
      ...facts,
    };
  }

  try {
    if (path === "/status" && method === "GET") {
      const tenantId = company(url.searchParams.get("tenant_id"));
      if (tenantId instanceof Response) return tenantId;
      const st = await status(tenantId);
      // What the database enforces follows the key (a licence stored before
      // the server kept these, or changed by hand, is put right here).
      if (st.status === "active" && st.license) {
        const { data: row } = await sb.from("tenant_licenses").select("max_cameras, expires_at, license_id, entitlements").eq("tenant_id", tenantId).maybeSingle();
        const want = {
          max_cameras: st.cameras.max, expires_at: st.license.expiryUtc, license_id: st.license.licenseId,
          entitlements: st.license.entitlements ?? {},
        };
        if (row && (row.max_cameras !== want.max_cameras || Date.parse(row.expires_at ?? "") !== Date.parse(want.expires_at) || row.license_id !== want.license_id
          || JSON.stringify(row.entitlements ?? {}) !== JSON.stringify(want.entitlements))) {
          await sb.from("tenant_licenses").update({
            ...want,
            customer_name: st.license.customerName,
            edition: st.license.edition,
            issued_at: st.license.issuedUtc,
            verified_at: new Date().toISOString(),
          }).eq("tenant_id", tenantId);
        }
      }
      return json(st);
    }

    if (path === "/activate" && method === "POST") {
      const body = await req.json().catch(() => ({}));
      const tenantId = company(body?.tenant_id);
      if (tenantId instanceof Response) return tenantId;
      if (!admin) return err("Only an administrator can activate a licence", 403);
      const key = typeof body?.license_key === "string" ? body.license_key.replace(/\s+/g, "") : "";
      if (!key) return err("Paste the licence key.");
      const mark = await clockMark(sb);
      const verdict = await checkLicenseKey(key, { publicKey, serverId: SERVER_ID, trustedNow: mark, allowReset: true });
      if (!verdict.ok) return json({ error: verdict.error, licence: verdict.problem }, 422);
      const p = verdict.payload;
      // A clock reset: the engine takes it (this machine, its clock as it is
      // now, once), and the database's copy of the clock follows.
      if (p.type === "clock-reset") {
        const done = await engine.reset(key);
        if (!done) return err("The engine did not answer: a clock reset needs it running. Try again in a minute.", 503);
        if (!done.ok) return json({ error: done.message, licence: "clock" }, 422);
        const { error: resetErr } = await sb.rpc("licence_clock_reset", { p_to: done.trusted ?? p.resetTo });
        if (resetErr) return err(resetErr.message, 500);
        forgetLicence();
        return json({ ...(await status(tenantId)), message: done.message });
      }
      // Bound to a machine: only the engine can say it is this one.
      if (machineBound(p) || STRICT_LICENCE) {
        const said = await engine.check(key, mark?.toISOString() ?? null);
        if (!said) {
          return err("This licence is for one machine, and the engine that checks the machine did not answer. Try again in a minute: after a restart it takes about two.", 503);
        }
        await observeClock(sb, said.clock?.trusted);
        if (!said.ok) return json({ error: said.error, licence: said.problem, match: said.machine }, 422);
      }
      const { error } = await sb.from("tenant_licenses").upsert({
        tenant_id: tenantId,
        license_key: key,
        license_id: p.licenseId ?? null,
        customer_name: p.customerName ?? null,
        edition: p.edition ?? null,
        max_cameras: verdict.maxCameras,
        // Modules beyond the edition's, limits and the grace period: what the
        // database's entitlements are worked out from (tenant_entitlements).
        entitlements: licenceEntitlements(p),
        issued_at: p.issuedUtc ?? null,
        expires_at: verdict.expiresAt,
        verified_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }, { onConflict: "tenant_id" });
      if (error) return err(error.message, 500);
      forgetLicence(tenantId);
      const st = await status(tenantId);
      const over = st.cameras.max !== null && st.cameras.used > st.cameras.max ? st.cameras.used - st.cameras.max : 0;
      return json({
        ...st,
        warning: over
          ? `This company has ${st.cameras.used} cameras and the licence allows ${st.cameras.max}: the ${over} added last are not run until some are removed.`
          : undefined,
      });
    }

    if (path === "/deactivate" && method === "POST") {
      const body = await req.json().catch(() => ({}));
      const tenantId = company(body?.tenant_id);
      if (tenantId instanceof Response) return tenantId;
      if (!admin) return err("Only an administrator can remove a licence", 403);
      const { error } = await sb.from("tenant_licenses").delete().eq("tenant_id", tenantId);
      if (error) return err(error.message, 500);
      forgetLicence(tenantId);
      return json(await status(tenantId));
    }

    return err("Not found", 404);
  } catch (e) {
    return err((e as Error).message || "The licence could not be read", 500);
  }
});
