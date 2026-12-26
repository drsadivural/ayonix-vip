import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { boundsOf, rangeOf, type DateBounds, type DayRange } from "@/lib/dateRange";

/** A list's chosen dates, kept in the address (?from=…&to=…): a link or a reload keeps them. */
export function useDateRangeParam(): { range: DayRange | null; bounds: DateBounds | null; setRange: (r: DayRange | null) => void } {
  const [params, setParams] = useSearchParams();
  const from = params.get("from");
  const to = params.get("to");
  const range = useMemo(() => rangeOf(from, to), [from, to]);
  const bounds = useMemo(() => boundsOf(range), [range]);
  const setRange = useCallback((r: DayRange | null) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("from");
      next.delete("to");
      if (r) {
        next.set("from", r.from);
        next.set("to", r.to);
      }
      return next;
    }, { replace: true });
  }, [setParams]);
  return { range, bounds, setRange };
}
