/**
 * The light theme's tokens and switcher already existed; what made the app
 * "dark only" in practice was the wiring around them. Each test below pins one
 * of the specific things that kept light mode from ever appearing.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

describe("theme resolution", () => {
  const html = read("index.html");
  const app = read("src/App.tsx");

  it("does not hardcode dark on the html element", () => {
    // `<html class="dark">` pinned the first paint — and, combined with a
    // "dark" defaultTheme, meant a light-desktop user never saw light mode.
    expect(html).not.toMatch(/<html[^>]*class="[^"]*\bdark\b/);
  });

  it("follows the operating system unless the user chose otherwise", () => {
    expect(app).toContain('defaultTheme="system"');
    expect(app).toContain("enableSystem");
  });

  it("resolves the theme before first paint", () => {
    // Without this the page would flash the wrong theme before React mounts.
    expect(html).toContain("prefers-color-scheme: light");
    expect(html).toContain("ayonix-theme");
  });

  it("keeps the pre-paint script in agreement with next-themes", () => {
    // A mismatch in the storage key or the class attribute is exactly the bug
    // this script would otherwise introduce: correct final theme, wrong flash.
    const storageKey = app.match(/storageKey="([^"]+)"/)?.[1];
    expect(storageKey).toBe("ayonix-theme");
    expect(html).toContain(`localStorage.getItem("${storageKey}")`);
    expect(app).toContain('attribute="class"');
    expect(html).toContain("document.documentElement.classList.add(theme)");
  });

  it("still falls back to dark when storage is unavailable", () => {
    // Private windows and blocked site data throw on localStorage access.
    expect(html).toMatch(/catch[\s\S]*classList\.add\("dark"\)/);
  });
});

describe("theme switcher reachability", () => {
  it("is present on the login screen", () => {
    // /login renders outside AppLayout, so the top bar's switcher never
    // appeared there — the first screen anyone sees had no way to change theme.
    expect(read("src/pages/LoginPage.tsx")).toContain("ThemeToggle");
  });

  it("is present in the app shell", () => {
    expect(read("src/components/TopBar.tsx")).toContain("ThemeToggle");
  });

  it("offers light, dark and system", () => {
    const toggle = read("src/components/ThemeToggle.tsx");
    for (const v of ["light", "dark", "system"]) {
      expect(toggle).toContain(`value: "${v}"`);
    }
  });
});

describe("stylesheet", () => {
  const css = read("src/index.css");
  const lightBlock = css.slice(css.indexOf(":root {"), css.indexOf(".dark {"));
  const darkBlock = css.slice(css.indexOf(".dark {"));

  it("declares color-scheme for both themes", () => {
    // Drives native scrollbars, form controls and the canvas behind the page.
    expect(lightBlock).toContain("color-scheme: light");
    expect(darkBlock).toContain("color-scheme: dark");
  });

  it("defines every inspector token in both themes", () => {
    const tokens = [
      "--inspector-surface",
      "--inspector-ink",
      "--inspector-well",
      "--inspector-shadow-card",
      "--inspector-shadow-modal",
    ];
    for (const t of tokens) {
      expect(lightBlock, `${t} missing from :root`).toContain(t);
      expect(darkBlock, `${t} missing from .dark`).toContain(t);
    }
  });

  it("uses a theme-relative shimmer highlight", () => {
    // A fixed white sweep is invisible on a light surface.
    expect(css).not.toContain("hsl(0 0% 100% / 0.03)");
  });
});

describe("match inspector", () => {
  const src = read("src/components/verification/MatchInspectorModal.tsx");

  it("no longer hardcodes its dark chrome", () => {
    // #0B0B0C as a background is what kept this modal black in light mode.
    expect(src).not.toContain('background: "#0B0B0C"');
    expect(src).toContain("hsl(var(--inspector-surface))");
  });

  it("draws hairlines from the theme-flipping ink token", () => {
    expect(src).not.toMatch(/(background|borderColor|stroke)[:=]\s*"?rgba\(255,255,255/);
    expect(src).toContain("hsl(var(--inspector-ink)");
  });

  it("uses the theme accent for gold text rather than the dark-tuned hex", () => {
    // #D4AF37 sits at roughly 2:1 on a white surface; --primary is the same
    // gold, darkened for light backgrounds and left bright for dark ones.
    expect(src).not.toContain('color: "#D4AF37"');
    expect(src).toContain("hsl(var(--primary))");
  });

  it("keeps white text only where it sits on imagery", () => {
    // The caption over a photo's gradient scrim must stay white in both
    // themes; everything on the modal's own chrome must follow the theme.
    const whiteLines = src
      .split("\n")
      .map((line, i) => [i + 1, line] as const)
      .filter(([, line]) => /text-white/.test(line));
    expect(whiteLines.length).toBe(2);
    for (const [, line] of whiteLines) expect(line).toMatch(/ID:|text-xs text-white\/60/);
  });
});

describe("surveillance console", () => {
  // Verification used to be a fixed dark surface in both themes (and before
  // that, dark surfaces with theme-token text: near-black on near-black in
  // the light theme). It follows the app's theme now; only the video tiles
  // stay dark, because they are screens with overlays drawn over footage.
  const page = read("src/pages/Verification.tsx");
  const chrome = [
    "src/components/verification/VerificationTopBar.tsx",
    "src/components/verification/CameraSidebar.tsx",
    "src/components/verification/LiveMatchesPanel.tsx",
  ];

  it("follows the app theme instead of forcing dark", () => {
    const root = page.match(/<div className="(fixed inset-0[^"]*)"/)?.[1];
    expect(root).toBeDefined();
    expect(root).not.toMatch(/(^|\s)dark(\s|$)/);
    expect(root).toContain("bg-background");
  });

  it("draws its panels on theme surfaces, not hardcoded dark ones", () => {
    for (const file of [...chrome, "src/pages/Verification.tsx"]) {
      expect(read(file), file).not.toMatch(/bg-\[hsl\(0,0%,\d+%\)\]/);
    }
  });

  it("keeps the video tiles dark in both themes", () => {
    for (const file of ["src/components/verification/WebcamTile.tsx", "src/components/verification/CameraTile.tsx"]) {
      expect(read(file), file).toMatch(/className="dark relative w-full h-full/);
    }
  });
});

describe("camera gateway console", () => {
  // A separate app with its own palette and no next-themes. It shipped with a
  // single dark token set in :root, no darkMode in its Tailwind config and a
  // hardcoded class="dark" — light mode was not switched off there, it did not
  // exist. These pin the parts that make it a real second theme.
  const css = read("gateway/ui/src/index.css");
  const html = read("gateway/ui/index.html");

  it("drives the theme from a class", () => {
    expect(read("gateway/ui/tailwind.config.js")).toContain('darkMode: ["class"]');
  });

  it("defines both palettes rather than only the dark one", () => {
    expect(css).toContain("color-scheme: light");
    expect(css).toContain("color-scheme: dark");
    const dark = css.slice(css.indexOf(".dark {"));
    // The palette it shipped with, now behind the class instead of in :root.
    expect(dark).toContain("--background: 0 0% 7%");
    const light = css.slice(css.indexOf(":root {"), css.indexOf(".dark {"));
    expect(light).toContain("--background: 40 20% 98%");
  });

  it("no longer hardcodes dark on the html element", () => {
    expect(html).not.toMatch(/<html[^>]*class="[^"]*\bdark\b/);
  });

  it("resolves the theme before first paint, in step with its switcher", () => {
    const toggle = read("gateway/ui/src/components/ThemeToggle.tsx");
    const key = toggle.match(/THEME_STORAGE_KEY = "([^"]+)"/)?.[1];
    expect(key).toBe("ayonix-theme");
    expect(html).toContain(`localStorage.getItem("${key}")`);
  });

  it("gives the operator a way to switch", () => {
    expect(read("gateway/ui/src/components/Sidebar.tsx")).toContain("ThemeToggle");
  });
});
