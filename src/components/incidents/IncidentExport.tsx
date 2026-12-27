import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Braces, Download, Printer, Table2 } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { useI18n } from "@/contexts/I18nContext";
import { useIncidentExport, type ExportFormat, type IncidentExportDoc } from "./data";
import { activityLine, eventHeadline, exportFileName, formatBytes, saveFile, timelineCsv, errorMessage } from "./present";
import { useIncidentsText, type IncidentsText, type IncidentsTextKey } from "./strings";

/**
 * Exports of one incident, for someone who may export evidence. Each one asks
 * the database for the case (incident_export), which records the export in
 * the incident's history and the audit trail before it answers: the JSON as
 * returned, the history as CSV, or a report laid out for paper, which the
 * browser prints or saves as PDF.
 */
export function IncidentExport({ incidentId }: { incidentId: string }) {
  const text = useIncidentsText();
  const exporter = useIncidentExport(incidentId);
  const [report, setReport] = useState<IncidentExportDoc | null>(null);

  // The report is on the page (hidden from the screen) before the print dialog opens.
  useEffect(() => {
    if (!report) return;
    const t = setTimeout(() => window.print(), 100);
    return () => clearTimeout(t);
  }, [report]);

  const run = (format: ExportFormat) =>
    exporter.mutate(format, {
      onSuccess: (doc) => {
        if (format === "json") {
          saveFile(exportFileName(doc.incident.number, "case.json"), JSON.stringify(doc, null, 2), "application/json");
        } else if (format === "csv") {
          saveFile(exportFileName(doc.incident.number, "timeline.csv"), timelineCsv(doc, text), "text/csv;charset=utf-8");
        } else {
          setReport({ ...doc });
        }
        toast.success(text("exported"));
      },
      onError: (e) => toast.error(text("actionFailed", { error: errorMessage(e) })),
    });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          data-testid="incident-export"
          disabled={exporter.isPending}
          className="inline-flex h-10 items-center gap-2 rounded border border-border bg-card px-3 text-sm text-foreground hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <Download className="h-4 w-4" strokeWidth={1.75} aria-hidden />
          {text("export")}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-[calc(100vw-2rem)]">
          <DropdownMenuItem className="min-h-10" onClick={() => run("json")}>
            <Braces className="me-2 h-4 w-4" aria-hidden />
            {text("export.json")}
          </DropdownMenuItem>
          <DropdownMenuItem className="min-h-10" onClick={() => run("csv")}>
            <Table2 className="me-2 h-4 w-4" aria-hidden />
            {text("export.csv")}
          </DropdownMenuItem>
          <DropdownMenuItem className="min-h-10" onClick={() => run("pdf")}>
            <Printer className="me-2 h-4 w-4" aria-hidden />
            {text("export.print")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="max-w-xs whitespace-normal text-xs font-normal text-muted-foreground">{text("export.hint")}</DropdownMenuLabel>
        </DropdownMenuContent>
      </DropdownMenu>
      {report && createPortal(<IncidentReport doc={report} />, document.body)}
    </>
  );
}

// On paper only the report is printed; on the screen it is not shown.
const PRINT_CSS = `
.incident-report { display: none; }
@media print {
  @page { margin: 16mm 14mm; }
  body > *:not(.incident-report) { display: none !important; }
  html, body { background: #fff !important; height: auto !important; overflow: visible !important; }
  .incident-report { display: block; color: #111; background: #fff; font: 10.5pt/1.45 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif; }
  .incident-report h1 { font-size: 18pt; margin: 0 0 2pt; }
  .incident-report h2 { font-size: 12pt; margin: 16pt 0 6pt; padding-bottom: 3pt; border-bottom: 1px solid #999; break-after: avoid; }
  .incident-report p { margin: 0 0 4pt; }
  .incident-report .muted { color: #555; font-size: 9pt; }
  .incident-report table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
  .incident-report th, .incident-report td { border: 1px solid #bbb; padding: 4pt 6pt; text-align: start; vertical-align: top; overflow-wrap: anywhere; }
  .incident-report th { background: #eee; font-weight: 600; }
  .incident-report tr { break-inside: avoid; }
  .incident-report dl { display: grid; grid-template-columns: max-content 1fr; gap: 3pt 14pt; margin: 0; }
  .incident-report dt { color: #555; }
  .incident-report dd { margin: 0; overflow-wrap: anywhere; }
  .incident-report .hash { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 8.5pt; word-break: break-all; direction: ltr; unicode-bidi: isolate; }
  .incident-report .pre { white-space: pre-wrap; }
}
`;

const word = (text: IncidentsText, prefix: string, value: string | undefined | null): string => {
  const key = `${prefix}.${value}` as IncidentsTextKey;
  return value && text(key) !== key ? text(key) : value ?? "";
};

