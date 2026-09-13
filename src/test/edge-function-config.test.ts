/**
 * `supabase/config.toml` is what `supabase functions deploy` uses to decide
 * whether the platform demands a JWT before a function runs. A function that
 * authenticates callers itself — by signature, or because it has no caller
 * identity to check — has to say `verify_jwt = false` here, or deploying it
 * from this repo silently locks out its real callers with a 401 they never
 * see, because the rejection happens before the handler.
 *
 * That is not hypothetical: `stripe-webhook` was absent from this file while
 * running in production with the flag disabled out of band, so the first
 * deploy from the repo would have broken Stripe entirely.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../..");
const config = readFileSync(resolve(root, "supabase/config.toml"), "utf8");

/** Read `verify_jwt` for one function, or undefined when it is not declared. */
function verifyJwt(fn: string): boolean | undefined {
  const section = new RegExp(
    `\\[functions\\.${fn}\\]([\\s\\S]*?)(?=\\n\\[|$)`,
  ).exec(config);
  if (!section) return undefined;
  const flag = /verify_jwt\s*=\s*(true|false)/.exec(section[1]);
  return flag ? flag[1] === "true" : undefined;
}

describe("edge function JWT configuration", () => {
  it("exempts stripe-webhook, which authenticates by signature", () => {
    // Stripe sends no Supabase JWT. The handler verifies `stripe-signature`
    // with constructEventAsync and refuses to run without the secret, so the
    // platform must let the request reach it.
    expect(verifyJwt("stripe-webhook")).toBe(false);
  });

  it("keeps every service-authenticated function exempt", () => {
    // These enforce tenancy themselves with the service-role key; the audit's
    // F1/F6/F13 work depends on them being reachable without a user JWT.
    for (const fn of [
      "gateway-api",
      "verification-api",
      "watchlist-api",
      "admin-actions",
      "integrations-api",
      "model-management",
      "billing-api",
    ]) {
      expect(verifyJwt(fn), `${fn} lost its verify_jwt = false`).toBe(false);
    }
  });

  it("declares a setting for every function that has one, and no ghosts", () => {
    // A [functions.x] section naming a directory that no longer exists is
    // dead config that quietly stops matching the thing it was written for.
    const onDisk = new Set(
      readdirSync(resolve(root, "supabase/functions"), { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("_"))
        .map((e) => e.name),
    );
    const declared = [...config.matchAll(/\[functions\.([a-z0-9-]+)\]/g)].map((m) => m[1]);
    for (const fn of declared) {
      expect(onDisk.has(fn), `config.toml configures missing function ${fn}`).toBe(true);
    }
  });
});
