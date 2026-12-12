/**
 * Centralized authenticated headers for all backend (verification-api / model-management)
 * calls. Always attaches the current user's JWT as `Authorization: Bearer <token>`
 * and the project's publishable key as `apikey`. If the session is missing or
 * expired, attempts a refresh; if that also fails, throws a clear error so the
 * UI can prompt the user to sign in again.
 */
import { supabase } from "@/integrations/supabase/client";
import { SUPABASE_ANON_KEY } from "@/lib/backend";

const ANON_KEY = SUPABASE_ANON_KEY;

export class AuthSessionError extends Error {
  constructor(message = "Your session has expired. Please sign in again.") {
    super(message);
    this.name = "AuthSessionError";
  }
}

/**
 * Returns headers including a valid user Bearer token. Throws AuthSessionError
 * when no signed-in session is available.
 */
export async function getAuthHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  let { data: { session } } = await supabase.auth.getSession();

  if (!session?.access_token) {
    try {
      const { data, error } = await supabase.auth.refreshSession();
      if (error) throw error;
      session = data.session;
    } catch {
      throw new AuthSessionError();
    }
  }

  if (!session?.access_token) {
    throw new AuthSessionError();
  }

  return {
    "Content-Type": "application/json",
    apikey: ANON_KEY,
    Authorization: `Bearer ${session.access_token}`,
    ...extra,
  };
}

/**
 * Headers for public endpoints (no JWT required). Uses publishable key only.
 */
export function getPublicHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "Content-Type": "application/json",
    apikey: ANON_KEY,
    ...extra,
  };
}

/**
 * Best-effort variant: returns headers with Authorization if a session exists,
 * otherwise returns public headers without throwing. Use for non-critical
 * background calls (e.g. preloader) that should not crash on logged-out users.
 */
export async function getAuthHeadersOrPublic(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  try {
    return await getAuthHeaders(extra);
  } catch {
    return getPublicHeaders(extra);
  }
}
