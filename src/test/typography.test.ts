/**
 * All text in the app follows one size setting, --font-scale (src/index.css).
 *
 * Text used to be set in fixed sizes down to 7px — about 250 `text-[Npx]`
 * classes plus chart and canvas sizes in script — so making it larger meant
 * editing hundreds of places. These pin the single setting, and fail on a new
 * size that would bypass it.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { _resetTypographyCache, canvasFont, scaledPx } from "@/lib/typography";

const root = resolve(__dirname, "../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("one size setting for all text", () => {
  const css = read("src/index.css");
  const config = read("tailwind.config.ts");

  it("defines the scale and the minimum once, for both themes", () => {
    const light = css.slice(css.indexOf(":root {"), css.indexOf(".dark {"));
    expect(light).toMatch(/--font-scale:\s*[\d.]+;/);
    expect(light).toMatch(/--font-min:\s*\d+px;/);
    const darkStart = css.indexOf(".dark {");
    const dark = css.slice(darkStart, css.indexOf("\n  }", darkStart));
    expect(dark).not.toMatch(/--font-(scale|min):/);
  });

  it("scales text that has no size class of its own", () => {
    expect(css).toMatch(/body\s*\{[^}]*font-size:\s*calc\(1rem \* var\(--font-scale\)\)/);
  });

  it("scales every Tailwind text size, and only text", () => {
    for (const key of ["xs", "sm", "base", "lg", "xl", '"2xl"', '"4xl"', '"7"', '"10"', '"13"']) {
      expect(config).toMatch(new RegExp(`${key.replace(/"/g, '\\"')}: \\[?(scaled|small)\\(`));
    }
    expect(config).toContain("var(--font-scale)");
    // Root font size untouched: rem-based spacing must not grow with text.
    expect(css).not.toMatch(/html\s*\{[^}]*font-size/);
  });

  it("has no fixed-pixel font sizes left in the app", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(resolve(root, "src"))) {
      const text = readFileSync(file, "utf8");
      if (/text-\[\d+(\.\d+)?(px|rem|em)\]/.test(text)) offenders.push(`${file}: text-[..px]`);
      if (/fontSize:\s*\d/.test(text)) offenders.push(`${file}: fontSize: <number>`);
      if (/\.font\s*=\s*["'`][^"'`]*\d+px/.test(text) && !file.endsWith("license.ts")) offenders.push(`${file}: ctx.font`);
    }
    expect(offenders).toEqual([]);
  });

  it("leaves the license fingerprint's canvas font alone", () => {
    // license.ts draws text to fingerprint the device; a different font size
    // would change every fingerprint and invalidate issued licenses.
    expect(read("src/lib/license.ts")).toContain('ctx.font = "14px Arial"');
  });
});

describe("sizes set from script", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty("--font-scale");
    document.documentElement.style.removeProperty("--font-min");
    _resetTypographyCache();
  });

  function setScale(scale: string, min: string) {
    document.documentElement.style.setProperty("--font-scale", scale);
    document.documentElement.style.setProperty("--font-min", min);
    _resetTypographyCache();
  }

  it("follow the stylesheet's scale", () => {
    setScale("1.15", "11px");
    expect(scaledPx(14)).toBe(16.1);
    expect(scaledPx(10)).toBe(11.5);
  });

  it("never go below the minimum", () => {
    setScale("1.15", "11px");
    expect(scaledPx(7)).toBe(11);
  });

  it("build canvas font strings", () => {
    setScale("1.15", "11px");
    expect(canvasFont(14, "700", '"Inter", sans-serif')).toBe('700 16.1px "Inter", sans-serif');
  });

  it("fall back to the design size when the stylesheet is not loaded", () => {
    _resetTypographyCache();
    expect(scaledPx(12)).toBe(12);
  });
});
