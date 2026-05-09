/**
 * JWT helpers (HS256) — used to mint short-lived viewer stream tokens that
 * authorize a browser to attach to a Durable Object viewer WebSocket.
 */

const enc = new TextEncoder();

function b64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Uint8Array {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw", enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
  );
}

export interface StreamClaims {
  camera_id: string;
  viewer_id: string;
  tenant_id: string;
  user_id: string;
  exp: number; // unix seconds
}

export async function signStreamToken(claims: StreamClaims, secret: string): Promise<string> {
  const header = { alg: "HS256", typ: "JWT" };
  const head = b64url(enc.encode(JSON.stringify(header)));
  const body = b64url(enc.encode(JSON.stringify(claims)));
  const data = `${head}.${body}`;
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return `${data}.${b64url(sig)}`;
}

export async function verifyStreamToken(token: string, secret: string): Promise<StreamClaims | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  try {
    const key = await hmacKey(secret);
    const ok = await crypto.subtle.verify("HMAC", key, b64urlDecode(s), enc.encode(`${h}.${p}`));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p))) as StreamClaims;
    if (payload.exp * 1000 < Date.now()) return null;
    return payload;
  } catch { return null; }
}

/** Verify a Supabase access_token by hitting auth/v1/user (avoids embedding JWKS). */
export async function verifySupabaseUser(supabaseUrl: string, anonKey: string, token: string)
  : Promise<{ id: string; email?: string } | null> {
  const r = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${token}`, apikey: anonKey },
  });
  if (!r.ok) return null;
  const u = await r.json() as any;
  return { id: u.id, email: u.email };
}

/** Verify a gateway-token by hashing and looking it up in `gateway_tokens`. */
export async function verifyGatewayToken(env: { SUPABASE_URL: string; SUPABASE_SERVICE_ROLE_KEY: string }, token: string)
  : Promise<{ gateway_id: string; tenant_id: string } | null> {
  const data = enc.encode(token);
  const hash = await crypto.subtle.digest("SHA-256", data);
  const hashed = Array.from(new Uint8Array(hash))
    .map(b => b.toString(16).padStart(2, "0")).join("");
  const url = `${env.SUPABASE_URL}/rest/v1/gateway_tokens?select=gateway_id,revoked_at&token_hash=eq.${hashed}&limit=1`;
  const r = await fetch(url, {
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
  });
  if (!r.ok) return null;
  const rows = await r.json() as Array<{ gateway_id: string; revoked_at: string | null }>;
  if (!rows.length || rows[0].revoked_at) return null;
  const gw = await fetch(`${env.SUPABASE_URL}/rest/v1/gateways?select=id,tenant_id&id=eq.${rows[0].gateway_id}&limit=1`, {
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
  });
  if (!gw.ok) return null;
  const g = await gw.json() as Array<{ id: string; tenant_id: string }>;
  if (!g.length) return null;
  return { gateway_id: g[0].id, tenant_id: g[0].tenant_id };
}