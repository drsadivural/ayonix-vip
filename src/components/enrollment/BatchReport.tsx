/**
 * The per-photo report of a batch enrolment.
 *
 * The summary counts are filters: clicking one lists the photos behind it.
 * Clicking a photo shows what happened to it, and what can be done about it:
 *
 *  - merged into someone: compare the two, then enrol it as a new person, or
 *    move it to someone else;
 *  - enrolled as a new person: rename them, or move the photo to someone
 *    already enrolled (the empty new person is then removed);
 *  - skipped or failed: try again, or enrol it by hand.
 */
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, Loader2, Merge, RotateCw, Search, UserPlus, Ban, AlertTriangle, AlertCircle, PenLine, ArrowRightLeft, Hand } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  batchReportCsv,
  describeResult,
  inCategory,
  makeNewPersonFromPhoto,
  moveBatchPhoto,
  otherPhotoOf,
  removePersonIfEmpty,
  renamePerson,
  searchPeople,
  summarize,
  type BatchFilter,
  type BatchItemResult,
  type BatchItemStatus,
} from "@/hooks/useBatchDedupe";
import { updateBatchResult, type BatchReport as Report } from "@/lib/batchReportStore";

interface Props {
  report: Report;
  /** Previews of report.files, by index. */
  previewUrls: string[];
  tenantId: string;
  onRetry: (index: number) => Promise<void>;
  onEnrollByHand: (index: number) => void;
}

const BADGE: Partial<Record<BatchItemStatus, { label: string; icon: React.ReactNode; tone: string }>> = {
  new_enrollment_created: { label: "New person", icon: <UserPlus className="w-3.5 h-3.5" />, tone: "text-success border-success/40" },
  merged_to_existing: { label: "Merged", icon: <Merge className="w-3.5 h-3.5" />, tone: "text-accent-foreground border-accent-foreground/40" },
  skipped_no_face: { label: "No face", icon: <Ban className="w-3.5 h-3.5" />, tone: "text-muted-foreground border-border" },
  failed_quality_check: { label: "Unusable face", icon: <AlertTriangle className="w-3.5 h-3.5" />, tone: "text-warning border-warning/40" },
  failed_processing: { label: "Failed", icon: <AlertCircle className="w-3.5 h-3.5" />, tone: "text-destructive border-destructive/40" },
  not_processed: { label: "Not processed", icon: <Ban className="w-3.5 h-3.5" />, tone: "text-muted-foreground border-border" },
};

