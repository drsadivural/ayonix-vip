/**
 * The audit trail: the company's record of sensitive actions
 * (supabase/migrations/20261230100000_audit_trail.sql). Who did what and
 * when, newest first, filtered by period, action, person and words; each
 * entry's details; whether the chain of entries is intact; and an export of
 * what the filters find (itself recorded). The filters are in the address.
 */
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CalendarDays, ChevronDown, Download, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { ModuleGate } from "@/components/ModuleGate";
import { DateRangeFilter } from "@/components/dates/DateRangeFilter";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/contexts/AuthContext";
import { boundsOf, rangeOf } from "@/lib/dateRange";
import { cn } from "@/lib/utils";
import { downloadText, fileStamp } from "@/components/investigation/present";
import { fetchAllAudit, recordAuditExport, useAuditActors, useAuditList, useTenantId, type AuditFilters, type AuditRow } from "@/components/audit/data";
import { IntegrityPanel } from "@/components/audit/IntegrityPanel";
import {
  ACTION_FILTERS, PERIODS, aboutOf, actionLabel, auditCsv, hasDetails, periodSince, prettyDetails, roleLabel, shortHash, type Period,
} from "@/components/audit/present";
import { useAuditText, type AuditTextKey } from "@/components/audit/strings";

export default function AuditTrailPage() {
  return (
    <ModuleGate module="audit" permission="view_audit">
      <AuditView />
    </ModuleGate>
  );
}

const ANY = "any";
const CSV_COLUMNS = ["seq", "time", "actor", "role", "action", "actionLabel", "entity", "entityId", "summary", "details", "hash"] as const;
const UUID = /^[0-9a-f-]{36}$/i;
const trigger = "h-10 justify-start gap-2 rounded border-border bg-card px-3 text-sm shadow-sm [&>span]:flex-1 [&>span]:text-start";

