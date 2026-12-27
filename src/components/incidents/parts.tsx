/** Small pieces of the Incidents page: the badges and the buttons. */
import type { ButtonHTMLAttributes } from "react";
import { Loader2, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { IncidentPriority, IncidentStatus } from "./data";
import { PRIORITY_TONE, STATUS_TONE } from "./present";
import { useIncidentsText } from "./strings";

export function StatusBadge({ status, className }: { status: IncidentStatus; className?: string }) {
  const text = useIncidentsText();
  return (
    <span data-testid="incident-status" className={cn("inline-flex whitespace-nowrap rounded px-2 py-0.5 text-xs", STATUS_TONE[status] ?? "bg-muted text-muted-foreground", className)}>
      {text(`status.${status}`)}
    </span>
  );
}

export function PriorityBadge({ priority, className }: { priority: IncidentPriority; className?: string }) {
  const text = useIncidentsText();
  const tone = PRIORITY_TONE[priority] ?? PRIORITY_TONE.low;
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2 py-0.5 text-xs", tone.badge, className)}>
      <span aria-hidden className={cn("h-2 w-2 rounded-full", tone.dot)} />
      {text(`priority.${priority}`)}
    </span>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; busy?: boolean };

export function PrimaryButton({ children, icon: Icon, busy, className, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        "inline-flex h-10 items-center justify-center gap-2 rounded bg-primary px-4 text-sm text-primary-foreground shadow-sm transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : Icon ? <Icon className="h-4 w-4" strokeWidth={2} aria-hidden /> : null}
      {children}
    </button>
  );
}

export function OutlineButton({ children, icon: Icon, busy, className, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        "inline-flex h-10 items-center justify-center gap-2 rounded border border-border bg-card px-3 text-sm text-foreground transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : Icon ? <Icon className="h-4 w-4" strokeWidth={1.75} aria-hidden /> : null}
      {children}
    </button>
  );
}
