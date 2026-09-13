import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Engineering rule: no secrets in a tracked .env file.
 *
 * `.env` is committed deliberately — it holds only VITE_-prefixed values that
 * are inlined into the browser bundle and are public by design. Untracking it
 * would break the build: without it, eight bundle chunks lose their Supabase
 * configuration and the app silently cannot reach the backend.
 *
 * The real risk audit F10 identified is structural: nothing stopped someone
 * adding a genuine secret to the file that already exists for config. Ignoring
 * the file would not have fixed that either — it would only have moved it. So
 * the rule is enforced here instead, across every .env file git tracks.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function trackedEnvFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  return out
    .split("\0")
    .filter(Boolean)
    .filter((f) => /(^|\/)\.env($|\.)/.test(f));
}

interface EnvEntry {
  file: string;
  key: string;
  value: string;
}

function parseEnv(file: string): EnvEntry[] {
  const raw = readFileSync(resolve(ROOT, file), "utf8");
  const entries: EnvEntry[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    // Strip surrounding quotes; a blank value is a template placeholder.
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    entries.push({ file, key, value });
  }
  return entries;
}

const ALL_ENTRIES = trackedEnvFiles().flatMap(parseEnv);
const WITH_VALUES = ALL_ENTRIES.filter((e) => e.value.length > 0);

/** Variable names that must never carry a value in a tracked file. */
const SECRET_NAME = /(SERVICE_ROLE|SECRET|PASSWORD|PRIVATE|CREDENTIAL)/i;

/** Value shapes that are secrets regardless of what the variable is called. */
const SECRET_VALUE: Array<[RegExp, string]> = [
  [/^sk_(live|test)_[A-Za-z0-9]/, "Stripe secret key"],
  [/^rk_(live|test)_/, "Stripe restricted key"],
  [/^AKIA[0-9A-Z]{16}$/, "AWS access key id"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/^gh[pousr]_[A-Za-z0-9]{20,}/, "GitHub token"],
  [/^xox[baprs]-/, "Slack token"],
];

function jwtRole(value: string): string | null {
  if (!/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./.test(value)) return null;
  try {
    const payload = value.split(".")[1];
    const json = Buffer.from(payload, "base64url").toString("utf8");
    return (JSON.parse(json) as { role?: string }).role ?? null;
  } catch {
    return null;
  }
}

describe("Tracked .env files", () => {
  it("finds at least one, so this suite cannot pass vacuously", () => {
    expect(trackedEnvFiles().length).toBeGreaterThan(0);
  });

  it("contains no variable whose name marks it as a secret", () => {
    const offenders = WITH_VALUES.filter((e) => SECRET_NAME.test(e.key)).map(
      (e) => `${e.file}: ${e.key}`,
    );
    expect(offenders, `Move these to .env.local or a secret store:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("contains no value matching a known secret format", () => {
    const offenders: string[] = [];
    for (const entry of WITH_VALUES) {
      for (const [pattern, label] of SECRET_VALUE) {
        if (pattern.test(entry.value)) offenders.push(`${entry.file}: ${entry.key} looks like a ${label}`);
      }
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("contains no JWT beyond the publishable anon key", () => {
    // The Supabase service_role key is a JWT too, and pasting it here instead
    // of the anon key is the realistic version of this mistake — the two look
    // nearly identical.
    const offenders: string[] = [];
    for (const entry of WITH_VALUES) {
      const role = jwtRole(entry.value);
      if (role !== null && role !== "anon") {
        offenders.push(`${entry.file}: ${entry.key} is a JWT with role "${role}" — only "anon" may be committed`);
      }
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("exposes only VITE_-prefixed variables in the repo-root .env", () => {
    // Anything without the prefix is not read by the client build, so it has no
    // reason to be in the committed file — and is most likely a server secret.
    const offenders = ALL_ENTRIES.filter((e) => e.file === ".env" && !e.key.startsWith("VITE_")).map(
      (e) => e.key,
    );
    expect(offenders, `Non-VITE_ variables in .env: ${offenders.join(", ")}`).toEqual([]);
  });

  it("keeps .env.local ignored so secrets have somewhere to go", () => {
    const gitignore = readFileSync(resolve(ROOT, ".gitignore"), "utf8");
    expect(gitignore).toMatch(/^\.env\.local$/m);
    expect(gitignore).toMatch(/^\.env\.\*\.local$/m);
  });
});
