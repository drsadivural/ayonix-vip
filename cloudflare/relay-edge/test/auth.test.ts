import { describe, it, expect } from "vitest";
import { signStreamToken, verifyStreamToken, type StreamClaims } from "../src/auth";

const SECRET = "unit-test-secret-please-do-not-use-in-prod-32bytes!";

function baseClaims(overrides: Partial<StreamClaims> = {}): StreamClaims {
  return {
    camera_id: "cam-123",
    viewer_id: "vw-abc",
    tenant_id: "ten-1",
    user_id: "user-9",
    exp: Math.floor(Date.now() / 1000) + 60,
    ...overrides,
  };
}

describe("HS256 stream token", () => {
  it("signs and verifies a fresh token round-trip", async () => {
    const claims = baseClaims();
    const tok = await signStreamToken(claims, SECRET);
    expect(tok.split(".")).toHaveLength(3);
    const out = await verifyStreamToken(tok, SECRET);
    expect(out).not.toBeNull();
    expect(out!.camera_id).toBe(claims.camera_id);
    expect(out!.viewer_id).toBe(claims.viewer_id);
    expect(out!.user_id).toBe(claims.user_id);
  });

  it("rejects an expired token", async () => {
    const tok = await signStreamToken(baseClaims({ exp: Math.floor(Date.now() / 1000) - 5 }), SECRET);
    expect(await verifyStreamToken(tok, SECRET)).toBeNull();
  });

  it("rejects a token signed with a different secret", async () => {
    const tok = await signStreamToken(baseClaims(), SECRET);
    expect(await verifyStreamToken(tok, "another-secret")).toBeNull();
  });

  it("rejects a token whose payload was tampered after signing", async () => {
    const tok = await signStreamToken(baseClaims(), SECRET);
    const [h, _p, s] = tok.split(".");
    // Re-encode with a different camera_id, keep original signature.
    const evilPayload = Buffer.from(JSON.stringify(baseClaims({ camera_id: "other-cam" })))
      .toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const tampered = `${h}.${evilPayload}.${s}`;
    expect(await verifyStreamToken(tampered, SECRET)).toBeNull();
  });

  it("rejects malformed tokens", async () => {
    expect(await verifyStreamToken("not-a-jwt", SECRET)).toBeNull();
    expect(await verifyStreamToken("a.b", SECRET)).toBeNull();
    expect(await verifyStreamToken("a.b.c.d", SECRET)).toBeNull();
  });
});