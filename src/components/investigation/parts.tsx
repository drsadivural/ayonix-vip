/** Small pieces of the Investigation page: the verdict badge, a result's facts, and a result as a card. */
import { Link } from "react-router-dom";
import { Camera, Check, FolderOpen, HelpCircle, MapPin, X } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { EventThumb } from "@/components/events/EventThumb";
import { cn } from "@/lib/utils";
import type { InvestigationRow, ReviewStatus } from "./data";
import { VERDICT_TONE, formatScore, placeOf, thumbOf, verdictOf } from "./present";
import { useInvestigationText } from "./strings";

export function VerdictBadge({ row, className }: { row: Pick<InvestigationRow, "review_status">; className?: string }) {
  const text = useInvestigationText();
  const verdict = verdictOf(row);
  return (
    <span data-testid="verdict" data-verdict={verdict}
      className={cn("inline-flex items-center whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium", VERDICT_TONE[verdict], className)}>
      {text(`verdict.${verdict}`)}
    </span>
  );
}

/** The score, as a number with its name: never a percentage, never "confidence". */
export function Score({ row, className }: { row: Pick<InvestigationRow, "similarity">; className?: string }) {
  const text = useInvestigationText();
  return (
    <span className={cn("inline-flex items-baseline gap-1.5 text-xs text-muted-foreground", className)}>
      {text("similarity")}
      <span className="font-mono text-sm font-semibold tabular-nums text-foreground" data-testid="score">{formatScore(row.similarity)}</span>
    </span>
  );
}

/** The cases a result is in, each a link to it. */
export function CaseLinks({ row, numbers }: { row: Pick<InvestigationRow, "incident_ids">; numbers: Record<string, string> }) {
  const text = useInvestigationText();
  if (!row.incident_ids.length) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-testid="case-links">
      <FolderOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
      {text("inCase")}
      {row.incident_ids.map((id) => (
        <Link key={id} to={`/incidents?incident=${id}`} className="font-medium text-primary underline-offset-2 hover:underline">
          {numbers[id] ?? id.slice(0, 8)}
        </Link>
      ))}
    </span>
  );
}

export interface RowActions {
  canReview: boolean;
  selected: boolean;
  onSelect: (checked: boolean) => void;
  onOpen: () => void;
  onReview: (status: ReviewStatus) => void;
}

const REVIEW_BUTTONS: { status: ReviewStatus; key: "confirm" | "reject" | "unsure"; icon: typeof Check; tone: string }[] = [
  { status: "confirmed", key: "confirm", icon: Check, tone: "hover:border-success/50 hover:bg-success/10 hover:text-success" },
  { status: "rejected", key: "reject", icon: X, tone: "hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive" },
  { status: "unsure", key: "unsure", icon: HelpCircle, tone: "hover:border-warning/50 hover:bg-warning/10 hover:text-warning" },
];

/** Confirm, reject, inconclusive: for one result. */
export function ReviewButtons({ onReview, current, className }: { onReview: (s: ReviewStatus) => void; current?: ReviewStatus | null; className?: string }) {
  const text = useInvestigationText();
  return (
    <div className={cn("flex flex-wrap gap-2", className)}>
      {REVIEW_BUTTONS.map(({ status, key, icon: Icon, tone }) => (
        <button key={status} type="button" onClick={() => onReview(status)} aria-pressed={current === status} data-testid={`review-${status}`}
          className={cn(
            "inline-flex h-10 items-center gap-1.5 rounded border border-border bg-card px-3 text-sm text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            tone, current === status && "border-primary/50 bg-accent",
          )}>
          <Icon className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          {text(key)}
        </button>
      ))}
    </div>
  );
}

/**
 * One result: the event's photo, where and when, the similarity score, the
 * image quality, how it was found, what a person has said about it, and the
 * cases it is in.
 */
export function ResultCard({ row, numbers, actions, showPerson, lead }: {
  row: InvestigationRow;
  numbers: Record<string, string>;
  actions: RowActions;
  /** Name who the event itself recorded (a photo search finds events of anyone). */
  showPerson: boolean;
  /** What stands before the camera: the time, in the timeline. */
  lead?: string;
}) {
  const text = useInvestigationText();
  const place = placeOf(row);
  return (
    <article data-testid="result" data-event={row.event_id}
      className={cn("rounded-lg border bg-card p-3 shadow-sm transition-colors sm:p-4", actions.selected ? "border-primary/60 bg-primary/[0.03]" : "border-border")}>
      <div className="flex items-start gap-3">
        <label className="-m-2 grid h-10 w-10 shrink-0 cursor-pointer place-items-center">
          <Checkbox checked={actions.selected} onCheckedChange={(c) => actions.onSelect(c === true)} aria-label={text("selectOne")} />
        </label>
        <button type="button" onClick={actions.onOpen} aria-label={text("step.evidence")}
          className="shrink-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <EventThumb event={thumbOf(row)} className="h-16 w-16 sm:h-20 sm:w-20" />
        </button>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className="min-w-0 truncate text-sm font-medium text-foreground">
              {lead && <span className="me-2 font-mono text-xs tabular-nums text-muted-foreground">{lead}</span>}
              <Camera className="me-1.5 inline h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.5} aria-hidden />
              {row.camera_name ?? text("noCamera")}
            </p>
            <VerdictBadge row={row} />
          </div>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <MapPin className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              {place || text("noPlace")}
            </span>
            <time dateTime={row.created_at}>{text.when(row.created_at)}</time>
          </p>
          <p className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
            <Score row={row} />
            {row.quality !== null && (
              <span className="text-xs text-muted-foreground">
                {text("quality")} <span className="font-mono tabular-nums text-foreground">{row.quality.toFixed(2)}</span>
              </span>
            )}
            <span className="text-xs text-muted-foreground">{text(`via.${row.via}`)}</span>
          </p>
          {showPerson && (
            <p className="text-xs text-muted-foreground">
              {text("recordedAs")}: <span className="text-foreground">{row.person_name ?? text("unknownPerson")}</span>
              {row.on_watchlist && <span className="ms-2 rounded bg-destructive/10 px-1.5 py-0.5 text-destructive">{text("watchlist")}</span>}
            </p>
          )}
          {row.review_status && (
            <p className="text-xs text-muted-foreground" data-testid="reviewed-by">
              {text(`verdict.${row.review_status}`)} {text("reviewedBy", { name: row.reviewed_by ?? "—", time: row.reviewed_at ? text.when(row.reviewed_at) : "—" })}
              {row.review_note && <span className="mt-0.5 block text-foreground">{text("note")}: {row.review_note}</span>}
            </p>
          )}
          <CaseLinks row={row} numbers={numbers} />
        </div>
      </div>
      {actions.canReview && <ReviewButtons onReview={actions.onReview} current={row.review_status} className="mt-3 ps-11" />}
    </article>
  );
}
