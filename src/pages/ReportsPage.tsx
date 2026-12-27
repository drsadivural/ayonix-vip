/**
 * Reports: a period's figures on the page, as a file or on paper, and reports
 * made on a schedule. What is shown is in the address, so it can be shared.
 */
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { ArrowLeft, Download, Printer } from "lucide-react";
import { toast } from "sonner";
import { ModuleGate } from "@/components/ModuleGate";
import { DateRangeFilter } from "@/components/dates/DateRangeFilter";
import { downloadText, fileStamp } from "@/components/investigation/present";
import { useI18n } from "@/contexts/I18nContext";
import { boundsOf, presetRange, rangeOf, type Preset } from "@/lib/dateRange";
import { cn } from "@/lib/utils";
import { recordExport, useNames, useReport, useRun, useTenantId } from "@/components/reports/data";
import { reportCsv } from "@/components/reports/present";
import { ReportView } from "@/components/reports/ReportView";
import { Schedules } from "@/components/reports/Schedules";
import { useReportText } from "@/components/reports/strings";

const PRESETS: Exclude<Preset, "today">[] = ["yesterday", "7d", "30d"];
const PRINT_CSS = `
.report-print { display: none; }
@media print {
  @page { margin: 14mm; }
  body > *:not(.report-print) { display: none !important; }
  html, body { background: #fff !important; height: auto !important; overflow: visible !important; }
  .report-print { display: block; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  .report-print section { box-shadow: none !important; }
}`;
const action = "inline-flex h-10 items-center gap-2 rounded border border-border bg-card px-4 text-sm shadow-sm hover:bg-accent disabled:opacity-50";

export default function ReportsPage() {
  return <ModuleGate module="reports" permission="view_reports"><ReportsView /></ModuleGate>;
}

function ReportsView() {
  const { text } = useReportText();
  const { dir } = useI18n();
  const tenantId = useTenantId();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "scheduled" ? "scheduled" : "report";
  const runId = params.get("run");
  const site = params.get("site");
  const set = (changes: Record<string, string | null>) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(changes)) { if (v) next.set(k, v); else next.delete(k); }
    return next;
  }, { replace: true });

  const chosen = rangeOf(params.get("from"), params.get("to"));
  const from = chosen?.from, to = chosen?.to;
  const preset = (PRESETS as string[]).includes(params.get("period") ?? "") ? (params.get("period") as Preset) : "7d";
  const bounds = useMemo(() => boundsOf(from && to ? { from, to } : presetRange(preset))!, [from, to, preset]);
  const sites = useNames("sites");
  const live = useReport(bounds, site, tab === "report" && !runId);
  const run = useRun(runId);
  const shown = runId ? run.data?.data : live.data;
  const q = runId ? run : live;
  const name = runId ? run.data?.name : undefined;
  const siteName = runId ? run.data?.site_name : site ? sites.data?.find((s) => s.id === site)?.name : null;

  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    // Paper is white: a dark console prints in its light colours.
    const root = document.documentElement, dark = root.classList.contains("dark");
    root.classList.remove("dark");
    const done = () => { if (dark) root.classList.add("dark"); setPrinting(false); };
    window.addEventListener("afterprint", done, { once: true });
    const t = setTimeout(() => window.print(), 100);
    return () => { clearTimeout(t); window.removeEventListener("afterprint", done); if (dark) root.classList.add("dark"); };
  }, [printing]);

  const [busy, setBusy] = useState(false);
  const take = async (format: "csv" | "print") => {
    if (!shown) return;
    setBusy(true);
    try {
      await recordExport(tenantId, name ?? text("heading"), { format, since: shown.since, until: shown.until, site: siteName ?? null, run_id: runId });
      if (format === "print") setPrinting(true);
      else { downloadText(fileStamp("security-report"), reportCsv(shown, text, name ?? text("heading"))); toast.success(text("exported")); }
    } catch (e) {
      toast.error(text("exportFailed", { error: e instanceof Error ? e.message : String(e) }));
    } finally { setBusy(false); }
  };

  return (
    <div className="mx-auto max-w-[1400px] space-y-6 pb-4" data-testid="reports-page">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-4xl font-display tracking-wide text-foreground">{text("title")}</h1>
          <p className="mt-2 max-w-2xl text-sm tracking-wide text-muted-foreground">{text("subtitle")}</p>
        </div>
        {tab === "report" && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={action} disabled={!shown || busy} onClick={() => void take("csv")} data-testid="report-csv"><Download className="h-4 w-4" strokeWidth={1.5} aria-hidden />{text("exportCsv")}</button>
            <button type="button" className={action} disabled={!shown || busy} onClick={() => void take("print")} data-testid="report-print"><Printer className="h-4 w-4" strokeWidth={1.5} aria-hidden />{text("print")}</button>
          </div>
        )}
      </header>
      <div role="tablist" className="flex gap-1 border-b border-border">
        {(["report", "scheduled"] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => set({ tab: t === "report" ? null : t, run: null })}
            className={cn("-mb-px border-b-2 px-4 py-2.5 text-sm", tab === t ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}>{text(`tab.${t}`)}</button>
        ))}
      </div>
      {tab === "scheduled" ? <Schedules onOpenRun={(id) => set({ tab: null, run: id })} /> : (
        <>
          {runId ? (
            <button type="button" onClick={() => set({ run: null })} className="inline-flex items-center gap-2 text-sm text-primary hover:underline"><ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />{text("runs.back")}</button>
          ) : (
            <div className="flex flex-wrap items-center gap-3" data-testid="report-filters">
              <div className="flex gap-1" role="group" aria-label={text("csv.period")}>
                {PRESETS.map((p) => (
                  <button key={p} type="button" aria-pressed={!chosen && preset === p} onClick={() => set({ period: p === "7d" ? null : p, from: null, to: null })}
                    className={cn("h-10 rounded border px-4 text-sm", !chosen && preset === p ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-foreground hover:bg-accent")}>{text(`preset.${p}` as "preset.7d")}</button>
                ))}
              </div>
              <DateRangeFilter value={chosen} onChange={(r) => set({ from: r?.from ?? null, to: r?.to ?? null })} />
              <select aria-label={text("site")} value={site ?? ""} onChange={(e) => set({ site: e.target.value || null })} className="h-10 rounded border border-border bg-card px-3 text-sm shadow-sm">
                <option value="">{text("allSites")}</option>
                {(sites.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          )}
          {q.isLoading ? <p className="p-8 text-center text-sm text-muted-foreground" role="status">{text("loading")}</p>
            : q.error ? <p className="p-8 text-center text-sm text-destructive" role="alert">{text("loadError", { error: (q.error as Error).message })}</p>
            : shown ? <ReportView r={shown} name={name} site={siteName} saved={!!runId} />
            : runId && <p className="p-8 text-center text-sm text-muted-foreground">{text("runs.missing")}</p>}
        </>
      )}
      {printing && shown && createPortal(<div className="report-print" dir={dir}><style>{PRINT_CSS}</style><ReportView r={shown} name={name} site={siteName} saved={!!runId} /></div>, document.body)}
    </div>
  );
}
