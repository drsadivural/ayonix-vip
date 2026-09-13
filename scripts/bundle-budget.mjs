#!/usr/bin/env node
/**
 * Initial-load bundle budget.
 *
 * The console used to ship as one ~2.1 MB chunk because every route component
 * was statically imported, so the MediaPipe integration, Recharts, the admin
 * console and all five locales had to download before the login form could
 * paint. Routes are code-split now, and this keeps it that way: a static
 * import reintroduced at the top of App.tsx pulls its whole subtree back into
 * the entry chunk, which is invisible in review but obvious here.
 *
 * Budgets the entry chunk (what every visitor downloads before anything
 * renders), not the total, since lazily-loaded route chunks are the point.
 *
 *   node scripts/bundle-budget.mjs           # check, after `npm run build`
 *   node scripts/bundle-budget.mjs --update  # rewrite the budget to current
 */
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const BUDGET_FILE = join(ROOT, ".bundle-budget.json");
const update = process.argv.includes("--update");

// Headroom so ordinary feature work does not trip this; it is a ratchet
// against structural regressions, not a byte-for-byte lock.
const TOLERANCE = 1.1;

if (!existsSync(DIST)) {
  console.error("dist/ not found — run `npm run build` first.");
  process.exit(2);
}

/** The entry chunk is whatever index.html loads as a module. */
function findEntryChunk() {
  const html = readFileSync(join(DIST, "index.html"), "utf8");
  const match = html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/);
  if (!match) {
    console.error("Could not find the module script in dist/index.html");
    process.exit(2);
  }
  return match[1].replace(/^\//, "");
}

const entry = findEntryChunk();
const entryPath = join(DIST, entry);
const raw = statSync(entryPath).size;
const gzip = gzipSync(readFileSync(entryPath)).length;

if (update) {
  writeFileSync(BUDGET_FILE, `${JSON.stringify({ entry: { raw, gzip } }, null, 2)}\n`);
  console.log(`Budget written: entry ${(raw / 1024).toFixed(0)} kB raw, ${(gzip / 1024).toFixed(0)} kB gzip`);
  process.exit(0);
}

if (!existsSync(BUDGET_FILE)) {
  console.error(`Missing ${BUDGET_FILE}. Create it with: node scripts/bundle-budget.mjs --update`);
  process.exit(2);
}

const budget = JSON.parse(readFileSync(BUDGET_FILE, "utf8")).entry;
const limitRaw = Math.round(budget.raw * TOLERANCE);
const limitGzip = Math.round(budget.gzip * TOLERANCE);

const kb = (n) => `${(n / 1024).toFixed(0)} kB`;
console.log(`Entry chunk: ${entry}`);
console.log(`  raw  ${kb(raw)}  (budget ${kb(budget.raw)}, limit ${kb(limitRaw)})`);
console.log(`  gzip ${kb(gzip)}  (budget ${kb(budget.gzip)}, limit ${kb(limitGzip)})`);

if (raw > limitRaw || gzip > limitGzip) {
  console.error(
    "\n✖ The entry chunk grew past its budget.\n" +
      "  Most often this means a route component became a static import in\n" +
      "  src/App.tsx, dragging its dependencies into the initial download.\n" +
      "  Keep it lazy, or run --update if the growth is intended.",
  );
  process.exit(1);
}

if (raw < budget.raw * 0.9) {
  console.log("\n✓ Well under budget. Consider lowering it: node scripts/bundle-budget.mjs --update");
} else {
  console.log("\n✓ Within budget.");
}
