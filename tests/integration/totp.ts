/** An authenticator app (RFC 6238, as GoTrue sets it up: SHA-1, six digits, 30 seconds). */
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export function totp(secret: string, at = Date.now()): string {
  const bits = [...secret.replace(/=+$/, "").toUpperCase()].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Adds an authenticator and passes the second step with it; returns its secret. */
export async function enrol(client: SupabaseClient, name = "Phone"): Promise<{ id: string; secret: string }> {
  const { data, error } = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: name });
  if (error) throw error;
  const secret = (data as { totp: { secret: string } }).totp.secret;
  await verify(client, data.id, secret);
  return { id: data.id, secret };
}

export async function verify(client: SupabaseClient, factorId: string, secret: string): Promise<void> {
  const { error } = await client.auth.mfa.challengeAndVerify({ factorId, code: totp(secret) });
  if (error) throw error;
}
