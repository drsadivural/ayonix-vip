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
    // Its header has its own light/dark switch, drawn as the design shows it.
    expect(read("src/pages/LoginPage.tsx")).toContain("<LoginLayout>");
    const layout = read("src/components/login/LoginLayout.tsx");
    expect(layout).toContain("<ThemeSwitch />");
    expect(layout).toMatch(/role="switch"[\s\S]*setTheme\(dark \? "light" : "dark"\)/);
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

  it("uses the theme accent for accent text rather than a fixed hex", () => {
    // The old #D4AF37 gold sat at roughly 2:1 on a white surface; --primary
    // is deepened for light backgrounds and left bright for dark ones.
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
      expect(read(file), file).toMatch(/className=(?:"|\{`)dark relative w-full h-full/);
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
    // The Ayonix navy page, behind the class instead of in :root.
    expect(dark).toContain("--background: 224 45% 7%");
    const light = css.slice(css.indexOf(":root {"), css.indexOf(".dark {"));
    expect(light).toContain("--background: 205 60% 97%");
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

// ─── Ayonix palette ───
//
// Both consoles take their colours from the Ayonix logo: sky blue #03A7F6,
// navy #021A7C and mid blue #1357BB. These tests read the tokens straight out
// of the stylesheets and recompute WCAG contrast, so a later tweak that makes
// text unreadable, or a gold accent creeping back, fails here first.

type Tokens = Record<string, string>;

/** The `--name: value;` declarations of one theme block, without the rest of the file. */
function block(css: string, selector: ":root" | ".dark"): Tokens {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
  const body = css.slice(start, css.indexOf("\n  }", start));
  const out: Tokens = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

function hslTriple(value: string): [number, number, number] {
  const m = value.match(/^(-?[\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/);
  if (!m) throw new Error(`not an HSL triple: "${value}"`);
  return [Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100];
}

function rgb(value: string): [number, number, number] {
  const [h, s, l] = hslTriple(value);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

function luminance(value: string): number {
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = rgb(value).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Text on its own surface: WCAG AA for normal-size text is 4.5:1.
const TEXT_PAIRS: [string, string][] = [
  ["foreground", "background"],
  ["foreground", "card"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["muted-foreground", "background"],
  ["muted-foreground", "card"],
  ["muted-foreground", "muted"],
  ["secondary-foreground", "secondary"],
  ["accent-foreground", "accent"],
  ["primary-foreground", "primary"],
  ["primary", "background"],
  ["primary", "card"],
  ["brand", "background"],
  ["brand", "card"],
  // The match inspector's Confirm button is a gradient from --primary to
  // --brand-alt with --primary-foreground text on it.
  ["primary-foreground", "brand-alt"],
  ["sidebar-foreground", "sidebar-background"],
  ["sidebar-accent-foreground", "sidebar-accent"],
  ["sidebar-primary-foreground", "sidebar-primary"],
];

const consoles = {
  "main console": read("src/index.css"),
  "camera gateway console": read("gateway/ui/src/index.css"),
};

describe.each(Object.entries(consoles))("Ayonix palette: %s", (_name, css) => {
  const themes = { light: block(css, ":root"), dark: block(css, ".dark") };

  it.each(Object.entries(themes))("%s theme keeps text readable (WCAG AA)", (_theme, t) => {
    let checked = 0;
    for (const [fg, bg] of TEXT_PAIRS) {
      if (!(fg in t) || !(bg in t)) continue; // the gateway console has a smaller token set
      const ratio = contrast(t[fg], t[bg]);
      expect(ratio, `--${fg} on --${bg} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(8);
    // A focus ring is not text; WCAG asks 3:1 against what it sits on.
    expect(contrast(t.ring, t.background)).toBeGreaterThanOrEqual(3);
  });

  it.each(Object.entries(themes))("%s theme accents are Ayonix blue, not gold", (_theme, t) => {
    for (const name of ["primary", "ring", "brand"]) {
      const [h, s] = hslTriple(t[name]);
      // The logo's sky blue is hue 200, its mid blue 216; the old gold was 40.
      expect(h, `--${name} hue`).toBeGreaterThanOrEqual(195);
      expect(h, `--${name} hue`).toBeLessThanOrEqual(220);
      expect(s, `--${name} saturation`).toBeGreaterThan(0.6);
    }
    // The page itself is tinted towards the same blue rather than warm grey.
    const [bh] = hslTriple(t.background);
    expect(bh).toBeGreaterThanOrEqual(195);
    expect(bh).toBeLessThanOrEqual(230);
  });

  it("no longer defines a gold token", () => {
    expect(css).not.toMatch(/--gold\b/);
    expect(css).not.toContain("text-gold");
  });
});

describe("Ayonix palette: one product", () => {
  it("gives the gateway console the main console's values", () => {
    const main = read("src/index.css");
    const gw = read("gateway/ui/src/index.css");
    for (const sel of [":root", ".dark"] as const) {
      const a = block(main, sel);
      const b = block(gw, sel);
      for (const [name, value] of Object.entries(b)) {
        if (name in a) expect(value, `${sel} --${name}`).toBe(a[name]);
      }
    }
  });

  it("has no gold class or colour left in the Tailwind configs", () => {
    expect(read("tailwind.config.ts")).not.toMatch(/\bgold\b/);
    expect(read("gateway/ui/tailwind.config.js")).not.toMatch(/\bgold\b/);
  });

  it("has no hard-coded gold left in the screens", () => {
    // The gold accent's literals: the inspector's #D4AF37 / #F5D76E and its
    // rgba(212,175,55,α) tints, and the charts' hsl(40 45% 55%). The VIP
    // watchlist category keeps its own gold (types/verification.ts) on purpose.
    const files = [
      "src/components/verification/MatchInspectorModal.tsx",
      "src/pages/Evaluation.tsx",
      "src/pages/Cameras.tsx",
      "src/components/cameras/CameraWorkersPanel.tsx",
      "gateway/ui/src/pages/Dashboard.tsx",
      "gateway/ui/src/pages/AddCamera.tsx",
    ];
    for (const f of files) {
      const src = read(f);
      expect(src, f).not.toMatch(/#D4AF37|#F5D76E|212,\s*175,\s*55|hsl\(40 45% 55%/i);
      expect(src, f).not.toMatch(/\btext-gold\b/);
    }
  });

  it("draws the evaluation charts from theme tokens", () => {
    // Fixed greys (hsl(0 0% 16%) grid, hsl(0 0% 10%) tooltip) were tuned for
    // dark only and turned the charts into dark boxes on the light theme.
    const src = read("src/pages/Evaluation.tsx");
    expect(src).not.toMatch(/hsl\(0 0% \d+%\)/);
    expect(src).toContain('stroke="hsl(var(--brand))"');
  });

  it("follows the theme in the gateway console's toasts", () => {
    expect(read("gateway/ui/src/main.tsx")).not.toMatch(/hsl\(0 0% \d+%\)/);
  });
});
