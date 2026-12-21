import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The server records the migrations it has run by their version (the
// timestamp the file name starts with), so a second file with a version
// already run would be skipped there without a word.
const DIR = "supabase/migrations";
const names = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

describe("database migrations", () => {
  it("each starts with its own timestamp", () => {
    const bad = names.filter((n) => !/^\d{14}_[a-z0-9_-]+\.sql$/i.test(n));
    expect(bad).toEqual([]);
  });

  it("no two share a version", () => {
    const byVersion = new Map<string, string[]>();
    for (const n of names) {
      const v = n.slice(0, n.indexOf("_"));
      byVersion.set(v, [...(byVersion.get(v) ?? []), n]);
    }
    const shared = [...byVersion.values()].filter((files) => files.length > 1);
    expect(shared).toEqual([]);
  });

  it("the server refuses two migrations with one version", () => {
    const server = readFileSync("deploy/tencent/server.sh", "utf8");
    expect(server).toMatch(/two migrations share the version/);
  });

  it("the licence clock comes after the camera licence check it changes", () => {
    const clock = names.findIndex((n) => n.endsWith("_licence_clock.sql"));
    const enforcement = names.findIndex((n) => n.endsWith("_licence_enforcement.sql"));
    expect(clock).toBeGreaterThan(enforcement);
    expect(enforcement).toBeGreaterThanOrEqual(0);
  });
});
