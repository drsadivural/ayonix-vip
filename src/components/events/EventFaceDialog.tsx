/**
 * An event, large: the face the camera caught, filling its panel, beside the
 * matched person's enrolment photo when there is one. A dark photo is shown
 * lifted so the face can be seen (the original is a click away). Zoom in on
 * the face; step to the previous or next event with the buttons or the arrow
 * keys.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ImageOff, Sun, ZoomIn, ZoomOut } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";
import type { RealEvent } from "@/hooks/useEventHistory";
import { useStoredPhoto } from "@/lib/eventPhotos";
import { useViewablePhoto } from "@/hooks/useViewablePhoto";

interface Props {
  events: RealEvent[];
  /** The event shown, as an index into `events`; null: closed. */
  index: number | null;
  onIndexChange: (index: number | null) => void;
  /** What `events` are, when not all the events listed (e.g. "matches of Ada"). */
  scope?: string;
  /** What can be done with the event shown, under its facts (e.g. enrol its face). */
  actions?: (event: RealEvent) => ReactNode;
}

export function EventFaceDialog({ events, index, onIndexChange, scope, actions }: Props) {
  const event = index !== null ? events[index] ?? null : null;
  const [zoom, setZoom] = useState(false);
  const { data: enrolled } = usePersonThumbnail(event?.personId ?? null);
  const photo = useStoredPhoto(event?.thumbnailUrl, event?.thumbnailPath);
  const view = useViewablePhoto(photo.src);
  const viewport = useRef<HTMLDivElement>(null);
  const hasPrev = index !== null && index > 0;
  const hasNext = index !== null && index < events.length - 1;

  // Another event: back to the whole face.
  useEffect(() => setZoom(false), [event?.id]);

  // Zoomed in: start at the middle of the face, not the photo's top left corner.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!zoom || !el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoom]);

  useEffect(() => {
    if (index === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" && hasPrev) onIndexChange(index - 1);
      if (e.key === "ArrowRight" && hasNext) onIndexChange(index + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, hasPrev, hasNext, onIndexChange]);

  if (!event) return null;
  const who = event.personName || "Unknown";
  const when = new Date(event.timestamp).toLocaleString();

  return (
    <Dialog open onOpenChange={(o) => !o && onIndexChange(null)}>
      <DialogContent className="max-w-5xl max-h-[94vh] overflow-y-auto" data-testid="event-face-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3 font-body text-xl font-semibold">
            <span className={event.personName ? "" : "italic text-muted-foreground"}>{who}</span>
            <TypeBadge type={event.eventType} />
          </DialogTitle>
          <DialogDescription>
            {when} · {event.cameraName}
            {event.confidence > 0 ? ` · ${(event.confidence * 100).toFixed(1)}% match` : ""}
          </DialogDescription>
        </DialogHeader>

        <div className={`grid gap-4 ${event.personId ? "md:grid-cols-[2fr_1fr]" : ""}`}>
          {/* min-w-0: the zoomed photo scrolls in its column, and does not widen it. */}
          <figure className="min-w-0 space-y-2">
            <div className="relative">
              <div
                ref={viewport}
                className={`h-[54vh] rounded-lg border border-border/50 bg-muted/30 ${
                  zoom ? "overflow-auto" : "flex items-center justify-center overflow-hidden"
                }`}
              >
                {view.src ? (
                  // The photo fills the panel, however small it was stored.
                  <img
                    src={view.src}
                    alt={`The face the camera caught: ${who}`}
                    onError={photo.onError}
                    onClick={() => setZoom(!zoom)}
                    className={
                      zoom
                        ? "block h-[108vh] w-auto max-w-none cursor-zoom-out"
                        : "h-full w-full object-contain cursor-zoom-in"
                    }
                  />
                ) : (
                  <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                    <ImageOff className="h-8 w-8" strokeWidth={1.5} />
                    No picture was kept for this event
                  </div>
                )}
              </div>
              {view.src && (
                <div className="absolute right-3 top-3 flex gap-2">
                  {view.lifted && (
                    <button
                      type="button"
                      onClick={view.toggleOriginal}
                      aria-pressed={view.showingOriginal}
                      className="flex items-center gap-1.5 rounded bg-background/80 px-2.5 py-1.5 text-xs text-foreground backdrop-blur hover:bg-background"
                    >
                      <Sun className="h-3.5 w-3.5" />
                      {view.showingOriginal ? "Brighten" : "Show original"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setZoom(!zoom)}
                    className="flex items-center gap-1.5 rounded bg-background/80 px-2.5 py-1.5 text-xs text-foreground backdrop-blur hover:bg-background"
                  >
                    {zoom ? <ZoomOut className="h-3.5 w-3.5" /> : <ZoomIn className="h-3.5 w-3.5" />}
                    {zoom ? "Whole face" : "Zoom in"}
                  </button>
                </div>
              )}
            </div>
            <figcaption className="text-xs text-muted-foreground">
              Captured by {event.cameraName}
              {view.lifted && !view.showingOriginal && " · taken in low light: shown brighter so the face can be seen"}
              {view.nearlyBlack && " · almost no light reached the camera"}
            </figcaption>
          </figure>

          {event.personId && (
            <figure className="space-y-2">
              <div className="flex h-[54vh] items-center justify-center rounded-lg border border-border/50 bg-muted/30">
                {enrolled ? (
                  <img src={enrolled} alt={`Enrolment photo of ${who}`} className="h-full w-full object-contain" />
                ) : (
                  <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                    <ImageOff className="h-8 w-8" strokeWidth={1.5} />
                    No enrolment photo
                  </div>
                )}
              </div>
              <figcaption className="text-xs text-muted-foreground">Enrolled photo of {who}, to compare</figcaption>
            </figure>
          )}
        </div>

        <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
          <Fact label="Time" value={when} />
          <Fact label="Camera" value={event.cameraName} />
          <Fact label="Identity" value={who} />
          <Fact label="Confidence" value={event.confidence > 0 ? `${(event.confidence * 100).toFixed(2)}%` : "—"} />
          {event.personTags.length > 0 && <Fact label="Tags" value={event.personTags.join(", ")} />}
          {(event.durationSeconds ?? 0) > 0 && (
            <Fact label="Seen for" value={`${(event.durationSeconds ?? 0).toFixed(1)} s (${event.frameCount ?? 1} frames)`} />
          )}
          {event.trackId && <Fact label="Track" value={event.trackId} mono />}
          {event.metadata?.source ? <Fact label="Source" value={String(event.metadata.source)} /> : null}
          {fusedViews(event.metadata) > 1 && <Fact label="Read from" value={`${fusedViews(event.metadata)} views of the face, fused`} />}
          {sharpness(event.metadata) && <Fact label="Photo" value={sharpness(event.metadata)!} />}
          {event.metadata?.learned ? (
            <Fact label="Learning" value={`Taught ${who}'s template how this camera sees them`} />
          ) : event.metadata?.template_learned ? (
            <Fact label="Learning" value={`Matched by what ${who}'s template learned from cameras`} />
          ) : null}
          {rescanFact(event)}
          {event.similarity != null && (
            <Fact label="Similarity" value={`${(event.similarity * 100).toFixed(1)}% like the searched face`} />
          )}
          {event.isStatic && <Fact label="Warning" value="Static face: perhaps a poster or a photo" warn />}
        </dl>

        {actions && <div className="flex flex-wrap justify-end gap-2">{actions(event)}</div>}

        <div className="flex items-center justify-between border-t border-border/40 pt-3">
          <button
            type="button"
            onClick={() => index !== null && onIndexChange(index - 1)}
            disabled={!hasPrev}
            className="flex items-center gap-1 rounded border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" /> Newer
          </button>
          <span className="text-xs text-muted-foreground">
            {(index ?? 0) + 1} of {events.length}
            {scope ? ` ${scope} · arrow keys move between them` : " · arrow keys move between events"}
          </span>
          <button
            type="button"
            onClick={() => index !== null && onIndexChange(index + 1)}
            disabled={!hasNext}
            className="flex items-center gap-1 rounded border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-40"
          >
            Older <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** How many views of the face the engine fused into the template it matched (1: one photo). */
function fusedViews(meta: Record<string, unknown> | null | undefined): number {
  const used = Number((meta?.fused as { used?: unknown } | undefined)?.used);
  return Number.isFinite(used) && used > 0 ? used : 1;
}

/** What the device measured of the photo, in words: sharp or blurred, well lit or not. */
function sharpness(meta: Record<string, unknown> | null | undefined): string | null {
  const first = Array.isArray(meta?.views) ? (meta!.views as Record<string, unknown>[])[0] : null;
  if (!first) return null;
  const words: string[] = [];
  const sharp = Number(first.sharpness);
  if (Number.isFinite(sharp)) words.push(sharp >= 1.2 ? "sharp" : sharp >= 0.7 ? "slightly blurred" : "blurred");
  const clipped = Number(first.clipped), dark = Number(first.dark);
  if (Number.isFinite(clipped) && clipped >= 0.25) words.push("washed out");
  else if (Number.isFinite(dark) && dark >= 0.25) words.push("in shadow");
  return words.length ? words.join(", ") : null;
}

/** What the event's last rescan found, beside its own result. */
function rescanFact(event: RealEvent) {
  const r = event.rescan;
  if (!r) return null;
  const when = new Date(r.at).toLocaleString();
  const pct = r.confidence != null ? ` (${(r.confidence * 100).toFixed(1)}%)` : "";
  if (event.original) {
    const was = event.original.eventType === "UNKNOWN" ? "Unknown" : "unmatched";
    return <Fact label="Rescan" value={`Found ${r.personName || "a person"}${pct} on ${when}; the event itself was ${was}`} />;
  }
  if (r.missing) {
    return <Fact label="Rescan" value={r.missing === "no_photo" ? `The event kept no photo to rescan (${when})` : `No face found in the photo (${when})`} />;
  }
  if (!r.personId) return <Fact label="Rescan" value={`No enrolled person matched (${when})`} />;
  if (r.personId === event.personId) return <Fact label="Rescan" value={`Matched the same person again${pct}, ${when}`} />;
  return <Fact label="Rescan" value={`Found ${r.personName || "someone else"}${pct} on ${when}`} warn />;
}

function TypeBadge({ type }: { type: RealEvent["eventType"] }) {
  const cls =
    type === "RECOGNIZED" ? "bg-success/20 text-success" : type === "UNKNOWN" ? "bg-destructive/20 text-destructive" : "bg-muted text-muted-foreground";
  const label = type === "RECOGNIZED" ? "Match" : type === "UNKNOWN" ? "Unknown" : "Detection";
  return <span className={`rounded px-2 py-0.5 text-xs font-normal ${cls}`}>{label}</span>;
}

function Fact({ label, value, mono, warn }: { label: string; value: string; mono?: boolean; warn?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`truncate ${warn ? "text-amber-500" : "text-foreground"} ${mono ? "font-mono text-xs" : ""}`} title={value}>
        {value}
      </dd>
    </div>
  );
}
