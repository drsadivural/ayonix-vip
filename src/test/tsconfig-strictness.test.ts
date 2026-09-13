import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Engineering rule: TypeScript strict mode stays on.
 *
 * Both projects shipped with `strict: false`, `strictNullChecks: false` and
 * `noImplicitAny: false` (audit F9), which meant `tsc --noEmit` passing said
 * very little — null and undefined were assignable everywhere, which is
 * exactly the class of bug that shows up in the stream, frame and embedding
 * paths. Turning it on cost 20 fixes across 4 files.
 *
 * The CI typecheck catches unsound *code*, but not someone switching the
 * setting back off: that would leave the build green while silently removing
 * the checking. This guards the setting itself.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** tsconfig files are JSONC — strip comments and trailing commas. */
function readTsconfig(name: string): Record<string, unknown> {
  const raw = readFileSync(resolve(ROOT, name), "utf8");
  const withoutComments = raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
  const withoutTrailingCommas = withoutComments.replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(withoutTrailingCommas);
}

const PROJECTS = ["tsconfig.json", "tsconfig.app.json", "tsconfig.node.json"];

// Options that individually override the `strict` umbrella. Setting any of
// them to false re-opens the hole `strict: true` closes, which is how this
// codebase disabled checking in the first place.
const MUST_NOT_BE_DISABLED = [
  "noImplicitAny",
  "strictNullChecks",
  "strictFunctionTypes",
  "strictBindCallApply",
  "noImplicitThis",
  "alwaysStrict",
  "strictPropertyInitialization",
] as const;

describe("TypeScript strictness", () => {
  it.each(PROJECTS)("%s enables strict mode", (project) => {
    const cfg = readTsconfig(project).compilerOptions as Record<string, unknown>;
    expect(cfg, `${project} has no compilerOptions`).toBeDefined();
    expect(cfg.strict, `${project} must set "strict": true`).toBe(true);
  });

  it.each(PROJECTS)("%s does not opt out of any strict sub-option", (project) => {
    const cfg = readTsconfig(project).compilerOptions as Record<string, unknown>;
    for (const option of MUST_NOT_BE_DISABLED) {
      expect(
        cfg[option],
        `${project} sets "${option}": false, which overrides "strict": true`,
      ).not.toBe(false);
    }
  });
});
