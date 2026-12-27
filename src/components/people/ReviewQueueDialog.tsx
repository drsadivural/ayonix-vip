/**
 * What waits for an approver: people enrolled by someone who may not approve,
 * and camera faces offered to a person's template. A camera match is
 * automated, so a face is fused into a template only when a person says it
 * is the same person.
 */
import { useState } from "react";
import { Check, ImageOff, X } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useReviewPerson, useReviews, useReviewUpdate, type PendingPerson, type PendingUpdate } from "./data";
import { usePeopleText } from "./strings";

type Tab = "people" | "updates";

function Picture({ url, label }: { url: string | null; label: string }) {
  return (
    <figure className="space-y-1">
      <div className="w-24 h-24 rounded bg-background border border-border overflow-hidden flex items-center justify-center">
        {url ? <img src={url} alt={label} className="w-full h-full object-cover" /> : <ImageOff className="w-5 h-5 text-muted-foreground" aria-label={label} />}
      </div>
      <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
    </figure>
  );
}

const approveBtn = "inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50";
const refuseBtn = "inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded border border-border text-foreground hover:bg-accent/20 disabled:opacity-50";

export default function ReviewQueueDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const text = usePeopleText();
  const reviews = useReviews(open);
  const [tab, setTab] = useState<Tab>("people");
  const data = reviews.data;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto" data-testid="review-queue">
        <DialogHeader>
          <DialogTitle>{text("review.title")}</DialogTitle>
          <DialogDescription>{data && !data.can_review ? text("review.cannot") : text("settings.learning")}</DialogDescription>
        </DialogHeader>
        {reviews.isLoading && <p className="text-sm text-muted-foreground">{text("common.loading")}</p>}
        {reviews.isError && (
          <div role="alert" className="text-sm text-destructive space-y-2">
            <p>{text("common.loadError")}</p>
            <button type="button" onClick={() => reviews.refetch()} className="px-3 py-1.5 border border-border rounded text-foreground">{text("common.retry")}</button>
          </div>
        )}
        {data && (
          <>
            <div role="tablist" className="flex gap-1 border-b border-border">
              {(["people", "updates"] as Tab[]).map((k) => (
                <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                  className={`px-3 py-2 text-sm border-b-2 -mb-px ${tab === k ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                  {text(k === "people" ? "review.people" : "review.updates", { n: data[k].length })}
                </button>
              ))}
            </div>
            {tab === "people" && (
              data.people.length === 0
                ? <p className="text-sm text-muted-foreground py-4">{text("review.noPeople")}</p>
                : <ul className="space-y-3">{data.people.map((p) => <PersonCard key={p.id} person={p} canReview={data.can_review} />)}</ul>
            )}
            {tab === "updates" && (
              data.updates.length === 0
                ? <p className="text-sm text-muted-foreground py-4">{text("review.noUpdates")}</p>
                : (
                  <>
                    <p className="text-xs text-muted-foreground">{text("review.updateIntro")}</p>
                    <ul className="space-y-3">{data.updates.map((u) => <UpdateCard key={u.id} update={u} canReview={data.can_review} />)}</ul>
                  </>
                )
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PersonCard({ person, canReview }: { person: PendingPerson; canReview: boolean }) {
  const text = usePeopleText();
  const review = useReviewPerson();
  const [note, setNote] = useState("");
  const decide = (approve: boolean) => review.mutate({ id: person.id, approve, note }, {
    onSuccess: () => toast.success(text(approve ? "review.approved" : "review.refused")),
    onError: (e) => toast.error(text("common.failed", { reason: (e as Error).message })),
  });
  return (
    <li className="border border-border rounded p-3 flex gap-3 flex-wrap" data-testid="pending-person">
      <Picture url={person.photoUrl} label={text("review.reference")} />
      <div className="flex-1 min-w-[12rem] space-y-1.5">
        <p className="text-sm text-foreground">{person.name}{person.external_id && <span className="text-muted-foreground"> · {person.external_id}</span>}</p>
        <p className="text-xs text-muted-foreground">
          {person.tags.join(", ")}{person.tags.length > 0 && " · "}{text("review.photos", { n: person.photos })} · {new Date(person.created_at).toLocaleString()}
        </p>
        {person.requested_by_name && <p className="text-xs text-muted-foreground">{text("review.requestedBy", { name: person.requested_by_name })}</p>}
        {person.own && <p className="text-xs text-warning">{text("review.own")}</p>}
        {canReview && !person.own && (
          <>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={text("review.note")} aria-label={text("review.note")}
              className="w-full bg-background border border-border rounded px-3 py-1.5 text-sm" />
            <div className="flex gap-2">
              <button type="button" className={approveBtn} disabled={review.isPending} onClick={() => decide(true)}><Check className="w-4 h-4" />{text("review.approve")}</button>
              <button type="button" className={refuseBtn} disabled={review.isPending} onClick={() => decide(false)}><X className="w-4 h-4" />{text("review.refuse")}</button>
            </div>
          </>
        )}
      </div>
    </li>
  );
}

function UpdateCard({ update, canReview }: { update: PendingUpdate; canReview: boolean }) {
  const text = usePeopleText();
  const review = useReviewUpdate();
  const decide = (approve: boolean) => review.mutate({ id: update.id, approve }, {
    onSuccess: () => toast.success(text(approve ? "review.approved" : "review.discarded")),
    onError: (e) => toast.error(text("common.failed", { reason: (e as Error).message })),
  });
  return (
    <li className="border border-border rounded p-3 flex gap-3 flex-wrap" data-testid="pending-update">
      <Picture url={update.referenceUrl} label={text("review.reference")} />
      <Picture url={update.photoUrl} label={text("review.captured")} />
      <div className="flex-1 min-w-[12rem] space-y-1.5">
        <p className="text-sm text-foreground">{update.name}</p>
        <p className="text-xs text-muted-foreground">
          {update.camera_name && `${text("review.camera", { name: update.camera_name })} · `}{new Date(update.created_at).toLocaleString()}
        </p>
        {update.cosine !== null && <p className="text-xs text-muted-foreground">{text("review.similarity", { n: update.cosine.toFixed(2) })}</p>}
        <p className="text-xs text-muted-foreground">{text("review.learned", { n: update.learned })}</p>
        {canReview && (
          <div className="flex gap-2">
            <button type="button" className={approveBtn} disabled={review.isPending} onClick={() => decide(true)}><Check className="w-4 h-4" />{text("review.approve")}</button>
            <button type="button" className={refuseBtn} disabled={review.isPending} onClick={() => decide(false)}><X className="w-4 h-4" />{text("review.discard")}</button>
          </div>
        )}
      </div>
    </li>
  );
}
