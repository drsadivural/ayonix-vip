/** Thin PostgREST wrappers (uses service role; never exposed to browser). */

export interface DbEnv {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
}

function headers(env: DbEnv, prefer = "return=representation"): HeadersInit {
  return {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
    Prefer: prefer,
  };
}

export async function dbInsert<T = any>(env: DbEnv, table: string, row: any): Promise<T | null> {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}`, {
    method: "POST", headers: headers(env), body: JSON.stringify(row),
  });
  if (!r.ok) return null;
  const arr = await r.json();
  return Array.isArray(arr) ? arr[0] : arr;
}

export async function dbUpdate(env: DbEnv, table: string, filter: string, patch: any): Promise<boolean> {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?${filter}`, {
    method: "PATCH", headers: headers(env, "return=minimal"), body: JSON.stringify(patch),
  });
  return r.ok;
}

export async function dbSelect<T = any>(env: DbEnv, table: string, query: string): Promise<T[]> {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?${query}`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
  });
  if (!r.ok) return [];
  return r.json();
}

export async function audit(env: DbEnv, log: {
  tenant_id?: string | null; gateway_id?: string | null; camera_id?: string | null;
  user_id?: string | null; action: string; outcome?: string; metadata?: any;
}) {
  await dbInsert(env, "relay_audit_logs", { outcome: "ok", ...log });
}