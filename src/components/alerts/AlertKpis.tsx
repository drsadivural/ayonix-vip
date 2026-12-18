import { Bell, CircleCheck, Eye, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AlertSummary } from "./data";
import { useAlertsText, type AlertsTextKey } from "./strings";

export type KpiPick = "open" | "critical" | "review" | "resolved";

const CELLS: { key: KpiPick; label: AlertsTextKey; icon: LucideIcon; tile: string; figure: string; value: (s: AlertSummary) => number }[] = [
  { key: "open", label: "kpi.open", icon: Bell, tile: "bg-primary/10 text-primary", figure: "text-primary", value: (s) => s.open },
  { key: "critical", label: "kpi.critical", icon: TriangleAlert, tile: "bg-destructive/10 text-destructive", figure: "text-destructive", value: (s) => s.critical },
  { key: "review", label: "kpi.review", icon: Eye, tile: "bg-primary/10 text-primary", figure: "text-primary", value: (s) => s.under_review },
  { key: "resolved", label: "kpi.resolved", icon: CircleCheck, tile: "bg-success/15 text-success", figure: "text-success", value: (s) => s.resolved },
];

/** The four figures above the inbox (the design's strip); each shows its alerts when clicked. */
export function AlertKpis({ summary, onPick }: { summary: AlertSummary | undefined; onPick: (k: KpiPick) => void }) {
  const text = useAlertsText();
  return (
    <section
      data-testid="alert-kpis"
      className="grid grid-cols-2 overflow-hidden rounded-2xl border-[1.5px] border-primary/70 bg-card shadow-sm lg:grid-cols-4"
    >
      {CELLS.map((c, i) => (
        <button
          key={c.key}
          type="button"
          onClick={() => onPick(c.key)}
          data-testid={`alert-kpi-${c.key}`}
          className={cn(
            "flex items-center gap-3 px-4 py-4 text-start transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5 sm:py-5",
            i % 2 === 1 && "border-s border-border/70",
            i >= 2 && "border-t border-border/70 lg:border-t-0",
            i === 2 && "lg:border-s",
          )}
        >
          <span className={cn("hidden h-11 w-11 shrink-0 place-items-center rounded-xl sm:grid", c.tile)}>
            <c.icon className="h-6 w-6" strokeWidth={1.75} aria-hidden />
          </span>
          {/* Narrow: the label over the figure; wider: side by side, as the design has them. */}
          <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <span className="truncate text-sm font-semibold text-foreground sm:text-base">{text(c.label)}</span>
            <span className={cn("font-body text-3xl font-bold tabular-nums sm:text-4xl", c.figure)}>
              {summary ? c.value(summary).toLocaleString(text.locale) : "–"}
            </span>
          </span>
        </button>
      ))}
    </section>
  );
}
