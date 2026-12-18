import { Moon, Sun, type LucideIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { useI18n } from "@/contexts/I18nContext";
import { cn } from "@/lib/utils";
import { useSettingsText } from "./strings";

/** The theme the page is showing now: next-themes' answer, else the class the pre-paint script set. */
function shownTheme(resolved: string | undefined): "light" | "dark" {
  if (resolved === "light" || resolved === "dark") return resolved;
  return typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/**
 * Light or dark, side by side, the one in use lit (the design's switch at the
 * top of Settings). The same next-themes setting as the top bar's menu.
 */
export function ThemeSwitch() {
  const { resolvedTheme, setTheme } = useTheme();
  const { t } = useI18n();
  const text = useSettingsText();
  const current = shownTheme(resolvedTheme);

  const option = (value: "light" | "dark", Icon: LucideIcon, label: string) => {
    const active = current === value;
    return (
      <button
        type="button"
        aria-pressed={active}
        aria-label={label}
        title={label}
        onClick={() => setTheme(value)}
        className={cn(
          "grid h-10 w-11 place-items-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          active ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        )}
      >
        <Icon className="h-5 w-5" strokeWidth={1.75} />
      </button>
    );
  };

  return (
    <div role="group" aria-label={text("theme")} className="flex shrink-0 items-center gap-1 rounded-xl border border-border bg-card p-1 shadow-sm">
      {option("light", Sun, t("login.themeLight"))}
      {option("dark", Moon, t("login.themeDark"))}
    </div>
  );
}
