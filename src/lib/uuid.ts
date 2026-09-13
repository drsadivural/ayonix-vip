/**
 * Safe UUID v4 generator that works in non-secure contexts (e.g. offline HTTP),
 * where `crypto.randomUUID` is not available.
 *
 * `crypto.randomUUID` requires a secure context; `crypto.getRandomValues` does
 * not, and is available in every browser that runs this app. So the fallback
 * path below is the one that matters offline, and it uses real entropy.
 */

export function safeUUID(): string {
  const c: Crypto | undefined =
    typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === "function") {
    return c.randomUUID();
  }
  return fallbackUUID(c);
}

export function fallbackUUID(c?: Crypto): string {
  const source =
    c ?? (typeof globalThis !== "undefined" ? globalThis.crypto : undefined);

  if (!source || typeof source.getRandomValues !== "function") {
    // Previously this fell back to Math.random(), which is not a CSPRNG. These
    // ids become enrollment image storage paths
    // (`${tenantId}/${personId}/${safeUUID()}.jpg`), so predictable values make
    // those paths guessable. Failing loudly is safer than silently degrading:
    // getRandomValues exists in every browser this app supports, including
    // insecure contexts, so reaching here means something is genuinely wrong.
    throw new Error(
      "Cannot generate a UUID: crypto.getRandomValues is unavailable. " +
        "Refusing to fall back to Math.random(), which would produce " +
        "predictable identifiers.",
    );
  }

  const bytes = new Uint8Array(16);
  source.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10xx
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex
    .slice(6, 8)
    .join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}
