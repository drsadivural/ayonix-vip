/**
 * Where and when the dashboard's figures are for: site, then its buildings,
 * then a building's floors; a camera group; and the period. The choice lives
 * in the address (the page reads it from there), so a view can be shared and
 * survives a reload. A company with no sites is not shown site filters.
 */
import { RotateCcw } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DateRangeFilter } from "@/components/dates/DateRangeFilter";
import type { Places } from "./data";
import { NO_FILTERS, PERIODS, hasPlace, periodDays, type DashboardFilters, type Period } from "./present";
import { useDashboardText } from "./strings";

const ALL = "all";

function Pick({ label, value, all, options, onChange, testId }: {
  label: string;
  value: string | null;
  all: string;
  options: { id: string; name: string }[];
  onChange: (id: string | null) => void;
  testId: string;
}) {
  return (
    <Select value={value ?? ALL} onValueChange={(v) => onChange(v === ALL ? null : v)}>
      <SelectTrigger aria-label={label} data-testid={testId} className="h-10 w-full min-w-0 bg-card text-start sm:w-52">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{all}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function FilterBar({ filters, places, onChange, covered }: {
  filters: DashboardFilters;
  places: Places | undefined;
  onChange: (next: DashboardFilters) => void;
  /** The period the figures shown were counted for, once known. */
  covered: { since: string; until: string } | null;
}) {
  const text = useDashboardText();
  const sites = places?.sites ?? [];
  const buildings = (places?.buildings ?? []).filter((b) => b.site_id === filters.site);
  const floors = (places?.floors ?? []).filter((f) => f.building_id === filters.building);
  const groups = places?.groups ?? [];
  const changed = hasPlace(filters) || filters.period !== NO_FILTERS.period;

  const setPeriod = (period: Period) => {
    if (period !== "custom") return onChange({ ...filters, period, from: null, to: null });
    // Starts from the days being looked at, to adjust from there.
    const days = filters.from && filters.to ? { from: filters.from, to: filters.to } : periodDays(filters.period);
    onChange({ ...filters, period, ...days });
  };

  return (
    <section aria-label={text("filters")} data-testid="dashboard-filters" className="glass-card rounded p-3">
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        {sites.length > 0 && (
          <Pick label={text("site")} testId="filter-site" value={filters.site} all={text("allSites")} options={sites}
            onChange={(site) => onChange({ ...filters, site, building: null, floor: null })} />
        )}
        {filters.site && buildings.length > 0 && (
          <Pick label={text("building")} testId="filter-building" value={filters.building} all={text("allBuildings")} options={buildings}
            onChange={(building) => onChange({ ...filters, building, floor: null })} />
        )}
        {filters.building && floors.length > 0 && (
          <Pick label={text("floor")} testId="filter-floor" value={filters.floor} all={text("allFloors")} options={floors}
            onChange={(floor) => onChange({ ...filters, floor })} />
        )}
        {groups.length > 0 && (
          <Pick label={text("group")} testId="filter-group" value={filters.group} all={text("allGroups")} options={groups}
            onChange={(group) => onChange({ ...filters, group })} />
        )}
        <Select value={filters.period} onValueChange={(v) => setPeriod(v as Period)}>
          <SelectTrigger aria-label={text("period")} data-testid="filter-period" className="h-10 w-full min-w-0 bg-card text-start sm:w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIODS.map((p) => (
              <SelectItem key={p} value={p}>{text(`period.${p}`)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {filters.period === "custom" && filters.from && filters.to && (
          <div className="col-span-2 min-w-0 sm:col-auto">
            <DateRangeFilter
              label={text("dates")}
              value={{ from: filters.from, to: filters.to }}
              onChange={(r) => (r ? onChange({ ...filters, period: "custom", from: r.from, to: r.to }) : setPeriod(NO_FILTERS.period))}
            />
          </div>
        )}
        {changed && (
          <button
            type="button"
            onClick={() => onChange(NO_FILTERS)}
            data-testid="filter-reset"
            className="col-span-2 inline-flex h-10 items-center justify-center gap-2 rounded px-3 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:col-auto"
          >
            <RotateCcw className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            {text("reset")}
          </button>
        )}
      </div>
      {covered && (
        <p className="mt-2 px-1 text-xs text-muted-foreground tabular-nums" data-testid="dashboard-covered">
          {text("showing", { from: text.moment(covered.since), to: text.moment(covered.until) })}
        </p>
      )}
    </section>
  );
}