function StatusBadge({ status }: { status: BatchItemStatus }) {
  const b = BADGE[status];
  if (!b) return <Loader2 className="w-4 h-4 animate-spin text-primary" />;
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs ${b.tone}`}>
      {b.icon}
      {b.label}
    </span>
  );
}

function shortLine(r: BatchItemResult): string {
  if (r.status === "merged_to_existing") {
    return `→ ${r.enrolledAs ?? r.matchedPersonName}${r.similarity !== undefined && !r.change ? ` · ${(r.similarity * 100).toFixed(0)}%` : ""}`;
  }
  if (r.status === "new_enrollment_created") return r.enrolledAs && r.enrolledAs !== r.personName ? `as ${r.enrolledAs}` : "";
  if (r.status === "failed_processing") return r.error ?? "";
  if (r.status === "skipped_no_face") return "no face found";
  if (r.status === "failed_quality_check") return "unusable face";
  if (r.status === "not_processed") return "batch stopped first";
  return "";
}

/** People search with a result list, for moving a photo. */
function PersonPicker({ tenantId, excludeId, onPick, busy }: {
  tenantId: string;
  excludeId?: string;
  onPick: (p: { id: string; display_name: string }) => void;
  busy: boolean;
}) {
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<{ id: string; display_name: string }[]>([]);
  const [chosen, setChosen] = useState<{ id: string; display_name: string } | null>(null);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      searchPeople(tenantId, q, excludeId)
        .then((rows) => { if (live) setPeople(rows); })
        .catch(() => { if (live) setPeople([]); });
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [tenantId, q, excludeId]);

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="w-4 h-4 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people by name" className="pl-8 h-8 text-sm" aria-label="Search people by name" />
      </div>
      <div className="max-h-36 overflow-y-auto rounded border border-border/40 divide-y divide-border/20">
        {people.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">Nobody found</p>}
        {people.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setChosen(p)}
            className={`w-full text-left px-2 py-1.5 text-sm hover:bg-accent/40 ${chosen?.id === p.id ? "bg-accent/60" : ""}`}
          >
            {p.display_name}
          </button>
        ))}
      </div>
      <Button size="sm" className="w-full" disabled={!chosen || busy} onClick={() => chosen && onPick(chosen)}>
        {busy ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <ArrowRightLeft className="w-4 h-4 mr-1" />}
        {chosen ? `Move to ${chosen.display_name}` : "Choose a person"}
      </Button>
    </div>
  );
}

function Detail({ r, preview, report, tenantId, onRetry, onEnrollByHand }: {
  r: BatchItemResult;
  preview?: string;
  report: Report;
  tenantId: string;
  onRetry: (index: number) => Promise<void>;
  onEnrollByHand: (index: number) => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(r.enrolledAs ?? r.personName);
  const [mode, setMode] = useState<"none" | "new" | "move" | "rename">("none");
  const [theirPhoto, setTheirPhoto] = useState<string | null>(null);

  useEffect(() => {
    setName(r.status === "merged_to_existing" ? r.personName : (r.enrolledAs ?? r.personName));
    setMode("none");
  }, [r.index, r.status, r.enrolledAs, r.personName]);

  // The person it was merged into, to compare faces.
  useEffect(() => {
    setTheirPhoto(null);
    if (r.status !== "merged_to_existing" || !r.personId) return;
    let live = true;
    otherPhotoOf(tenantId, r.personId, r.imageRowId).then((url) => { if (live) setTheirPhoto(url); }).catch(() => {});
    return () => { live = false; };
  }, [tenantId, r.status, r.personId, r.imageRowId]);

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      setMode("none");
    } catch (err) {
      toast.error(`${what}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const makeNew = () => run("Could not enrol as a new person", async () => {
    const displayName = name.trim();
    if (!displayName) throw new Error("give the new person a name");
    const moved = await makeNewPersonFromPhoto(tenantId, report.tag, r, displayName);
    updateBatchResult(r.index, {
      status: "new_enrollment_created", change: "made_new", personId: moved.personId, enrolledAs: displayName,
      embeddingId: moved.embeddingId ?? r.embeddingId, imageRowId: moved.imageRowId ?? r.imageRowId,
    });
    toast.success(`Enrolled ${displayName} as a new person`);
  });

  const moveTo = (p: { id: string; display_name: string }) => run("Could not move the photo", async () => {
    const from = r.personId;
    const moved = await moveBatchPhoto(tenantId, r, p.id);
    // A person this batch created for this photo alone is now empty.
    if (r.status === "new_enrollment_created" && from) await removePersonIfEmpty(tenantId, from);
    updateBatchResult(r.index, {
      status: "merged_to_existing", change: "moved", personId: p.id, enrolledAs: p.display_name,
      embeddingId: moved.embeddingId ?? r.embeddingId, imageRowId: moved.imageRowId ?? r.imageRowId,
    });
    toast.success(`Moved to ${p.display_name}`);
  });

  const rename = () => run("Could not rename", async () => {
    const displayName = name.trim();
    if (!displayName || !r.personId) throw new Error("give the person a name");
    await renamePerson(tenantId, r.personId, displayName);
    // Other photos enrolled as the same person show the new name too.
    for (const other of report.results) {
      if (other.personId === r.personId) updateBatchResult(other.index, { enrolledAs: displayName, ...(other.index === r.index ? { change: "renamed" as const } : {}) });
    }
    toast.success(`Renamed to ${displayName}`);
  });

  const problem = ["skipped_no_face", "failed_quality_check", "failed_processing", "not_processed"].includes(r.status);

  return (
    <div className="space-y-3">
      <div className={`grid gap-2 ${theirPhoto ? "grid-cols-2" : "grid-cols-1"}`}>
        <figure className="space-y-1">
          <div className="aspect-square rounded border border-border bg-background overflow-hidden">
            {preview && <img src={preview} alt={r.fileName} className="w-full h-full object-contain" />}
          </div>
          <figcaption className="text-xs text-muted-foreground truncate" title={r.fileName}>{r.fileName}</figcaption>
        </figure>
        {theirPhoto && (
          <figure className="space-y-1">
            <div className="aspect-square rounded border border-border bg-background overflow-hidden">
              <img src={theirPhoto} alt={`${r.enrolledAs ?? r.matchedPersonName}, enrolled`} className="w-full h-full object-contain" />
            </div>
            <figcaption className="text-xs text-muted-foreground truncate">{r.enrolledAs ?? r.matchedPersonName}, enrolled</figcaption>
          </figure>
        )}
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <p className="font-medium text-foreground truncate">{r.personName}</p>
          <StatusBadge status={r.status} />
        </div>
        <p className="text-sm text-muted-foreground">{describeResult(r)}</p>
      </div>

      {r.status === "merged_to_existing" && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={mode === "new" ? "default" : "outline"} onClick={() => setMode(mode === "new" ? "none" : "new")} disabled={busy}>
            <UserPlus className="w-4 h-4 mr-1" /> Not the same person: enrol as new
          </Button>
          <Button size="sm" variant={mode === "move" ? "default" : "outline"} onClick={() => setMode(mode === "move" ? "none" : "move")} disabled={busy}>
            <ArrowRightLeft className="w-4 h-4 mr-1" /> Move to another person
          </Button>
        </div>
      )}
      {r.status === "new_enrollment_created" && r.personId && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={mode === "rename" ? "default" : "outline"} onClick={() => setMode(mode === "rename" ? "none" : "rename")} disabled={busy}>
            <PenLine className="w-4 h-4 mr-1" /> Rename
          </Button>
          {r.change !== "enrolled_by_hand" && (
            <Button size="sm" variant={mode === "move" ? "default" : "outline"} onClick={() => setMode(mode === "move" ? "none" : "move")} disabled={busy}>
              <Merge className="w-4 h-4 mr-1" /> Already enrolled: move to them
            </Button>
          )}
        </div>
      )}
      {problem && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run("Could not try again", () => onRetry(r.index))}>
            {busy ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <RotateCw className="w-4 h-4 mr-1" />} Try again
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onEnrollByHand(r.index)}>
            <Hand className="w-4 h-4 mr-1" /> Enrol by hand…
          </Button>
        </div>
      )}

      {(mode === "new" || mode === "rename") && (
        <div className="flex gap-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8 text-sm" aria-label="Name" />
          <Button size="sm" onClick={mode === "new" ? makeNew : rename} disabled={busy || !name.trim()}>
            {busy && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
            {mode === "new" ? "Enrol" : "Save"}
          </Button>
        </div>
      )}
      {mode === "move" && <PersonPicker tenantId={tenantId} excludeId={r.personId} onPick={moveTo} busy={busy} />}
    </div>
  );
}

