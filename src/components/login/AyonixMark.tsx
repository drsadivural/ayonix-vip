import { useId } from "react";
import { cn } from "@/lib/utils";

/**
 * The "A" mark from the sign-in page's design: two blue legs with a flat top
 * and a pale crossbar. Drawn as SVG so it stays sharp at any size, in both
 * themes. The app's other screens keep the round badge (BrandLogo).
 */
export function AyonixMark({ className }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 64 50" className={cn("shrink-0", className)} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${id}-l`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2d8ff2" />
          <stop offset="1" stopColor="#0a5fd6" />
        </linearGradient>
        <linearGradient id={`${id}-r`} x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" stopColor="#5cbcf8" />
          <stop offset="0.55" stopColor="#2a8bf0" />
          <stop offset="1" stopColor="#1462d8" />
        </linearGradient>
      </defs>
      <path d="M23 0H32.2L33.4 18.2L17.9 50H0Z" fill={`url(#${id}-l)`} />
      <path d="M31.8 0H41L64 50H47.4L33.4 18.2Z" fill={`url(#${id}-r)`} />
      <path d="M25.2 34.3L40.2 33L42.2 41Z" fill="#a8dcfd" opacity="0.95" />
    </svg>
  );
}
