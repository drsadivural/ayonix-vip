/** A report's figures and charts: the same on the page, for a saved report, and on paper. */
import { useState } from "react";
import { cn } from "@/lib/utils";
import type { ReportData } from "./data";
import { LEVELS, change, dayLabel, duration, every, kindText, levelText, periodGone, periodLabel, previousGone, signed } from "./present";
import { useReportText } from "./strings";

const card = "break-inside-avoid rounded-lg border border-border bg-card p-4 shadow-sm sm:p-5";

export function ReportView({ r, name, site, saved }: { r: ReportData; name?: string; site?: string | null; saved?: boolean }) {
  const { text, locale } = useReportText();
  const n = (v: number) => v.toLocaleString(locale);
  const gone = periodGone(r);
  const versus = (now: number, before: number, kind: "events" | "alerts" = "events") => {
    if (previousGone(r, kind)) return text("previousDeleted");
    const c = change(now, before);
    return c == null ? text("noPrevious") : text("vsPrevious", { change: signed(c, locale), n: n(before) });
  };
  return (
    <article className="space-y-4" data-testid="report-view">
      <header>
        <h2 className="text-2xl font-display text-foreground">{name ?? text("heading")}</h2>
        <p className="mt-1 text-sm text-foreground">{periodLabel(r, r.timezone, locale)} · {site ?? text("allSites")}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {text("generated", { when: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(r.generated_at)), tz: r.timezone })}
          {saved ? ` ${text("savedCopy")}` : ""} {text("note.matched")}
        </p>
        {gone && <p role="note" className="mt-2 text-sm font-medium text-foreground" data-testid="period-gone">{text("periodDeleted", { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: r.timezone }).format(new Date(gone)) })}</p>}
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile title={text("events")} value={n(r.events.total)} notes={[versus(r.events.total, r.previous.events)]} testid="tile-events" />
        <Tile title={text("matched")} value={n(r.events.matched)} notes={[versus(r.events.matched, r.previous.matched), `${text("people")}: ${n(r.events.people)}`]} testid="tile-matched" />
        <Tile title={text("alerts")} value={n(r.alerts.raised)} testid="tile-alerts" notes={[versus(r.alerts.raised, r.previous.alerts, "alerts"), `${text("stillOpen")}: ${n(r.alerts.still_open)}`,
          r.alerts.median_minutes == null ? text("handledNone") : text("handledIn", { time: duration(r.alerts.median_minutes), n: n(r.alerts.handled) })]} />
        {r.incidents && <Tile title={text("incidents")} value={n(r.incidents.opened)} testid="tile-incidents" notes={[`${text("closed")}: ${n(r.incidents.closed)}`, `${text("openNow")}: ${n(r.incidents.open_now)}`]} />}
      </div>

      <section className={card}>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h3 className="text-base font-display text-foreground">{text("byDay")}</h3>
          {r.events.total > 0 && (
            <ul className="flex flex-wrap gap-4 text-xs text-muted-foreground">
              <li className="flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-sm bg-primary" />{text("matched")}</li>
              <li className="flex items-center gap-1.5"><span aria-hidden className="h-2 w-2 rounded-sm bg-primary/30" />{text("unmatched")}</li>
            </ul>
          )}
        </div>
        {r.events.total === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{text("empty")}</p> : (
          <Columns testid="chart-days" bars={r.days.map((d) => ({
            key: d.day, label: dayLabel(d.day, locale), parts: [d.matched, d.total - d.matched],
            title: `${dayLabel(d.day, locale, true)}: ${n(d.total)} · ${text("matched")}: ${n(d.matched)}`,
          }))} labels={10} locale={locale} />
        )}
      </section>

      {r.events.total > 0 && (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className={card}>
            <h3 className="mb-3 text-base font-display text-foreground">{text("byHour")}</h3>
            <Columns testid="chart-hours" bars={r.hours.map((v, h) => ({ key: String(h), label: String(h).padStart(2, "0"), parts: [v], title: `${String(h).padStart(2, "0")}:00–${String(h).padStart(2, "0")}:59: ${n(v)}` }))} labels={8} locale={locale} />
          </section>
          <section className={card}>
            <h3 className="mb-3 text-base font-display text-foreground">{text("byCamera")}</h3>
            <Bars rows={r.cameras.slice(0, 10).map((c, i) => ({ key: `${i}`, label: c.name, sub: c.site, value: c.events }))} n={n} />
            {r.cameras_silent > 0 && <p className="mt-3 text-xs text-muted-foreground">{text("silent", { n: n(r.cameras_silent), of: n(r.cameras_total) })}</p>}
          </section>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Facts title={text("reviews")} rows={(["confirmed", "rejected", "unsure", "none"] as const).map((k) => [text(`review.${k}`), n(r.reviews[k])])} testid="facts-reviews" />
        <Facts title={text("alertsByKind")} rows={Object.entries(r.alerts.by_kind).sort((a, b) => b[1] - a[1]).map(([k, v]) => [kindText(text, k), n(v)])} empty={text("none")} />
        <Facts title={text("alertsBySeverity")} rows={LEVELS.filter((k) => r.alerts.by_severity[k]).map((k) => [levelText(text, k), n(r.alerts.by_severity[k])])} empty={text("none")} />
        {r.sites.length > 1 && <section className={card}><h3 className="mb-3 text-base font-display text-foreground">{text("bySite")}</h3><Bars rows={r.sites.map((s) => ({ key: s.name, label: s.name, value: s.events }))} n={n} /></section>}
        {r.enrolment && <Facts title={text("enrolment")} rows={[[text("added"), n(r.enrolment.added)], [text("total"), n(r.enrolment.total)]]} />}
      </div>
    </article>
  );
}

