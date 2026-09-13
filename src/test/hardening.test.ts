/**
 * Tests for audit F13's two hardening items.
 *
 *  1. Secret comparison in the edge functions short-circuited on the first
 *     differing byte, leaking through response timing how much of a guess was
 *     correct. One guarded a release-publish token, the other the service-role
 *     key.
 *  2. `fallbackUUID` silently degraded to `Math.random()` when
 *     `crypto.getRandomValues` was missing. Those ids become enrollment image
 *     storage paths, so predictable values make them guessable.
 */
import { describe, it, expect, afterEach } from "vitest";
import {
  timingSafeEqual,
  bearerToken,
  stripBearerPrefix,
} from "../../supabase/functions/_shared/timing-safe-equal";
import { safeUUID, fallbackUUID } from "@/lib/uuid";

describe("timingSafeEqual", () => {
  it("accepts identical secrets", async () => {
    await expect(timingSafeEqual("s3cret-token", "s3cret-token")).resolves.toBe(true);
  });

  it("rejects a secret differing only in the last byte", async () => {
    await expect(timingSafeEqual("s3cret-tokeN", "s3cret-token")).resolves.toBe(false);
  });

  it("rejects a secret differing only in the first byte", async () => {
    // The case a short-circuiting `===` rejects fastest, and the one an
    // attacker uses to walk the secret one byte at a time.
    await expect(timingSafeEqual("X3cret-token", "s3cret-token")).resolves.toBe(false);
  });

  it("rejects a prefix of the real secret", async () => {
    await expect(timingSafeEqual("s3cret", "s3cret-token")).resolves.toBe(false);
  });

  it("rejects the empty string", async () => {
    await expect(timingSafeEqual("", "s3cret-token")).resolves.toBe(false);
  });

  it("treats two empty strings as equal, so callers must reject empty secrets themselves", async () => {
    await expect(timingSafeEqual("", "")).resolves.toBe(true);
  });

  it("handles non-ASCII without throwing", async () => {
    await expect(timingSafeEqual("üñïçø∂é", "üñïçø∂é")).resolves.toBe(true);
    await expect(timingSafeEqual("üñïçø∂é", "different")).resolves.toBe(false);
  });

  it("compares a fixed number of bytes regardless of input length", async () => {
    // Both inputs are hashed to 32 bytes first, so a 1-char and a 100k-char
    // mismatch do the same amount of comparison work.
    const long = "x".repeat(100_000);
    await expect(timingSafeEqual(long, "y")).resolves.toBe(false);
    await expect(timingSafeEqual(long, long)).resolves.toBe(true);
  });
});

describe("bearerToken", () => {
  it("extracts the token from a well-formed header", () => {
    expect(bearerToken("Bearer abc123")).toBe("abc123");
  });

  it("accepts any casing of the scheme", () => {
    expect(bearerToken("bearer abc123")).toBe("abc123");
    expect(bearerToken("BEARER abc123")).toBe("abc123");
  });

  it("returns empty for a missing or schemeless header", () => {
    expect(bearerToken(null)).toBe("");
    expect(bearerToken("")).toBe("");
    // gateway-api required the scheme before this change; it still does.
    expect(bearerToken("abc123")).toBe("");
    expect(bearerToken("Basic abc123")).toBe("");
  });
});

describe("stripBearerPrefix", () => {
  it("strips the scheme when present", () => {
    expect(stripBearerPrefix("Bearer abc123")).toBe("abc123");
  });

  it("passes a bare token through unchanged", () => {
    // watchlist-api accepted this before, and tightening header parsing is a
    // separate change from making the comparison constant-time.
    expect(stripBearerPrefix("abc123")).toBe("abc123");
  });
});

describe("UUID generation", () => {
  const realCrypto = globalThis.crypto;
  afterEach(() => {
    Object.defineProperty(globalThis, "crypto", {
      value: realCrypto,
      configurable: true,
      writable: true,
    });
  });

  const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it("safeUUID returns a valid v4 UUID", () => {
    expect(safeUUID()).toMatch(UUID_V4);
  });

  it("fallbackUUID returns a valid v4 UUID with correct version and variant bits", () => {
    for (let i = 0; i < 50; i++) {
      expect(fallbackUUID()).toMatch(UUID_V4);
    }
  });

  it("fallbackUUID does not repeat", () => {
    const seen = new Set(Array.from({ length: 500 }, () => fallbackUUID()));
    expect(seen.size).toBe(500);
  });

  it("throws rather than falling back to Math.random when getRandomValues is missing", () => {
    // The whole point of F13's second item: these ids become enrollment image
    // storage paths, so a silent downgrade to a non-CSPRNG makes them guessable.
    expect(() => fallbackUUID({} as Crypto)).toThrow(/getRandomValues is unavailable/);
    expect(() => fallbackUUID({} as Crypto)).toThrow(/Math\.random/);
  });

  it("throws when there is no crypto object at all", () => {
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(() => fallbackUUID()).toThrow(/getRandomValues is unavailable/);
  });

  it("uses the provided Crypto's entropy rather than global state", () => {
    // A deterministic stub proves the bytes really come from getRandomValues.
    // 0xff is chosen so the version and variant masks visibly change the byte:
    // byte 6 becomes (0xff & 0x0f) | 0x40 = 0x4f, byte 8 (0xff & 0x3f) | 0x80 = 0xbf.
    const stub = {
      getRandomValues: (arr: Uint8Array) => {
        arr.fill(0xff);
        return arr;
      },
    } as unknown as Crypto;
    const uuid = fallbackUUID(stub);
    expect(uuid).toMatch(UUID_V4);
    expect(uuid).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  });
});
