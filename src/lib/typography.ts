/**
 * Font sizes set from script — chart ticks and tooltips, text drawn on
 * canvases — follow the same --font-scale and --font-min as the stylesheet
 * (src/index.css), so they grow with the rest of the app's text.
 */

let cached: { scale: number; min: number } | null = null;

function readScale(): { scale: number; min: number } {
  if (cached) return cached;
  let scale = 1;
  let min = 0;
  if (typeof document !== "undefined") {
    const style = getComputedStyle(document.documentElement);
    scale = parseFloat(style.getPropertyValue("--font-scale")) || 1;
    min = parseFloat(style.getPropertyValue("--font-min")) || 0;
  }
  // Static for the page's lifetime; canvas overlays call this every frame.
  cached = { scale, min };
  return cached;
}

/** A design size in px, as the app renders it: scaled, and never below the minimum. */
export function scaledPx(px: number): number {
  const { scale, min } = readScale();
  return Math.round(Math.max(min, px * scale) * 10) / 10;
}

/** A canvas `font` string at the scaled size, e.g. canvasFont(14, '700', '"Inter", sans-serif'). */
export function canvasFont(px: number, weight: string, family: string): string {
  return `${weight} ${scaledPx(px)}px ${family}`;
}

/** For tests: forget the cached values so the next call re-reads the stylesheet. */
export function _resetTypographyCache(): void {
  cached = null;
}
