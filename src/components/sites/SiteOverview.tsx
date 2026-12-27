/**
 * A site without a plan: its cameras that have a position, drawn relative to
 * the site and to each other, north up. Drawn here from the numbers alone: no
 * map tiles and no outside service, so it works with no internet.
 */
import { useMemo } from "react";
import { Empty } from "./parts";
import type { Indicators, MapCamera, SiteRow } from "./data";
import { STATUS_TONE, scaleBar, scatter, statusOf } from "./present";
import { useSitesText } from "./strings";

// Small enough a box that a marker is still a finger wide on a phone.
const W = 480;
const H = 340;
/** Under the drawing: the scale and which way is north, clear of the cameras' names. */
const STRIP = 34;

export function SiteOverview({ site, cameras, indicators, selectedId, onSelect }: {
  site: SiteRow;
  /** The site's cameras. */
  cameras: MapCamera[];
  indicators: Indicators | undefined;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const text = useSitesText();
  const located = useMemo(() => cameras.filter((c) => c.geo_lat !== null && c.geo_lng !== null), [cameras]);
  const hasSite = site.geo_lat !== null && site.geo_lng !== null;
  const drawn = useMemo(() => {
    if (!hasSite) return null;
    const points = [{ id: "site", lat: site.geo_lat!, lng: site.geo_lng! }, ...located.map((c) => ({ id: c.id, lat: c.geo_lat!, lng: c.geo_lng! }))];
    return scatter(points, W, H, 56);
  }, [hasSite, site.geo_lat, site.geo_lng, located]);

  if (!hasSite || !drawn) return <Empty>{text("overviewNoGeo")}</Empty>;

  const at = (id: string) => drawn.plotted.find((p) => p.id === id)!;
  const sitePoint = at("site");
  const bar = scaleBar(drawn.metresAcross);
  const barPx = bar > 0 ? (bar / drawn.metresAcross) * (W - 112) : 0;

  return (
    <div className="space-y-2" data-testid="site-overview">
      <p className="text-xs text-muted-foreground">{text("overviewHint")}</p>
      <svg
        viewBox={`0 0 ${W} ${H + STRIP}`}
        role="group"
        aria-label={text("overviewLabel", { name: site.name })}
        direction="ltr"
        className="h-auto w-full max-w-2xl rounded-xl border border-border bg-muted/40"
      >
        <defs>
          <pattern id="site-overview-grid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M 40 0 L 0 0 0 40" fill="none" stroke="hsl(var(--border))" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width={W} height={H} fill="url(#site-overview-grid)" />
        <rect y={H} width={W} height={STRIP} className="fill-card" />
        <path d={`M 0 ${H} H ${W}`} stroke="hsl(var(--border))" />

        {/* North, and how far things are. */}
        <g transform={`translate(${W - 44} ${H + STRIP / 2})`} className="text-muted-foreground" fill="currentColor">
          <path d="M 0 -10 L 6 8 L 0 4 L -6 8 Z" />
          <text x="12" y="5" fontSize="12">{text("north")}</text>
        </g>
        {bar > 0 && (
          <g transform={`translate(20 ${H + STRIP / 2 + 5})`} className="text-muted-foreground" stroke="currentColor" fill="currentColor">
            <path d={`M 0 -6 V 0 H ${barPx} V -6`} fill="none" strokeWidth="1.5" />
            <text x={barPx + 8} y="0" fontSize="12" stroke="none">{text.distance(bar)}</text>
          </g>
        )}

        {/* The site itself: a diamond. */}
        <g transform={`translate(${sitePoint.x} ${sitePoint.y})`}>
          <path d="M 0 -9 L 9 0 L 0 9 L -9 0 Z" fill="hsl(var(--primary))" stroke="white" strokeWidth="2" />
          <text y="-15" textAnchor="middle" fontSize="13" className="fill-foreground" fontWeight="600">{site.name}</text>
        </g>

        {located.map((c) => {
          const p = at(c.id);
          const s = statusOf(c.status);
          const on = selectedId === c.id;
          const alerts = indicators?.alerts[c.id] ?? 0;
          const incidents = indicators?.incidents[c.id] ?? 0;
          return (
            <g
              key={c.id}
              transform={`translate(${p.x} ${p.y})`}
              role="button"
              tabIndex={0}
              aria-pressed={on}
              aria-label={text("markerLabel", { name: c.name, status: text(`status.${s}`) })}
              data-testid={`geo-${c.name}`}
              data-status={s}
              onClick={() => onSelect(c.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(c.id);
                }
              }}
              className="cursor-pointer focus:outline-none [&:focus-visible>circle.ring]:opacity-100"
            >
              <circle r="30" fill="transparent" />
              <circle className="ring" r="16" fill="none" stroke="hsl(var(--primary))" strokeWidth="2.5" opacity={on ? 1 : 0} />
              <circle r="10" fill={STATUS_TONE[s].fill} stroke="white" strokeWidth="2" />
              {alerts > 0 && <circle cx="10" cy="-10" r="5" fill="hsl(var(--destructive))" stroke="white" strokeWidth="1.5" />}
              {incidents > 0 && <circle cx={alerts > 0 ? -10 : 10} cy="-10" r="5" fill="hsl(var(--warning))" stroke="white" strokeWidth="1.5" />}
              <text y="28" textAnchor="middle" fontSize="13" className="fill-foreground">{c.name}</text>
            </g>
          );
        })}
      </svg>
      {located.length === 0 && <p className="text-xs text-muted-foreground">{text("overviewNoCameras")}</p>}
    </div>
  );
}
