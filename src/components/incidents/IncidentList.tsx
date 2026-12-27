import { Bell, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, FileDigit, Layers, Loader2, MapPin, ScanFace, Search, UserRound, X } from "lucide-react";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DateRangeFilter } from "@/components/dates/DateRangeFilter";
import type { DayRange } from "@/lib/dateRange";
import { cn } from "@/lib/utils";
import type { IncidentAssignee, IncidentListRow, IncidentPriority, IncidentStatus } from "./data";
import { PRIORITIES, STATUSES } from "./present";
import { PriorityBadge, StatusBadge } from "./parts";
import { useIncidentsText } from "./strings";

export interface IncidentListProps {
  rows: IncidentListRow[];
  loading: boolean;
  fetching: boolean;
  error: string | null;
  page: number;
  hasMore: boolean;
  onPage: (page: number) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  search: string;
  onSearch: (q: string) => void;
  statuses: IncidentStatus[];
  onStatuses: (s: IncidentStatus[]) => void;
  priority: IncidentPriority | null;
  onPriority: (p: IncidentPriority | null) => void;
  siteId: string | null;
  onSite: (id: string | null) => void;
  sites: { id: string; name: string }[];
  assigneeId: string | null;
  onAssignee: (id: string | null) => void;
  assignees: IncidentAssignee[];
  days: DayRange | null;
  onDays: (r: DayRange | null) => void;
  filtered: boolean;
  onClearFilters: () => void;
}

