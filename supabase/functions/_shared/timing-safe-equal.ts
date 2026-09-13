/**
 * Constant-time secret comparison for edge functions.
 *
 * `a === b` on strings short-circuits at the first differing byte, so the time
 * it takes to reject leaks how much of a guess was correct. Over a network
 * that is hard to exploit against a high-entropy secret, but it is a one-line
 * class of bug and these compare bearer tokens and the service-role key.
 *
 * Both inputs are hashed first and the fixed-width digests compared, so the
 * loop runs for the same number of iterations regardless of input length or
 * content — length differences leak nothing either.
 *
 * Lives in `_shared/` (Supabase ignores underscore-prefixed directories when
 * deploying functions) so both callers and the test suite use one copy.
 */

/** True when `a` and `b` are identical, in time independent of their contents. */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);

  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);

  // Always 32 bytes each, so this is a fixed-length loop with no early exit.
  let difference = 0;
  for (let i = 0; i < bytesA.length; i++) {
    difference |= bytesA[i] ^ bytesB[i];
  }
  return difference === 0;
}

/**
 * Pull the token out of an `Authorization: Bearer <token>` header, requiring
 * the scheme. Returns "" when the header is absent or does not use Bearer.
 *
 * Callers must still reject an empty secret separately, so a misconfigured
 * server cannot be authenticated with an empty string.
 */
export function bearerToken(authorizationHeader: string | null): string {
  if (!authorizationHeader) return "";
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  return match ? match[1].trim() : "";
}

/**
 * Strip an optional `Bearer ` prefix, returning the rest of the header as-is.
 *
 * Deliberately more permissive than `bearerToken`: it accepts a bare token
 * with no scheme. That is what `watchlist-api` did before constant-time
 * comparison was introduced there, and tightening header acceptance is a
 * different change from fixing the comparison — doing both at once would risk
 * an auth regression for any client sending a bare token.
 */
export function stripBearerPrefix(authorizationHeader: string): string {
  return authorizationHeader.replace(/^Bearer\s+/i, "");
}