/** The case laid out for paper: what it is, what is linked, the files with their hashes, and the whole history. */
export function IncidentReport({ doc }: { doc: IncidentExportDoc }) {
  const text = useIncidentsText();
  const { dir } = useI18n();
  const i = doc.incident;
  return (
    <div className="incident-report" data-testid="incident-report" dir={dir} lang={text.locale}>
      <style>{PRINT_CSS}</style>
      <p className="muted">{text("report.title")}{i.company ? ` · ${i.company}` : ""}</p>
      <h1><span dir="ltr">{i.number}</span> · {i.title}</h1>
      <p className="muted">{text("report.exported", { time: text.stamp(doc.exported_at), name: doc.exported_by || text("someone") })}</p>

      <h2>{text("details")}</h2>
      <dl>
        <dt>{text("status")}</dt><dd>{word(text, "status", i.status)}</dd>
        <dt>{text("priority")}</dt><dd>{word(text, "priority", i.priority)}</dd>
        <dt>{text("source")}</dt><dd>{word(text, "source", i.source)}</dd>
        {i.company && (<><dt>{text("report.company")}</dt><dd>{i.company}</dd></>)}
        {i.site_name && (<><dt>{text("site")}</dt><dd>{i.site_name}</dd></>)}
        {i.camera_name && (<><dt>{text("camera")}</dt><dd>{i.camera_name}</dd></>)}
        <dt>{text("openedBy")}</dt><dd>{i.created_by_name === "system" ? text("system") : i.created_by_name || text("someone")}</dd>
        <dt>{text("assignee")}</dt><dd>{i.assigned_name || text("unassigned")}</dd>
        <dt>{text("opened")}</dt><dd>{text.stamp(i.created_at)}</dd>
        <dt>{text("updated")}</dt><dd>{text.stamp(i.updated_at)}</dd>
        {i.closed_at && (<><dt>{text("closedAt")}</dt><dd>{text.stamp(i.closed_at)}</dd></>)}
      </dl>

      <h2>{text("description")}</h2>
      <p className="pre">{i.description || text("noDescription")}</p>

      <h2>{text("links")} ({doc.links.length})</h2>
      {doc.links.length === 0 ? <p>{text("noLinks")}</p> : (
        <>
          <table>
            <thead>
              <tr>
                <th>{text("report.type")}</th><th>{text("report.item")}</th><th>{text("report.when")}</th>
                <th>{text("camera")}</th><th>{text("similarity")}</th><th>{text(doc.reviews ? "report.verdictNow" : "report.verdictAtLink")}</th>
              </tr>
            </thead>
            <tbody>
              {doc.links.map((l) => {
                const s = l.snapshot ?? {};
                const isEvent = l.kind === "event";
                const matched = isEvent && s.matched !== false && !!s.person_id;
                // The verdict as it stands at export; an older server gives only the one at linking.
                const now = doc.reviews ? doc.reviews.find((r) => r.event_id === l.event_id) : undefined;
                const verdict = ((doc.reviews ? now?.status : s.review) ?? "unverified") as "unverified" | "confirmed" | "rejected" | "unsure";
                return (
                  <tr key={l.id}>
                    <td>{text(isEvent ? "link.event" : "link.alert")}</td>
                    <td>{isEvent ? eventHeadline(s, text) : [word(text, "alertKind", s.kind), s.person_name].filter(Boolean).join(" · ")}</td>
                    <td>{s.at ? text.stamp(s.at) : ""}</td>
                    <td>{[s.camera_name, s.gateway_name].filter(Boolean).join(" · ")}</td>
                    <td>{typeof s.similarity === "number" && (matched || !isEvent) ? text.percent(s.similarity) : ""}</td>
                    <td>{matched ? [text(`review.${verdict}`), now?.reviewer_name, now ? text.stamp(now.reviewed_at) : null].filter(Boolean).join(" · ") : ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="muted" style={{ marginTop: "4pt" }}>{text("link.asAdded")} {text("report.matchNote")}</p>
        </>
      )}

      <h2>{text("evidence")} ({doc.evidence.length})</h2>
      {doc.evidence.length === 0 ? <p>{text("noEvidence")}</p> : (
        <>
          <table>
            <thead>
              <tr><th>{text("report.file")}</th><th>{text("report.type")}</th><th>{text("report.size")}</th><th>{text("report.added")}</th><th>{text("sha256")}</th></tr>
            </thead>
            <tbody>
              {doc.evidence.map((e) => (
                <tr key={e.id}>
                  <td>{e.file_name}</td>
                  <td>{word(text, "evidence", e.kind)}</td>
                  <td>{formatBytes(e.size_bytes, text.locale)}</td>
                  <td>{text.stamp(e.created_at)}{e.added_by_name ? ` · ${e.added_by_name}` : ""}</td>
                  <td className="hash" data-testid="report-hash">{e.sha256}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted" style={{ marginTop: "4pt" }}>{text("report.hashNote")}</p>
        </>
      )}

      <h2>{text("timeline")} ({doc.activity.length})</h2>
      <table>
        <thead><tr><th>{text("report.when")}</th><th>{text("report.what")}</th><th>{text("report.note")}</th></tr></thead>
        <tbody>
          {doc.activity.map((a) => (
            <tr key={a.id}>
              <td>{text.stamp(a.created_at)}</td>
              <td>
                {activityLine(a, text)}
                {a.details?.sha256 && <div className="hash">{text("sha256")}: {a.details.sha256}</div>}
              </td>
              <td className="pre">{a.note ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
