import { useState, useCallback, memo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { invokeFunction } from "@/lib/edgeFunctions";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";
import StableInputField from "@/components/StableInputField";
import { Search, Upload, FileCheck, AlertTriangle, Loader2 } from "lucide-react";

interface OnnxFile {
  filename: string;
  path: string;
  size: number | null;
  lastModified: string | null;
  downloadUrl: string;
}

const WORK_TYPES = [
  { value: "fd", label: "FD Model – Face Detection" },
  { value: "fr", label: "FR Model – Face Recognition / Embedding" },
  { value: "tracker", label: "Face Tracking Model" },
  { value: "expression", label: "Face Expression Model" },
  { value: "gender_age", label: "Gender/Age Model" },
  { value: "race", label: "Race Analysis Model" },
  { value: "illumination", label: "Illumination Model" },
  { value: "mask", label: "Mask Detection Model" },
];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

const AddFaceModelDialog = memo(({ open, onOpenChange, onSuccess }: Props) => {
  const [sourceMode, setSourceMode] = useState<"online" | "offline">("online");
  const [modelName, setModelName] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [workType, setWorkType] = useState("");
  const [description, setDescription] = useState("");
  const [architecture, setArchitecture] = useState("");
  const [embeddingDim, setEmbeddingDim] = useState("512");
  const [trainingDataset, setTrainingDataset] = useState("");

  // Online
  const [hfUrl, setHfUrl] = useState("");
  const [discovering, setDiscovering] = useState(false);
  const [onnxFiles, setOnnxFiles] = useState<OnnxFile[]>([]);
  const [selectedOnnx, setSelectedOnnx] = useState("");
  const [hfError, setHfError] = useState("");
  const [repoInfo, setRepoInfo] = useState<{ repo_name?: string; description?: string } | null>(null);

  // Offline
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  const [busy, setBusy] = useState(false);

  const resetForm = useCallback(() => {
    setSourceMode("online");
    setModelName("");
    setVersion("1.0.0");
    setWorkType("");
    setDescription("");
    setArchitecture("");
    setEmbeddingDim("512");
    setTrainingDataset("");
    setHfUrl("");
    setOnnxFiles([]);
    setSelectedOnnx("");
    setHfError("");
    setRepoInfo(null);
    setUploadFile(null);
  }, []);

  const handleDiscover = useCallback(async () => {
    if (!hfUrl.trim()) return;
    setDiscovering(true);
    setHfError("");
    setOnnxFiles([]);
    setSelectedOnnx("");
    setRepoInfo(null);

    try {
      const { data, error } = await invokeFunction("model-management", {
        body: { action: "discover_hf", url: hfUrl.trim() },
      });

      if (error) {
        setHfError(error.message || "Discovery failed");
      } else if (data?.error) {
        setHfError(data.error);
      } else {
        setRepoInfo({ repo_name: data.repo_name, description: data.description });
        setOnnxFiles(data.onnx_files || []);
        if (data.onnx_files?.length === 0) {
          setHfError("No ONNX files found in this repository.");
        } else if (data.onnx_files?.length === 1) {
          setSelectedOnnx(data.onnx_files[0].path);
        }
        if (!modelName && data.repo_name) {
          setModelName(data.repo_name.split("/").pop() || data.repo_name);
        }
      }
    } catch (err: any) {
      setHfError(err.message || "Network error");
    }
    setDiscovering(false);
  }, [hfUrl, modelName]);

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (!file.name.endsWith(".onnx")) {
        toast({ title: "Invalid file", description: "Only .onnx files are accepted", variant: "destructive" });
        return;
      }
      if (file.size > 500 * 1024 * 1024) {
        toast({ title: "File too large", description: "Max file size is 500MB", variant: "destructive" });
        return;
      }
      setUploadFile(file);
      if (!modelName) setModelName(file.name.replace(".onnx", ""));
    }
  }, [modelName]);

  const handleSubmit = useCallback(async () => {
    if (!modelName.trim()) {
      toast({ title: "Error", description: "Model name is required", variant: "destructive" });
      return;
    }
    if (!workType) {
      toast({ title: "Error", description: "Model work/type is required", variant: "destructive" });
      return;
    }

    setBusy(true);

    try {
      let artifactUrl = "";
      let artifactPath = "";
      let artifactFilename = "";

      if (sourceMode === "online") {
        if (!selectedOnnx) {
          toast({ title: "Error", description: "Select an ONNX file from discovery results", variant: "destructive" });
          setBusy(false);
          return;
        }
        const selected = onnxFiles.find(f => f.path === selectedOnnx);
        artifactUrl = selected?.downloadUrl || "";
        artifactPath = selected?.path || "";
        artifactFilename = selected?.filename || "";
      } else {
        if (!uploadFile) {
          toast({ title: "Error", description: "Upload an ONNX file", variant: "destructive" });
          setBusy(false);
          return;
        }

        // Upload to storage
        setUploading(true);
        const filePath = `face-models/${Date.now()}-${uploadFile.name}`;
        const { error: uploadError } = await supabase.storage
          .from("model-artifacts")
          .upload(filePath, uploadFile);

        if (uploadError) {
          toast({ title: "Upload failed", description: uploadError.message, variant: "destructive" });
          setUploading(false);
          setBusy(false);
          return;
        }
        setUploading(false);
        artifactPath = filePath;
        artifactFilename = uploadFile.name;
      }

      const { data, error } = await invokeFunction("model-management", {
        body: {
          action: "add_face_model",
          model_name: modelName.trim(),
          version: version.trim() || "1.0.0",
          source_mode: sourceMode,
          model_work_type: workType,
          artifact_url: artifactUrl || undefined,
          artifact_path: artifactPath,
          artifact_filename: artifactFilename,
          architecture: architecture.trim(),
          embedding_dim: parseInt(embeddingDim) || 512,
          training_dataset: trainingDataset.trim(),
          description: description.trim(),
        },
      });

      if (error || data?.error) {
        toast({ title: "Error", description: error?.message || data?.error, variant: "destructive" });
      } else {
        toast({ title: "Model added", description: `${modelName} registered successfully.` });
        resetForm();
        onOpenChange(false);
        onSuccess();
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setBusy(false);
  }, [modelName, workType, sourceMode, selectedOnnx, onnxFiles, uploadFile, version, architecture, embeddingDim, trainingDataset, description, resetForm, onOpenChange, onSuccess]);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) resetForm(); onOpenChange(o); }}>
      <DialogContent className="bg-card border-border max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">Add Face Model</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Source Mode */}
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Source Mode</Label>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={sourceMode === "online" ? "default" : "outline"}
                onClick={() => setSourceMode("online")}
              >
                <Search className="w-4 h-4 mr-1" />Online (Hugging Face)
              </Button>
              <Button
                type="button"
                size="sm"
                variant={sourceMode === "offline" ? "default" : "outline"}
                onClick={() => setSourceMode("offline")}
              >
                <Upload className="w-4 h-4 mr-1" />Offline (Upload)
              </Button>
            </div>
          </div>

          {/* Online: Hugging Face URL */}
          {sourceMode === "online" && (
            <div className="space-y-3">
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">Hugging Face URL</Label>
                <div className="flex gap-2">
                  <StableInputField
                    value={hfUrl}
                    onChange={setHfUrl}
                    placeholder="https://huggingface.co/deepinsight/insightface"
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    onClick={handleDiscover}
                    disabled={discovering || !hfUrl.trim()}
                    size="sm"
                  >
                    {discovering ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                    Discover
                  </Button>
                </div>
              </div>

              {hfError && (
                <div className="flex items-center gap-2 text-xs text-destructive bg-destructive/10 rounded px-3 py-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {hfError}
                </div>
              )}

              {discovering && (
                <div className="space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              )}

              {repoInfo && (
                <div className="text-xs text-muted-foreground bg-surface rounded p-3">
                  <p className="font-medium text-foreground">{repoInfo.repo_name}</p>
                  {repoInfo.description && <p className="mt-1">{repoInfo.description}</p>}
                </div>
              )}

              {onnxFiles.length > 0 && (
                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">
                    Discovered ONNX Files ({onnxFiles.length})
                  </Label>
                  <div className="space-y-1 max-h-48 overflow-y-auto">
                    {onnxFiles.map((f) => (
                      <label
                        key={f.path}
                        className={`flex items-center gap-3 p-2 rounded cursor-pointer transition-colors ${
                          selectedOnnx === f.path
                            ? "bg-primary/10 border border-primary/30"
                            : "bg-surface hover:bg-accent"
                        }`}
                      >
                        <input
                          type="radio"
                          name="onnx-file"
                          value={f.path}
                          checked={selectedOnnx === f.path}
                          onChange={() => setSelectedOnnx(f.path)}
                          className="accent-primary"
                        />
                        <FileCheck className="w-4 h-4 text-muted-foreground shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-mono truncate text-foreground">{f.filename}</p>
                          <p className="text-xs text-muted-foreground truncate">{f.path}</p>
                        </div>
                        {f.size && (
                          <span className="text-xs text-muted-foreground shrink-0">
                            {(f.size / (1024 * 1024)).toFixed(1)} MB
                          </span>
                        )}
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Offline: File Upload */}
          {sourceMode === "offline" && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">ONNX File Upload</Label>
              <input
                type="file"
                accept=".onnx"
                onChange={handleFileChange}
                className="block w-full text-sm text-muted-foreground
                  file:mr-4 file:py-2 file:px-4 file:rounded file:border-0
                  file:text-sm file:bg-primary file:text-primary-foreground
                  hover:file:opacity-80 file:cursor-pointer"
              />
              {uploadFile && (
                <p className="text-xs text-muted-foreground">
                  Selected: {uploadFile.name} ({(uploadFile.size / (1024 * 1024)).toFixed(1)} MB)
                </p>
              )}
              {uploading && <p className="text-xs text-primary">Uploading…</p>}
            </div>
          )}

          {/* Model Work/Type */}
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Model Work / Type *</Label>
            <Select value={workType} onValueChange={setWorkType}>
              <SelectTrigger className="bg-background border-border">
                <SelectValue placeholder="Select model type" />
              </SelectTrigger>
              <SelectContent>
                {WORK_TYPES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Model Name */}
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Model Name *</Label>
            <StableInputField value={modelName} onChange={setModelName} placeholder="e.g. buffalo_l" />
          </div>

          {/* Version */}
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Version</Label>
            <StableInputField value={version} onChange={setVersion} placeholder="1.0.0" />
          </div>

          {/* Description */}
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Description</Label>
            <StableInputField value={description} onChange={setDescription} placeholder="Optional description" />
          </div>

          {/* Architecture & Embedding Dim (for FR models) */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">Architecture</Label>
              <StableInputField value={architecture} onChange={setArchitecture} placeholder="e.g. ArcFace-R50" />
            </div>
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">Embedding Dim</Label>
              <StableInputField value={embeddingDim} onChange={setEmbeddingDim} placeholder="512" />
            </div>
          </div>

          {/* Training Dataset */}
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Training Dataset</Label>
            <StableInputField value={trainingDataset} onChange={setTrainingDataset} placeholder="e.g. MS1MV3" />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => { resetForm(); onOpenChange(false); }}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={busy}>
            {busy ? "Adding…" : "Add Face Model"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});

AddFaceModelDialog.displayName = "AddFaceModelDialog";
export default AddFaceModelDialog;