function Tile({ title, value, notes, testid }: { title: string; value: string; notes: string[]; testid: string }) {
  return (
    <section className={card} data-testid={testid}>
      <h3 className="text-xs text-muted-foreground">{title}</h3>
      <p className="mt-1 text-3xl font-display text-foreground">{value}</p>
      {notes.map((x) => <p key={x} className="mt-1 text-xs text-muted-foreground">{x}</p>)}
    </section>
  );
}

function Facts({ title, rows, empty, testid }: { title: string; rows: [string, string][]; empty?: string; testid?: string }) {
  return (
    <section className={card} data-testid={testid}>
      <h3 className="mb-2 text-base font-display text-foreground">{title}</h3>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : (
        <dl className="divide-y divide-border text-sm">
          {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-1.5"><dt className="text-muted-foreground">{k}</dt><dd className="tabular-nums text-foreground">{v}</dd></div>)}
        </dl>
      )}
    </section>
  );
}

function Bars({ rows, n }: { rows: { key: string; label: string; sub?: string | null; value: number }[]; n: (v: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.key} className="text-sm">
          <div className="flex justify-between gap-3"><span className="min-w-0 truncate text-foreground">{r.label}{r.sub && <span className="text-xs text-muted-foreground"> · {r.sub}</span>}</span><span className="tabular-nums text-foreground">{n(r.value)}</span></div>
          <div className="mt-1 h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${(r.value / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

/** Columns from a zero baseline; the first part is drawn at the bottom. Time runs left to right in every language. */
function Columns({ bars, labels, locale, testid }: { bars: { key: string; label: string; parts: number[]; title: string }[]; labels: number; locale: string; testid: string }) {
  const [on, setOn] = useState<number | null>(null);
  const max = Math.max(1, ...bars.map((b) => b.parts.reduce((a, c) => a + c, 0)));
  const step = every(bars.length, labels);
  return (
    <div data-testid={testid}>
      <p className="mb-1 min-h-4 text-xs text-muted-foreground" aria-live="polite">{on != null ? bars[on].title : ""}</p>
      <div dir="ltr">
        <div className="flex gap-2">
          <div className="flex h-40 w-10 shrink-0 flex-col justify-between text-end text-10 tabular-nums text-muted-foreground"><span>{max.toLocaleString(locale)}</span><span>0</span></div>
          <div className="flex h-40 min-w-0 flex-1 items-stretch gap-0.5 border-b border-border" onPointerLeave={() => setOn(null)}>
            {bars.map((b, i) => (
              <button type="button" key={b.key} aria-label={b.title} onPointerEnter={() => setOn(i)} onFocus={() => setOn(i)} onBlur={() => setOn(null)}
                className={cn("flex min-w-0 flex-1 flex-col-reverse items-center gap-0.5 rounded-t outline-none", on === i && "bg-accent")}>
                {b.parts.map((v, p) => v > 0 && <span key={p} className={cn("block w-full max-w-10", p === 0 ? "bg-primary" : "bg-primary/30", p === b.parts.length - 1 || b.parts[p + 1] === 0 ? "rounded-t" : "")} style={{ height: `${(v / max) * 100}%`, minHeight: 2 }} />)}
              </button>
            ))}
          </div>
        </div>
        <div className="flex gap-0.5 ps-12 pt-1 text-10 text-muted-foreground" aria-hidden>
          {bars.map((b, i) => <span key={b.key} className="flex min-w-0 flex-1 justify-center whitespace-nowrap">
              {/* A phone has room for every third label only. */}
              {i % step === 0 && <span className={cn(step > 1 && (i / step) % 3 !== 0 && "hidden sm:inline")}>{b.label}</span>}
            </span>)}
        </div>
      </div>
    </div>
  );
}
