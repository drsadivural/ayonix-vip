/**
 * "Remember me" on the sign-in page.
 *
 * Ticked, the sign-in lasts until the user signs out, as every sign-in did
 * before the box existed. Not ticked, it lasts until the browser is closed.
 *
 * The session stays in localStorage either way, so every tab shares it. What
 * ends it is a cookie with no expiry date, which the browser drops when it
 * closes: a sign-in that is not remembered sets it, and a stored session found
 * without it belongs to an earlier browser session and is dropped, not used.
 * (A browser set to restore the last session keeps such cookies, and with them
 * the sign-in.)
 */

const CHOICE_KEY = "ayonix.rememberMe";
const BROWSER_SESSION_COOKIE = "ayonix_browser_session";

function attempt<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** The choice made at the last sign-in on this browser, or null if none was. */
export function rememberedChoice(): boolean | null {
  return attempt(() => {
    const value = localStorage.getItem(CHOICE_KEY);
    return value === null ? null : value === "1";
  }, null);
}

function markBrowserSession(): void {
  attempt(() => {
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${BROWSER_SESSION_COOKIE}=1; Path=/; SameSite=Lax${secure}`;
  }, undefined);
}

function browserSessionMarked(): boolean {
  return attempt(
    () => document.cookie.split(";").some((c) => c.trim().startsWith(`${BROWSER_SESSION_COOKIE}=`)),
    false,
  );
}

/** Call just before a sign-in, with the box's state. */
export function setRememberMe(remember: boolean): void {
  attempt(() => localStorage.setItem(CHOICE_KEY, remember ? "1" : "0"), undefined);
  markBrowserSession();
}

// A link from an email (a password reset, a sign-up confirmation) or the way
// back from single sign-on signs in with tokens in the address. That sign-in
// belongs to this browser session too, whatever was chosen last time.
if (typeof window !== "undefined" && /(^|[#&?])(access_token|code)=/.test(window.location.hash + window.location.search)) {
  markBrowserSession();
}

function keepsStoredSession(): boolean {
  return rememberedChoice() !== false || browserSessionMarked();
}

/** Where the Supabase client keeps its session (src/integrations/supabase/client.ts). */
export const authStorage = {
  getItem(key: string): string | null {
    return attempt(() => {
      if (!keepsStoredSession()) {
        localStorage.removeItem(key);
        return null;
      }
      return localStorage.getItem(key);
    }, null);
  },
  setItem(key: string, value: string): void {
    attempt(() => localStorage.setItem(key, value), undefined);
  },
  removeItem(key: string): void {
    attempt(() => localStorage.removeItem(key), undefined);
  },
};
