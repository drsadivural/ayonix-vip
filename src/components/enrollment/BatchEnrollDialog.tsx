import { useState, useRef, useCallback } from "react";
import { FolderOpen, Loader2, X, CheckCircle, AlertCircle, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { useCreatePerson, useUploadEnrollmentImage } from "@/hooks/useEnrollment";
import { toast } from "sonner";

interface BatchFile {
  file: File;
  personName: string;
  status: "pending" | "uploading" | "done" | "error";
  error?: string;
}

function fileNameToPersonName(fileName: string): string {
  // Remove extension, replace separators with spaces, title-case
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

export default function BatchEnrollDialog({ open, onOpenChange }: Props) {
  const [files, setFiles] = useState<BatchFile[]>([]);
  const [tag, setTag] = useState<string>("Employee");
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const stopRef = useRef(false);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const createPerson = useCreatePerson();
  const uploadImage = useUploadEnrollmentImage();

  const handleFolderSelect = useCallback((fileList: FileList | null) => {
    if (!fileList) return;
    const imageFiles = Array.from(fileList).filter((f) =>
      f.type.startsWith("image/")
    );
    if (imageFiles.length === 0) {
      toast.error("No image files found in selected folder");
      return;
    }
    setFiles(
      imageFiles.map((file) => ({
        file,
        personName: fileNameToPersonName(file.name),
        status: "pending",
      }))
    );
  }, []);

  const handleProcess = async () => {
    if (files.length === 0) return;
    setProcessing(true);
    setProgress(0);
    stopRef.current = false;

    const updated = [...files];
    let successCount = 0;

    for (let i = 0; i < updated.length; i++) {
      if (stopRef.current) {
        // Mark remaining as pending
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

  const handleStop = () => {
    stopRef.current = true;
  };

  const handleClose = () => {
    if (processing) return;
    setFiles([]);
    setProgress(0);
    onOpenChange(false);
  };

  const doneCount = files.filter((f) => f.status === "done").length;
  const errorCount = files.filter((f) => f.status === "error").length;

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
                /* @ts-ignore — webkitdirectory is non-standard but widely supported */
                {...({ webkitdirectory: "", directory: "" } as any)}
                onChange={(e) => handleFolderSelect(e.target.files)}
              />
            </div>
          </div>

          {/* Tag selector */}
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

          {/* Progress */}
          {processing && (
            <div className="space-y-2">
              <Progress value={progress} className="h-2" />
              <div className="flex items-center justify-between">
                <p className="text-xs text-muted-foreground">
                  Processing {Math.round(progress)}% — {doneCount} done, {errorCount} errors
                </p>
                <Button variant="destructive" size="sm" onClick={handleStop} className="h-7 text-xs px-3">
                  <X className="w-3 h-3 mr-1" /> Stop
                </Button>
              </div>
            </div>
          )}

          {/* File list */}
          {files.length > 0 && (
            <div className="flex-1 overflow-y-auto border border-border/30 rounded divide-y divide-border/20 min-h-0">
              {files.map((entry, i) => (
                <div key={i} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <div className="w-8 h-8 rounded bg-background border border-border overflow-hidden flex-shrink-0">
                    <img
                      src={URL.createObjectURL(entry.file)}
                      alt=""
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <span className="flex-1 truncate text-foreground">{entry.personName}</span>
                  {entry.status === "pending" && (
                    <span className="text-[10px] text-muted-foreground">Pending</span>
                  )}
                  {entry.status === "uploading" && (
                    <Loader2 className="w-4 h-4 text-primary animate-spin" />
                  )}
                  {entry.status === "done" && (
                    <CheckCircle className="w-4 h-4 text-success" />
                  )}
                  {entry.status === "error" && (
                    <span className="flex items-center gap-1 text-[10px] text-destructive">
                      <AlertCircle className="w-3.5 h-3.5" />
                      {entry.error?.slice(0, 30)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Summary after done */}
          {!processing && doneCount > 0 && (
            <p className="text-sm text-success flex items-center gap-1">
              <CheckCircle className="w-4 h-4" />
              {doneCount} person(s) enrolled successfully.
              {errorCount > 0 && (
                <span className="text-destructive ml-2">{errorCount} failed.</span>
              )}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={handleClose} disabled={processing}>
            {doneCount > 0 ? "Close" : "Cancel"}
          </Button>
          {files.length > 0 && doneCount === 0 && (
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
