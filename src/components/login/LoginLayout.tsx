import type { ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useI18n, type Locale } from "@/contexts/I18nContext";
import { cn } from "@/lib/utils";
import { AyonixMark } from "./AyonixMark";
import { LoginScene } from "./LoginScene";

/** The product's name and line, as the design shows them in every language. */
export const PRODUCT_NAME = "Ayonix-APS V2.0";
export const PRODUCT_LINE = "Face Surveillance";
export const SLOGAN = "Clarity in every frame.";

const LANGUAGES: { code: Locale; label: string; short: string }[] = [
  { code: "en", label: "English", short: "EN" },
  { code: "ja", label: "日本語", short: "日本語" },
];

function LanguageSwitch() {
  const { locale, setLocale, t } = useI18n();
  return (
    <nav aria-label={t("login.language")} className="flex items-center gap-2 text-sm sm:gap-3">
      {LANGUAGES.map(({ code, label, short }, i) => (
        <span key={code} className="flex items-center gap-2 sm:gap-3">
          {i > 0 && (
            <span aria-hidden="true" className="text-[var(--login-ink)]">
              /
            </span>
          )}
          <button
            type="button"
            lang={code}
            aria-label={label}
            aria-pressed={locale === code}
            onClick={() => setLocale(code)}
            className={cn(
              "relative py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--login-focus)] rounded-sm",
              locale === code
                ? "font-medium text-[var(--login-link)] dark:text-white dark:after:absolute dark:after:inset-x-0 dark:after:-bottom-1 dark:after:h-0.5 dark:after:rounded-full dark:after:bg-[var(--login-primary)] dark:after:content-['']"
                : "text-[var(--login-ink)] hover:text-[var(--login-link)]",
            )}
          >
            <span aria-hidden="true" className="sm:hidden">{short}</span>
            <span aria-hidden="true" className="hidden sm:inline">{label}</span>
          </button>
        </span>
      ))}
    </nav>
  );
}

/**
 * Light or dark, as the design draws it: sun, switch, moon by day; by night a
 * dark pill with the moon in it. The theme itself is next-themes', shared
 * with the rest of the app.
 */
