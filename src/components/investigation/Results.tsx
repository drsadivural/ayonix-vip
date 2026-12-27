/**
 * The results of a search, three ways: a list, a timeline (in time order, a
 * group per day), and per camera with the path across cameras. Results are
 * selected one by one or all at once, for a verdict, a case, or an export.
 */
import { useMemo } from "react";
import { ArrowRight, Check, Download, FolderPlus, HelpCircle, Info, Loader2, RotateCcw, X } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { InvestigationRow, ReviewStatus } from "./data";
import type { ReviewChoice } from "./dialogs";
import { ResultCard, type RowActions } from "./parts";
import { groupByCamera, groupByDay, movementPath } from "./present";
import { useInvestigationText } from "./strings";

export type View = "list" | "timeline" | "cameras";
const VIEWS: readonly View[] = ["list", "timeline", "cameras"];

export interface ResultsProps {
  rows: InvestigationRow[];
  /** How many the search found, before narrowing in the browser. */
  found: number;
  heading: string;
  /** Under the heading: how much a photo search could look at. */
  detail?: string | null;
  showPerson: boolean;
  numbers: Record<string, string>;
  view: View;
  onView: (view: View) => void;
  selected: Set<string>;
  onSelected: (next: Set<string>) => void;
  canReview: boolean;
  canCase: boolean;
  canExport: boolean;
  exporting: boolean;
  onOpen: (row: InvestigationRow) => void;
  onReview: (choice: ReviewChoice, eventIds: string[]) => void;
  onCase: () => void;
  onExport: () => void;
}

