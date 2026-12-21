import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// server.sh runs with `set -euo pipefail`: a helper that fails stops the whole
// script. On a fresh install (the customer package's install.sh) the settings
// and the administrator's login do not exist yet, and the helpers that read
// them must say nothing rather than fail.
const SERVER = readFileSync("deploy/tencent/server.sh", "utf8");
const helper = (name: string) => {
  const line = SERVER.split("\n").find((l) => l.startsWith(`${name}() {`));
  if (!line) throw new Error(`server.sh has no ${name}()`);
  return line;
};
const HELPERS = ["get_env", "admin_email", "admin_password"].map(helper).join("\n");

function run(root: string, body: string) {
  const script = `set -euo pipefail\nROOT=${JSON.stringify(root)}\n${HELPERS}\n${body}`;
  return spawnSync("bash", ["-c", script], { encoding: "utf8" });
}

const dirs: string[] = [];
const freshRoot = () => {
  const d = mkdtempSync(join(tmpdir(), "ayonix-root-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("server.sh on a fresh install", () => {
  it("reads no settings and no administrator, without stopping", () => {
    const out = run(freshRoot(), 'e="$(admin_email)"; p="$(admin_password)"; s="$(get_env AYONIX_SITE)"; echo "done[$e][$p][$s]"');
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe("done[][][]");
  });

  it("as prepare picks the administrator's email: the default when none is set", () => {
    const out = run(freshRoot(), 'email=""; [ -n "$email" ] || email="$(admin_email)"; [ -n "$email" ] || email="admin@ayonix.local"; echo "$email"');
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe("admin@ayonix.local");
  });

  it("reads them once they are there", () => {
    const root = freshRoot();
    writeFileSync(join(root, ".env"), "AYONIX_SITE=old\nAYONIX_SITE=10.0.0.5\nOTHER=x\n");
    writeFileSync(join(root, "admin-login"), "admin@example.com\nsecret-pass\n");
    const out = run(root, 'echo "$(admin_email)|$(admin_password)|$(get_env AYONIX_SITE)|$(get_env MISSING)"');
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe("admin@example.com|secret-pass|10.0.0.5|");
  });
});

describe("install.sh", () => {
  const INSTALL = readFileSync("packaging/linux/install.sh", "utf8");

  it("keeps its own VERSION while it looks at which Ubuntu this is", () => {
    // /etc/os-release sets VERSION too ("24.04.5 LTS (Noble Numbat)").
    expect(INSTALL).not.toMatch(/^\. \/etc\/os-release/m);
    const lines = INSTALL.split("\n").filter((l) => /^os(_name)?="\$\(\. \/etc\/os-release/.test(l));
    expect(lines).toHaveLength(2);
    const out = spawnSync("bash", ["-c", `set -euo pipefail\nVERSION=2026.12.21\n${lines.join("\n")}\necho "$VERSION"`], { encoding: "utf8" });
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe("2026.12.21");
  });
});
