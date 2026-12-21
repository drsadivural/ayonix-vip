/**
 * "Already enrolled?" — shown before a new person is enrolled when their face
 * or name matches someone in the gallery. Pick the record (when there are
 * several), then: merge the new photos into it, enrol a new person anyway, or
 * cancel and go back to the form.
 */
import { useEffect, useState } from "react";
import { GitMerge, ScanFace, User, UserPlus, Type } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";
import type { DuplicateCandidate, DuplicateDecision } from "@/lib/enrolDuplicates";
import { cn } from "@/lib/utils";

interface Props {
  /** The people who may be this one; null: closed. */
  candidates: DuplicateCandidate[] | null;
  /** The name being enrolled. */
  newName: string;
  /** Whether the face was checked too (false: only the name could be). */
  faceChecked: boolean;
  onDecide: (decision: DuplicateDecision) => void;
}

function CandidateRow({ candidate, chosen, onChoose }: { candidate: DuplicateCandidate; chosen: boolean; onChoose: () => void }) {
  const { data: thumb } = usePersonThumbnail(candidate.personId);
  const [failed, setFailed] = useState(false);
  const enrolled = candidate.createdAt ? new Date(candidate.createdAt).toLocaleDateString() : null;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={chosen}
      onClick={onChoose}
      data-testid="duplicate-candidate"
      className={cn(
        "flex w-full items-center gap-3 rounded border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        chosen ? "border-primary bg-primary/5" : "border-border hover:border-primary/40",
      )}
    >
      <span
        aria-hidden
        className={cn("grid h-4 w-4 shrink-0 place-items-center rounded-full border", chosen ? "border-primary" : "border-muted-foreground/50")}
      >
        {chosen && <span className="h-2 w-2 rounded-full bg-primary" />}
      </span>
      <span className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded border border-border bg-muted">
        {thumb && !failed ? (
          <img src={thumb} alt="" className="h-full w-full object-cover" onError={() => setFailed(true)} />
        ) : (
          <User className="h-6 w-6 text-muted-foreground/40" strokeWidth={1} />
        )}
      </span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block truncate text-sm font-medium text-foreground">{candidate.displayName}</span>
        <span className="flex flex-wrap items-center gap-1.5">
          {candidate.faceConfidence !== null && (
            <span className="inline-flex items-center gap-1 rounded bg-warning/15 px-1.5 py-0.5 text-xs text-warning">
              <ScanFace className="h-3 w-3" aria-hidden />
              Same face · {Math.round(candidate.faceConfidence * 100)}%
            </span>
          )}
          {candidate.sameName && (
            <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              <Type className="h-3 w-3" aria-hidden />
              Same name
            </span>
          )}
          {candidate.tags[0] && <span className="text-xs text-muted-foreground">{candidate.tags[0]}</span>}
        </span>
        {enrolled && <span className="block text-xs text-muted-foreground">Enrolled {enrolled}</span>}
      </span>
    </button>
  );
}

export default function DuplicatePersonDialog({ candidates, newName, faceChecked, onDecide }: Props) {
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => setChosen(candidates?.[0]?.personId ?? null), [candidates]);
  const several = (candidates?.length ?? 0) > 1;

  return (
    <Dialog open={!!candidates} onOpenChange={(open) => !open && onDecide({ action: "cancel" })}>
      <DialogContent className="max-w-2xl" data-testid="duplicate-dialog">
        <DialogHeader>
          <DialogTitle className="font-body text-lg font-semibold">Already enrolled?</DialogTitle>
          <DialogDescription>
            {several
              ? `${newName} may already be enrolled: these records match. Choose one to add the new photos to, or enroll a new person.`
              : `${newName} may already be enrolled. Add the new photos to this record, or enroll a new person.`}
          </DialogDescription>
        </DialogHeader>

        <div role="radiogroup" aria-label="Enrolled people who match" className="max-h-[45vh] space-y-2 overflow-y-auto">
          {candidates?.map((c) => (
            <CandidateRow key={c.personId} candidate={c} chosen={chosen === c.personId} onChoose={() => setChosen(c.personId)} />
          ))}
        </div>
        {!faceChecked && (
          <p className="text-xs text-muted-foreground">The face could not be checked just now; these match by name.</p>
        )}

        <DialogFooter className="gap-2 sm:flex-wrap sm:gap-2 sm:space-x-0">
          <Button variant="ghost" onClick={() => onDecide({ action: "cancel" })}>
            Cancel
          </Button>
          <Button variant="outline" className="gap-2" onClick={() => onDecide({ action: "new" })}>
            <UserPlus className="h-4 w-4" aria-hidden />
            Enroll as new person
          </Button>
          <Button className="gap-2" disabled={!chosen} onClick={() => chosen && onDecide({ action: "merge", personId: chosen })}>
            <GitMerge className="h-4 w-4" aria-hidden />
            Merge into existing record
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
