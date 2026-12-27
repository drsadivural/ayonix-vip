/** What is done with results: looking at one closely (the evidence), a person's verdict, and adding to a case. */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ImageOff, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";
import { useStoredPhoto } from "@/lib/eventPhotos";
import { cn } from "@/lib/utils";
import {
  createIncident, linkToIncident, setReview, useOpenIncidents, useTenantId,
  type IncidentOption, type InvestigationRow, type ReviewStatus,
} from "./data";
import { CaseLinks, ReviewButtons, Score, VerdictBadge } from "./parts";
import { placeOf, thumbOf } from "./present";
import { useInvestigationText, type InvestigationTextKey } from "./strings";

const field = "w-full rounded border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const primary = "inline-flex h-10 items-center justify-center gap-2 rounded bg-primary px-4 text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50";
const quiet = "inline-flex h-10 items-center justify-center rounded border border-border px-4 text-sm text-foreground hover:bg-accent disabled:opacity-50";

/** What is being decided: a verdict, or taking one back. */
export type ReviewChoice = ReviewStatus | "withdraw";

export function ReviewDialog({ choice, eventIds, onClose, onDone }: {
  choice: ReviewChoice | null;
  eventIds: string[];
  onClose: () => void;
  onDone: (result: { done: number; failed: string[] }) => void;
}) {
  const text = useInvestigationText();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (choice) setNote("");
  }, [choice]);
  if (!choice) return null;

  const save = async () => {
    setBusy(true);
    const result = await setReview(eventIds, choice === "withdraw" ? null : choice, note);
    setBusy(false);
    onDone(result);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-md grid-cols-1 overflow-y-auto" data-testid="review-dialog">
        <DialogHeader>
          <DialogTitle className="font-body text-lg font-semibold">{text(`review.title.${choice}` as InvestigationTextKey)}</DialogTitle>
          <DialogDescription>{text(`review.body.${choice}` as InvestigationTextKey)}</DialogDescription>
        </DialogHeader>
        {eventIds.length > 1 && <p className="text-sm text-foreground">{text("reviewCount", { n: eventIds.length })}</p>}
        {choice !== "withdraw" && (
          <label className="block space-y-1.5 text-sm text-foreground">
            {text("note")}
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={1000} placeholder={text("notePlaceholder")}
              className={cn(field, "py-2")} />
          </label>
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={quiet}>{text("cancel")}</button>
          <button type="button" onClick={() => { void save(); }} disabled={busy} className={primary} data-testid="review-save">
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {busy ? text("saving") : text("save")}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const PRIORITIES = ["critical", "high", "medium", "low"] as const;

export function CaseDialog({ open, eventIds, suggestedTitle, onClose, onAdded }: {
  open: boolean;
  eventIds: string[];
  suggestedTitle: string;
  onClose: () => void;
  /** The results are in the case now: read them again. */
  onAdded: () => void;
}) {
  const text = useInvestigationText();
  const tenantId = useTenantId();
  const [tab, setTab] = useState<"new" | "existing">("new");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<string>("medium");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [added, setAdded] = useState<IncidentOption | null>(null);
  const incidents = useOpenIncidents(query, open && tab === "existing");

  useEffect(() => {
    if (!open) return;
    setTab("new");
    setTitle(suggestedTitle);
    setDescription("");
    setPriority("medium");
    setQuery("");
    setPicked(null);
    setProblem(null);
    setAdded(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- set when the dialog opens, not while it is typed in
  }, [open]);
  if (!open) return null;

  const run = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (tab === "new") {
        setAdded(await createIncident(tenantId, { title, description, priority, eventIds }));
      } else {
        const incident = (incidents.data ?? []).find((i) => i.id === picked);
        if (!incident) return;
        await linkToIncident(incident.id, eventIds);
        setAdded(incident);
      }
      onAdded();
    } catch (e) {
      setProblem(text("case.failed", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };
  const ready = tab === "new" ? title.trim().length > 0 : !!picked;

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg grid-cols-1 overflow-y-auto" data-testid="case-dialog">
        <DialogHeader>
          <DialogTitle className="font-body text-lg font-semibold">{text("case.title")}</DialogTitle>
          <DialogDescription>{text("case.body", { n: eventIds.length })}</DialogDescription>
        </DialogHeader>

        {added ? (
          <div className="space-y-4" data-testid="case-added">
            <p className="rounded border border-success/30 bg-success/10 p-3 text-sm text-foreground" role="status">
              {text("case.done", { number: added.number })} <span className="text-muted-foreground">{added.title}</span>
            </p>
            <DialogFooter className="gap-2 sm:gap-2">
              <button type="button" onClick={onClose} className={quiet}>{text("close")}</button>
              <Link to={`/incidents?incident=${added.id}`} className={primary} data-testid="case-open">{text("case.open")}</Link>
            </DialogFooter>
          </div>
        ) : (
          <>
            <div role="tablist" className="grid grid-cols-2 gap-1 rounded bg-muted p-1">
              {(["new", "existing"] as const).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setProblem(null); }}
                  className={cn("h-10 rounded text-sm transition-colors", tab === t ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                  {text(`case.${t}`)}
                </button>
              ))}
            </div>

            {tab === "new" ? (
              <div className="space-y-3">
                <label className="block space-y-1.5 text-sm text-foreground">
                  {text("case.name")}
                  <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={text("case.namePlaceholder")}
                    className={cn(field, "h-10")} data-testid="case-title" />
                </label>
                <div className="space-y-1.5 text-sm text-foreground">
                  <span id="case-priority">{text("case.priority")}</span>
                  <Select value={priority} onValueChange={setPriority}>
                    <SelectTrigger aria-labelledby="case-priority" className="h-10 rounded border-border bg-background"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {PRIORITIES.map((p) => <SelectItem key={p} value={p}>{text(`priority.${p}`)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <label className="block space-y-1.5 text-sm text-foreground">
                  {text("case.description")}
                  <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} className={cn(field, "py-2")} />
                </label>
              </div>
            ) : (
              <div className="space-y-3">
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={text("case.search")} aria-label={text("case.search")}
                  className={cn(field, "h-10")} />
                <div className="max-h-64 space-y-1.5 overflow-y-auto" role="radiogroup">
                  {incidents.isLoading && <p className="p-3 text-sm text-muted-foreground">{text("case.loading")}</p>}
                  {incidents.error && <p className="p-3 text-sm text-destructive" role="alert">{(incidents.error as Error).message}</p>}
                  {incidents.data?.length === 0 && <p className="p-3 text-sm text-muted-foreground">{text("case.none")}</p>}
                  {(incidents.data ?? []).map((i) => (
                    <button key={i.id} type="button" role="radio" aria-checked={picked === i.id} onClick={() => setPicked(i.id)}
                      className={cn("flex min-h-[2.75rem] w-full flex-wrap items-center gap-x-3 gap-y-0.5 rounded border px-3 py-2 text-start text-sm transition-colors",
                        picked === i.id ? "border-primary bg-primary/5" : "border-border hover:bg-accent/60")}>
                      <span className="font-mono text-xs text-muted-foreground">{i.number}</span>
                      <span className="min-w-0 flex-1 truncate text-foreground">{i.title}</span>
                      <span className="text-xs text-muted-foreground">
                        {text(`incident.${i.status}` as InvestigationTextKey)} · {text("case.events", { n: i.events })}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {problem && <p className="text-sm text-destructive" role="alert">{problem}</p>}
            <DialogFooter className="gap-2 sm:gap-2">
              <button type="button" onClick={onClose} disabled={busy} className={quiet}>{text("cancel")}</button>
              <button type="button" onClick={() => { void run(); }} disabled={!ready || busy} className={primary} data-testid="case-save">
                {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                {text(tab === "new" ? "case.create" : "case.add")}
              </button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The evidence for one result: the event's photo, whole, beside the enrolled
 * photo of the person the event named, with the score and what has been said
 * about it. The decision is made from here, by a person.
 */
export function EvidenceDialog({ row, numbers, canReview, onClose, onReview }: {
  row: InvestigationRow | null;
  numbers: Record<string, string>;
  canReview: boolean;
  onClose: () => void;
  onReview: (status: ReviewStatus) => void;
}) {
  const text = useInvestigationText();
  const thumb = row ? thumbOf(row) : null;
  const photo = useStoredPhoto(thumb?.thumbnailUrl, thumb?.thumbnailPath);
  const { data: enrolled } = usePersonThumbnail(row?.person_id ?? null);
  if (!row) return null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-2xl grid-cols-1 overflow-y-auto" data-testid="evidence-dialog">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-3 font-body text-lg font-semibold">
            {text("step.evidence")}
            <VerdictBadge row={row} />
          </DialogTitle>
          <DialogDescription>{text("scoreNote")}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {[{ src: photo.src, onError: photo.onError, label: `${row.camera_name ?? text("noCamera")} · ${text.when(row.created_at)}` },
            { src: enrolled ?? null, onError: undefined, label: row.person_name ?? text("unknownPerson") }].map((p, i) => (
            <figure key={i} className="min-w-0 space-y-1.5">
              <div className="grid aspect-square place-items-center overflow-hidden rounded-lg bg-muted">
                {p.src
                  ? <img src={p.src} alt="" onError={p.onError} className="h-full w-full object-contain" />
                  : <ImageOff className="h-8 w-8 text-muted-foreground" strokeWidth={1.5} aria-hidden />}
              </div>
              <figcaption className="truncate text-xs text-muted-foreground">{p.label}</figcaption>
            </figure>
          ))}
        </div>
        <div className="space-y-1.5 text-sm">
          <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <Score row={row} />
            {row.quality !== null && (
              <span className="text-xs text-muted-foreground">{text("quality")} <span className="font-mono text-foreground">{row.quality.toFixed(2)}</span></span>
            )}
            <span className="text-xs text-muted-foreground">{text(`via.${row.via}`)}</span>
          </p>
          <p className="text-xs text-muted-foreground">{placeOf(row) || text("noPlace")}</p>
          {row.review_status && (
            <p className="text-xs text-muted-foreground">
              {text(`verdict.${row.review_status}`)} {text("reviewedBy", { name: row.reviewed_by ?? "—", time: row.reviewed_at ? text.when(row.reviewed_at) : "—" })}
              {row.review_note && <span className="mt-0.5 block text-foreground">{text("note")}: {row.review_note}</span>}
            </p>
          )}
          <CaseLinks row={row} numbers={numbers} />
        </div>
        {canReview ? <ReviewButtons onReview={onReview} current={row.review_status} /> : <p className="text-xs text-muted-foreground">{text("noReviewRight")}</p>}
      </DialogContent>
    </Dialog>
  );
}
