// Activates a licence key for a development company through the real
// licence service (stack.sh functions must be running with the matching
// LICENSE_PUBLIC_KEY), and prints what the company is then entitled to.
//
//   node scripts/dev-stack/activate-licence.mjs <email> <key-file> [gateway-port]
//
// The key comes from scripts/generate-license.mjs with a development signing
// key (--keygen --keys <file outside the repository>), never the real one.
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { readStackEnv } from "./gateway.mjs";

const [email, keyFile, port = "54321"] = process.argv.slice(2);
if (!email || !keyFile) {
  console.error("usage: activate-licence.mjs <email> <key-file> [gateway-port]");
  process.exit(2);
}
const env = readStackEnv();
const base = `http://127.0.0.1:${port}`;
const db = createClient(base, env.DEV_STACK_ANON_KEY, { auth: { persistSession: false } });
const { data, error } = await db.auth.signInWithPassword({ email, password: process.env.SEED_PASSWORD || "Integration-test-1!" });
if (error) throw error;
const { data: profile } = await db.from("profiles").select("tenant_id").eq("id", data.user.id).single();
const res = await fetch(`${base}/functions/v1/license-api/activate`, {
  method: "POST",
  headers: { Authorization: `Bearer ${data.session.access_token}`, apikey: env.DEV_STACK_ANON_KEY, "Content-Type": "application/json" },
  body: JSON.stringify({ tenant_id: profile.tenant_id, license_key: readFileSync(keyFile, "utf8").trim() }),
});
const reply = await res.json();
console.log(`licence: ${res.status} ${reply.status ?? reply.error}`);
const { data: entitlements } = await db.rpc("tenant_entitlements", { p_tenant: profile.tenant_id });
console.log(`edition ${entitlements?.edition}, ${entitlements?.state}: ${(entitlements?.modules ?? []).join(", ")}`);
