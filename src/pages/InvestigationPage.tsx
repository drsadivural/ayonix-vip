/**
 * Investigation: Search -> Review -> Evidence -> Confirm/Reject -> Add to
 * case -> Export.
 *
 * A search finds where an enrolled person was seen (the events that named
 * them, and those a later rescan matched to them), or the events a photo's
 * face appears in (through Event History's search by photo). Each result is a
 * potential match with a similarity score, unverified until a person says
 * otherwise; results go into a case, or out as a CSV file.
 *
 * Every search is recorded in the audit trail by the server
 * (supabase/migrations/20270103100000_overview_investigation.sql; a photo
 * search by gateway-api's /events/search), so a search runs only when asked
 * for, and results read again after a review are read as a 'refresh'.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { ModuleGate } from "@/components/ModuleGate";
import { useAuth } from "@/contexts/AuthContext";
import {
  PhotoSearchError, recordExport, refreshRows, searchIdentity, searchPhoto, useIncidentNumbers, useTenantId,
  type InvestigationRow, type ReviewStatus,
} from "@/components/investigation/data";
import { CaseDialog, EvidenceDialog, ReviewDialog, type ReviewChoice } from "@/components/investigation/dialogs";
import { downloadText, fileStamp, filterRows, periodSince, resultsCsv, type CsvWords } from "@/components/investigation/present";
import { Results, type View } from "@/components/investigation/Results";
import { SearchPanel, type SearchRequest } from "@/components/investigation/SearchPanel";
import { useInvestigationText, type InvestigationTextKey } from "@/components/investigation/strings";

export default function InvestigationPage() {
  return (
    <ModuleGate module="investigation" permission="biometric_search">
      <InvestigationView />
    </ModuleGate>
  );
}

const STEPS = ["search", "review", "evidence", "decide", "case", "export"] as const;
const CSV_COLUMNS = ["time", "person", "similarity", "verdict", "reviewedBy", "reviewedAt", "note", "camera", "site", "floor", "quality", "via", "cases", "event"] as const;

interface Outcome {
  request: SearchRequest;
  rows: InvestigationRow[];
  total?: number;
  indexed?: number;
}

type Problem = { kind: "engine" } | { kind: "no_face" } | { kind: "failed"; message: string } | { kind: "cancelled" };

function InvestigationView() {
  const text = useInvestigationText();
  const tenantId = useTenantId();
  const { user, hasPermission } = useAuth();
  const canReview = hasPermission("review_matches");
  const canCase = hasPermission("manage_incidents");
  const canExport = hasPermission("export_evidence");

  const [searching, setSearching] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [view, setView] = useState<View>("list");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [review, setReview] = useState<{ choice: ReviewChoice; ids: string[] } | null>(null);
  const [caseOpen, setCaseOpen] = useState(false);
  const [evidence, setEvidence] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // The search being waited for: an answer to any other one is ignored.
  const run = useRef(0);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => {
    run.current += 1;
    abort.current?.abort();
  }, []);

  const search = useCallback(async (request: SearchRequest) => {
    const id = ++run.current;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setSearching(true);
    setProblem(null);
    setOutcome(null);
    setSelected(new Set());
    try {
      let next: Outcome;
      if (request.mode === "person") {
        const rows = await searchIdentity(tenantId, {
          personId: request.person!.id,
          since: periodSince(request.period),
          until: null,
          cameraIds: request.cameraIds,
          siteId: request.siteId,
          groupId: request.groupId,
          minSimilarity: request.minSimilarity,
        }, controller.signal);
        next = { request, rows };
      } else {
        const hits = await searchPhoto(tenantId, request.photo!, request.period, () => run.current !== id);
        next = { request, rows: hits.rows, total: hits.total, indexed: hits.indexed };
      }
      if (run.current !== id) return;
      setOutcome(next);
    } catch (e) {
      if (run.current !== id) return;
      if (e instanceof PhotoSearchError) setProblem(e.problem === "engine" ? { kind: "engine" } : { kind: "no_face" });
      else setProblem({ kind: "failed", message: e instanceof Error ? e.message : String(e) });
    } finally {
      if (run.current === id) setSearching(false);
    }
  }, [tenantId]);

  const cancel = () => {
    run.current += 1;
    abort.current?.abort();
    setSearching(false);
    setProblem({ kind: "cancelled" });
  };

  // A photo search knows nothing of sites, groups or cameras: its results are narrowed here.
  const rows = useMemo(() => {
    if (!outcome) return [];
    const r = outcome.request;
    return r.mode === "person"
      ? outcome.rows
      : filterRows(outcome.rows, { cameraIds: r.cameraIds, siteId: r.siteId, groupCameraIds: r.groupCameraIds, minSimilarity: r.minSimilarity });
  }, [outcome]);
  const incidentIds = useMemo(() => [...new Set(rows.flatMap((r) => r.incident_ids))], [rows]);
  const numbers = useIncidentNumbers(incidentIds).data ?? {};
  const chosen = useMemo(() => rows.filter((r) => selected.has(r.event_id)), [rows, selected]);

  /** The same results, read again: after a verdict or a case. */
  const refresh = useCallback(async () => {
    const id = run.current;
    try {
      const current = outcome?.rows ?? [];
      const fresh = await refreshRows(tenantId, current);
      if (run.current === id) setOutcome((o) => (o ? { ...o, rows: fresh } : o));
    } catch (e) {
      toast.error(text("refreshFailed", { error: e instanceof Error ? e.message : String(e) }));
    }
  }, [outcome, tenantId, text]);

  const onReviewed = (result: { done: number; failed: string[] }) => {
    setReview(null);
    if (result.done) toast.success(text("reviewDone", { n: result.done }));
    if (result.failed.length) toast.error(text("reviewFailed", { n: result.failed.length, error: result.failed[0] }));
    void refresh();
  };

  const exportCsv = async () => {
    if (!outcome || exporting) return;
    const out = chosen.length ? chosen : rows;
    const words: CsvWords = {
      notice: [
        text("csv.notice1"),
        text("csv.notice2"),
        text("csv.notice3", { time: new Date().toISOString(), name: user?.fullName || user?.email || "—" }),
      ],
      columns: CSV_COLUMNS.map((c) => text(`csv.${c}` as InvestigationTextKey)),
      verdict: { unverified: text("verdict.unverified"), confirmed: text("verdict.confirmed"), rejected: text("verdict.rejected"), unsure: text("verdict.unsure") },
      via: { event: text("via.event"), rescan: text("via.rescan"), photo: text("via.photo") },
    };
    setExporting(true);
    try {
      const r = outcome.request;
      // Recorded first: a file that could not be recorded is not made.
      await recordExport(tenantId, {
        personId: r.mode === "person" ? r.person!.id : null,
        summary: text("exportSummary", { n: out.length }),
        details: {
          format: "csv", results: out.length, by: r.mode === "person" ? "identity" : "photo",
          person_name: r.mode === "person" ? r.person!.name : undefined, period: r.period,
          confirmed: out.filter((x) => x.review_status === "confirmed").length,
          unverified: out.filter((x) => !x.review_status).length,
        },
      });
      downloadText(fileStamp("investigation"), resultsCsv(out, words, numbers));
      toast.success(text("exportDone", { n: out.length }));
    } catch (e) {
      toast.error(text("exportFailed", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setExporting(false);
    }
  };

  const shown = evidence ? rows.find((r) => r.event_id === evidence) ?? null : null;
  const request = outcome?.request;

  return (
    <div className="mx-auto max-w-[1400px] space-y-6 pb-4" data-testid="investigation-page">
      <header className="space-y-3">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">{text("title")}</h1>
          <p className="mt-2 text-sm tracking-wide text-muted-foreground">{text("subtitle")}</p>
        </div>
        <ol className="flex flex-wrap items-center gap-x-1 gap-y-1 text-xs text-muted-foreground" data-testid="workflow">
          {STEPS.map((s, i) => (
            <li key={s} className="inline-flex items-center gap-1">
              {i > 0 && <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" aria-hidden />}
              <span className="rounded bg-muted px-2 py-1">{i + 1}. {text(`step.${s}`)}</span>
            </li>
          ))}
        </ol>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-primary/20 bg-primary/5 px-3 py-2.5 text-sm text-foreground" data-testid="audit-notice">
          <ShieldCheck className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.5} aria-hidden />
          <span className="min-w-0 flex-1">{text("auditNotice")}</span>
          {hasPermission("view_audit") && (
            <Link to="/audit?action=biometric" className="whitespace-nowrap text-primary underline-offset-2 hover:underline">{text("openAudit")}</Link>
          )}
        </p>
      </header>

      <SearchPanel searching={searching} onSearch={(r) => { void search(r); }} onCancel={cancel} />

      {problem && (
        <p role={problem.kind === "cancelled" ? "status" : "alert"} data-testid={`problem-${problem.kind}`}
          className={problem.kind === "cancelled"
            ? "rounded border border-border bg-muted/50 p-4 text-sm text-muted-foreground"
            : "rounded border border-destructive/30 bg-destructive/10 p-4 text-sm text-foreground"}>
          {problem.kind === "engine" ? text("engineUnavailable")
            : problem.kind === "no_face" ? text("noFace")
            : problem.kind === "cancelled" ? text("cancelled")
            : text("searchFailed", { error: problem.message })}
        </p>
      )}

      {outcome && request ? (
        <Results
          rows={rows}
          found={outcome.rows.length}
          heading={request.mode === "person" ? text("resultsFor", { name: request.person!.name }) : text("resultsPhoto")}
          detail={request.mode === "photo" && outcome.total !== undefined ? text("indexed", { indexed: outcome.indexed ?? 0, total: outcome.total }) : null}
          showPerson={request.mode === "photo"}
          numbers={numbers}
          view={view}
          onView={setView}
          selected={selected}
          onSelected={setSelected}
          canReview={canReview}
          canCase={canCase}
          canExport={canExport}
          exporting={exporting}
          onOpen={(r) => setEvidence(r.event_id)}
          onReview={(choice, ids) => setReview({ choice, ids })}
          onCase={() => setCaseOpen(true)}
          onExport={() => { void exportCsv(); }}
        />
      ) : !searching && !problem ? (
        <p className="rounded-lg border border-dashed border-border bg-card/60 p-8 text-center text-sm text-muted-foreground">{text("startHint")}</p>
      ) : null}

      <EvidenceDialog row={review ? null : shown} numbers={numbers} canReview={canReview} onClose={() => setEvidence(null)}
        onReview={(status: ReviewStatus) => shown && setReview({ choice: status, ids: [shown.event_id] })} />
      <ReviewDialog choice={review?.choice ?? null} eventIds={review?.ids ?? []} onClose={() => setReview(null)} onDone={onReviewed} />
      <CaseDialog open={caseOpen} eventIds={chosen.map((r) => r.event_id)}
        suggestedTitle={request?.mode === "person" ? request.person!.name : ""}
        onClose={() => setCaseOpen(false)} onAdded={() => { void refresh(); }} />
    </div>
  );
}
