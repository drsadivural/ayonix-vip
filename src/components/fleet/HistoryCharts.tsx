/**
 * A device's readings over a day or a week: one small chart per measure, each
 * on its own scale, one colour. Time without a report is a break in the line.
 */
import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { useDeviceHistory, type Sample } from "./data";
import { segments, when, type Measure } from "./present";
import { useFleetText } from "./strings";

const W = 320, H = 72;
const MEASURES: Measure[] = ["cpu", "memory", "disk", "temperature"];

const short = (t: number, locale: string) => new Intl.DateTimeFormat(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }).format(t);

export function HistoryCharts({ deviceId }: { deviceId: string }) {
  const { text, locale } = useFleetText();
  const [hours, setHours] = useState<24 | 168>(24);
  const history = useDeviceHistory(deviceId, hours);
  const rows = history.data ?? [];
  const end = useMemo(() => (history.dataUpdatedAt || Date.now()), [history.dataUpdatedAt]);

  return (
    <div className="space-y-4" data-testid="device-history">
      <div className="flex gap-1" role="group" aria-label={text("tab.history")}>
        {([24, 168] as const).map((h) => (
          <button key={h} type="button" aria-pressed={hours === h} onClick={() => setHours(h)}
            className={cn("rounded border px-3 py-1.5 text-xs", hours === h ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:bg-accent")}>
            {text(`range.${h}`)}
          </button>
        ))}
      </div>
      {history.isLoading ? <p className="text-sm text-muted-foreground" role="status">{text("loading")}</p>
        : history.error ? <p className="text-sm text-destructive" role="alert">{text("loadError", { error: (history.error as Error).message })}</p>
        : rows.length === 0 ? <p className="text-sm text-muted-foreground">{text("history.none")}</p>
        : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              {MEASURES.filter((m) => rows.some((r) => r[m] != null)).map((m) => (
                <Chart key={m} rows={rows} measure={m} from={end - hours * 3_600_000} to={end} locale={locale} label={text(`measure.${m}`)} />
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{text("history.gap")}</p>
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">{text("history.table")}</summary>
              <div className="mt-2 max-h-60 overflow-auto rounded border border-border">
                <table className="w-full text-start">
                  <thead className="sticky top-0 bg-muted text-muted-foreground">
                    <tr><th className="px-2 py-1 text-start font-medium">{text("history.time")}</th>
                      {MEASURES.map((m) => <th key={m} className="px-2 py-1 text-end font-medium">{text(`measure.${m}`)}</th>)}</tr>
                  </thead>
                  <tbody>
                    {[...rows].reverse().map((r) => (
                      <tr key={r.at} className="border-t border-border">
                        <td className="whitespace-nowrap px-2 py-1">{when(r.at, locale)}</td>
                        {MEASURES.map((m) => <td key={m} className="px-2 py-1 text-end tabular-nums">{r[m] == null ? "—" : Math.round(r[m]!)}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
    </div>
  );
}

function Chart({ rows, measure, from, to, locale, label }: { rows: Sample[]; measure: Measure; from: number; to: number; locale: string; label: string }) {
  const lines = useMemo(() => segments(rows, measure), [rows, measure]);
  const points = useMemo(() => lines.flat(), [lines]);
  const [hover, setHover] = useState<{ t: number; v: number } | null>(null);
  const x = (t: number) => Math.max(0, Math.min(W, ((t - from) / (to - from)) * W));
  const y = (v: number) => H - 4 - (Math.max(0, Math.min(100, v)) / 100) * (H - 8);
  const shown = hover ?? points[points.length - 1];

  return (
    <figure className="min-w-0 rounded-lg border border-border p-3" data-testid={`chart-${measure}`}>
      <figcaption className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <span>{label}</span>
        <span className="whitespace-nowrap text-end tabular-nums"><strong className="text-sm font-medium text-foreground">{shown ? Math.round(shown.v) : "—"}</strong>{shown ? ` · ${short(shown.t, locale)}` : ""}</span>
      </figcaption>
      {/* Time runs left to right in every language. */}
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="mt-2 h-20 w-full touch-pan-y" role="img" aria-label={label}
        onPointerLeave={() => setHover(null)}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          if (!box.width || !points.length) return;
          const t = from + ((e.clientX - box.left) / box.width) * (to - from);
          setHover(points.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)));
        }}>
        {[0, 50, 100].map((v) => <line key={v} x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="hsl(var(--border))" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
        {lines.map((l) => (l.length === 1
          ? <line key={l[0].t} x1={x(l[0].t)} x2={x(l[0].t) + 0.01} y1={y(l[0].v)} y2={y(l[0].v)} stroke="hsl(var(--primary))" strokeWidth={6} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          : <polyline key={l[0].t} points={l.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ")} fill="none" stroke="hsl(var(--primary))" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />))}
        {hover && <line x1={x(hover.t)} x2={x(hover.t)} y1={0} y2={H} stroke="hsl(var(--muted-foreground))" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      </svg>
      <div dir="ltr" className="flex justify-between text-10 text-muted-foreground"><span>{when(new Date(from).toISOString(), locale)}</span><span>0–100</span></div>
    </figure>
  );
}
