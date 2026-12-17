import type { Config } from "tailwindcss";

// Every font size in the app follows --font-scale (src/index.css), so all text
// can be made larger or smaller in one place without touching spacing: these
// are rem, scaled, while padding and widths keep Tailwind's unscaled rem.
const scaled = (px: number) => `calc(${px / 16}rem * var(--font-scale))`;
// The design's sizes below the regular scale (badges, captions, counters),
// named by their design size in px. They scale too, and none renders smaller
// than --font-min.
const small = (px: number) => `max(var(--font-min), calc(${px}px * var(--font-scale)))`;

export default {
  darkMode: ["class"],
  content: ["./pages/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      fontSize: {
        xs: [scaled(12), { lineHeight: scaled(16) }],
        sm: [scaled(14), { lineHeight: scaled(20) }],
        base: [scaled(16), { lineHeight: scaled(24) }],
        lg: [scaled(18), { lineHeight: scaled(28) }],
        xl: [scaled(20), { lineHeight: scaled(28) }],
        "2xl": [scaled(24), { lineHeight: scaled(32) }],
        "3xl": [scaled(30), { lineHeight: scaled(36) }],
        "4xl": [scaled(36), { lineHeight: scaled(40) }],
        "5xl": [scaled(48), { lineHeight: "1" }],
        "6xl": [scaled(60), { lineHeight: "1" }],
        "7": small(7),
        "8": small(8),
        "9": small(9),
        "10": small(10),
        "11": small(11),
        "13": scaled(13),
        "22": scaled(22),
        "26": scaled(26),
      },
      fontFamily: {
        display: ['"Cormorant Garamond"', 'serif'],
        body: ['"Inter"', 'sans-serif'],
      },
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        // The Ayonix blue for accent text and icons; see src/index.css.
        brand: {
          DEFAULT: "hsl(var(--brand))",
          bright: "hsl(var(--brand-bright))",
        },
        surface: "hsl(var(--surface))",
        "surface-elevated": "hsl(var(--surface-elevated))",
        success: "hsl(var(--success))",
        warning: "hsl(var(--warning))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        sidebar: {
          DEFAULT: "hsl(var(--sidebar-background))",
          foreground: "hsl(var(--sidebar-foreground))",
          primary: "hsl(var(--sidebar-primary))",
          "primary-foreground": "hsl(var(--sidebar-primary-foreground))",
          accent: "hsl(var(--sidebar-accent))",
          "accent-foreground": "hsl(var(--sidebar-accent-foreground))",
          border: "hsl(var(--sidebar-border))",
          ring: "hsl(var(--sidebar-ring))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        "fade-in": {
          "0%": { opacity: "0", transform: "translateY(10px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
        "fade-in-up": {
          "0%": { opacity: "0", transform: "translateY(16px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "fade-in": "fade-in 0.5s ease-out forwards",
        "fade-in-up": "fade-in-up 0.6s ease-out forwards",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
} satisfies Config;
