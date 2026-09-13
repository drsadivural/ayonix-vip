/**
 * The Ayonix brand mark.
 *
 * Single source of truth for the logo so it can never drift between the
 * sidebar, the login screen and the license screen — the three places that
 * previously each drew their own `Scan` placeholder icon.
 *
 * The asset is a circular badge with transparent corners, so it sits cleanly
 * on both the light and dark surfaces without a plate behind it.
 */
import { cn } from "@/lib/utils";

export const BRAND_LOGO_SRC = "/ayonix-logo.png";

interface BrandLogoProps {
  /** Rendered size in pixels (square). */
  size?: number;
  className?: string;
  /**
   * Decorative by default: every call site pairs the mark with the "Ayonix"
   * wordmark in text, so announcing it again would just be noise.
   */
  alt?: string;
}

export function BrandLogo({ size = 24, className, alt = "" }: BrandLogoProps) {
  return (
    <img
      src={BRAND_LOGO_SRC}
      width={size}
      height={size}
      alt={alt}
      aria-hidden={alt === "" ? true : undefined}
      // Eager + high priority: the mark is above the fold on every screen it
      // appears on, and lazy-loading it just produces a visible pop-in.
      loading="eager"
      decoding="async"
      fetchPriority="high"
      draggable={false}
      className={cn("flex-shrink-0 select-none object-contain", className)}
      style={{ width: size, height: size }}
    />
  );
}
