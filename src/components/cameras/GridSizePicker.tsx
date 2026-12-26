/**
 * How many cameras to show in a row, chosen by a small drawing of each grid.
 * Only the grids the cameras can use are offered: a bigger one appears once
 * the one before it would need a second row, so one camera has no 2x2 and two
 * have no 4x4.
 */

/** The sizes worth offering for this many cameras (always at least the first). */
export function sizesFor<T extends number>(sizes: readonly T[], cameras: number, holds: (size: T) => number = (n) => n): T[] {
  return sizes.filter((_, i) => i === 0 || cameras > holds(sizes[i - 1]));
}

/** The chosen size, or the biggest offered when there are too few cameras for it. */
export function fittingSize<T extends number>(chosen: T, offered: readonly T[]): T {
  return offered.includes(chosen) ? chosen : offered.filter((n) => n <= chosen).at(-1) ?? offered[0];
}

/** A grid of n by n squares, drawn small. */
export function GridIcon({ n, className = "h-6 w-6" }: { n: number; className?: string }) {
  const side = 24;
  const gap = n <= 2 ? 2 : n <= 4 ? 1.4 : n <= 8 ? 0.8 : n <= 16 ? 0.5 : 0.3;
  const cell = (side - gap * (n - 1)) / n;
  // One path: a 32x32 grid is a thousand squares.
  let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) d += `M${(x * (cell + gap)).toFixed(2)} ${(y * (cell + gap)).toFixed(2)}h${cell.toFixed(2)}v${cell.toFixed(2)}h-${cell.toFixed(2)}z`;
  return <svg viewBox={`0 0 ${side} ${side}`} className={className} fill="currentColor" aria-hidden="true"><path d={d} /></svg>;
}

export function GridSizePicker<T extends number>({ offered, value, onChange, labelledBy, testId, squares = (n) => n }: {
  offered: readonly T[];
  value: T;
  onChange: (n: T) => void;
  labelledBy?: string;
  testId?: string;
  /** Squares on a side, when the size is not that itself (9 cells: 3). */
  squares?: (n: T) => number;
}) {
  return (
    <div role="group" aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : "Grid size"} className="inline-flex gap-0.5 rounded border border-border p-0.5" data-testid={testId}>
      {offered.map((n) => {
        const side = squares(n);
        const name = `${side}x${side}`;
        const on = value === n;
        return (
          <button key={n} type="button" aria-label={name} title={name} aria-pressed={on} onClick={() => onChange(n)}
            className={`rounded p-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${on ? "bg-primary/15 text-brand" : "text-muted-foreground/70 hover:bg-accent/40 hover:text-foreground"}`}>
            <GridIcon n={side} />
          </button>
        );
      })}
    </div>
  );
}
