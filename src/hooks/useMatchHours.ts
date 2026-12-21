/**
 * The dashboard's numbers, kept current: a signal that changes every minute
 * and shortly after a new event comes in (Live Activity hears of it at once),
 * and the Matches Today chart's hours, read again on each change.
 */
import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { CHART_HOURS, chartStart, matchHours, type CountedHour, type MatchHour } from "@/lib/matchHours";

export const DASHBOARD_REFRESH_MS = 60_000;
/** Events often come a few at a time: one read after they settle. */
export const NEW_EVENT_SETTLE_MS = 1_500;

/** A number that changes every `everyMs`, and `settleMs` after `newest` (the latest event's id) changes. */
export function useRefreshSignal(newest: string | undefined, everyMs = DASHBOARD_REFRESH_MS, settleMs = NEW_EVENT_SETTLE_MS): number {
  const [signal, setSignal] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSignal((n) => n + 1), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  // The first latest event is what was there already, not news.
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!newest) return;
    if (seen.current === undefined) {
      seen.current = newest;
      return;
    }
    if (seen.current === newest) return;
    seen.current = newest;
    const timer = setTimeout(() => setSignal((n) => n + 1), settleMs);
    return () => clearTimeout(timer);
  }, [newest, settleMs]);
  return signal;
}

/** The chart's hours, read again whenever `refresh` changes; null until first read. */
export function useMatchHours(tenantId: string | undefined, refresh: number): MatchHour[] | null {
  const [hours, setHours] = useState<MatchHour[] | null>(null);
  useEffect(() => {
    if (!tenantId) {
      setHours(null);
      return;
    }
    let current = true;
    const start = chartStart();
    supabase
      .rpc("match_hours", { p_tenant_id: tenantId, p_since: start.toISOString(), p_hours: CHART_HOURS })
      .then(({ data, error }) => {
        // Not readable just now: what is shown stays until the next read.
        if (current && !error) setHours(matchHours(start, (data ?? []) as CountedHour[]));
      });
    return () => {
      current = false;
    };
  }, [tenantId, refresh]);
  return hours;
}
