import { createClient, type AuthError } from "@supabase/supabase-js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/backend";

/**
 * Whether a password is right, without touching the session in use: signing in
 * again on the console's own client would replace it with one that has not
 * passed the second step.
 */
export async function checkPassword(email: string, password: string): Promise<AuthError | null> {
  const aside = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "ayonix-check" },
  });
  const { error } = await aside.auth.signInWithPassword({ email, password });
  if (!error) await aside.auth.signOut({ scope: "local" });
  return error;
}
