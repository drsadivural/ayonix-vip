/**
 * Telling "the sign-in service could not be reached" apart from "the service
 * refused these credentials".
 *
 * When the Supabase project cannot be reached (paused, down, or the network
 * is out) supabase-js reports the browser's raw fetch failure, and the login
 * page showed it as is: "Failed to fetch" under the password field, which
 * reads as a rejected password when the password was never checked at all.
 */

/** supabase-js wraps a failed request (network error, or a 502/503/504 from the service) in these. */
const UNREACHABLE_ERROR_NAMES = new Set(["AuthRetryableFetchError", "FunctionsFetchError", "FunctionsRelayError"]);

/** How each browser words a request that never got an answer. */
const NETWORK_FAILURE_MESSAGES = [
  /Failed to fetch/i, // Chrome, Edge
  /NetworkError when attempting to fetch/i, // Firefox
  /Load failed/i, // Safari
  /Failed to send a request/i, // supabase-js, Edge Functions
];

export function isServiceUnreachable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (typeof name === "string" && UNREACHABLE_ERROR_NAMES.has(name)) return true;
  return typeof message === "string" && NETWORK_FAILURE_MESSAGES.some((pattern) => pattern.test(message));
}
