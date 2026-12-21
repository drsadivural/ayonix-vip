/**
 * The Matches Today chart's tooltip: the hour under the pointer, how many
 * matches it had, and the latest of them with their faces, who and when.
 * They are read when an hour is first pointed at (and again when its count
 * changes), not with the chart.
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useI18n } from "@/contexts/I18nContext";
import { EventThumb } from "@/components/events/EventThumb";
import { EVENT_SELECT, mapRow, withFreshPhotos, type RealEvent } from "@/hooks/useEventHistory";
import { HOUR_MS, hourLabel, type MatchHour } from "@/lib/matchHours";

export const HOUR_FACES = 6;

/** The hour's latest matches, newest first, with photo links that work now. */
export async function hourMatches(tenantId: string, start: number, limit = HOUR_FACES): Promise<RealEvent[]> {
  const { data, error } = await supabase
    .from("verification_logs")
    .select(EVENT_SELECT)
    .eq("tenant_id", tenantId)
    .eq("matched", true)
    .gte("created_at", new Date(start).toISOString())
    .lt("created_at", new Date(start + HOUR_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return withFreshPhotos((data ?? []).map(mapRow));
}

const clock = (at: string) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function HourFaces({ tenantId, hour }: { tenantId: string; hour: MatchHour }) {
  const { t } = useI18n();
  const { data, isPending, isError } = useQuery({
    queryKey: ["match-hour-faces", tenantId, hour.start, hour.matches],
    queryFn: () => hourMatches(tenantId, hour.start),
    staleTime: 60_000,
  });
  if (isPending) {
    return (
      <div className="mt-2 grid grid-cols-3 gap-2" aria-hidden>
        {Array.from({ length: Math.min(hour.matches, 3) }, (_, i) => (
          <div key={i} className="w-14 h-14 rounded bg-muted/50 animate-pulse" />
        ))}
      </div>
    );
  }
  if (isError || !data?.length) return null;
  const more = hour.matches - data.length;
  return (
    <>
      <ul className="mt-2 grid grid-cols-3 gap-2">
        {data.map((e) => (
          <li key={e.id} className="flex flex-col items-center gap-0.5 text-center" data-testid="match-hour-face">
            <EventThumb event={e} className="w-14 h-14" />
            <span className="text-xs leading-tight text-foreground truncate max-w-[5.5rem]">
              {e.personName ?? t("dashboard.removedPerson")}
            </span>
            <span className="text-xs leading-tight text-muted-foreground tabular-nums">{clock(e.timestamp)}</span>
          </li>
        ))}
      </ul>
      {more > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">{t("dashboard.moreMatches").replace("{n}", String(more))}</p>
      )}
    </>
  );
}

/** Recharts hands it the hour pointed at (`payload`), and whether one is (`active`). */
export function MatchHourTooltip({
  active,
  payload,
  tenantId,
}: {
  active?: boolean;
  payload?: { payload?: MatchHour }[];
  tenantId: string;
}) {
  const { t } = useI18n();
  const hour = active ? payload?.[0]?.payload : undefined;
  if (!hour) return null;
  return (
    <div className="rounded border border-border bg-card p-3 shadow-lg min-w-[11rem] max-w-[20rem]" data-testid="match-hour-tooltip">
      <p className="text-xs text-muted-foreground tabular-nums">
        {hour.time} – {hourLabel(hour.start + HOUR_MS)}
      </p>
      <p className="text-sm font-medium text-foreground">{t("dashboard.matchesInHour").replace("{n}", String(hour.matches))}</p>
      {hour.matches > 0 && <HourFaces tenantId={tenantId} hour={hour} />}
    </div>
  );
}
