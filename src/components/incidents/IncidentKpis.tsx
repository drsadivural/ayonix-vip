import { CircleCheck, Eye, FolderOpen, Layers, TriangleAlert, UserRoundX, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { IncidentSummary } from "./data";
import { useIncidentsText, type IncidentsTextKey } from "./strings";

export type KpiPick = "total" | "open" | "critical" | "awaiting" | "closed";

const CELLS: { key: KpiPick | "unassigned"; label: IncidentsTextKey; icon: LucideIcon; tile: string; figure: string; value: (s: IncidentSummary) => number }[] = [
  { key: "total", label: "kpi.total", icon: Layers, tile: "bg-muted text-foreground", figure: "text-foreground", value: (s) => s.total },
  { key: "open", label: "kpi.open", icon: FolderOpen, tile: "bg-primary/10 text-primary", figure: "text-primary", value: (s) => s.open },
  { key: "unassigned", label: "kpi.unassigned", icon: UserRoundX, tile: "bg-warning/15 text-warning", figure: "text-warning", value: (s) => s.unassigned },
  { key: "critical", label: "kpi.critical", icon: TriangleAlert, tile: "bg-destructive/10 text-destructive", figure: "text-destructive", value: (s) => s.critical },
  { key: "awaiting", label: "kpi.awaiting", icon: Eye, tile: "bg-warning/15 text-warning", figure: "text-warning", value: (s) => s.awaiting_review },
  { key: "closed", label: "kpi.closed", icon: CircleCheck, tile: "bg-success/15 text-success", figure: "text-success", value: (s) => s.closed },
];

/**
 * The six figures above the list. Each shows its incidents when clicked,
 * except "Unassigned": the list cannot be asked for incidents nobody has.
 */
export function IncidentKpis({ summary, onPick }: { summary: IncidentSummary | undefined; onPick: (k: KpiPick) => void }) {
  const text = useIncidentsText();
  return (
    <section data-testid="incident-kpis" className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border-[1.5px] border-primary/70 bg-border/70 shadow-sm sm:grid-cols-3 xl:grid-cols-6">
      {CELLS.map((c) => {
        const inner = (
          <>
            <span className={cn("hidden h-9 w-9 shrink-0 place-items-center rounded-lg sm:grid", c.tile)}>
              <c.icon className="h-5 w-5" strokeWidth={1.5} aria-hidden />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-xs leading-tight text-muted-foreground">{text(c.label)}</span>
              <span className={cn("text-3xl font-display tabular-nums", c.figure)}>
                {summary ? c.value(summary).toLocaleString(text.locale) : "–"}
              </span>
            </span>
          </>
        );
        const base = "flex min-h-[4.5rem] items-center gap-3 bg-card px-4 py-4 text-start sm:px-5";
        return c.key === "unassigned" ? (
          <div key={c.key} data-testid={`incident-kpi-${c.key}`} className={base}>{inner}</div>
        ) : (
          <button
            key={c.key}
            type="button"
            data-testid={`incident-kpi-${c.key}`}
            onClick={() => onPick(c.key as KpiPick)}
            className={cn(base, "transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring")}
          >
            {inner}
          </button>
        );
      })}
    </section>
  );
}
