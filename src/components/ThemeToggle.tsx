import { useTheme } from "next-themes";
import { Sun, Moon, Monitor, Check } from "lucide-react";
import { useEffect, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const OPTIONS = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System (auto)", Icon: Monitor },
] as const;

/** Light / Dark / System theme switcher (next-themes, attribute="class"). */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Avoid a hydration mismatch: fall back to the default (dark) until mounted.
  const current = (mounted ? theme : "dark") || "system";
  const Active = OPTIONS.find((o) => o.value === current)?.Icon ?? Monitor;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex items-center text-muted-foreground hover:text-foreground transition-colors focus:outline-none"
        title="Theme"
        aria-label="Change theme"
      >
        <Active className="w-4 h-4" strokeWidth={1.5} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[10rem]">
        {OPTIONS.map(({ value, label, Icon }) => (
          <DropdownMenuItem
            key={value}
            onClick={() => setTheme(value)}
            className="gap-2 text-xs cursor-pointer"
          >
            <Icon className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span className="flex-1">{label}</span>
            {current === value && <Check className="w-3.5 h-3.5 text-primary" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
