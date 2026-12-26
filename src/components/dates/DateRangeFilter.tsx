/** Which days a list shows: any, a usual choice (today, last 7 days…), or days picked on a calendar. */
import { useState } from "react";
import { CalendarDays, X } from "lucide-react";
import type { DateRange } from "react-day-picker";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useI18n } from "@/contexts/I18nContext";
import { dayKey, dayStart, PRESETS, presetRange, rangeLabel, rangeOf, type DayRange } from "@/lib/dateRange";

export function DateRangeFilter({ value, onChange, label, className = "h-10" }: {
  value: DayRange | null;
  onChange: (r: DayRange | null) => void;
  /** What is dated, when it is not plain ("Enrolled"). */
  label?: string;
  className?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  // The first day picked, while the last one is awaited.
  const [half, setHalf] = useState<Date | null>(null);
  const shown: DateRange | undefined = half
    ? { from: half, to: undefined }
    : value ? { from: dayStart(value.from)!, to: dayStart(value.to)! } : undefined;

  const pick = (r: DayRange | null) => {
    onChange(r);
    setHalf(null);
    setOpen(false);
  };
  const onDay = (day: Date) => {
    if (!half) setHalf(day);
    else pick(rangeOf(dayKey(half), dayKey(day)));
  };

  return (
    <div className="inline-flex items-center gap-1">
      <Popover open={open} onOpenChange={(o) => { setOpen(o); setHalf(null); }}>
        <PopoverTrigger asChild>
          <button type="button" data-testid="date-filter"
            className={`${className} inline-flex items-center gap-2 whitespace-nowrap rounded border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              value ? "border-primary/50 bg-primary/10 text-foreground" : "border-border bg-card text-muted-foreground hover:text-foreground"}`}>
            <CalendarDays className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden />
            {label && <span>{label}:</span>}
            {value ? rangeLabel(value) : t("dates.any")}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-0" data-testid="date-filter-panel">
          <div className="flex flex-wrap gap-1.5 border-b border-border p-3">
            {PRESETS.map((p) => {
              const r = presetRange(p);
              const on = !half && value?.from === r.from && value?.to === r.to;
              return (
                <button key={p} type="button" aria-pressed={on} onClick={() => pick(r)}
                  className={`rounded border px-2.5 py-1 text-xs transition-colors ${on ? "border-primary/50 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}>
                  {t(`dates.${p}`)}
                </button>
              );
            })}
          </div>
          <Calendar className="mx-auto w-fit" mode="range" selected={shown} onSelect={(_, day) => onDay(day)}
            defaultMonth={value ? dayStart(value.to)! : undefined} disabled={{ after: new Date() }} />
          <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {half ? t("dates.pickLast") : t("dates.pickFirst")}
          </p>
        </PopoverContent>
      </Popover>
      {value && (
        <button type="button" onClick={() => pick(null)} aria-label={t("dates.clear")} title={t("dates.clear")}
          className="rounded p-1.5 text-muted-foreground hover:bg-accent/50 hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
