/**
 * The second step at sign-in, for functions that read with the service key.
 *
 * The database refuses a session that still owes its second step by itself
 * (mfa_ok(), 20270110100000_sign_in_security.sql); a function that looks up
 * the caller's company with the service key goes around that, so it asks here
 * first. Call it after the token itself was checked.
 */
declare const Deno: { env: { get(name: string): string | undefined } };

export interface MfaEnv {
  url: string;
  anonKey: string;
  fetch?: typeof fetch;
}

function passed(authHeader: string): boolean {
  try {
    const part = authHeader.replace(/^Bearer\s+/i, "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part)).aal === "aal2";
  } catch {
    return false;
  }
}

/** Why this session may not go on; null when it may. Not being able to ask is a reason. */
export async function secondStepMissing(authHeader: string, env: MfaEnv): Promise<{ status: number; code: string; error: string } | null> {
  if (passed(authHeader)) return null;
  const unknown = { status: 503, code: "mfa_unknown", error: "Sign-in could not be checked. Try again." };
  try {
    const res = await (env.fetch ?? fetch)(`${env.url}/rest/v1/rpc/mfa_ok`, {
      method: "POST",
      headers: { apikey: env.anonKey, Authorization: authHeader, "Content-Type": "application/json" },
      body: "{}",
    });
    // A database that does not have the function yet asks for no second step.
    if (res.status === 404) return null;
    if (!res.ok) return unknown;
    return (await res.json()) === true ? null : { status: 403, code: "mfa_required", error: "Enter the code from your authenticator app first." };
  } catch {
    return unknown;
  }
}

/** With the addresses every function is given. */
export const secondStep = (authHeader: string | null) =>
  secondStepMissing(authHeader ?? "", { url: Deno.env.get("SUPABASE_URL")!, anonKey: Deno.env.get("SUPABASE_ANON_KEY")! });
