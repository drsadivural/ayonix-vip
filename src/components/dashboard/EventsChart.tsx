/**
 * Recognition events over the chosen period, by the hour or by the day as
 * the database bucketed them, with the matched ones drawn within. A period
 * with no events says so: a flat line would look like a measurement.
 */
import { useMemo } from "react";
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { scaledPx } from "@/lib/typography";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { MatchHourTooltip, type TooltipBucket } from "./MatchHourTooltip";
import type { Overview } from "./data";
import { chartBuckets } from "./present";
import { useDashboardText } from "./strings";

export function EventsChart({ overview, tenantId, periodLabel, cameraIds, dimmed }: {
  overview: Overview | undefined;
  tenantId: string;
  periodLabel: string;
  /** The chosen place's cameras (their faces in the tooltip); undefined for every camera, null while not known. */
  cameraIds: string[] | null | undefined;
  dimmed?: boolean;
}) {
  const text = useDashboardText();
  const data = useMemo<TooltipBucket[]>(() => {
    if (!overview) return [];
    return chartBuckets(overview, text.locale).map((b) => ({
      ...b,
      detail: text("chart.detail", { total: text.n(b.total), unknown: text.n(b.unknown) }),
    }));
  }, [overview, text]);
  const empty = !!overview && overview.events.total === 0;
  const tick = { fill: "hsl(var(--muted-foreground))", fontSize: scaledPx(10) };

  return (
    <div className={cn("glass-card rounded p-4 transition-opacity sm:p-6", dimmed && "opacity-50")} data-testid="events-chart">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-lg font-display text-foreground">
          {text("chart.title")}
          {overview && <span className="ms-2 text-xs font-body text-muted-foreground">{text(overview.bucket === "hour" ? "chart.perHour" : "chart.perDay")} · {periodLabel}</span>}
        </h2>
        {overview && !empty && (
          <ul className="flex items-center gap-4 text-xs text-muted-foreground">
            <li className="flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-full bg-primary" />{text("chart.total")}</li>
            <li className="flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-full bg-success" />{text("chart.matched")}</li>
          </ul>
        )}
      </div>
      {!overview ? (
        <Skeleton className="h-[220px] w-full" />
      ) : empty ? (
        <div className="flex h-[220px] items-center justify-center px-4 text-center text-sm text-muted-foreground" data-testid="events-chart-empty">
          {text("chart.empty")}
        </div>
      ) : (
        // The chart reads left to right in every language, as a time axis does.
        <div dir="ltr" data-testid="events-chart-plot">
          <ResponsiveContainer width="100%" height={220}>
            <AreaChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -16 }}>
              <defs>
                <linearGradient id="eventsGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="matchedGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="hsl(var(--success))" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="hsl(var(--success))" stopOpacity={0} />
                </linearGradient>
              </defs>
              <XAxis dataKey="time" tick={tick} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
              <YAxis tick={tick} axisLine={false} tickLine={false} allowDecimals={false} />
              <Tooltip
                content={<MatchHourTooltip tenantId={tenantId} cameraIds={cameraIds} />}
                isAnimationActive={false}
                allowEscapeViewBox={{ x: false, y: true }}
                wrapperStyle={{ zIndex: 30, outline: "none" }}
                cursor={{ stroke: "hsl(var(--border))" }}
              />
              <Area type="monotone" dataKey="total" stroke="hsl(var(--primary))" fill="url(#eventsGrad)" strokeWidth={2} isAnimationActive={false} />
              <Area type="monotone" dataKey="matches" stroke="hsl(var(--success))" fill="url(#matchedGrad)" strokeWidth={2} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
