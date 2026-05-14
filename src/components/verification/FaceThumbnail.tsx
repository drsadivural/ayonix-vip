/**
 * Shared enrolled-face thumbnail component.
 *
 * Single source of truth for rendering a person's enrolled face across:
 *   - LiveMatchesPanel ("All Matches")
 *   - MatchInspectorModal (double-click popup)
 *   - Event History / Reports / Classification
 *
 * Uses `usePersonThumbnail` (which already handles offline mode via
 * /api/enrollment-images and online mode via Supabase signed URLs), then
 * falls back to whatever URL the recognition payload happened to carry.
 */
import { memo } from "react";
import { User } from "lucide-react";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";

interface Props {
  personId: string | null | undefined;
  fallbackUrl?: string | null;
  alt?: string;
  size?: number;
  className?: string;
  tint?: string; // border / placeholder accent color (hex)
}

export const FaceThumbnail = memo(function FaceThumbnail({
  personId,
  fallbackUrl,
  alt = "Enrolled face",
  size,
  className = "",
  tint,
}: Props) {
  const { data: resolved } = usePersonThumbnail(personId ?? null);
  const src = resolved || fallbackUrl || null;

  const style: React.CSSProperties = {};
  if (size) {
    style.width = size;
    style.height = size;
  }
  if (tint) style.backgroundColor = `${tint}15`;

  return (
    <div
      className={`rounded-md flex items-center justify-center overflow-hidden border border-border/20 ${className}`}
      style={style}
    >
      {src ? (
        <img src={src} alt={alt} className="w-full h-full object-cover" />
      ) : (
        <User className="w-5 h-5" strokeWidth={1.5} style={{ color: tint || undefined }} />
      )}
    </div>
  );
});

export default FaceThumbnail;

/**
 * Pure helper for non-React code paths (e.g. CSV export, notification
 * payload assembly) that need a single best-effort thumbnail URL.
 */
export function getFaceThumbnail(event: {
  personId?: string | null;
  enrolledThumbnail?: string | null;
  photoUrl?: string | null;
}): string | null {
  return event.enrolledThumbnail || event.photoUrl || null;
}