function AuditView() {
  const text = useAuditText();
  const tenantId = useTenantId();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();

  const period = (PERIODS as readonly string[]).includes(params.get("period") ?? "") ? (params.get("period") as Period) : "7d";
  const days = useMemo(() => rangeOf(params.get("from"), params.get("to")), [params]);
  const action = params.get("action");
  const actorId = UUID.test(params.get("actor") ?? "") ? params.get("actor") : null;
  const query = params.get("q") ?? "";

  const update = (changes: Record<string, string | null>) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === "") next.delete(k);
        else next.set(k, v);
      }
      return next;
    }, { replace: true });

  // What is typed is searched for a moment after typing stops.
  const [typed, setTyped] = useState(query);
  useEffect(() => setTyped(query), [query]);
  useEffect(() => {
    if (typed === query) return;
    const t = setTimeout(() => update({ q: typed.trim() ? typed : null }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- update only rewrites the address
  }, [typed, query]);

  // The period starts when it is chosen, not anew on every render.
  const filters: AuditFilters = useMemo(() => {
    const bounds = boundsOf(days);
    return { since: bounds ? bounds.from : periodSince(period), until: bounds ? bounds.to : null, action, actorId, query };
  }, [days, period, action, actorId, query]);

  const list = useAuditList(filters);
  const actors = useAuditActors();
  const rows = useMemo(() => (list.data?.pages ?? []).flat(), [list.data]);
  const filtered = !!(action || actorId || query);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [exporting, setExporting] = useState(false);

  const actionOptions = useMemo(() => {
    const known = ACTION_FILTERS.map((a) => ({ value: a as string, label: text(`filter.${a}` as AuditTextKey) }));
    // An action from a link that the list does not offer is still shown as chosen.
    return action && !known.some((o) => o.value === action) ? [...known, { value: action, label: actionLabel(action, text.find) }] : known;
  }, [action, text]);

  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { rows: all, truncated } = await fetchAllAudit(tenantId, filters);
      const used = [
        days ? `${days.from}..${days.to}` : text(`period.${period}`),
        action ? actionOptions.find((o) => o.value === action)?.label ?? action : null,
        actorId ? actors.data?.find((a) => a.id === actorId)?.name ?? actorId : null,
        query.trim() ? `"${query.trim()}"` : null,
      ].filter(Boolean).join("; ");
      // Recorded first: a file that could not be recorded is not made.
      await recordAuditExport(tenantId, text("exportSummary", { n: all.length }), {
        format: "csv", entries: all.length, truncated,
        since: filters.since, until: filters.until, action, actor_id: actorId, query: query.trim() || null,
        first_seq: all.length ? all[all.length - 1].seq : null, last_seq: all.length ? all[0].seq : null,
      });
      const csv = auditCsv(all, {
        notice: [
          text("csv.notice1", { time: new Date().toISOString(), name: user?.fullName || user?.email || "—" }),
          text("csv.notice2", { filters: used }),
        ],
        columns: CSV_COLUMNS.map((c) => text(`csv.${c}` as AuditTextKey)),
      }, text.find);
      downloadText(fileStamp("audit-trail"), csv);
      toast.success(text("exportDone", { n: all.length }));
      if (truncated) toast.warning(text("exportTruncated", { n: all.length }));
      void list.refetch();
    } catch (e) {
      toast.error(text("exportFailed", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setExporting(false);
    }
  };

  const toggle = (seq: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });

  return (
    <div className="mx-auto max-w-[1400px] space-y-6 pb-4" data-testid="audit-page">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-4xl font-display tracking-wide text-foreground">{text("title")}</h1>
          <p className="mt-2 max-w-2xl text-sm tracking-wide text-muted-foreground">{text("subtitle")}</p>
        </div>
        <button type="button" onClick={() => { void exportCsv(); }} disabled={exporting || list.isLoading} data-testid="audit-export"
          className="inline-flex h-10 items-center gap-2 rounded border border-border bg-card px-4 text-sm text-foreground shadow-sm hover:bg-accent disabled:opacity-50">
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" strokeWidth={1.5} aria-hidden />}
          {text(exporting ? "exporting" : "export")}
        </button>
      </header>

      <IntegrityPanel />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_13rem_13rem_13rem_auto]" data-testid="audit-filters">
        <div className="relative sm:col-span-2 lg:col-span-1">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.5} aria-hidden />
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={text("search")} aria-label={text("search")} data-testid="audit-search"
            className="h-10 w-full rounded border border-border bg-card ps-9 pe-3 text-sm text-foreground shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
        </div>
        <Select value={action ?? ANY} onValueChange={(v) => update({ action: v === ANY ? null : v })}>
          <SelectTrigger aria-label={text("actionFilter")} className={trigger} data-testid="audit-action"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>{text("allActions")}</SelectItem>
            {actionOptions.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={actorId ?? ANY} onValueChange={(v) => update({ actor: v === ANY ? null : v })}>
          <SelectTrigger aria-label={text("actor")} className={trigger} data-testid="audit-actor"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>{text("allActors")}</SelectItem>
            {(actors.data ?? []).map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
            {actorId && !(actors.data ?? []).some((a) => a.id === actorId) && <SelectItem value={actorId}>{actorId.slice(0, 8)}</SelectItem>}
          </SelectContent>
        </Select>
        <Select value={days ? "" : period} onValueChange={(v) => update({ period: v === "7d" ? null : v, from: null, to: null })}>
          <SelectTrigger aria-label={text("period")} className={trigger} data-testid="audit-period">
            <CalendarDays className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
            <SelectValue placeholder="—" />
          </SelectTrigger>
          <SelectContent>
            {PERIODS.map((p) => <SelectItem key={p} value={p}>{text(`period.${p}`)}</SelectItem>)}
          </SelectContent>
        </Select>
        <DateRangeFilter value={days} onChange={(r) => update({ from: r?.from ?? null, to: r?.to ?? null })} />
      </div>

      <section className="overflow-hidden rounded-lg border border-border bg-card shadow-sm" aria-label={text("title")}>
        <div className="hidden grid-cols-[11rem_13rem_minmax(0,1fr)_minmax(0,1fr)_10rem] gap-4 border-b border-border bg-muted/40 px-5 py-2.5 text-xs font-medium uppercase tracking-wide text-muted-foreground lg:grid">
          <span>{text("when")}</span><span>{text("who")}</span><span>{text("action")}</span><span>{text("about")}</span><span>{text("details")}</span>
        </div>
        {list.isLoading ? (
          <p className="p-8 text-center text-sm text-muted-foreground" role="status">{text("loading")}</p>
        ) : list.error ? (
          <p className="p-8 text-center text-sm text-destructive" role="alert">{text("loadError", { error: (list.error as Error).message })}</p>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground" data-testid="audit-empty">
            <p>{text(filtered ? "emptyFiltered" : "empty")}</p>
            {filtered && (
              <button type="button" onClick={() => { setTyped(""); update({ action: null, actor: null, q: null }); }}
                className="mt-3 inline-flex h-10 items-center rounded px-3 text-primary underline-offset-2 hover:underline">{text("clearFilters")}</button>
            )}
          </div>
        ) : (
          <ol data-testid="audit-list">
            {rows.map((r) => <Entry key={r.seq} row={r} open={open.has(r.seq)} onToggle={() => toggle(r.seq)} />)}
          </ol>
        )}
      </section>

      {rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground" data-testid="audit-shown">{text("shown", { n: rows.length })}</p>
          {list.hasNextPage && (
            <button type="button" onClick={() => { void list.fetchNextPage(); }} disabled={list.isFetchingNextPage} data-testid="audit-more"
              className="inline-flex h-10 items-center gap-2 rounded border border-border bg-card px-4 text-sm text-foreground hover:bg-accent disabled:opacity-50">
              {list.isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              {text(list.isFetchingNextPage ? "loadingMore" : "loadMore")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** One entry: a table row on a wide screen, a card on a narrow one; its details open under it. */
function Entry({ row, open, onToggle }: { row: AuditRow; open: boolean; onToggle: () => void }) {
  const text = useAuditText();
  const about = aboutOf(row, text.find);
  // What the system did on nobody's behalf is said once, in the console's language.
  const bySystem = row.actor_role === "system" || !row.actor_name;
  const role = bySystem ? "" : roleLabel(row.actor_role, text.find);
  const label = actionLabel(row.action, text.find);
  return (
    <li className="border-b border-border/70 last:border-b-0" data-testid="audit-entry" data-action={row.action} data-seq={row.seq}>
      <div className="grid gap-x-4 gap-y-1.5 px-4 py-3 sm:px-5 lg:grid-cols-[11rem_13rem_minmax(0,1fr)_minmax(0,1fr)_10rem] lg:items-center">
        <time dateTime={row.created_at} title={text.exact(row.created_at)} className="order-2 text-xs text-muted-foreground lg:order-none lg:text-sm">
          {text.when(row.created_at)}
        </time>
        <p className="order-3 min-w-0 text-sm text-foreground lg:order-none">
          <span className="block truncate">{bySystem ? text("system") : row.actor_name}</span>
          {role && <span className="block truncate text-xs text-muted-foreground">{role}</span>}
        </p>
        <p className="order-1 min-w-0 text-sm font-medium text-foreground lg:order-none" title={row.action}>{label}</p>
        <p className="order-4 min-w-0 text-sm text-foreground lg:order-none">
          <span className="text-muted-foreground">{about.kind}</span>
          {about.name && <span className="ms-1.5 break-words">{about.name}</span>}
        </p>
        <button type="button" onClick={onToggle} aria-expanded={open} data-testid="audit-toggle"
          className="order-5 -ms-2 inline-flex h-10 items-center gap-1 justify-self-start whitespace-nowrap rounded px-2 text-sm text-primary hover:bg-accent/60 lg:order-none">
          <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
          {text(open ? "hideDetails" : "showDetails")}
        </button>
      </div>
      {open && (
        <div className="space-y-2 border-t border-border/50 bg-muted/30 px-4 py-3 sm:px-5" data-testid="audit-details">
          <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
            <dt className="text-muted-foreground">{text("entry")}</dt>
            <dd className="font-mono text-foreground">#{row.seq} · {text.exact(row.created_at)} · {row.action}</dd>
            {row.entity_id && (<><dt className="text-muted-foreground">{text("entityId")}</dt><dd className="break-all font-mono text-foreground">{row.entity_id}</dd></>)}
            <dt className="text-muted-foreground">{text("hash")}</dt>
            <dd className="break-all font-mono text-foreground" title={row.hash}>{shortHash(row.hash)}</dd>
          </dl>
          {hasDetails(row) && (
            <pre className="max-h-80 overflow-auto rounded border border-border bg-background p-3 text-xs text-foreground" dir="ltr">{prettyDetails(row.details)}</pre>
          )}
        </div>
      )}
    </li>
  );
}
