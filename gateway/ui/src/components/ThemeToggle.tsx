/**
 * Light / Dark / System switcher for the gateway console.
 *
 * The main console gets this from next-themes. This app deliberately carries no
 * such dependency — it is a small LAN-served admin UI — so the same behaviour
 * is ~40 lines here: persist the choice, apply it as a class on <html>, and
 * follow the OS while the choice is "system".
 *
 * The storage key and the class attribute must stay in step with the pre-paint
 * script in index.html, or the console flashes the wrong theme on load.
 */
import { useCallback, useEffect, useState } from "react";
import { Sun, Moon, Monitor } from "lucide-react";

export const THEME_STORAGE_KEY = "ayonix-theme";

type Choice = "light" | "dark" | "system";

const ORDER: Choice[] = ["light", "dark", "system"];
const ICONS = { light: Sun, dark: Moon, system: Monitor } as const;
const LABELS = { light: "Light", dark: "Dark", system: "System (auto)" } as const;

function readStored(): Choice {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function systemPrefersLight(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ?? false;
}

function apply(choice: Choice): void {
  const resolved = choice === "system" ? (systemPrefersLight() ? "light" : "dark") : choice;
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.classList.toggle("light", resolved === "light");
  root.style.colorScheme = resolved;
}

export default function ThemeToggle() {
  const [choice, setChoice] = useState<Choice>(readStored);

  useEffect(() => {
    apply(choice);
    try {
      // "system" is the absence of a choice, so it is stored as a removal —
      // that way the pre-paint script's own fallback stays the single source
      // of truth for what "system" resolves to.
      if (choice === "system") localStorage.removeItem(THEME_STORAGE_KEY);
      else localStorage.setItem(THEME_STORAGE_KEY, choice);
    } catch {
      /* private mode — the choice still applies for this session */
    }
  }, [choice]);

  // Track the OS while the user is on "system".
  useEffect(() => {
    if (choice !== "system") return;
    const mq = window.matchMedia?.("(prefers-color-scheme: light)");
    if (!mq) return;
    const onChange = () => apply("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [choice]);

  const cycle = useCallback(() => {
    setChoice((c) => ORDER[(ORDER.indexOf(c) + 1) % ORDER.length]);
  }, []);

  const Icon = ICONS[choice];
  return (
    <button
      type="button"
      onClick={cycle}
      title={`Theme: ${LABELS[choice]} — click to change`}
      aria-label={`Theme: ${LABELS[choice]}. Click to change.`}
      className="flex items-center gap-2 px-3 py-2 rounded text-xs tracking-wide text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
    >
      <Icon className="w-4 h-4" strokeWidth={1.5} />
      <span>{LABELS[choice]}</span>
    </button>
  );
}
