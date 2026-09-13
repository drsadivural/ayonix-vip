/**
 * `.github/workflows/deploy.yml` publishes the console to Cloudflare Pages.
 * Two of its failure modes are silent — a green run over a site that did not
 * change — so they are pinned here rather than left to review to catch.
 *
 * Neither is hypothetical. frs.ayonix.com answered with Cloudflare 522 while
 * the Pages project existed and the custom domain was attached and active,
 * because nothing had ever been published into the project; and the first
 * Cloudflare run failed on a missing secret while still writing "Published
 * dist/ ..." into its own run summary.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const workflow = readFileSync(
  resolve(__dirname, "../../.github/workflows/deploy.yml"),
  "utf8",
);

describe("web console deploy", () => {
  it("publishes to the project's own production branch rather than a guess", () => {
    // Which branch is "production" belongs to the Pages project. Uploading
    // under any other name lands a preview on a hashed URL and leaves the
    // custom domain serving whatever production last was.
    expect(workflow).not.toContain("--branch=main");
    expect(workflow).toContain("production_branch");
    expect(workflow).toContain('--branch="$PRODUCTION_BRANCH"');
  });

  it("confirms the live domain serves what was just published", () => {
    // The upload can succeed while the domain serves nothing at all, if it is
    // attached to a different project or to none.
    expect(workflow).toContain("CONSOLE_DOMAIN: frs.ayonix.com");
    expect(workflow).toContain("Verify the live site serves this build");
    expect(workflow).toContain('curl -sS -m 30 \\');
  });
});

describe("run summaries", () => {
  it("never report a deploy that did not happen", () => {
    // Every Summary step is `if: always()`, so each one has to consult the
    // job's outcome before claiming anything shipped.
    const summaries = workflow.split("- name: Summary").slice(1);
    expect(summaries.length).toBe(3);
    for (const s of summaries) expect(s).toContain("job.status");
  });
});
