import { useState, useRef, useCallback, useEffect } from "react";
import { FolderOpen, Loader2, X, CheckCircle, AlertCircle, Upload, Merge, UserPlus, Ban, AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { useCreatePerson, useUploadEnrollmentImage } from "@/hooks/useEnrollment";
import { useTenant } from "@/contexts/TenantContext";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { runBatchWithDedupe, type BatchDedupeProgress, type BatchItemResult, type BatchItemStatus } from "@/hooks/useBatchDedupe";

interface BatchFile {
  file: File;
  personName: string;
  status: "pending" | "uploading" | "done" | "error";
  error?: string;
}

function fileNameToPersonName(fileName: string): string {
  const base = fileName.replace(/\.[^/.]+$/, "");
  return base
    .replace(/[_\-\.]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const STATUS_ICON: Record<string, React.ReactNode> = {
  pending: <span className="text-[10px] text-muted-foreground">Pending</span>,
  extracting: <Loader2 className="w-4 h-4 text-primary animate-spin" />,
  checking: <Loader2 className="w-4 h-4 text-warning animate-spin" />,
  enrolling: <Loader2 className="w-4 h-4 text-primary animate-spin" />,
  uploading: <Loader2 className="w-4 h-4 text-primary animate-spin" />,
  done: <CheckCircle className="w-4 h-4 text-success" />,
  merged_to_existing: <Merge className="w-4 h-4 text-accent-foreground" />,
  new_enrollment_created: <UserPlus className="w-4 h-4 text-success" />,
  skipped_no_face: <Ban className="w-4 h-4 text-muted-foreground" />,
  failed_quality_check: <AlertTriangle className="w-4 h-4 text-warning" />,
  failed_processing: <AlertCircle className="w-3.5 h-3.5 text-destructive" />,
  error: <AlertCircle className="w-3.5 h-3.5 text-destructive" />,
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
  const [files, setFiles] = useState<BatchFile[]>([]);
  const [tag, setTag] = useState<string>("Employee");
  const [dedupeEnabled, setDedupeEnabled] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [dedupeProgress, setDedupeProgress] = useState<BatchDedupeProgress | null>(null);
  const stopRef = useRef(false);
  const folderInputRef = useRef<HTMLInputElement>(null);

  // Preview object URLs, one per selected file.
  //
  // These were previously created inline in the JSX, so every render allocated
  // a fresh URL for every visible row and none were ever revoked — each one
  // pinning a full-resolution image in memory for the life of the document.
  // Both modes re-render the list repeatedly while working (the dedupe pipeline
  // reports progress up to five times per file, legacy mode calls setFiles
  // twice per file), so a large batch could exhaust the tab.
  //
  // They are keyed to the selection rather than to `files`, because `files`
  // gets a new array identity on every status update while the underlying File
  // objects stay the same.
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

  const createPerson = useCreatePerson();
  const uploadImage = useUploadEnrollmentImage();
  const { currentTenant } = useTenant();
  const qc = useQueryClient();

  const handleFolderSelect = useCallback((fileList: FileList | null) => {
    if (!fileList) return;
    const imageFiles = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0) {
      toast.error("No image files found in selected folder");
      return;
    }
    replacePreviews(imageFiles);
    setFiles(
      imageFiles.map((file) => ({
        file,
        personName: fileNameToPersonName(file.name),
        status: "pending",
      }))
    );
    setDedupeProgress(null);
  }, [replacePreviews]);

  // ─── Legacy flow (dedupe OFF) ───
  const handleProcessLegacy = async () => {
    if (files.length === 0) return;
    setProcessing(true);
    setProgress(0);
    stopRef.current = false;

    const updated = [...files];
    let successCount = 0;

    for (let i = 0; i < updated.length; i++) {
      if (stopRef.current) {
        for (let j = i; j < updated.length; j++) {
          if (updated[j].status === "pending") updated[j].status = "pending";
        }
        setFiles([...updated]);
        break;
      }

      const entry = updated[i];
      entry.status = "uploading";
      setFiles([...updated]);

      try {
        const person = await createPerson.mutateAsync({
          display_name: entry.personName,
          tags: [tag],
        });
        await uploadImage.mutateAsync({
          personId: person.id,
          file: entry.file,
        });
        entry.status = "done";
        successCount++;
      } catch (err: any) {
        entry.status = "error";
        entry.error = err?.message || "Unknown error";
      }

      setProgress(((i + 1) / updated.length) * 100);
      setFiles([...updated]);
    }

    setProcessing(false);
    const stopped = stopRef.current;
    stopRef.current = false;
    toast.success(`Batch ${stopped ? "stopped" : "complete"}: ${successCount}/${updated.length} enrolled`);
  };

  // ─── Dedupe flow ───
  const handleProcessDedupe = async () => {
    if (files.length === 0 || !currentTenant?.id) return;
    setProcessing(true);
    setProgress(0);
    setDedupeProgress(null);
    stopRef.current = false;

    const result = await runBatchWithDedupe({
      files: files.map((f) => ({ file: f.file, personName: f.personName })),
      tenantId: currentTenant.id,
      tag,
      threshold: 0.6,
      stopRef,
      onProgress: (p) => {
        setDedupeProgress(p);
        setProgress((p.current / p.total) * 100);
      },
    });

    qc.invalidateQueries({ queryKey: ["persons", currentTenant.id] });
    setProcessing(false);

    const s = result.summary;
    if (s) {
      toast.success(
        `Batch complete: ${s.totalNewEnrollments} new, ${s.totalMerged} merged, ${s.totalSkipped + s.totalFailed} skipped/failed`
      );
    }
  };

  const handleProcess = dedupeEnabled ? handleProcessDedupe : handleProcessLegacy;

  const handleStop = () => {
    stopRef.current = true;
  };

  const handleClose = () => {
    if (processing) return;
    clearPreviews();
    setFiles([]);
    setProgress(0);
    setDedupeProgress(null);
    onOpenChange(false);
  };

  // Compute counts for both modes
  const legacyDoneCount = files.filter((f) => f.status === "done").length;
  const legacyErrorCount = files.filter((f) => f.status === "error").length;
  const isComplete = dedupeEnabled
    ? dedupeProgress?.phase === "done"
    : legacyDoneCount > 0 && !processing;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="bg-card border-border max-w-xl max-h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl flex items-center gap-2">
            <FolderOpen className="w-5 h-5" /> Batch Enroll from Folder
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 flex-1 overflow-hidden flex flex-col">
          {/* Folder picker */}
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Select a folder of face images. Each file becomes a new person (filename → name).
            </p>
            <div className="flex items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => folderInputRef.current?.click()}
                disabled={processing}
              >
                <Upload className="w-4 h-4 mr-1" />
                {files.length > 0 ? `${files.length} images selected` : "Select Folder"}
              </Button>
              <input
                ref={folderInputRef}
                type="file"
                className="hidden"
                multiple
                accept="image/*"
                {...({ webkitdirectory: "", directory: "" } as any)}
                onChange={(e) => handleFolderSelect(e.target.files)}
              />
            </div>
          </div>

          {/* Tag selector + Dedupe toggle */}
          <div className="flex items-end gap-4">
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

          {/* Progress */}
          {processing && (
            <div className="space-y-2">
              <Progress value={progress} className="h-2" />
              <div className="flex items-center justify-between">
                <p className="text-xs text-muted-foreground">
                  {dedupeEnabled && dedupeProgress
                    ? `${dedupeProgress.phase === "extracting" ? "Processing" : "Enrolling"} ${dedupeProgress.current}/${dedupeProgress.total}`
                    : `Processing ${Math.round(progress)}% — ${legacyDoneCount} done, ${legacyErrorCount} errors`}
                </p>
                <Button variant="destructive" size="sm" onClick={handleStop} className="h-7 text-xs px-3">
                  <X className="w-3 h-3 mr-1" /> Stop
                </Button>
              </div>
            </div>
          )}

          {/* File list — dedupe mode */}
          {dedupeEnabled && dedupeProgress && dedupeProgress.results.length > 0 && (
            <div className="flex-1 overflow-y-auto border border-border/30 rounded divide-y divide-border/20 min-h-0">
              {dedupeProgress.results.map((r, i) => (
                <div key={i} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <div className="w-8 h-8 rounded bg-background border border-border overflow-hidden flex-shrink-0">
                    {previewUrls[i] && (
                      <img
                        src={previewUrls[i]}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="truncate text-foreground block">{r.personName}</span>
                    {r.status === "merged_to_existing" && r.matchedPersonName && (
                      <span className="text-[10px] text-muted-foreground">
                        → {r.matchedPersonName} ({((r.similarity || 0) * 100).toFixed(1)}%)
                      </span>
                    )}
                    {r.status === "failed_processing" && r.error && (
                      <span className="text-[10px] text-destructive">{r.error.slice(0, 50)}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {STATUS_ICON[r.status] || null}
                    {STATUS_LABEL[r.status] && (
                      <span className="text-[10px] text-muted-foreground">{STATUS_LABEL[r.status]}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* File list — legacy mode */}
          {!dedupeEnabled && files.length > 0 && (
            <div className="flex-1 overflow-y-auto border border-border/30 rounded divide-y divide-border/20 min-h-0">
              {files.map((entry, i) => (
                <div key={i} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <div className="w-8 h-8 rounded bg-background border border-border overflow-hidden flex-shrink-0">
                    {previewUrls[i] && (
                      <img
                        src={previewUrls[i]}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    )}
                  </div>
                  <span className="flex-1 truncate text-foreground">{entry.personName}</span>
                  {STATUS_ICON[entry.status] || null}
                  {entry.status === "error" && (
                    <span className="text-[10px] text-destructive">{entry.error?.slice(0, 30)}</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Dedupe summary */}
          {dedupeEnabled && dedupeProgress?.summary && (
            <div className="rounded border border-border/40 bg-background/50 p-3 text-xs space-y-1">
              <p className="font-medium text-foreground">Batch Summary</p>
              <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-muted-foreground">
                <span>Total input:</span><span className="text-foreground">{dedupeProgress.summary.totalInput}</span>
                <span>Faces detected:</span><span className="text-foreground">{dedupeProgress.summary.totalFacesDetected}</span>
                <span>New enrollments:</span><span className="text-success">{dedupeProgress.summary.totalNewEnrollments}</span>
                <span>Merged to existing:</span><span className="text-accent-foreground">{dedupeProgress.summary.totalMerged}</span>
                <span>Skipped / failed:</span><span className="text-destructive">{dedupeProgress.summary.totalSkipped + dedupeProgress.summary.totalFailed}</span>
              </div>
            </div>
          )}

          {/* Legacy summary */}
          {!dedupeEnabled && !processing && legacyDoneCount > 0 && (
            <p className="text-sm text-success flex items-center gap-1">
              <CheckCircle className="w-4 h-4" />
              {legacyDoneCount} person(s) enrolled successfully.
              {legacyErrorCount > 0 && (
                <span className="text-destructive ml-2">{legacyErrorCount} failed.</span>
              )}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={handleClose} disabled={processing}>
            {isComplete ? "Close" : "Cancel"}
          </Button>
          {files.length > 0 && !isComplete && (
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
    </Dialog>
  );
}
