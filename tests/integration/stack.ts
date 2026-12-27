/**
 * What the integration tests share: clients for the development stack, and
 * companies with people in each role. Every test file makes its own
 * companies, with random names, so files do not depend on each other and a
 * run does not depend on what an earlier run left behind.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
// @ts-expect-error -- a plain ES module script, shared with `npm run dev:stack`
import { readStackEnv } from "../../scripts/dev-stack/gateway.mjs";
import { GATEWAY_PORT } from "./global-setup";

const env = readStackEnv() as Record<string, string>;
/** The stack's one address: the test run's own gateway, or another already running (scripts/dev-stack/seed.ts). */
export const URL_BASE = process.env.DEV_STACK_URL || `http://127.0.0.1:${GATEWAY_PORT}`;
export const ANON_KEY = env.DEV_STACK_ANON_KEY;
const SERVICE_KEY = env.DEV_STACK_SERVICE_ROLE_KEY;

const options = { auth: { persistSession: false, autoRefreshToken: false } };

/** The service role: what the edge functions are. Not subject to row-level security. */
export const service: SupabaseClient = createClient(URL_BASE, SERVICE_KEY, options);

/** An anonymous visitor. */
export const anon = (): SupabaseClient => createClient(URL_BASE, ANON_KEY, options);

export type Role =
  | "admin" | "operator" | "viewer" | "site_admin" | "supervisor" | "investigator" | "support" | "distributor_admin";

export interface Member {
  id: string;
  email: string;
  role: Role;
  client: SupabaseClient;
}

export interface Company {
  tenantId: string;
  name: string;
  admin: Member;
  /** Adds a person in a role to the company. */
  add(role: Role): Promise<Member>;
  /** Gives the company a licence of an edition, as license-api would after checking a key. */
  license(edition: string | null, opts?: { expiresInDays?: number; entitlements?: Record<string, unknown>; maxCameras?: number }): Promise<void>;
}

const PASSWORD = "Integration-test-1!";

export async function signIn(email: string): Promise<SupabaseClient> {
  const client = createClient(URL_BASE, ANON_KEY, options);
  const { error } = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`sign in ${email}: ${error.message}`);
  return client;
}

export async function must<T>(q: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data;
}

/** A new company with its administrator, licensed Enterprise unless told otherwise. */
export async function makeCompany(label = "co", edition: string | null = "Enterprise", opts: { email?: string } = {}): Promise<Company> {
  const tag = randomUUID().slice(0, 8);
  const name = `${label}-${tag}`;
  const email = opts.email ?? `admin-${tag}@example.test`;
  const created = await service.auth.admin.createUser({
    email, password: PASSWORD, email_confirm: true,
    user_metadata: { full_name: `Admin ${tag}`, company_name: name },
  });
  if (created.error) throw new Error(`create ${email}: ${created.error.message}`);
  const id = created.data.user!.id;
  const profile = await must(service.from("profiles").select("tenant_id").eq("id", id).single());
  const tenantId = (profile as { tenant_id: string }).tenant_id;
  const admin: Member = { id, email, role: "admin", client: await signIn(email) };

  const company: Company = {
    tenantId, name, admin,
    async add(role) {
      const t = randomUUID().slice(0, 8);
      const e = `${role}-${t}@example.test`;
      const made = await service.auth.admin.createUser({
        email: e, password: PASSWORD, email_confirm: true, user_metadata: { full_name: `${role} ${t}` },
      });
      if (made.error) throw new Error(`create ${e}: ${made.error.message}`);
      const uid = made.data.user!.id;
      await must(service.from("profiles").update({ tenant_id: tenantId }).eq("id", uid).select());
      await must(service.from("user_roles").update({ role }).eq("user_id", uid).select());
      return { id: uid, email: e, role, client: await signIn(e) };
    },
    async license(ed, opts = {}) {
      await must(service.from("tenant_licenses").delete().eq("tenant_id", tenantId).select());
      if (ed === null) return;
      const expires = new Date(Date.now() + (opts.expiresInDays ?? 365) * 86_400_000).toISOString();
      await must(service.from("tenant_licenses").insert({
        tenant_id: tenantId, license_key: `test-${tag}`, license_id: `LIC-${tag}`, edition: ed,
        max_cameras: opts.maxCameras ?? 100, issued_at: new Date().toISOString(), expires_at: expires,
        verified_at: new Date().toISOString(), entitlements: opts.entitlements ?? {},
      }).select());
    },
  };
  await company.license(edition);
  return company;
}

/** A camera of the company, added as the service role (no engine or device needed). */
export async function addCamera(c: Company, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const row = await must(service.from("cameras").insert({ tenant_id: c.tenantId, name, type: "RTSP", status: "ONLINE", ...extra }).select("id").single());
  return (row as { id: string }).id;
}

export async function addPerson(c: Company, name: string): Promise<string> {
  const row = await must(service.from("persons").insert({ tenant_id: c.tenantId, display_name: name, status: "enrolled" }).select("id").single());
  return (row as { id: string }).id;
}

/** A recognition event, as a camera records it. */
export async function addEvent(
  c: Company, opts: { cameraId?: string | null; personId?: string | null; matched?: boolean; confidence?: number; at?: string } = {},
): Promise<string> {
  const row = await must(service.from("verification_logs").insert({
    tenant_id: c.tenantId, camera_id: opts.cameraId ?? null, person_id: opts.personId ?? null,
    mode: "identify", matched: opts.matched ?? !!opts.personId, confidence: opts.confidence ?? 0.82,
    ...(opts.at ? { created_at: opts.at } : {}),
  }).select("id").single());
  return (row as { id: string }).id;
}
