/**
 * The brand mark is the kind of thing that silently reverts: a component gets
 * copied from an older file, someone re-adds the scaffold's placeholder icon,
 * or a build drops the icon files. These assert the shipped state instead.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, statSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

describe("brand assets", () => {
  const assets = [
    "public/favicon.ico",
    "public/ayonix-logo.png",
    "public/apple-touch-icon.png",
    // The camera-gateway console is served separately and needs its own copy.
    "gateway/ui/public/favicon.ico",
    "gateway/ui/public/ayonix-logo.png",
  ];

  it.each(assets)("%s exists and is not a placeholder", (rel) => {
    const path = resolve(root, rel);
    expect(existsSync(path), `${rel} is missing`).toBe(true);
    // A truncated or LFS-pointer file would still "exist"; real icons are KBs.
    expect(statSync(path).size).toBeGreaterThan(2000);
  });

  it("ships a PNG logo, not an SVG or placeholder", () => {
    const png = readFileSync(resolve(root, "public/ayonix-logo.png"));
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  });

  it("keeps the logo small enough to stay in the critical path", () => {
    // It is fetched eagerly at high priority on every screen it appears on.
    expect(statSync(resolve(root, "public/ayonix-logo.png")).size).toBeLessThan(150_000);
  });
});

describe("brand mark in the UI", () => {
  const surfaces = [
    "src/components/AppSidebar.tsx",
    "src/pages/LoginPage.tsx",
    "src/pages/LicensePage.tsx",
  ];

  it.each(surfaces.filter((rel) => !rel.endsWith("LoginPage.tsx")))("%s renders the shared BrandLogo", (rel) => {
    const src = read(rel);
    expect(src).toContain("BrandLogo");
  });

  it("the sign-in page draws the A mark from its design", () => {
    // The sign-in page follows its own mockup, whose header has the "A" mark;
    // the rest of the console keeps the round badge.
    expect(read("src/components/login/LoginLayout.tsx")).toContain("<AyonixMark");
  });

  it.each(surfaces)("%s no longer draws the placeholder Scan icon", (rel) => {
    // Every one of these used `<Scan />` from lucide as a stand-in logo.
    expect(read(rel)).not.toMatch(/\bScan\b/);
  });

  it("routes every logo through one component", () => {
    const brand = read("src/components/BrandLogo.tsx");
    expect(brand).toContain("/ayonix-logo.png");
  });
});

describe("document head", () => {
  const html = read("index.html");

  it("declares the favicon and apple touch icon", () => {
    expect(html).toContain('rel="icon" href="/favicon.ico"');
    expect(html).toContain('rel="apple-touch-icon"');
  });

  it("no longer points social previews at the scaffold vendor", () => {
    // og:image and twitter:image shipped pointing at lovable.dev's artwork.
    expect(html).not.toContain("lovable.dev");
    expect(html).not.toContain("@Lovable");
    expect(html).toMatch(/property="og:image" content="\/ayonix-logo\.png"/);
  });

  it("gives the gateway console a favicon too", () => {
    expect(read("gateway/ui/index.html")).toContain('rel="icon" href="/favicon.ico"');
  });
});