export default function BatchReport({ report, previewUrls, tenantId, onRetry, onEnrollByHand }: Props) {
  const [filter, setFilter] = useState<BatchFilter>("all");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const s = useMemo(() => summarize(report.results, report.files.length), [report.results, report.files.length]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return report.results.filter((r) => inCategory(r, filter)
      && (!needle || r.personName.toLowerCase().includes(needle) || r.fileName.toLowerCase().includes(needle)
        || (r.enrolledAs ?? "").toLowerCase().includes(needle)));
  }, [report.results, filter, q]);

  const current = selected === null ? null : report.results.find((r) => r.index === selected) ?? null;

  const tiles: { key: BatchFilter; label: string; value: number; tone: string }[] = [
    { key: "all", label: "Total input", value: s.totalInput, tone: "text-foreground" },
    { key: "faces", label: "Faces detected", value: s.totalFacesDetected, tone: "text-foreground" },
    { key: "new", label: "New enrollments", value: s.totalNewEnrollments, tone: "text-success" },
    { key: "merged", label: "Merged to existing", value: s.totalMerged, tone: "text-accent-foreground" },
    { key: "problems", label: "Skipped / failed", value: s.totalSkipped + s.totalFailed + s.totalNotProcessed, tone: "text-destructive" },
  ];

  const download = () => {
    const blob = new Blob([batchReportCsv(report.results)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `batch-enrolment-${new Date(report.finishedAt).toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-3 min-h-0 flex-1">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium text-foreground">Batch Summary{report.stopped ? " (stopped)" : ""}</p>
        <Button size="sm" variant="outline" onClick={download}>
          <Download className="w-4 h-4 mr-1" /> Download report (CSV)
        </Button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2" role="group" aria-label="Show photos by outcome">
        {tiles.map((t) => (
          <button
            key={t.key}
            type="button"
            aria-pressed={filter === t.key}
            onClick={() => { setFilter(t.key); setSelected(null); }}
            className={`rounded border p-2 text-left transition-colors hover:bg-accent/40 ${filter === t.key ? "border-primary bg-accent/50" : "border-border/40 bg-background/50"}`}
          >
            <span className={`block text-xl font-semibold tabular-nums ${t.tone}`}>{t.value}</span>
            <span className="block text-xs text-muted-foreground">{t.label}</span>
          </button>
        ))}
      </div>

      <div className="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3 min-h-0 flex-1">
        <div className="flex flex-col gap-2 min-h-0">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find by name or file" className="pl-8 h-8 text-sm" aria-label="Find by name or file" />
          </div>
          <p className="text-xs text-muted-foreground">
            {shown.length} photo{shown.length === 1 ? "" : "s"}{filter !== "all" ? ` · ${tiles.find((t) => t.key === filter)?.label.toLowerCase()}` : ""}. Click one for details.
          </p>
          <div className="flex-1 min-h-[12rem] max-h-[45vh] overflow-y-auto border border-border/30 rounded divide-y divide-border/20">
            {shown.map((r) => (
              <button
                key={r.index}
                type="button"
                onClick={() => setSelected(r.index)}
                aria-current={selected === r.index}
                className={`w-full flex items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent/30 ${selected === r.index ? "bg-accent/50" : ""}`}
              >
                <span className="w-9 h-9 rounded bg-background border border-border overflow-hidden flex-shrink-0">
                  {previewUrls[r.index] && <img src={previewUrls[r.index]} alt="" loading="lazy" className="w-full h-full object-cover" />}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block truncate text-foreground">{r.personName}</span>
                  {shortLine(r) && <span className="block truncate text-xs text-muted-foreground">{shortLine(r)}</span>}
                </span>
                <StatusBadge status={r.status} />
              </button>
            ))}
          </div>
        </div>

        <div className="rounded border border-border/30 p-3 overflow-y-auto max-h-[60vh]">
          {current ? (
            <Detail
              key={current.index}
              r={current}
              preview={previewUrls[current.index]}
              report={report}
              tenantId={tenantId}
              onRetry={onRetry}
              onEnrollByHand={onEnrollByHand}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Select a photo to see what happened to it, and to change it.</p>
          )}
        </div>
      </div>
    </div>
  );
}
