import { CalendarDays, ChevronRight, Layers, Loader2, Search, Video, X } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { AlertRow, AlertSeverity, AlertStatus, AlertSummary } from "./data";
import { alertPlace, alertTitle, isMatch } from "./present";
import { AlertPicture, SeverityBadge, StatusBadge } from "./parts";
import { useAlertsText, type AlertsTextKey } from "./strings";

const SEVERITIES: AlertSeverity[] = ["critical", "high", "medium", "low"];
const TABS: { status: AlertStatus | null; label: AlertsTextKey; count: (s: AlertSummary) => number }[] = [
  { status: null, label: "tab.all", count: (s) => s.total },
  { status: "open", label: "tab.open", count: (s) => s.open },
  { status: "under_review", label: "tab.review", count: (s) => s.under_review },
  { status: "resolved", label: "tab.resolved", count: (s) => s.resolved },
];

export interface InboxProps {
  alerts: AlertRow[];
  summary: AlertSummary | undefined;
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  search: string;
  onSearch: (q: string) => void;
  severity: AlertSeverity | null;
  onSeverity: (s: AlertSeverity | null) => void;
  cameraId: string | null;
  onCamera: (id: string | null) => void;
  cameras: { id: string; name: string }[];
  tab: AlertStatus | null;
  onTab: (t: AlertStatus | null) => void;
  filtered: boolean;
  onClearFilters: () => void;
}

/** The design's inbox: search and filters, a tab per state, and the alerts. */
export function AlertInbox(p: InboxProps) {
  const text = useAlertsText();
  return (
    <section data-testid="alert-inbox" aria-labelledby="alert-inbox-title" className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <div className="flex items-center gap-3 border-b border-border/60 bg-muted/40 px-6 py-4">
        <Layers className="h-6 w-6 shrink-0 text-foreground" strokeWidth={1.5} aria-hidden />
        <h2 id="alert-inbox-title" className="text-lg font-display text-foreground">{text("inbox")}</h2>
      </div>

      <div className="space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap gap-3">
          <div className="relative min-w-[12rem] flex-1">
            <Search className="pointer-events-none absolute start-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            <input
              type="search"
              aria-label={text("search")}
              placeholder={text("search")}
              value={p.search}
              onChange={(e) => p.onSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && p.search) {
                  e.preventDefault();
                  p.onSearch("");
                }
              }}
              className="h-10 w-full rounded border border-border bg-card pe-10 ps-10 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 [&::-webkit-search-cancel-button]:appearance-none"
            />
            {p.search && (
              <button
                type="button"
                aria-label={text("clearFilters")}
                onClick={() => p.onSearch("")}
                className="absolute end-2.5 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            )}
          </div>
          <Select value={p.severity ?? "all"} onValueChange={(v) => p.onSeverity(v === "all" ? null : (v as AlertSeverity))}>
            <SelectTrigger aria-label={text("allSeverities")} className="h-10 w-full rounded text-sm sm:w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{text("allSeverities")}</SelectItem>
              {SEVERITIES.map((s) => (
                <SelectItem key={s} value={s}>{text(`severity.${s}`)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={p.cameraId ?? "all"} onValueChange={(v) => p.onCamera(v === "all" ? null : v)}>
            <SelectTrigger aria-label={text("allCameras")} className="h-10 w-full rounded text-sm sm:w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{text("allCameras")}</SelectItem>
              {p.cameras.map((c) => (
                <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div role="tablist" aria-label={text("inbox")} className="flex flex-wrap gap-1 rounded-xl border border-border p-1">
          {TABS.map((t) => {
            const active = p.tab === t.status;
            return (
              <button
                key={t.label}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`alert-tab-${t.status ?? "all"}`}
                onClick={() => p.onTab(t.status)}
                className={cn(
                  "flex-auto whitespace-nowrap rounded border px-3 py-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active ? "border-primary bg-primary/10 font-semibold text-primary" : "border-transparent text-foreground hover:bg-accent/50",
                )}
              >
                {text(t.label)} ({p.summary ? t.count(p.summary).toLocaleString(text.locale) : "–"})
              </button>
            );
          })}
        </div>

        <InboxList {...p} />
      </div>
    </section>
  );
}

function InboxList(p: InboxProps) {
  const text = useAlertsText();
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
  if (!p.alerts.length) {
    return (
      <div data-testid="alert-empty" className="rounded-xl border border-dashed border-border px-6 py-12 text-center">
        {p.filtered ? (
          <>
            <p className="text-sm text-foreground">{text("emptyFiltered")}</p>
            <button type="button" onClick={p.onClearFilters} className="mt-3 text-xs text-primary hover:underline">
              {text("clearFilters")}
            </button>
          </>
        ) : (
          <>
            <p className="text-sm font-medium text-foreground">{text("emptyTitle")}</p>
            <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">{text("emptyText")}</p>
          </>
        )}
      </div>
    );
  }
  return (
    <div>
      <ul className="divide-y divide-border/70" aria-label={text("inbox")}>
        {p.alerts.map((a) => {
          const selected = a.id === p.selectedId;
          const place = alertPlace(a);
          return (
            <li key={a.id} className="py-1.5">
              <button
                type="button"
                onClick={() => p.onSelect(a.id)}
                aria-current={selected ? "true" : undefined}
                data-testid={`alert-row-${a.id}`}
                className={cn(
                  "group flex w-full items-center gap-4 rounded-xl border p-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected ? "border-primary bg-primary/5 shadow-sm" : "border-transparent hover:bg-accent/40",
                )}
              >
                <AlertPicture alert={a} className="h-16 w-20 shrink-0 sm:h-[72px] sm:w-28" />
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="line-clamp-2 text-sm font-medium leading-snug text-foreground">{alertTitle(a, text)}</span>
                  {place && (
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Video className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden />
                      <span className="truncate">{place}</span>
                    </span>
                  )}
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <CalendarDays className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden />
                    <span className="truncate">
                      {text.when(a.created_at)}
                      {isMatch(a.kind) && a.occurrences > 1 && (
                        <span data-testid={`alert-count-${a.id}`}> · {text("seenCount", { n: a.occurrences.toLocaleString(text.locale) })}</span>
                      )}
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-1.5 pt-0.5 sm:hidden">
                    <SeverityBadge severity={a.severity} />
                    <StatusBadge alert={a} />
                  </span>
                </span>
                <span className="hidden shrink-0 flex-col items-end gap-1.5 sm:flex">
                  <SeverityBadge severity={a.severity} />
                  <StatusBadge alert={a} />
                </span>
                <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground rtl:rotate-180" strokeWidth={1.75} aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      {p.hasMore && (
        <div className="pt-2 text-center">
          <button
            type="button"
            onClick={p.onLoadMore}
            disabled={p.loadingMore}
            className="inline-flex items-center gap-2 rounded px-4 py-2 text-xs text-primary hover:bg-primary/5 disabled:opacity-60"
          >
            {p.loadingMore && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {text("loadMore")}
          </button>
        </div>
      )}
    </div>
  );
}
