#!/usr/bin/env node
/**
 * Lint ratchet.
 *
 * The codebase carries a large ESLint backlog (mostly `no-explicit-any`, a
 * consequence of `strict: false` in tsconfig). Failing CI on the whole backlog
 * would mean every PR is red, so instead this fails only when a change makes
 * things *worse* than the committed baseline.
 *
 * Fix lint errors and the count drops below the baseline; the script then tells
 * you to lower the baseline, so the backlog can only shrink.
 *
 *   node scripts/lint-ratchet.mjs           # check against the baseline
 *   node scripts/lint-ratchet.mjs --update  # rewrite the baseline to current
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE_FILE = resolve(ROOT, ".eslint-baseline.json");
const update = process.argv.includes("--update");

function runEslint() {
  // ESLint exits non-zero when it reports problems, which is expected here —
  // the JSON on stdout is what matters. A genuine crash produces no JSON and
  // is rethrown below.
  let stdout;
  try {
    stdout = execFileSync("npx", ["eslint", ".", "--format", "json"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    stdout = err.stdout;
    if (!stdout) {
      console.error("eslint did not produce JSON output:");
      console.error(err.stderr || err.message);
      process.exit(2);
    }
  }
  return JSON.parse(stdout);
}

const results = runEslint();
const errors = results.reduce((n, f) => n + f.errorCount, 0);
const warnings = results.reduce((n, f) => n + f.warningCount, 0);

if (update) {
  writeFileSync(BASELINE_FILE, `${JSON.stringify({ errors, warnings }, null, 2)}\n`);
  console.log(`Baseline written: ${errors} errors, ${warnings} warnings`);
  process.exit(0);
}

if (!existsSync(BASELINE_FILE)) {
  console.error(`Missing ${BASELINE_FILE}. Create it with: node scripts/lint-ratchet.mjs --update`);
  process.exit(2);
}

const baseline = JSON.parse(readFileSync(BASELINE_FILE, "utf8"));
console.log(`ESLint: ${errors} errors, ${warnings} warnings`);
console.log(`Baseline: ${baseline.errors} errors, ${baseline.warnings} warnings`);

if (errors > baseline.errors) {
  const added = errors - baseline.errors;
  console.error(`\n✖ ${added} new ESLint error${added === 1 ? "" : "s"} introduced.`);

  // Name the files carrying errors so the failure is actionable without
  // re-running eslint locally.
  const offenders = results
    .filter((f) => f.errorCount > 0)
    .sort((a, b) => b.errorCount - a.errorCount)
    .slice(0, 15);
  console.error("\nFiles with errors (top 15):");
  for (const f of offenders) {
    console.error(`  ${f.errorCount.toString().padStart(4)}  ${f.filePath.replace(`${ROOT}/`, "")}`);
  }
  console.error("\nFix them, or run `npx eslint . --fix` for the mechanical ones.");
  process.exit(1);
}

if (errors < baseline.errors) {
  const removed = baseline.errors - errors;
  console.log(
    `\n✓ ${removed} fewer error${removed === 1 ? "" : "s"} than the baseline. ` +
      `Please lower it: node scripts/lint-ratchet.mjs --update`,
  );
} else {
  console.log("\n✓ No new ESLint errors.");
}
