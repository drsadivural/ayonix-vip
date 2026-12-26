/**
 * Search by photo: the events a person appears in. The photo's largest face
 * is compared with the faces of the events (their kept templates), on the
 * server; Event History then lists the events found, most alike first.
 */
import { useEffect, useRef, useState, type DragEvent } from "react";
import { ImageUp, Loader2, ScanSearch } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ChoiceRow } from "@/components/ChoiceRow";
import { useI18n } from "@/contexts/I18nContext";
import { recordRun } from "@/lib/activityLog";
import { photoForSearch, searchByPhoto, type Closeness, type PeriodKey, type PhotoSearch } from "@/hooks/useEventRescan";

export interface PhotoSearchResult extends PhotoSearch {
  /** The photo searched with (a JPEG data URL). */
  photo: string;
  period: PeriodKey;
  closeness: Closeness;
}

export function PhotoSearchDialog({ open, onOpenChange, tenantId, onResult }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId: string;
  onResult: (result: PhotoSearchResult) => void;
}) {
  const { t } = useI18n();
  const [photo, setPhoto] = useState<string | null>(null);
  const nameRef = useRef<string>("");
  const [period, setPeriod] = useState<PeriodKey>("30d");
  const [closeness, setCloseness] = useState<Closeness>("close");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setBusy(false);
      setProblem(null);
    }
  }, [open]);

  const take = async (file: File | undefined | null) => {
    if (!file) return;
    setProblem(null);
    try {
      setPhoto(await photoForSearch(file));
      nameRef.current = file.name;
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };
  const onDrop = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    void take(e.dataTransfer.files?.[0]);
  };

  const search = async () => {
    if (!photo || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const out = await searchByPhoto(tenantId, photo, { period, closeness });
      if (!out.face) {
        setProblem("No face was found in this photo. Choose one where the face is clear and not too small.");
        return;
      }
      void recordRun(tenantId, { kind: "photo_search", fileName: nameRef.current, faces: 1, matched: out.events.length, details: { of: "events" } });
      onResult({ ...out, photo, period, closeness });
      onOpenChange(false);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-w-lg grid-cols-1" data-testid="photo-search-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-body text-lg font-semibold">
            <ScanSearch className="h-4 w-4 text-brand" strokeWidth={1.5} />{t("events.searchByPhoto")}
          </DialogTitle>
          <DialogDescription>
            Find the events a person appears in. The largest face in the photo is searched for.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <button
            type="button"
            onClick={() => input.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={onDrop}
            className="flex h-44 w-full items-center justify-center overflow-hidden rounded border border-dashed border-border bg-muted/20 transition-colors hover:border-primary/40"
          >
            {photo ? (
              <img src={photo} alt="The photo to search with" className="h-full w-full object-contain" />
            ) : (
              <span className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                <ImageUp className="h-6 w-6" strokeWidth={1.5} />
                {t("events.choosePhoto")}
                <span className="text-xs">or drop it here</span>
              </span>
            )}
          </button>
          <input
            ref={input}
            type="file"
            accept="image/*"
            className="hidden"
            aria-label={t("events.choosePhoto")}
            onChange={(e) => {
              void take(e.target.files?.[0]);
              e.target.value = "";
            }}
          />

          <ChoiceRow label={t("events.periodLabel")} value={period} onChange={setPeriod} disabled={busy}
            options={[
              { value: "24h", label: t("events.period24h") }, { value: "7d", label: t("events.period7d") },
              { value: "30d", label: t("events.period30d") }, { value: "all", label: t("events.periodAll") },
            ]} />
          <ChoiceRow label={t("events.resultsLabel")} value={closeness} onChange={setCloseness} disabled={busy}
            options={[{ value: "close", label: t("events.closeMatches") }, { value: "broad", label: t("events.moreResults") }]} />

          {problem && <p className="text-sm text-destructive" role="alert">{problem}</p>}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <button type="button" onClick={() => onOpenChange(false)} disabled={busy}
            className="rounded border border-border px-4 py-2 text-sm text-foreground hover:bg-accent disabled:opacity-50">
            {t("events.close")}
          </button>
          <button type="button" onClick={() => { void search(); }} disabled={!photo || busy}
            className="flex items-center gap-2 rounded bg-primary px-4 py-2 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" strokeWidth={1.5} />}
            {t("events.search")}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
