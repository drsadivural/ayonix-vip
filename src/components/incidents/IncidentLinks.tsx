import { Bell, CalendarDays, Check, CircleHelp, Link2Off, RotateCcw, ScanFace, ShieldAlert, ShieldCheck, Video, X } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { storagePathOf, useStoredPhoto } from "@/lib/eventPhotos";
import { cn } from "@/lib/utils";
import {
  useEventReview, useEventReviews, useIncidentLinks, useIncidentUnlink,
  type EventReview, type IncidentLink, type ReviewStatus,
} from "./data";
import { REVIEW_TONE, eventHeadline, errorMessage } from "./present";
import { OutlineButton } from "./parts";
import { useIncidentsText, type IncidentsTextKey } from "./strings";

function Picture({ link }: { link: IncidentLink }) {
  const s = link.snapshot ?? {};
  const photo = useStoredPhoto(s.thumbnail_url, storagePathOf(s.thumbnail_url, { thumbnail_path: s.thumbnail_path }));
  const Icon = link.kind === "event" ? ScanFace : Bell;
  return (
    <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-muted">
      {photo.src ? (
        <img src={photo.src} alt="" loading="lazy" onError={photo.onError} className="h-full w-full object-cover" />
      ) : (
        <div className="grid h-full w-full place-items-center text-muted-foreground"><Icon className="h-7 w-7" strokeWidth={1.5} aria-hidden /></div>
      )}
    </div>
  );
}

/**
 * A person's verdict on a camera's match. Until there is one the match is
 * shown as a potential match, unverified; nothing here calls it an identity.
 */
function Review({ eventId, review, canReview }: { eventId: string; review: EventReview | undefined; canReview: boolean }) {
  const text = useIncidentsText();
  const set = useEventReview();
  const state = review?.status ?? "unverified";
  const run = (status: ReviewStatus | null) =>
    set.mutate({ eventId, status }, { onError: (e) => toast.error(text("actionFailed", { error: errorMessage(e) })) });
  const Icon = state === "confirmed" ? ShieldCheck : state === "rejected" ? X : state === "unsure" ? CircleHelp : ShieldAlert;
  const choices: { status: ReviewStatus; label: IncidentsTextKey; icon: typeof Check }[] = [
    { status: "confirmed", label: "review.confirm", icon: Check },
    { status: "rejected", label: "review.reject", icon: X },
    { status: "unsure", label: "review.unsureAction", icon: CircleHelp },
  ];
  return (
    <div data-testid={`event-review-${eventId}`} data-state={state} className="mt-3 space-y-2 rounded-lg border border-border/70 bg-muted/30 p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={cn("inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium", REVIEW_TONE[state])}>
          <Icon className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
          {text(`review.${state}`)}
        </span>
        {review && (
          <span className="text-xs text-muted-foreground">
            {text("review.by", { name: review.reviewer_name || text("someone"), time: text.when(review.reviewed_at) })}
          </span>
        )}
      </div>
      {!review && <p className="text-xs text-muted-foreground">{text("review.hint")}</p>}
      {review?.note && <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{review.note}</p>}
      {canReview ? (
        <div role="group" aria-label={text("review.label")} className="flex flex-wrap gap-2">
          {choices.map((c) => (
            <button
              key={c.status}
              type="button"
              aria-pressed={state === c.status}
              disabled={set.isPending || state === c.status}
              onClick={() => run(c.status)}
              className={cn(
                "inline-flex h-10 items-center gap-1.5 rounded border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed",
                state === c.status ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-foreground hover:bg-accent/50 disabled:opacity-50",
              )}
            >
              <c.icon className="h-4 w-4" strokeWidth={2} aria-hidden />
              {text(c.label)}
            </button>
          ))}
          {review && (
            <button
              type="button"
              disabled={set.isPending}
              onClick={() => run(null)}
              className="inline-flex h-10 items-center gap-1.5 rounded px-3 text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground disabled:opacity-50"
            >
              <RotateCcw className="h-4 w-4" strokeWidth={1.75} aria-hidden />
              {text("review.withdraw")}
            </button>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{text("review.noPermission")}</p>
      )}
    </div>
  );
}

/** The incident's events and alerts, as they read when they were added, and each match's verification. */
export function IncidentLinks({ incidentId, canManage, canReview }: { incidentId: string; canManage: boolean; canReview: boolean }) {
  const text = useIncidentsText();
  const links = useIncidentLinks(incidentId);
  const unlink = useIncidentUnlink(incidentId);
  const rows = links.data ?? [];
  const reviews = useEventReviews(rows.flatMap((l) => (l.kind === "event" && l.event_id ? [l.event_id] : [])));

  if (!rows.length) {
    return <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{text("noLinks")}</p>;
  }
  return (
    <ul data-testid="incident-links" className="space-y-3">
      {rows.map((l) => {
        const s = l.snapshot ?? {};
        const isEvent = l.kind === "event";
        const matched = isEvent && s.matched !== false && !!s.person_id;
        const alertKey = `alertKind.${s.kind}` as IncidentsTextKey;
        const headline = isEvent ? eventHeadline(s, text) : s.kind && text(alertKey) !== alertKey ? text(alertKey) : text("link.alert");
        const place = [s.camera_name, s.gateway_name].filter(Boolean).join(" · ");
        const gone = isEvent ? !l.event_id : !l.alert_id;
        return (
          <li key={l.id} data-testid={`incident-link-${l.id}`} className="rounded-xl border border-border p-3">
            <div className="flex items-start gap-3">
              <Picture link={l} />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">{text(isEvent ? "link.event" : "link.alert")}</p>
                <p className="break-words text-sm font-medium text-foreground">
                  {headline}
                  {!isEvent && s.person_name ? ` · ${s.person_name}` : ""}
                </p>
                <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {s.at && (
                    <span className="inline-flex items-center gap-1.5">
                      <CalendarDays className="h-4 w-4" strokeWidth={1.75} aria-hidden />
                      {text.when(s.at)}
                    </span>
                  )}
                  {place && (
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <Video className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden />
                      <span className="truncate">{place}</span>
                    </span>
                  )}
                  {typeof s.similarity === "number" && (isEvent ? matched : true) && (
                    <span>
                      {text("similarity")}: <span className="font-medium tabular-nums text-foreground">{text.percent(s.similarity)}</span>
                    </span>
                  )}
                </p>
                {gone && <p className="text-xs text-muted-foreground">{text("link.gone")}</p>}
              </div>
              {canManage && !gone && (
                <OutlineButton
                  aria-label={text("unlink")}
                  title={text("unlink")}
                  disabled={unlink.isPending}
                  onClick={() =>
                    unlink.mutate(l, {
                      onSuccess: () => toast.success(text("unlinked")),
                      onError: (e) => toast.error(text("actionFailed", { error: errorMessage(e) })),
                    })
                  }
                  className="w-10 shrink-0 px-0"
                  icon={Link2Off}
                />
              )}
            </div>
            {matched && l.event_id && <Review eventId={l.event_id} review={reviews.data?.[l.event_id]} canReview={canReview} />}
          </li>
        );
      })}
    </ul>
  );
}
