/**
 * The last batch enrolment's report, kept for the life of the page.
 *
 * Closing the batch dialog used to throw the per-photo results away; only the
 * counts had ever been shown. The report stays here, with the photos it is
 * about (File objects, which reference the files on disk rather than holding
 * them), until the next batch replaces it or the page is reloaded.
 */
import { useSyncExternalStore } from "react";
import type { BatchItemResult } from "@/hooks/useBatchDedupe";

export interface BatchReport {
  /** The company the photos were enrolled in; the report is only offered there. */
  tenantId: string;
  /** The photos, in the order they were selected; results refer to them by index. */
  files: File[];
  results: BatchItemResult[];
  tag: string;
  dedupe: boolean;
  threshold: number;
  finishedAt: number;
  stopped: boolean;
}

let report: BatchReport | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function getBatchReport(): BatchReport | null {
  return report;
}

export function setBatchReport(next: BatchReport | null): void {
  report = next;
  emit();
}

/** Replace one photo's result, after the user changed it. */
export function updateBatchResult(index: number, patch: Partial<BatchItemResult>): void {
  if (!report) return;
  const results = report.results.map((r) => (r.index === index ? { ...r, ...patch } : r));
  report = { ...report, results };
  emit();
}

export function useBatchReport(): BatchReport | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => report,
    () => report,
  );
}
