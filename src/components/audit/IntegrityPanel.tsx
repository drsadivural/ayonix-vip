/**
 * Whether the trail is as it was written: runs audit_verify and shows that
 * the chain is intact (how many entries were checked, the head entry and its
 * hash, to keep elsewhere), or the entry where it breaks.
 */
import { useState } from "react";
import { Check, Copy, Loader2, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { useAuditVerify } from "./data";
import { useAuditText } from "./strings";

export function IntegrityPanel() {
  const text = useAuditText();
  const check = useAuditVerify();
  const [copied, setCopied] = useState(false);
  const r = check.data;
  const busy = check.isFetching;

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The hash is on the page to be selected by hand.
    }
  };

  return (
    <section className="rounded-lg border border-border bg-card p-4 shadow-sm sm:p-5" data-testid="integrity" aria-label={text("integrity.title")}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{text("integrity.title")}</h2>
          {busy && !r ? (
            <p className="mt-2 inline-flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />{text("integrity.running")}
            </p>
          ) : check.error ? (
            <p className="mt-2 text-sm text-destructive" role="alert">{text("integrity.failed", { error: (check.error as Error).message })}</p>
          ) : r ? (
            <p role="status" data-testid="integrity-result" data-ok={r.ok}
              className={`mt-2 inline-flex items-center gap-2 text-base font-semibold ${r.ok ? "text-success" : "text-destructive"}`}>
              {r.ok ? <ShieldCheck className="h-5 w-5 shrink-0" strokeWidth={1.5} aria-hidden /> : <ShieldAlert className="h-5 w-5 shrink-0" strokeWidth={1.5} aria-hidden />}
              {r.ok ? text("integrity.ok") : text("integrity.broken", { seq: r.broken_seq ?? "?" })}
            </p>
          ) : null}
        </div>
        <button type="button" onClick={() => { void check.refetch(); }} disabled={busy} data-testid="integrity-run"
          className="inline-flex h-10 items-center gap-2 rounded border border-border bg-background px-3 text-sm text-foreground hover:bg-accent disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" strokeWidth={1.5} aria-hidden />}
          {text(busy ? "integrity.running" : "integrity.run")}
        </button>
      </div>

      {r && !check.error && (
        <>
          {!r.ok && <p className="mt-2 text-sm text-foreground">{text("integrity.brokenBody", { seq: r.broken_seq ?? "?" })}</p>}
          {r.ok && r.checked === 0 && <p className="mt-2 text-sm text-muted-foreground">{text("integrity.none")}</p>}
          <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-[auto_auto_minmax(0,1fr)]">
            <div>
              <dt className="text-xs text-muted-foreground">{text("integrity.checked")}</dt>
              <dd className="font-mono text-sm tabular-nums text-foreground" data-testid="integrity-checked">{r.checked}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{text("integrity.headSeq")}</dt>
              <dd className="font-mono text-sm tabular-nums text-foreground" data-testid="integrity-head-seq">{r.head_seq ?? "—"}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">{text("integrity.headHash")}</dt>
              <dd className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 break-all font-mono text-xs text-foreground" data-testid="integrity-head-hash">{r.head_hash ?? "—"}</code>
                {r.head_hash && (
                  <button type="button" onClick={() => { void copy(r.head_hash!); }} data-testid="integrity-copy"
                    className="inline-flex h-10 items-center gap-1.5 rounded border border-border px-3 text-xs text-foreground hover:bg-accent">
                    {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
                    {text(copied ? "integrity.copied" : "integrity.copy")}
                  </button>
                )}
              </dd>
            </div>
          </dl>
        </>
      )}
      <p className="mt-4 text-xs text-muted-foreground">{text("integrity.intro")} {text("integrity.keep")}</p>
    </section>
  );
}
