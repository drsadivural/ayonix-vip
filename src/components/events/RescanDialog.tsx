/**
 * Rescan: past events matched again against the people enrolled now. Each
 * event keeps its own result; what the rescan finds is shown beside it in
 * Event History. Raises no alert and teaches no template.
 */
import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { ChoiceRow } from "@/components/ChoiceRow";
import { useI18n } from "@/contexts/I18nContext";
import { rescanCount, useEventRescan, type PeriodKey, type RescanScope } from "@/hooks/useEventRescan";
import type { RescanFound } from "@/hooks/useEventHistory";

const n = (x: number) => x.toLocaleString();

export function RescanDialog({ open, onOpenChange, tenantId, onPage }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId: string;
  /** Each page's results, for the events listed. */
  onPage: (found: RescanFound[]) => void;
}) {
  const { t } = useI18n();
  const [scope, setScope] = useState<Extract<RescanScope, "unknown" | "all">>("unknown");
  const [period, setPeriod] = useState<PeriodKey>("7d");
  const [count, setCount] = useState<number | null>(null);
  const [counting, setCounting] = useState(false);
  const { progress, run, stop, reset } = useEventRescan(tenantId, onPage);
  const running = progress.state === "running";
  const finished = progress.state === "done" || progress.state === "stopped" || progress.state === "failed";

  // How many events the choice takes (not while it runs).
  useEffect(() => {
    if (!open || running || !tenantId) return;
    let live = true;
    setCounting(true);
    rescanCount(tenantId, scope, period)
      .then((c) => live && setCount(c))
      .catch(() => live && setCount(null))
      .finally(() => live && setCounting(false));
    return () => {
      live = false;
    };
  }, [open, scope, period, tenantId, running]);

  const close = (o: boolean) => {
    if (o) return onOpenChange(true);
    // Closing stops it: what it found so far stays.
    stop();
    reset();
    onOpenChange(false);
  };

  const total = progress.total ?? count;
  const pct = total ? Math.min(100, Math.round((progress.done / total) * 100)) : 0;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-lg grid-cols-1" data-testid="rescan-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-body text-lg font-semibold">
            <RefreshCw className="h-4 w-4 text-brand" strokeWidth={1.5} />{t("events.rescanTitle")}
          </DialogTitle>
          <DialogDescription>
            Match past events again against the people enrolled now. Each event keeps its own result: what the rescan finds
            is shown beside it. No alerts are raised.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <ChoiceRow label={t("events.eventsLabel")} value={scope} onChange={setScope} disabled={running}
            options={[{ value: "unknown", label: t("events.scopeUnknown") }, { value: "all", label: t("events.scopeAll") }]} />
          <ChoiceRow label={t("events.periodLabel")} value={period} onChange={setPeriod} disabled={running}
            options={[
              { value: "24h", label: t("events.period24h") }, { value: "7d", label: t("events.period7d") },
              { value: "30d", label: t("events.period30d") }, { value: "all", label: t("events.periodAll") },
            ]} />

          {progress.state === "idle" && (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {counting ? "Counting the events…" : count === null ? "" : count === 1 ? "1 event to rescan." : `${n(count)} events to rescan.`}
            </p>
          )}

          {progress.state !== "idle" && (
            <div className="space-y-2" aria-live="polite">
              <Progress value={finished && progress.state === "done" ? 100 : pct} className="h-2" />
              <p className="text-sm text-foreground">
                {running ? "Rescanning… " : progress.state === "done" ? "Done: " : progress.state === "stopped" ? "Stopped: " : "Stopped by an error: "}
                {n(progress.done)}{total !== null ? ` of ${n(total)}` : ""} event{progress.done === 1 ? "" : "s"} rescanned
              </p>
              <p className="text-xs text-muted-foreground">
                {progress.changed === 1 ? "1 matched someone new" : `${n(progress.changed)} matched someone new`}
                {progress.missing > 0 && ` · ${n(progress.missing)} without a face to match`}
                {progress.failed > 0 && ` · ${n(progress.failed)} could not be read`}
              </p>
              {progress.error && <p className="text-xs text-destructive">{progress.error}</p>}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          {running ? (
            <button type="button" onClick={stop}
              className="rounded border border-border px-4 py-2 text-sm text-foreground hover:bg-accent">
              {t("events.stop")}
            </button>
          ) : (
            <>
              <button type="button" onClick={() => close(false)}
                className="rounded border border-border px-4 py-2 text-sm text-foreground hover:bg-accent">
                {t("events.close")}
              </button>
              <button type="button" onClick={() => { void run(scope, period); }} disabled={counting || count === 0}
                className="flex items-center gap-2 rounded bg-primary px-4 py-2 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50">
                {counting ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" strokeWidth={1.5} />}
                {finished ? t("events.rescanAgain") : t("events.startRescan")}
              </button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