const tool = "inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded border border-border bg-card px-3 text-sm text-foreground transition-colors hover:bg-accent disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function Results(p: ResultsProps) {
  const text = useInvestigationText();
  const { rows, selected } = p;
  const chosen = useMemo(() => rows.filter((r) => selected.has(r.event_id)).map((r) => r.event_id), [rows, selected]);
  const all = rows.length > 0 && chosen.length === rows.length;

  const actionsFor = (row: InvestigationRow): RowActions => ({
    canReview: p.canReview,
    selected: selected.has(row.event_id),
    onSelect: (on) => {
      const next = new Set(selected);
      if (on) next.add(row.event_id);
      else next.delete(row.event_id);
      p.onSelected(next);
    },
    onOpen: () => p.onOpen(row),
    onReview: (status: ReviewStatus) => p.onReview(status, [row.event_id]),
  });
  const card = (row: InvestigationRow, lead?: string) => (
    <ResultCard key={row.event_id} row={row} numbers={p.numbers} actions={actionsFor(row)} showPerson={p.showPerson} lead={lead} />
  );

  return (
    <section className="space-y-4" data-testid="results" aria-label={p.heading}>
      <header className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-lg font-semibold text-foreground">{p.heading}</h2>
          <p className="text-sm text-muted-foreground" data-testid="result-count">
            {rows.length === p.found ? text("count", { n: p.found }) : text("shownOf", { shown: rows.length, n: p.found })}
          </p>
        </div>
        <p className="flex items-start gap-2 rounded border border-warning/30 bg-warning/10 p-3 text-sm text-foreground" data-testid="score-note">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-warning" strokeWidth={1.5} aria-hidden />
          {text("scoreNote")}
        </p>
        {p.detail && <p className="text-xs text-muted-foreground">{p.detail}</p>}
      </header>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-card/60 p-8 text-center text-sm text-muted-foreground" data-testid="no-results">
          {text(p.found ? "noResultsFiltered" : "noResults")}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <div role="tablist" aria-label={text("view.label")} className="inline-flex gap-1 rounded bg-muted p-1">
              {VIEWS.map((v) => (
                <button key={v} type="button" role="tab" aria-selected={p.view === v} onClick={() => p.onView(v)} data-testid={`view-${v}`}
                  className={cn("h-10 rounded px-3 text-sm transition-colors sm:h-9", p.view === v ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                  {text(`view.${v}`)}
                </button>
              ))}
            </div>
            <label className="inline-flex min-h-[2.5rem] cursor-pointer items-center gap-2 text-sm text-foreground">
              <Checkbox checked={all} data-testid="select-all"
                onCheckedChange={(on) => p.onSelected(on === true ? new Set(rows.map((r) => r.event_id)) : new Set())} />
              {text("selectAll")}
            </label>
            {p.canExport && (
              <button type="button" onClick={p.onExport} disabled={p.exporting} className={cn(tool, "ms-auto")} data-testid="export">
                {p.exporting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" strokeWidth={1.5} aria-hidden />}
                {text(p.exporting ? "exporting" : "export")} ({chosen.length || rows.length})
              </button>
            )}
          </div>

          {chosen.length > 0 && (
            <div className="sticky top-16 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-card p-2 shadow-md" data-testid="selection-bar">
              <span className="px-2 text-sm font-medium text-foreground">{text("selected", { n: chosen.length })}</span>
              {p.canReview && (
                <>
                  <button type="button" className={tool} onClick={() => p.onReview("confirmed", chosen)} data-testid="bulk-confirmed">
                    <Check className="h-4 w-4 text-success" aria-hidden />{text("confirm")}
                  </button>
                  <button type="button" className={tool} onClick={() => p.onReview("rejected", chosen)} data-testid="bulk-rejected">
                    <X className="h-4 w-4 text-destructive" aria-hidden />{text("reject")}
                  </button>
                  <button type="button" className={tool} onClick={() => p.onReview("unsure", chosen)} data-testid="bulk-unsure">
                    <HelpCircle className="h-4 w-4 text-warning" aria-hidden />{text("unsure")}
                  </button>
                  <button type="button" className={tool} onClick={() => p.onReview("withdraw", chosen)} data-testid="bulk-withdraw">
                    <RotateCcw className="h-4 w-4" strokeWidth={1.5} aria-hidden />{text("withdraw")}
                  </button>
                </>
              )}
              {p.canCase && (
                <button type="button" className={tool} onClick={p.onCase} data-testid="add-to-case">
                  <FolderPlus className="h-4 w-4" strokeWidth={1.5} aria-hidden />{text("addToCase")}
                </button>
              )}
              <button type="button" onClick={() => p.onSelected(new Set())}
                className="ms-auto inline-flex h-10 items-center rounded px-3 text-sm text-muted-foreground hover:bg-accent hover:text-foreground">
                {text("clearSelection")}
              </button>
            </div>
          )}

          {p.view === "list" && <div className="grid gap-3 xl:grid-cols-2" data-testid="list-view">{rows.map((r) => card(r))}</div>}

          {p.view === "timeline" && (
            <div className="space-y-6" data-testid="timeline-view">
              {groupByDay(rows).map((g) => (
                <section key={g.day} data-testid="day-group">
                  <h3 className="mb-3 flex items-baseline gap-3 text-sm font-semibold text-foreground">
                    {text.day(g.day)}
                    <span className="text-xs font-normal text-muted-foreground">{text("sightings", { n: g.rows.length })}</span>
                  </h3>
                  <ol className="space-y-3 border-s-2 border-border ps-4">
                    {g.rows.map((r) => (
                      <li key={r.event_id} className="relative">
                        <span aria-hidden className="absolute -start-[1.4rem] top-5 h-2.5 w-2.5 rounded-full border-2 border-card bg-primary" />
                        {card(r, text.time(r.created_at))}
                      </li>
                    ))}
                  </ol>
                </section>
              ))}
            </div>
          )}

          {p.view === "cameras" && (
            <div className="space-y-5" data-testid="camera-view">
              <section className="rounded-lg border border-border bg-card p-4">
                <h3 className="mb-3 text-sm font-semibold text-foreground">{text("movement")}</h3>
                <ol className="flex flex-wrap items-center gap-x-2 gap-y-2" data-testid="movement-path">
                  {movementPath(rows).map((s, i) => (
                    <li key={`${s.from}-${i}`} className="inline-flex items-center gap-2">
                      {i > 0 && <ArrowRight className="h-4 w-4 text-muted-foreground rtl:rotate-180" strokeWidth={1.5} aria-hidden />}
                      <span className="rounded border border-border bg-background px-2.5 py-1.5 text-sm text-foreground">
                        <span className="font-medium">{s.camera_name ?? text("noCamera")}</span>
                        <span className="ms-2 text-xs text-muted-foreground">{text.when(s.from)}{s.count > 1 ? ` · ${text("sightings", { n: s.count })}` : ""}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              </section>
              {groupByCamera(rows).map((g) => (
                <section key={g.key} data-testid="camera-group">
                  <h3 className="mb-1 flex flex-wrap items-baseline gap-x-3 text-sm font-semibold text-foreground">
                    {g.camera_name ?? text("noCamera")}
                    <span className="text-xs font-normal text-muted-foreground">
                      {[g.site_name, g.floor_name].filter(Boolean).join(" · ") || text("noPlace")} · {text("sightings", { n: g.rows.length })}
                    </span>
                  </h3>
                  <p className="mb-3 text-xs text-muted-foreground">
                    {text("firstSeen")}: {text.when(g.first)} · {text("lastSeen")}: {text.when(g.last)}
                  </p>
                  <div className="grid gap-3 xl:grid-cols-2">{g.rows.map((r) => card(r))}</div>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