/** The list: search and filters, the incidents newest first, and the pages. */
export function IncidentList(p: IncidentListProps) {
  const text = useIncidentsText();
  const statusLabel =
    p.statuses.length === 0 ? text("allStatuses")
    : p.statuses.length === 1 ? text(`status.${p.statuses[0]}`)
    : text("statusCount", { n: p.statuses.length });
  const toggle = (s: IncidentStatus, on: boolean) =>
    p.onStatuses(STATUSES.filter((x) => (x === s ? on : p.statuses.includes(x))));

  return (
    <section data-testid="incident-list" aria-labelledby="incident-list-title" className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <div className="flex items-center gap-3 border-b border-border/60 bg-muted/40 px-4 py-4 sm:px-6">
        <Layers className="h-6 w-6 shrink-0 text-foreground" strokeWidth={1.5} aria-hidden />
        <h2 id="incident-list-title" className="text-lg font-display text-foreground">{text("list")}</h2>
        {p.fetching && !p.loading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />}
      </div>

      <div className="space-y-4 p-4 sm:p-5">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto]">
          <div className="relative col-span-2 lg:col-span-full">
            <Search className="pointer-events-none absolute start-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            <input
              type="search"
              aria-label={text("search")}
              placeholder={text("search")}
              value={p.search}
              onChange={(e) => p.onSearch(e.target.value)}
              className="h-10 w-full rounded border border-border bg-card pe-10 ps-10 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 [&::-webkit-search-cancel-button]:appearance-none"
            />
            {p.search && (
              <button
                type="button"
                aria-label={text("clearSearch")}
                onClick={() => p.onSearch("")}
                className="absolute end-1 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            )}
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={text("statusFilter")}
              data-testid="incident-status-filter"
              className="flex h-10 w-full items-center justify-between gap-2 rounded border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="truncate">{statusLabel}</span>
              <ChevronDown className="h-4 w-4 shrink-0 opacity-50" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-[14rem]">
              {STATUSES.map((s) => (
                <DropdownMenuCheckboxItem
                  key={s}
                  checked={p.statuses.includes(s)}
                  onCheckedChange={(on) => toggle(s, !!on)}
                  onSelect={(e) => e.preventDefault()}
                  className="min-h-10"
                >
                  {text(`status.${s}`)}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <Select value={p.priority ?? "all"} onValueChange={(v) => p.onPriority(v === "all" ? null : (v as IncidentPriority))}>
            <SelectTrigger aria-label={text("priority")} className="h-10 w-full rounded text-sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{text("allPriorities")}</SelectItem>
              {PRIORITIES.map((s) => <SelectItem key={s} value={s}>{text(`priority.${s}`)}</SelectItem>)}
            </SelectContent>
          </Select>

          <Select value={p.siteId ?? "all"} onValueChange={(v) => p.onSite(v === "all" ? null : v)}>
            <SelectTrigger aria-label={text("site")} className="h-10 w-full rounded text-sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{text("allSites")}</SelectItem>
              {p.sites.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
            </SelectContent>
          </Select>

          <Select value={p.assigneeId ?? "all"} onValueChange={(v) => p.onAssignee(v === "all" ? null : v)}>
            <SelectTrigger aria-label={text("assignee")} className="h-10 w-full rounded text-sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{text("anyAssignee")}</SelectItem>
              {p.assignees.map((a) => <SelectItem key={a.user_id} value={a.user_id}>{a.name}</SelectItem>)}
            </SelectContent>
          </Select>

          <div className="col-span-2 lg:col-span-1"><DateRangeFilter value={p.days} onChange={p.onDays} /></div>
        </div>

        {p.filtered && (
          <button type="button" onClick={p.onClearFilters} className="inline-flex min-h-10 items-center gap-1.5 rounded px-2 text-xs text-primary hover:bg-primary/5">
            <X className="h-3.5 w-3.5" aria-hidden />
            {text("clearFilters")}
          </button>
        )}

        <Rows {...p} />
      </div>
    </section>
  );
}

function Rows(p: IncidentListProps) {
  const text = useIncidentsText();
  if (p.loading) {
    return (
      <p className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        {text("loading")}
      </p>
    );
  }
  if (p.error) {
    return <p role="alert" className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">{text("loadError", { error: p.error })}</p>;
  }
  if (!p.rows.length && p.page === 0) {
    return (
      <div data-testid="incident-empty" className="rounded-xl border border-dashed border-border px-6 py-12 text-center">
        {p.filtered ? (
          <p className="text-sm text-foreground">{text("emptyFiltered")}</p>
        ) : (
          <>
            <p className="text-sm font-medium text-foreground">{text("emptyTitle")}</p>
            <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">{text("emptyText")}</p>
          </>
        )}
      </div>
    );
  }
  const count = (n: number) => Number(n).toLocaleString(text.locale);
  return (
    <div>
      <ul className="divide-y divide-border/70" aria-label={text("list")}>
        {p.rows.map((r) => {
          const selected = r.id === p.selectedId;
          const place = [r.site_name, r.camera_name].filter(Boolean).join(" · ");
          return (
            <li key={r.id} className="py-1.5">
              <button
                type="button"
                onClick={() => p.onSelect(r.id)}
                aria-current={selected ? "true" : undefined}
                data-testid={`incident-row-${r.id}`}
                className={cn(
                  "group flex w-full items-center gap-3 rounded-xl border p-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected ? "border-primary bg-primary/5 shadow-sm" : "border-transparent hover:bg-accent/40",
                )}
              >
                <span className="min-w-0 flex-1 space-y-1.5">
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-mono text-xs tabular-nums text-muted-foreground" dir="ltr">{r.number}</span>
                    <span className="flex flex-wrap gap-1.5">
                      <PriorityBadge priority={r.priority} />
                      <StatusBadge status={r.status} />
                    </span>
                  </span>
                  <span className="line-clamp-2 break-words text-sm font-medium leading-snug text-foreground">{r.title}</span>
                  <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <CalendarDays className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden />
                      {text.when(r.created_at)}
                    </span>
                    {place && (
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <MapPin className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden />
                        <span className="truncate">{place}</span>
                      </span>
                    )}
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <UserRound className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden />
                      <span className="truncate">{r.assigned_name || text("unassigned")}</span>
                    </span>
                    <span className="inline-flex items-center gap-3 tabular-nums">
                      <span className="inline-flex items-center gap-1" title={text("linkedEvents")}>
                        <ScanFace className="h-4 w-4" strokeWidth={1.75} aria-hidden />
                        <span className="sr-only">{text("linkedEvents")}</span>{count(r.events)}
                      </span>
                      <span className="inline-flex items-center gap-1" title={text("linkedAlerts")}>
                        <Bell className="h-4 w-4" strokeWidth={1.75} aria-hidden />
                        <span className="sr-only">{text("linkedAlerts")}</span>{count(r.alerts)}
                      </span>
                      <span className="inline-flex items-center gap-1" title={text("evidenceFiles")}>
                        <FileDigit className="h-4 w-4" strokeWidth={1.75} aria-hidden />
                        <span className="sr-only">{text("evidenceFiles")}</span>{count(r.evidence)}
                      </span>
                    </span>
                  </span>
                </span>
                <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground rtl:rotate-180" strokeWidth={1.75} aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      {(p.page > 0 || p.hasMore) && (
        <nav aria-label={text("list")} className="flex items-center justify-between gap-3 border-t border-border/70 pt-3">
          <button
            type="button"
            onClick={() => p.onPage(p.page - 1)}
            disabled={p.page === 0}
            className="inline-flex h-10 items-center gap-1.5 rounded border border-border px-3 text-sm text-foreground hover:bg-accent/50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
            {text("previous")}
          </button>
          <span data-testid="incident-page" className="text-xs tabular-nums text-muted-foreground">{text("page", { n: (p.page + 1).toLocaleString(text.locale) })}</span>
          <button
            type="button"
            onClick={() => p.onPage(p.page + 1)}
            disabled={!p.hasMore}
            className="inline-flex h-10 items-center gap-1.5 rounded border border-border px-3 text-sm text-foreground hover:bg-accent/50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {text("next")}
            <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden />
          </button>
        </nav>
      )}
    </div>
  );
}
