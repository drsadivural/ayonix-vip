import { useState, useRef, useCallback, useEffect } from "react";
import { FolderOpen, Loader2, X, AlertCircle, Upload, Merge, UserPlus, Ban, AlertTriangle, History } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { recordRun } from "@/lib/activityLog";
import { useTenant } from "@/contexts/TenantContext";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DUPLICATE_THRESHOLD, runBatchWithDedupe, processBatchPhoto, type BatchDedupeProgress, type BatchItemResult } from "@/hooks/useBatchDedupe";
import { setBatchReport, updateBatchResult, useBatchReport } from "@/lib/batchReportStore";
import BatchReport from "./BatchReport";
import CreatePersonDialog from "./CreatePersonDialog";


function fileNameToPersonName(fileName: string): string {
  const base = fileName.replace(/\.[^/.]+$/, "");
  return base
    .replace(/[_\-.]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const STATUS_ICON: Record<string, React.ReactNode> = {
  pending: <span className="text-10 text-muted-foreground">Pending</span>,
  extracting: <Loader2 className="w-4 h-4 text-primary animate-spin" />,
  checking: <Loader2 className="w-4 h-4 text-warning animate-spin" />,
  enrolling: <Loader2 className="w-4 h-4 text-primary animate-spin" />,
  merged_to_existing: <Merge className="w-4 h-4 text-accent-foreground" />,
  new_enrollment_created: <UserPlus className="w-4 h-4 text-success" />,
  skipped_no_face: <Ban className="w-4 h-4 text-muted-foreground" />,
  failed_quality_check: <AlertTriangle className="w-4 h-4 text-warning" />,
  failed_processing: <AlertCircle className="w-3.5 h-3.5 text-destructive" />,
};

const STATUS_LABEL: Record<string, string> = {
  merged_to_existing: "Merged",
  new_enrollment_created: "New",
  skipped_no_face: "No face",
  failed_quality_check: "Quality fail",
  failed_processing: "Failed",
  extracting: "Extracting…",
  checking: "Checking…",
  enrolling: "Enrolling…",
};

export default function BatchEnrollDialog({ open, onOpenChange }: Props) {
  const [files, setFiles] = useState<{ file: File; personName: string }[]>([]);
  const [tag, setTag] = useState<string>("Employee");
  const [dedupeEnabled, setDedupeEnabled] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [live, setLive] = useState<BatchDedupeProgress | null>(null);
  // Showing the last batch's report (kept after the dialog closes) rather than a new selection.
  const [reviewing, setReviewing] = useState(false);
  const [byHand, setByHand] = useState<number | null>(null);
  const stopRef = useRef(false);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const stored = useBatchReport();
  // Another company's report (a platform admin switched) is not offered here.
  const report = stored && stored.tenantId === tenantId ? stored : null;
  const qc = useQueryClient();

  // Preview object URLs, one per photo on screen: the selection, or the
  // reviewed report's photos.
  //
  // These were previously created inline in the JSX, so every render allocated
  // a fresh URL for every visible row and none were ever revoked — each one
  // pinning a full-resolution image in memory for the life of the document.
  // The pipeline reports progress several times per file, so a large batch
  // could exhaust the tab.
  //
  // They are keyed to the photos rather than to state that changes while
  // working, and released when the dialog closes; reopening a report makes
  // them again from its File objects.
  const previewUrlsRef = useRef<string[]>([]);
  const [previewUrls, setPreviewUrls] = useState<string[]>([]);

  const replacePreviews = useCallback((selected: File[]) => {
    previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    const next = selected.map((file) => URL.createObjectURL(file));
    previewUrlsRef.current = next;
    setPreviewUrls(next);
  }, []);

  const clearPreviews = useCallback(() => {
    previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    previewUrlsRef.current = [];
    setPreviewUrls([]);
  }, []);

  // Release anything still held if the dialog unmounts without being closed.
  useEffect(() => {
    return () => {
      previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      previewUrlsRef.current = [];
    };
  }, []);

  const handleFolderSelect = useCallback((fileList: FileList | null) => {
    if (!fileList) return;
    const imageFiles = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0) {
      toast.error("No image files found in selected folder");
      return;
    }
    replacePreviews(imageFiles);
    setFiles(imageFiles.map((file) => ({ file, personName: fileNameToPersonName(file.name) })));
    setLive(null);
    setReviewing(false);
  }, [replacePreviews]);

  const reviewLastBatch = useCallback(() => {
    if (!report) return;
    replacePreviews(report.files);
    setFiles([]);
    setLive(null);
    setReviewing(true);
  }, [report, replacePreviews]);

  const handleProcess = async () => {
    if (files.length === 0 || !tenantId) return;
    setProcessing(true);
    setProgress(0);
    setLive(null);
    stopRef.current = false;

    const result = await runBatchWithDedupe({
      files,
      tenantId,
      tag,
      threshold: DUPLICATE_THRESHOLD,
      dedupe: dedupeEnabled,
      stopRef,
      onProgress: (p) => {
        setLive(p);
        setProgress((p.current / p.total) * 100);
      },
    });

    qc.invalidateQueries({ queryKey: ["persons", tenantId] });
    setProcessing(false);
    const stopped = stopRef.current;
    stopRef.current = false;

    // The report outlives the dialog; the selection becomes the reviewed photos.
    setBatchReport({
      tenantId,
      files: files.map((f) => f.file),
      results: result.results,
      tag,
      dedupe: dedupeEnabled,
      threshold: DUPLICATE_THRESHOLD,
      finishedAt: Date.now(),
      stopped,
    });
    setFiles([]);
    setLive(null);
    setReviewing(true);

    const s = result.summary;
    if (s) {
      void recordRun(tenantId, {
        kind: "batch_enrol", matched: s.totalNewEnrollments + s.totalMerged,
        details: { photos: result.results.length, enrolled: s.totalNewEnrollments, merged: s.totalMerged, skipped: s.totalSkipped + s.totalNotProcessed, failed: s.totalFailed, stopped },
      });
      const problems = s.totalSkipped + s.totalFailed + s.totalNotProcessed;
      toast.success(
        `Batch ${stopped ? "stopped" : "complete"}: ${s.totalNewEnrollments} new, ${s.totalMerged} merged, ${problems} skipped/failed`,
      );
    }
  };

  const retry = useCallback(async (index: number) => {
    if (!report || !tenantId) return;
    const item = report.results.find((r) => r.index === index);
    const file = report.files[index];
    if (!item || !file) return;
    // The batch's people are in the database now, so the duplicate check
    // against it covers them; nothing from the run needs carrying over.
    const result = await processBatchPhoto(
      { tenantId, tag: report.tag, threshold: report.threshold, dedupe: report.dedupe },
      file, item.personName, index, [],
      (step: BatchItemResult) => updateBatchResult(index, step),
    );
    updateBatchResult(index, { ...result, change: "retried", error: result.error });
    qc.invalidateQueries({ queryKey: ["persons", tenantId] });
    if (result.status === "new_enrollment_created" || result.status === "merged_to_existing") {
      toast.success(result.status === "merged_to_existing" ? `Added to ${result.matchedPersonName}` : `Enrolled ${result.personName}`);
    } else {
      toast.error(result.status === "skipped_no_face" ? "Still no face found in this photo" : `Still failing: ${result.error ?? result.status}`);
    }
  }, [report, tenantId, qc]);

  const handleStop = () => {
    stopRef.current = true;
  };

  const handleClose = () => {
    if (processing) return;
    clearPreviews();
    setFiles([]);
    setProgress(0);
    setLive(null);
    setReviewing(false);
    onOpenChange(false);
  };

  const showingReport = reviewing && report && !processing;
  const byHandFile = byHand !== null && report ? report.files[byHand] : null;
  const byHandItem = byHand !== null && report ? report.results.find((r) => r.index === byHand) : null;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className={`bg-card border-border ${showingReport ? "max-w-5xl" : "max-w-xl"} max-h-[90vh] flex flex-col`}>
        <DialogHeader>
          <DialogTitle className="font-display text-2xl flex items-center gap-2">
            <FolderOpen className="w-5 h-5" /> Batch Enroll from Folder
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 flex-1 overflow-hidden flex flex-col min-h-0">
          {!showingReport && (
            <>
              {/* Folder picker */}
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  Select a folder of face images. Each file becomes a new person (filename → name).
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => folderInputRef.current?.click()}
                    disabled={processing}
                  >
                    <Upload className="w-4 h-4 mr-1" />
                    {files.length > 0 ? `${files.length} images selected` : "Select Folder"}
                  </Button>
                  {report && files.length === 0 && !processing && (
                    <Button variant="ghost" size="sm" onClick={reviewLastBatch}>
                      <History className="w-4 h-4 mr-1" />
                      Review the last batch ({report.files.length} photos, {new Date(report.finishedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})
                    </Button>
                  )}
                </div>
              </div>

              {/* Tag selector + Dedupe toggle */}
              <div className="flex flex-wrap items-end gap-4">
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground tracking-widest uppercase">
                    Default Category
                  </label>
                  <Select value={tag} onValueChange={setTag} disabled={processing}>
                    <SelectTrigger className="w-40 bg-background border-border">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Employee">Employee</SelectItem>
                      <SelectItem value="VIP">VIP</SelectItem>
                      <SelectItem value="Visitor">Visitor</SelectItem>
                      <SelectItem value="Blacklist">Blacklist</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex items-center gap-2 pb-1">
                  <Switch
                    id="dedupe-toggle"
                    checked={dedupeEnabled}
                    onCheckedChange={setDedupeEnabled}
                    disabled={processing}
                  />
                  <Label htmlFor="dedupe-toggle" className="text-xs cursor-pointer">
                    Duplicate Check Before Enroll
                  </Label>
                </div>
              </div>
            </>
          )}
          <input
            ref={folderInputRef}
            type="file"
            className="hidden"
            multiple
            accept="image/*"
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(e) => handleFolderSelect(e.target.files)}
          />

          {/* Progress */}
          {processing && (
            <div className="space-y-2">
              <Progress value={progress} className="h-2" />
              <div className="flex items-center justify-between">
                <p className="text-xs text-muted-foreground">
                  {live ? `Processing ${live.current}/${live.total}` : "Starting…"}
                </p>
                <Button variant="destructive" size="sm" onClick={handleStop} className="h-7 text-xs px-3">
                  <X className="w-3 h-3 mr-1" /> Stop
                </Button>
              </div>
            </div>
          )}

          {/* The photos: selected, then as they are processed */}
          {!showingReport && files.length > 0 && (
            <div className="flex-1 overflow-y-auto border border-border/30 rounded divide-y divide-border/20 min-h-0">
              {files.map((entry, i) => {
                const r = live?.results[i];
                return (
                  <div key={i} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <div className="w-8 h-8 rounded bg-background border border-border overflow-hidden flex-shrink-0">
                      {previewUrls[i] && (
                        <img src={previewUrls[i]} alt="" loading="lazy" className="w-full h-full object-cover" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <span className="truncate text-foreground block">{entry.personName}</span>
                      {r?.status === "merged_to_existing" && r.matchedPersonName && (
                        <span className="text-10 text-muted-foreground">
                          → {r.matchedPersonName} ({((r.similarity || 0) * 100).toFixed(1)}%)
                        </span>
                      )}
                      {r?.status === "failed_processing" && r.error && (
                        <span className="text-10 text-destructive">{r.error.slice(0, 60)}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      {STATUS_ICON[r?.status ?? "pending"] || null}
                      {r && STATUS_LABEL[r.status] && (
                        <span className="text-10 text-muted-foreground">{STATUS_LABEL[r.status]}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {showingReport && (
            <BatchReport
              report={report}
              previewUrls={previewUrls}
              tenantId={tenantId}
              onRetry={retry}
              onEnrollByHand={setByHand}
            />
          )}
        </div>

        <DialogFooter className="gap-2">
          {showingReport && (
            <Button variant="outline" onClick={() => folderInputRef.current?.click()}>
              <Upload className="w-4 h-4 mr-1" /> New batch
            </Button>
          )}
          <Button variant="outline" onClick={handleClose} disabled={processing}>
            {showingReport ? "Close" : "Cancel"}
          </Button>
          {!showingReport && files.length > 0 && (
            <Button onClick={handleProcess} disabled={processing || files.length === 0}>
              {processing ? (
                <>
                  <Loader2 className="w-4 h-4 mr-1 animate-spin" /> Processing…
                </>
              ) : (
                `Enroll ${files.length} Person(s)`
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>

      {byHandFile && byHandItem && (
        <CreatePersonDialog
          open
          onOpenChange={(o) => { if (!o) setByHand(null); }}
          initialPhoto={{ file: byHandFile, name: byHandItem.personName, category: report?.tag }}
          onEnrolled={(p) => {
            updateBatchResult(byHandItem.index, {
              status: "new_enrollment_created", change: "enrolled_by_hand", faceFound: true,
              personId: p.id, enrolledAs: p.displayName, error: undefined, embeddingId: undefined, imageRowId: undefined,
            });
            qc.invalidateQueries({ queryKey: ["persons", tenantId] });
          }}
        />
      )}
    </Dialog>
  );
}
