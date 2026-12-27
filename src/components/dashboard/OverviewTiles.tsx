/**
 * The dashboard's tiles: each says exactly what it counts, for where and
 * when, and opens the page that shows it in detail. The figures are
 * security_overview's; nothing is counted here.
 */
import { Link } from "react-router-dom";
import { AlertTriangle, Camera, Cpu, FolderOpen, KeyRound, ScanFace, ShieldAlert, Users, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import type { Overview } from "./data";
import { TONE_TEXT, finerThanSite, licenceTone, type DashboardFilters, type Tone } from "./present";
import { useDashboardText, type DashboardText, type DashboardTextKey } from "./strings";

interface Line {
  key: string;
  text: string;
  tone?: Tone;
}

interface TileSpec {
  key: string;
  to: string;
  icon: LucideIcon;
  title: string;
  value: string;
  /** "/ 6" after the figure. */
  of?: string;
  valueTone?: Tone;
  lines: Line[];
  /** When or where the figure is for. */
  scope: string;
}

const DOT: Record<Tone, string> = {
  good: "bg-success",
  warn: "bg-warning",
  bad: "bg-destructive",
  muted: "bg-muted-foreground/40",
};

/** What each tile shows for an overview. Pure, so that the labels can be tested against the figures. */
export function tileSpecs(o: Overview, filters: DashboardFilters, text: DashboardText, periodLabel: string): TileSpec[] {
  const n = text.n;
  const line = (key: DashboardTextKey, count: number, tone?: Tone): Line => ({ key, text: text(key, { n: n(count) }), tone });
  const sited = finerThanSite(filters) ? text("bySite") : text("now");
  const tiles: TileSpec[] = [];

  tiles.push({
    key: "cameras",
    to: "/cameras",
    icon: Camera,
    title: text("cameras.title"),
    value: n(o.cameras.online),
    of: n(o.cameras.total),
    lines: o.cameras.total === 0
      ? [{ key: "cameras.none", text: text("cameras.none") }]
      : [
          o.cameras.offline > 0 ? line("cameras.offline", o.cameras.offline, "bad") : { key: "cameras.allOnline", text: text("cameras.allOnline"), tone: "good" as Tone },
          ...(o.cameras.other > 0 ? [line("cameras.other", o.cameras.other, "warn")] : []),
        ],
    scope: text("now"),
  });

  tiles.push({
    key: "devices",
    to: "/gateway",
    icon: Cpu,
    title: text("devices.title"),
    value: n(o.devices.online),
    of: n(o.devices.total),
    lines: o.devices.total === 0
      ? [{ key: "devices.none", text: text("devices.none") }]
      : [o.devices.offline > 0 ? line("devices.offline", o.devices.offline, "bad") : { key: "devices.allOnline", text: text("devices.allOnline"), tone: "good" as Tone }],
    scope: sited,
  });

  tiles.push({
    key: "events",
    to: "/events",
    icon: ScanFace,
    title: text("events.title"),
    value: n(o.events.total),
    lines: [line("events.matched", o.events.matched, "good"), line("events.unknown", o.events.unknown), line("events.people", o.events.people)],
    scope: periodLabel,
  });

  tiles.push({
    key: "watchlist",
    to: "/watchlist",
    icon: ShieldAlert,
    title: text("watchlist.title"),
    value: n(o.watchlist.potential),
    lines: [
      line("watchlist.pending", o.watchlist.pending, o.watchlist.pending > 0 ? "warn" : undefined),
      line("watchlist.confirmed", o.watchlist.confirmed, o.watchlist.confirmed > 0 ? "good" : undefined),
      line("watchlist.rejected", o.watchlist.rejected),
      ...(o.watchlist.inconclusive > 0 ? [line("watchlist.inconclusive", o.watchlist.inconclusive)] : []),
    ],
    scope: `${periodLabel} · ${text("watchlist.hint")}`,
  });

  tiles.push({
    key: "alerts",
    to: "/alerts",
    icon: AlertTriangle,
    title: text("alerts.title"),
    value: n(o.alerts.open),
    lines: [
      o.alerts.critical_open > 0 ? line("alerts.critical", o.alerts.critical_open, "bad") : { key: "alerts.noCritical", text: text("alerts.noCritical") },
      line("alerts.review", o.alerts.under_review),
      line("alerts.raised", o.alerts.raised),
      line("alerts.resolved", o.alerts.resolved),
    ],
    scope: text("now"),
  });

  if (o.incidents) {
    tiles.push({
      key: "incidents",
      to: "/incidents",
      icon: FolderOpen,
      title: text("incidents.title"),
      value: n(o.incidents.open),
      lines: [
        line("incidents.escalated", o.incidents.escalated, o.incidents.escalated > 0 ? "bad" : undefined),
        line("incidents.unassigned", o.incidents.unassigned, o.incidents.unassigned > 0 ? "warn" : undefined),
        line("incidents.opened", o.incidents.opened),
      ],
      scope: sited,
    });
  }

  tiles.push({
    key: "enrolled",
    to: "/enrollment",
    icon: Users,
    title: text("enrolled.title"),
    value: n(o.enrollment.people),
    lines: [line("enrolled.watchlist", o.enrollment.watchlist)],
    scope: `${text("now")} · ${text("wholeCompany")}`,
  });

  const state = o.license.state ?? "none";
  const tone = licenceTone(state);
  const stateKey = `licence.state.${state}` as DashboardTextKey;
  const stateText = text(stateKey) === stateKey ? state : text(stateKey);
  const dated = o.license.expires_at
    ? text(state === "grace" || state === "expired" ? "licence.expiredOn" : "licence.expires", { date: text.date(o.license.expires_at) })
    : null;
  tiles.push({
    key: "licence",
    to: "/license",
    icon: KeyRound,
    title: text("licence.title"),
    value: o.license.edition ?? text("licence.noEdition"),
    lines: [
      { key: "state", text: stateText, tone: tone === "muted" ? (state === "active" ? "good" : undefined) : tone },
      ...(dated ? [{ key: "date", text: dated, tone: tone === "muted" ? undefined : tone }] : []),
    ],
    valueTone: tone === "muted" ? undefined : tone,
    scope: `${text("now")} · ${text("wholeCompany")}`,
  });

  return tiles;
}

const GRID = "grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4";

export function OverviewTiles({ overview, filters, periodLabel, dimmed }: {
  overview: Overview | undefined;
  filters: DashboardFilters;
  periodLabel: string;
  /** Another place or period is being read: these are the last one's figures. */
  dimmed?: boolean;
}) {
  const text = useDashboardText();
  if (!overview) {
    return (
      <div className={GRID} aria-busy="true" aria-label={text("loading")} data-testid="dashboard-tiles-loading">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="glass-card rounded p-4 sm:p-5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-4 h-8 w-16" />
            <Skeleton className="mt-4 h-3 w-full" />
            <Skeleton className="mt-2 h-3 w-2/3" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className={cn(GRID, "transition-opacity", dimmed && "opacity-50")} aria-busy={dimmed || undefined} data-testid="dashboard-tiles">
      {tileSpecs(overview, filters, text, periodLabel).map((tile) => (
        <Link
          key={tile.key}
          to={tile.to}
          data-testid={`tile-${tile.key}`}
          className="glass-card group flex min-w-0 flex-col rounded p-4 transition-colors duration-300 hover:border-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-5"
        >
          <span className="flex items-start gap-2">
            <tile.icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-primary" strokeWidth={1.5} aria-hidden />
            <span className="min-w-0 break-words text-xs leading-snug text-muted-foreground sm:text-sm">{tile.title}</span>
          </span>
          <span className="mt-3 flex min-w-0 items-baseline gap-1.5">
            <span
              className={cn(
                "min-w-0 break-words font-display lining-nums tabular-nums text-foreground",
                tile.key === "licence" ? "text-xl sm:text-2xl" : "text-3xl",
                tile.valueTone && TONE_TEXT[tile.valueTone],
              )}
              data-testid={`tile-${tile.key}-value`}
            >
              {tile.value}
            </span>
            {tile.of !== undefined && <span className="text-base text-muted-foreground tabular-nums">/ {tile.of}</span>}
          </span>
          <ul className="mt-3 space-y-1">
            {tile.lines.map((l) => (
              <li key={l.key} className={cn("flex items-start gap-2 text-xs leading-snug", TONE_TEXT[l.tone ?? "muted"])} data-tone={l.tone ?? "muted"}>
                <span aria-hidden className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", DOT[l.tone ?? "muted"])} />
                <span className="min-w-0 break-words">{l.text}</span>
              </li>
            ))}
          </ul>
          <span className="mt-auto block pt-3 text-10 uppercase leading-snug tracking-wide text-muted-foreground/80">{tile.scope}</span>
        </Link>
      ))}
    </div>
  );
}
