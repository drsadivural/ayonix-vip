/** An event's face, small: a new link is signed when the stored one has expired. */
import { useStoredPhoto } from "@/lib/eventPhotos";
import type { RealEvent } from "@/hooks/useEventHistory";
import { cn } from "@/lib/utils";

export function EventThumb({ event, className }: { event: Pick<RealEvent, "thumbnailUrl" | "thumbnailPath">; className?: string }) {
  const photo = useStoredPhoto(event.thumbnailUrl, event.thumbnailPath);
  return photo.src ? (
    <img
      src={photo.src}
      alt=""
      loading="lazy"
      onError={photo.onError}
      className={cn("w-10 h-10 rounded object-cover border border-border/50", className)}
      data-testid="event-thumb"
    />
  ) : (
    <div className={cn("w-10 h-10 rounded bg-muted/50 border border-border/30", className)} data-testid="event-thumb-empty" />
  );
}
