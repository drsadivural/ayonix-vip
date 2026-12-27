/** What sign-in security, retention and legal holds read and save (migrations 20270110100000 and 20270111100000). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode } from "@/lib/offlineMode";

// These functions are newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
type Answer<T> = { data: T | null; error: { message: string } | null };
async function ask<T>(q: PromiseLike<Answer<T>>): Promise<T> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data as T;
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useTenantId(): string {
  const { currentTenant } = useTenant();
  return currentTenant?.id ?? "";
}

// ─── one's own second step ───

export interface Authenticator { id: string; name: string; created_at: string }

/** Finished authenticators, as the sign-in service has them now. */
export async function authenticators(): Promise<Authenticator[]> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) throw error;
  return data.totp.map((f) => ({ id: f.id, name: f.friendly_name || "—", created_at: f.created_at }));
}

export function useAuthenticators() {
  return useQuery({ queryKey: ["authenticators"], enabled: !isOfflineMode, queryFn: authenticators });
}

export interface NewAuthenticator { id: string; qr: string; secret: string }

/** Starts adding one. A start that was never finished is cleared away first: its name would be taken. */
export async function startAuthenticator(name: string): Promise<NewAuthenticator> {
  const { data: have, error: listError } = await supabase.auth.mfa.listFactors();
  if (listError) throw listError;
  for (const f of have.all) if (f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
  const taken = new Set(have.all.filter((f) => f.status === "verified").map((f) => f.friendly_name));
  let free = name;
  for (let i = 2; taken.has(free); i++) free = `${name} ${i}`;
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: free, issuer: "Ayonix FRS" });
  if (error) throw error;
  return { id: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}

/** Whether the code was right. Anything else that goes wrong is thrown. */
export async function checkCode(factorId: string, code: string): Promise<boolean> {
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (!error) return true;
  if (error.code === "mfa_verification_failed" || /invalid totp|verification failed/i.test(error.message)) return false;
  throw error;
}

// ─── the company's rule ───

export type MfaPolicy = "optional" | "admins" | "everyone";
export interface SignInSecurity {
  policy: MfaPolicy;
  from: string | null;
  members: { user_id: string; name: string; enrolled: boolean; required: boolean }[];
}

export function useSignInSecurity(enabled: boolean) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["sign-in-security", tenantId],
    enabled: enabled && !!tenantId && !isOfflineMode,
    retry: false,
    queryFn: () => ask<SignInSecurity>(db.rpc("sign_in_security", { p_tenant: tenantId })),
  });
}

export function useSaveMfaPolicy() {
  const tenantId = useTenantId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { policy: MfaPolicy; days: number }) =>
      ask<string>(db.rpc("mfa_policy_save", { p_tenant: tenantId, p_policy: v.policy, p_grace_days: v.days })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["sign-in-security"] }),
  });
}

export function useResetMfa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (user: string) => ask<number>(db.rpc("mfa_reset", { p_user: user })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["sign-in-security"] }),
  });
}

// ─── retention ───

export const KINDS = ["events", "alerts", "incidents", "messages"] as const;
export type Kind = (typeof KINDS)[number];
/** Days to keep each kind; null: for ever. */
export type Days = Record<Kind, number | null>;
export const LEAST: Record<Kind, number> = { events: 1, alerts: 1, incidents: 30, messages: 7 };
export const MOST = 3650;

export interface Hold {
  id: string; name: string; reason: string; covers: string;
  since: string | null; until: string | null;
  created_at: string; created_by_name: string | null;
  released_at: string | null; released_by_name: string | null; release_reason: string | null;
}
export interface RetentionStatus {
  policy: ({ starts_at: string; updated_at: string; updated_by_name: string | null } & Record<`${Kind}_days`, number | null>) | null;
  holds: Hold[];
  runs: { at: string; deleted: Record<string, number>; error: string | null }[];
  files_waiting: number;
  files_failed: number;
  scheduler: boolean;
  file_worker: boolean;
}
export type Preview = Record<Kind, { due: number; kept: number; total: number; oldest: string | null }>;

export function useRetention(enabled: boolean) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["retention", tenantId],
    enabled: enabled && !!tenantId && !isOfflineMode,
    retry: false,
    queryFn: () => ask<RetentionStatus>(db.rpc("retention_status", { p_tenant: tenantId })),
  });
}

const args = (d: Days) => ({ p_events: d.events, p_alerts: d.alerts, p_incidents: d.incidents, p_messages: d.messages });

export function useRetentionPreview(days: Days | null) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["retention-preview", tenantId, days],
    enabled: !!days && !!tenantId,
    retry: false,
    gcTime: 0,
    queryFn: () => ask<Preview>(db.rpc("retention_preview", { p_tenant: tenantId, ...args(days!) })),
  });
}

function useRetentionChange<V>(run: (tenantId: string, v: V) => Promise<unknown>) {
  const tenantId = useTenantId();
  const qc = useQueryClient();
  return useMutation({ mutationFn: (v: V) => run(tenantId, v), onSuccess: () => qc.invalidateQueries({ queryKey: ["retention"] }) });
}
export const useSaveRetention = () =>
  useRetentionChange((tenantId, d: Days) => ask(db.rpc("retention_save", { p_tenant: tenantId, ...args(d) })));

export interface NewHold { name: string; reason: string; person: string | null; site: string | null; camera: string | null; since: string; until: string }
/** The dates are whole days on this computer's clock; the last one is included. */
const midnight = (day: string, add = 0) => {
  if (!day) return null;
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d + add).toISOString();
};
export const usePlaceHold = () =>
  useRetentionChange((tenantId, h: NewHold) => ask(db.rpc("legal_hold_create", {
    p_tenant: tenantId, p_name: h.name, p_reason: h.reason, p_person: h.person, p_site: h.site,
    p_cameras: h.camera ? [h.camera] : null, p_since: midnight(h.since), p_until: midnight(h.until, 1),
  })));
export const useReleaseHold = () =>
  useRetentionChange((_tenant, v: { id: string; reason: string }) => ask(db.rpc("legal_hold_release", { p_id: v.id, p_reason: v.reason })));

export interface Named { id: string; name: string }
export function useNames(table: "sites" | "cameras", enabled: boolean) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["hold-names", table, tenantId],
    enabled: enabled && !!tenantId,
    queryFn: () => ask<Named[]>(db.from(table).select("id, name").eq("tenant_id", tenantId).order("name")),
  });
}
export function usePeople(search: string) {
  const tenantId = useTenantId();
  const q = search.trim();
  return useQuery({
    queryKey: ["hold-people", tenantId, q],
    enabled: q.length > 0 && !!tenantId,
    queryFn: async () => {
      // % and _ mean "anything" to the database; commas and brackets would end the filter.
      const like = `%${q.replace(/[%_\\]/g, "\\$&").replace(/[(),"]/g, " ")}%`;
      const rows = await ask<{ id: string; display_name: string; surname: string | null }[]>(
        db.from("persons").select("id, display_name, surname").eq("tenant_id", tenantId)
          .or(`display_name.ilike.${like},surname.ilike.${like}`).order("display_name").limit(8));
      return rows.map((p) => ({ id: p.id, name: [p.display_name, p.surname].filter(Boolean).join(" ") }));
    },
  });
}

/** More would be deleted than by the rule before: it waits a day. */
export const stricter = (now: Days, before: Days) => KINDS.some((k) => (now[k] ?? Infinity) < (before[k] ?? Infinity));
