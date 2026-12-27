/** Small pieces of the Alert rules page: sections, fields, badges, and choosing several of something. */
import { useMemo, useState, type ReactNode } from "react";
import { Check, Plus, Search, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { Named } from "./data";
import { PRIORITY_TONE, type RulePriority } from "./present";
import { useRulesText } from "./strings";

export const INPUT =
  "h-10 w-full rounded border border-border bg-card px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-60";

export function Section({ title, icon, children, testId }: { title: string; icon?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section data-testid={testId} className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <h2 className="flex items-center gap-2.5 border-b border-border/60 bg-muted/40 px-4 py-3 text-base font-display text-foreground sm:px-6">
        {icon}
        {title}
      </h2>
      <div className="space-y-4 p-4 sm:p-6">{children}</div>
    </section>
  );
}

export function Field({ label, hint, htmlFor, children, className }: { label: string; hint?: string; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 space-y-1.5", className)}>
      <label htmlFor={htmlFor} className="block text-xs font-medium text-foreground">{label}</label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function Badge({ tone, children, className }: { tone: string; children: ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2 py-0.5 text-xs", tone, className)}>{children}</span>;
}

export function PriorityBadge({ priority }: { priority: RulePriority }) {
  const text = useRulesText();
  const tone = PRIORITY_TONE[priority] ?? PRIORITY_TONE.low;
  return (
    <Badge tone={tone.badge}>
      <span aria-hidden className={cn("h-2 w-2 rounded-full", tone.dot)} />
      {text(`priority.${priority}`)}
    </Badge>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <p role="alert" className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">{children}</p>;
}

export function Empty({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-border px-6 py-12 text-center">
      <p className="text-sm font-medium text-foreground">{title}</p>
      {body && <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** A row of on/off choices from a short fixed list (roles, days, statuses). */
export function ToggleChips<T extends string | number>({ options, value, onChange, label, disabled }: {
  options: { value: T; label: string }[];
  value: T[];
  onChange: (next: T[]) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])}
            className={cn(
              "inline-flex min-h-10 items-center gap-1.5 rounded border px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
              on ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-foreground hover:bg-accent/50",
            )}
          >
            {on && <Check className="h-3.5 w-3.5" aria-hidden />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Several of a long list (cameras, sites, people, channels): the chosen ones
 * as chips, and a searchable list to choose from. Something chosen that is
 * no longer in the list is shown as gone, so that it can be removed.
 */
export function PickMany({ label, options, value, onChange, known, onSearch, emptyLabel, testId }: {
  label: string;
  options: Named[];
  value: string[];
  onChange: (next: string[]) => void;
  /** Names of chosen things the options do not hold (a search has narrowed them). */
  known?: Named[];
  /** Search on the server; without it the options are filtered here. */
  onSearch?: (q: string) => void;
  /** What an empty choice means: "Any". */
  emptyLabel?: string;
  testId?: string;
}) {
  const text = useRulesText();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const names = useMemo(() => new Map([...(known ?? []), ...options].map((o) => [o.id, o.name])), [known, options]);
  const shown = useMemo(() => {
    const needle = q.trim().toLocaleLowerCase();
    return onSearch || !needle ? options : options.filter((o) => o.name.toLocaleLowerCase().includes(needle));
  }, [options, q, onSearch]);
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);

  return (
    <div data-testid={testId} className="flex flex-wrap items-center gap-1.5">
      {value.length === 0 && emptyLabel && <span className="px-1 text-xs text-muted-foreground">{emptyLabel}</span>}
      {value.map((id) => {
        const name = names.get(id);
        return (
          <span
            key={id}
            className={cn(
              "inline-flex min-h-8 max-w-full items-center gap-1 rounded border ps-2.5 text-xs",
              name ? "border-primary/40 bg-primary/5 text-foreground" : "border-destructive/40 bg-destructive/5 text-destructive",
            )}
          >
            <span className="truncate">{name ?? text("pick.gone")}</span>
            <button
              type="button"
              aria-label={text("pick.remove", { name: name ?? text("pick.gone") })}
              onClick={() => toggle(id)}
              className="grid h-8 w-8 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </span>
        );
      })}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`${text("pick.add")}: ${label}`}
            className="inline-flex min-h-10 items-center gap-1.5 rounded border border-dashed border-border px-3 text-xs text-primary hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            {text("pick.add")}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] p-0">
          <div className="relative border-b border-border">
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              type="search"
              autoFocus
              aria-label={text("pick.search")}
              placeholder={text("pick.search")}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                onSearch?.(e.target.value);
              }}
              className="h-10 w-full bg-transparent pe-3 ps-9 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
            />
          </div>
          <ul role="listbox" aria-label={label} aria-multiselectable className="max-h-60 overflow-y-auto py-1">
            {shown.length === 0 && <li className="px-3 py-4 text-center text-xs text-muted-foreground">{text("pick.empty")}</li>}
            {shown.map((o) => {
              const on = value.includes(o.id);
              return (
                <li key={o.id} role="option" aria-selected={on}>
                  <button
                    type="button"
                    onClick={() => toggle(o.id)}
                    className="flex min-h-10 w-full items-center gap-2 px-3 text-start text-sm text-foreground hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-none"
                  >
                    <span className={cn("grid h-4 w-4 shrink-0 place-items-center rounded-sm border", on ? "border-primary bg-primary text-primary-foreground" : "border-border")}>
                      {on && <Check className="h-3 w-3" aria-hidden />}
                    </span>
                    <span className="truncate">{o.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** A switch with its words beside it; the whole row is the target. */
export function SwitchRow({ checked, onChange, label, hint, disabled, testId, ariaLabel }: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
  testId?: string;
  /** When the words beside it do not say what it switches. */
  ariaLabel?: string;
}) {
  return (
    <label className={cn("flex min-h-10 cursor-pointer items-start gap-3", disabled && "cursor-not-allowed opacity-60")}>
      <input
        type="checkbox"
        role="switch"
        data-testid={testId}
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className={cn(
          "relative mt-0.5 inline-block h-6 w-11 shrink-0 rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background",
          checked ? "bg-primary" : "bg-input",
        )}
      >
        <span className={cn("absolute top-0.5 h-5 w-5 rounded-full bg-background shadow transition-all", checked ? "start-[22px]" : "start-0.5")} />
      </span>
      <span className="min-w-0">
        <span className="block text-sm text-foreground">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}
