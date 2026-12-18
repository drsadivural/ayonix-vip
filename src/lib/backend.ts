/**
 * Where the console's backend is: the Supabase project that holds the
 * database, sign-in, file storage and the edge functions.
 *
 * The hosted build has it built in, from the VITE_ values in .env. A
 * self-hosted server (deploy/tencent) runs its own Supabase on the console's
 * own address and serves /env.js with its settings, which index.html loads
 * before the app, so the same build works on any server without being
 * rebuilt for its keys. The build's own public/env.js sets nothing, which
 * leaves the built-in values in force.
 */

interface RuntimeEnv {
  /** The API's base URL, or "same-origin" for the address the console was loaded from. */
  supabaseUrl?: string;
  /** The project's public (anon) API key. */
  supabaseAnonKey?: string;
  /** The server's live view relay: a path on the console's address ("/relay") or a URL. */
  relayUrl?: string;
}

function runtimeEnv(): RuntimeEnv {
  if (typeof window === "undefined") return {};
  const env = (window as Window & { __AYONIX_ENV__?: unknown }).__AYONIX_ENV__;
  return env && typeof env === "object" ? (env as RuntimeEnv) : {};
}

const runtime = runtimeEnv();

export const SUPABASE_URL: string =
  runtime.supabaseUrl === "same-origin"
    ? window.location.origin
    : runtime.supabaseUrl || import.meta.env.VITE_SUPABASE_URL;

export const SUPABASE_ANON_KEY: string = runtime.supabaseAnonKey || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

/** The live view relay a self-hosted server runs (deploy/tencent/relay), or null. */
export function resolveRelayUrl(value: string | undefined, origin: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

// A self-hosted server's relay is its own /relay, even if /env.js names none:
// it never falls back to the hosted relay on the internet.
const SELF_HOSTED = runtime.supabaseUrl === "same-origin";

export const RELAY_URL: string | null =
  typeof window === "undefined"
    ? null
    : resolveRelayUrl(runtime.relayUrl || (SELF_HOSTED ? "/relay" : undefined), window.location.origin);

/** An edge function's URL, e.g. functionUrl("verification-api"). */
export function functionUrl(name: string): string {
  return `${SUPABASE_URL}/functions/v1/${name}`;
}
