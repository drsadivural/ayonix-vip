/** The cameras with the most recognition events in the period, as security_overview ranks them (five at most). */
import { Link } from "react-router-dom";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { Overview } from "./data";
import { useDashboardText } from "./strings";

export function BusiestCameras({ overview, periodLabel, dimmed }: { overview: Overview | undefined; periodLabel: string; dimmed?: boolean }) {
  const text = useDashboardText();
  const cameras = overview?.top_cameras ?? [];
  const most = Math.max(1, ...cameras.map((c) => Number(c.events) || 0));
  return (
    <div className={cn("glass-card rounded p-4 transition-opacity sm:p-6", dimmed && "opacity-50")} data-testid="busiest-cameras">
      <h2 className="text-lg font-display text-foreground">{text("top.title")}</h2>
      <p className="mb-4 text-xs text-muted-foreground">{periodLabel}</p>
      {!overview ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-9 w-full" />)}
        </div>
      ) : cameras.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground" data-testid="busiest-cameras-empty">{text("top.empty")}</p>
      ) : (
        <ol className="space-y-3">
          {cameras.map((c) => (
            <li key={c.camera_id} data-testid="busiest-camera">
              <Link to="/cameras" className="block rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-sm text-foreground">{c.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {text("top.events", { n: text.n(c.events) })} · <span className="text-success">{text("top.matched", { n: text.n(c.matched) })}</span>
                  </span>
                </span>
                <span aria-hidden className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-primary" style={{ width: `${(c.events / most) * 100}%` }} />
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
