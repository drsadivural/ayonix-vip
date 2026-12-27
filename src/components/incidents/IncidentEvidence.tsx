import { useRef, useState } from "react";
import { Copy, Download, FileText, Film, Image as ImageIcon, Trash2, Upload } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "@/components/ui/sonner";
import {
  EVIDENCE_MAX_BYTES, evidenceDownloadUrl, useEvidenceRemove, useEvidenceUpload, useIncidentEvidence,
  type Incident, type IncidentEvidence as Evidence,
} from "./data";
import { formatBytes, errorMessage } from "./present";
import { OutlineButton } from "./parts";
import { useIncidentsText } from "./strings";

const KIND_ICON = { image: ImageIcon, video: Film, document: FileText } as const;

/**
 * The incident's files. A file's SHA-256 is computed here, in the browser,
 * from the bytes that are uploaded, and is shown with it so that a copy can
 * be checked against it later.
 */
export function IncidentEvidence({ incident, canManage }: { incident: Pick<Incident, "id" | "tenant_id">; canManage: boolean }) {
  const text = useIncidentsText();
  const evidence = useIncidentEvidence(incident.id);
  const upload = useEvidenceUpload(incident);
  const remove = useEvidenceRemove();
  const input = useRef<HTMLInputElement>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Evidence | null>(null);
  const rows = evidence.data ?? [];

  const add = async (files: File[]) => {
    for (const file of files) {
      if (file.size > EVIDENCE_MAX_BYTES) {
        toast.error(text("tooLarge", { file: file.name }));
        continue;
      }
      setWorking(file.name);
      try {
        await upload.mutateAsync(file);
        toast.success(text("evidenceAdded", { file: file.name }));
      } catch (e) {
        toast.error(text("actionFailed", { error: errorMessage(e) }));
      }
    }
    setWorking(null);
  };

  const download = async (e: Evidence) => {
    try {
      const url = await evidenceDownloadUrl(e);
      const a = document.createElement("a");
      a.href = url;
      a.download = e.file_name;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      toast.error(text("actionFailed", { error: errorMessage(err) }));
    }
  };

  return (
    <div className="space-y-3">
      {canManage && (
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={input}
            type="file"
            multiple
            data-testid="evidence-input"
            className="sr-only"
            tabIndex={-1}
            aria-label={text("addFile")}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (files.length) void add(files);
            }}
          />
          <OutlineButton icon={Upload} busy={!!working} disabled={!!working} onClick={() => input.current?.click()}>
            {text("addFile")}
          </OutlineButton>
          {working && <span role="status" className="min-w-0 break-words text-xs text-muted-foreground">{text("uploading", { file: working })}</span>}
        </div>
      )}

      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{text("noEvidence")}</p>
      ) : (
        <ul data-testid="incident-evidence" className="space-y-3">
          {rows.map((e) => {
            const Icon = KIND_ICON[e.kind] ?? FileText;
            return (
              <li key={e.id} data-testid={`evidence-${e.id}`} className="rounded-xl border border-border p-3">
                <div className="flex items-start gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                    <Icon className="h-5 w-5" strokeWidth={1.5} aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="break-all text-sm font-medium text-foreground">{e.file_name}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {text(`evidence.${e.kind}`)} · {formatBytes(e.size_bytes, text.locale)} · {text.when(e.created_at)}
                      {e.added_by_name ? ` · ${text("addedBy", { name: e.added_by_name })}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <OutlineButton icon={Download} aria-label={text("download")} title={text("download")} onClick={() => void download(e)} className="w-10 px-0" />
                    {canManage && (
                      <OutlineButton icon={Trash2} aria-label={text("remove")} title={text("remove")} onClick={() => setRemoving(e)} className="w-10 px-0 text-destructive" />
                    )}
                  </div>
                </div>
                <div className="mt-2 flex items-start gap-2 rounded-lg bg-muted/40 px-3 py-2" title={text("hashHint")}>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">{text("sha256")}</p>
                    <p data-testid={`evidence-hash-${e.id}`} dir="ltr" className="break-all font-mono text-xs text-foreground">{e.sha256}</p>
                  </div>
                  <button
                    type="button"
                    aria-label={text("copyHash")}
                    title={text("copyHash")}
                    onClick={() => navigator.clipboard?.writeText(e.sha256).then(() => toast.success(text("hashCopied")), () => {})}
                    className="grid h-10 w-10 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Copy className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > 0 && <p className="text-xs text-muted-foreground">{text("hashHint")}</p>}

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent className="w-[calc(100vw-1.5rem)] max-w-md rounded-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>{text("removeTitle")}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{text("removeText", { file: removing?.file_name ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-10">{text("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="h-10 bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (!removing) return;
                remove.mutate(removing.id, { onError: (e) => toast.error(text("actionFailed", { error: errorMessage(e) })) });
                setRemoving(null);
              }}
            >
              {text("remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