function ThemeSwitch() {
  const { resolvedTheme, setTheme } = useTheme();
  const { t } = useI18n();
  const dark = resolvedTheme === "dark";
  return (
    <div className="flex items-center gap-2.5">
      <button
        type="button"
        onClick={() => setTheme("light")}
        aria-label={t("login.themeLight")}
        className="hidden text-[var(--login-ink)] hover:text-[var(--login-link)] sm:block dark:hidden"
      >
        <Sun className="h-5 w-5" strokeWidth={1.75} />
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={dark}
        aria-label={t("login.themeDark")}
        onClick={() => setTheme(dark ? "light" : "dark")}
        className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full bg-[var(--login-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--login-focus)] dark:h-8 dark:w-16 dark:bg-white/20"
      >
        <Moon className="absolute left-2 hidden h-4 w-4 text-white/85 dark:block" strokeWidth={1.75} />
        <span className="absolute left-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform dark:left-auto dark:right-1 dark:h-6 dark:w-6 dark:bg-[var(--login-primary)]" />
      </button>
      <button
        type="button"
        onClick={() => setTheme("dark")}
        aria-label={t("login.themeDark")}
        className="hidden text-[var(--login-ink)] hover:text-[var(--login-link)] sm:block dark:hidden"
      >
        <Moon className="h-5 w-5" strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** The panel's own ornaments: thin arcs at the top right, a wave at the bottom. */
function PanelDecor() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[2] overflow-hidden">
      {/* The gradient's stops take currentColor from this <svg>, the colour per theme. */}
      <svg className="absolute right-0 top-0 h-[38%] w-[46%] text-[#cfe3f7] dark:text-[#2a7cf5]" viewBox="0 0 700 340" preserveAspectRatio="none">
        <defs>
          <linearGradient id="login-arc-fade" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="currentColor" stopOpacity="0" />
            <stop offset="0.35" stopColor="currentColor" />
            <stop offset="1" stopColor="currentColor" />
          </linearGradient>
        </defs>
        <g fill="none" stroke="url(#login-arc-fade)">
          <path d="M40 120C250 40 470 12 700 4" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
          <path d="M150 200C360 110 540 80 700 70" strokeWidth="1.2" opacity="0.7" vectorEffect="non-scaling-stroke" />
        </g>
      </svg>
      <svg className="absolute bottom-0 right-0 h-[19%] w-[64%]" viewBox="0 0 1000 260" preserveAspectRatio="none">
        <defs>
          <linearGradient id="login-wave-fade" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="white" stopOpacity="0" />
            <stop offset="0.45" stopColor="white" stopOpacity="1" />
          </linearGradient>
          <mask id="login-wave-mask">
            <rect width="1000" height="260" fill="url(#login-wave-fade)" />
          </mask>
          <linearGradient id="login-wave-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className="[stop-color:#e4f1fd] dark:[stop-color:#0a3a8e]" stopOpacity="0.9" />
            <stop offset="1" className="[stop-color:#d3e8fb] dark:[stop-color:#041a40]" stopOpacity="1" />
          </linearGradient>
        </defs>
        <g mask="url(#login-wave-mask)">
          <path d="M0 260C300 236 620 150 1000 64V260Z" fill="url(#login-wave-fill)" className="opacity-80 dark:opacity-60" />
          <path d="M0 250C310 226 640 140 1000 52" fill="none" className="stroke-[#a9d4f7] dark:stroke-[#3b93ff]" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          <path d="M180 260C460 230 720 170 1000 132" fill="none" className="stroke-[#cfe6fb] dark:stroke-[#1c5ccc]" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
        </g>
      </svg>
    </div>
  );
}

/**
 * The sign-in page's frame, from the design: a header with the product's name,
 * the language and the theme; the photo on the left; a panel on the right for
 * `children`; the copyright at the bottom.
 */
export function LoginLayout({ children }: { children: ReactNode }) {
  const { dir } = useI18n();
  const year = new Date().getFullYear();
  return (
    // The design reads left to right in every language: the photo stays on the
    // left. The form itself follows the language's direction.
    <div dir="ltr" className="login-page flex min-h-screen flex-col bg-[var(--login-bg)] text-[var(--login-text)]">
      <header className="relative z-20 flex h-16 shrink-0 items-center justify-between gap-3 border-b border-[var(--login-line)] bg-[var(--login-header)] px-4 shadow-[0_1px_4px_rgba(16,42,86,0.06)] dark:shadow-none sm:gap-4 sm:px-6 lg:px-12">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-5">
          <AyonixMark className="h-8 w-10 sm:h-9 sm:w-[46px]" />
          <span aria-hidden="true" className="hidden h-8 w-px bg-[var(--login-divider)] sm:block" />
          <span className="truncate text-sm font-bold tracking-tight text-[var(--login-ink)] sm:text-2xl">{PRODUCT_NAME}</span>
          <span aria-hidden="true" className="hidden h-7 w-px bg-[var(--login-divider)] md:dark:block" />
          <span className="hidden truncate text-lg text-[var(--login-subtle)] md:block">{PRODUCT_LINE}</span>
        </div>
        <div className="flex shrink-0 items-center gap-3 sm:gap-6">
          <LanguageSwitch />
          <span aria-hidden="true" className="hidden h-7 w-px bg-[var(--login-divider)] sm:block" />
          <ThemeSwitch />
        </div>
      </header>

      <main className="relative flex min-h-[640px] flex-1 flex-col overflow-hidden">
        <LoginScene slogan={SLOGAN} />
        <PanelDecor />
        <div className="relative z-10 flex flex-1 items-center justify-center px-6 py-10 lg:justify-end lg:pb-16 lg:pl-0 lg:pr-[var(--login-form-right)] [@media(max-height:860px)]:py-6 [@media(max-height:860px)]:lg:pb-14">
          <div dir={dir} className="w-full max-w-[var(--login-form-width)]">
            {children}
          </div>
        </div>
        <p className="relative z-10 pb-5 text-center text-sm text-[var(--login-subtle)] lg:absolute lg:bottom-5 lg:right-[var(--login-form-right)] lg:pb-0 lg:text-right">
          © {year} Ayonix Co., Ltd.
        </p>
      </main>
    </div>
  );
}
