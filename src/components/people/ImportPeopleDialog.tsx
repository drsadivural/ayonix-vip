/**
 * People from a CSV file. The file is read in the browser, the server checks
 * every row without changing anything, and only then are the good rows
 * imported. Photos are not part of a file: they are added afterwards.
 */
import { useRef, useState } from "react";
import { Download, FileUp, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { errorsCsv, importTemplate, readImport, type ImportRow } from "@/lib/personImport";
import { useImportPeople, usePersonFields, type ImportResult } from "./data";
import { usePeopleText, type PeopleKey } from "./strings";

function download(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const ACTION_STYLE = { create: "text-success", update: "text-primary", error: "text-destructive" } as const;

export default function ImportPeopleDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const text = usePeopleText();
  const fields = usePersonFields(open);
  const check = useImportPeople();
  const commit = useImportPeople();
  const fileRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [unknown, setUnknown] = useState<string[]>([]);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [done, setDone] = useState<ImportResult | null>(null);

  const reset = () => { setRows([]); setProblem(null); setUnknown([]); setPreview(null); setDone(null); check.reset(); commit.reset(); };
  const close = (next: boolean) => { if (!next) reset(); onOpenChange(next); };

  const choose = async (file: File) => {
    reset();
    const parsed = readImport(await file.text(), fields.data ?? []);
    setUnknown(parsed.unknown);
    if (parsed.problem) { setProblem(text(`import.problem.${parsed.problem}` as PeopleKey)); return; }
    setRows(parsed.rows);
    check.mutate({ rows: parsed.rows, commit: false }, {
      onSuccess: setPreview,
      onError: (e) => setProblem(text("import.checkFailed", { reason: (e as Error).message })),
    });
  };
  const run = () => commit.mutate({ rows, commit: true }, {
    onSuccess: (r) => { setDone(r); setPreview(r); },
    onError: (e) => setProblem(text("common.failed", { reason: (e as Error).message })),
  });

  const good = preview ? preview.rows.filter((r) => r.action !== "error").length : 0;
  const shown = done ?? preview;
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto" data-testid="import-people">
        <DialogHeader>
          <DialogTitle>{text("import.title")}</DialogTitle>
          <DialogDescription>{text("import.intro")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => fileRef.current?.click()} disabled={check.isPending || commit.isPending}
            className="inline-flex items-center gap-2 px-3 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
            <FileUp className="w-4 h-4" strokeWidth={1.5} />{text(shown ? "import.another" : "import.choose")}
          </button>
          <button type="button" onClick={() => download("people.csv", importTemplate(fields.data ?? []))}
            className="inline-flex items-center gap-2 px-3 py-2 text-sm border border-border rounded hover:bg-accent/20">
            <Download className="w-4 h-4" strokeWidth={1.5} />{text("import.template")}
          </button>
          <input ref={fileRef} type="file" accept=".csv,text/csv,text/plain" className="hidden" data-testid="import-file"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void choose(f); e.target.value = ""; }} />
        </div>
        {unknown.length > 0 && <p className="text-xs text-warning">{text("import.unknown", { columns: unknown.join(", ") })}</p>}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        {check.isPending && <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />{text("import.checking")}</p>}
        {shown && (
          <>
            <p role="status" className="text-sm text-foreground">
              {done
                ? text("import.done", { created: done.created, updated: done.updated })
                : text("import.summary", { create: shown.created, update: shown.updated, failed: shown.failed })}
            </p>
            <div className="border border-border rounded max-h-72 overflow-auto">
              <table className="w-full text-xs">
                <thead className="bg-muted/30 text-muted-foreground sticky top-0">
                  <tr><th className="text-left px-2 py-1.5">{text("import.row")}</th><th className="text-left px-2 py-1.5">{text("import.person")}</th><th className="text-left px-2 py-1.5">{text("import.result")}</th></tr>
                </thead>
                <tbody>
                  {shown.rows.map((r) => (
                    <tr key={r.row} className="border-t border-border/40 align-top">
                      <td className="px-2 py-1.5 text-muted-foreground">{r.row + 1}</td>
                      <td className="px-2 py-1.5">{r.name}{r.external_id && <span className="text-muted-foreground"> · {r.external_id}</span>}</td>
                      <td className={`px-2 py-1.5 ${ACTION_STYLE[r.action]}`}>
                        {text(`import.${r.action}` as PeopleKey)}{r.errors.length > 0 && <span className="text-foreground">: {r.errors.join(" ")}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap gap-2 items-center">
              {!done && (good > 0
                ? (
                  <button type="button" onClick={run} disabled={commit.isPending}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
                    {commit.isPending && <Loader2 className="w-4 h-4 animate-spin" />}{text("import.run", { n: good })}
                  </button>
                )
                : <p className="text-sm text-muted-foreground">{text("import.nothing")}</p>)}
              {shown.failed > 0 && (
                <button type="button" onClick={() => download("people-problems.csv", errorsCsv(shown.rows))}
                  className="inline-flex items-center gap-2 px-3 py-2 text-sm border border-border rounded hover:bg-accent/20">
                  <Download className="w-4 h-4" strokeWidth={1.5} />{text("import.errorsFile")}
                </button>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
