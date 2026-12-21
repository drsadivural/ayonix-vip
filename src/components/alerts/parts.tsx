/** Small pieces of the Alerts page: the badges, and an alert's picture. */
import { storagePathOf, useStoredPhoto } from "@/lib/eventPhotos";
import { cn } from "@/lib/utils";
import type { AlertRow } from "./data";
import { KIND_ICON, SEVERITY_TONE, alertLabel, isMatch, statusBadge } from "./present";
import { useAlertsText } from "./strings";

export function SeverityBadge({ severity, className }: { severity: AlertRow["severity"]; className?: string }) {
  const text = useAlertsText();
  const tone = SEVERITY_TONE[severity];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2 py-0.5 text-xs", tone.badge, className)}>
      <span aria-hidden className={cn("h-2 w-2 rounded-full", tone.dot)} />
      {text(`severity.${severity}`)}
    </span>
  );
}

export function StatusBadge({ alert, className }: { alert: Pick<AlertRow, "status" | "resolution">; className?: string }) {
  const text = useAlertsText();
  const { label, tone } = statusBadge(alert, text);
  return <span className={cn("inline-flex whitespace-nowrap rounded px-2 py-0.5 text-xs", tone, className)}>{label}</span>;
}

/**
 * The alert's picture: the sighting's photo, or the kind's icon where there is
 * none (a camera, device or engine alert, or a photo that will not load), with
 * the camera or device named in its corner.
 */
export function AlertPicture({ alert, className, labelled = true, iconClass = "h-8 w-8", whole = false }: {
  alert: AlertRow;
  className?: string;
  labelled?: boolean;
  iconClass?: string;
  /** The whole photo on a blurred copy of itself, rather than cropped to fill. */
  whole?: boolean;
}) {
  const match = isMatch(alert.kind);
  // A new link is signed from the photo's path (kept with the alert, or inside
  // its link, for alerts from before the path was kept): the stored one may have expired.
  const link = match ? alert.details?.thumbnail_url : null;
  const photo = useStoredPhoto(link, match ? storagePathOf(link, { thumbnail_path: alert.details?.thumbnail_path }) : null);
  const url = photo.src;
  const Icon = KIND_ICON[alert.kind];
  const label = labelled ? alertLabel(alert) : "";
  return (
    <div className={cn("relative overflow-hidden rounded-lg bg-muted", className)}>
      {url ? (
        whole ? (
          <>
            <img src={url} alt="" aria-hidden className="absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-2xl" />
            <img src={url} alt="" onError={photo.onError} className="relative h-full w-full object-contain" />
          </>
        ) : (
          <img src={url} alt="" loading="lazy" onError={photo.onError} className="h-full w-full object-cover" />
        )
      ) : (
        <div className="grid h-full w-full place-items-center bg-gradient-to-br from-muted to-accent/60 text-muted-foreground">
          <Icon className={iconClass} strokeWidth={1.5} aria-hidden />
        </div>
      )}
      {label && (
        <span className="absolute bottom-1.5 start-1.5 max-w-[calc(100%-0.75rem)] truncate rounded bg-black/65 px-1.5 py-0.5 text-xs font-semibold text-white">
          {label}
        </span>
      )}
    </div>
  );
}
