/**
 * Alerts, as the design draws it: the figures (open, critical, under review,
 * resolved), the inbox with its search, filters and tabs, and the selected
 * alert with its faces, facts, actions and history.
 *
 * The alerts are the database's (supabase/migrations/20261220100000_alerts.sql,
 * 20261223100000_person_match_alerts.sql): raised where things are recorded —
 * a camera recognising someone (on the watchlist: to verify; anyone else: one
 * alert per visit), a camera or device going offline, the face engine not
 * answering — and acted on here. The filters and the selected alert are in the address, so a link (and
 * the browser's Back) brings them back.
 *
 * The console built for the offline server (VITE_OFFLINE_MODE) keeps that
 * server's own alert rules page.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { BellRing, CalendarDays } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/contexts/AuthContext";
import { useCameras } from "@/hooks/useCameras";
import { isOfflineMode } from "@/lib/offlineMode";
import { AlertDetail } from "@/components/alerts/AlertDetail";
import { AlertInbox } from "@/components/alerts/AlertInbox";
import { AlertKpis, type KpiPick } from "@/components/alerts/AlertKpis";
import {
  useAlert,
  useAlertList,
  useAlertSummary,
  useAlertsLive,
  useFlatAlerts,
  type AlertFilters,
  type AlertKind,
  type AlertRange,
  type AlertSeverity,
  type AlertStatus,
} from "@/components/alerts/data";
import { kindTitles, useAlertsText } from "@/components/alerts/strings";
import { DateRangeFilter } from "@/components/dates/DateRangeFilter";
import { boundsOf, rangeOf } from "@/lib/dateRange";
import AlertsSettings from "./AlertsSettings";

const RANGES: AlertRange[] = ["hour", "day", "week", "month", "all"];
const STATUSES: AlertStatus[] = ["open", "under_review", "resolved"];
const SEVERITIES: AlertSeverity[] = ["critical", "high", "medium", "low"];

const pick = <T extends string>(value: string | null, allowed: readonly T[]): T | null =>
  value && (allowed as readonly string[]).includes(value) ? (value as T) : null;

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

export default function AlertsPage() {
  return isOfflineMode ? <AlertsSettings /> : <AlertsView />;
}

function AlertsView() {
  useAlertsLive();
  const text = useAlertsText();
  const { currentRole, isPlatformAdmin } = useAuth();
  const canAct = isPlatformAdmin || currentRole === "admin" || currentRole === "operator";
  const cameras = useCameras();
  const [params, setParams] = useSearchParams();

  const range = pick(params.get("range"), RANGES) ?? "day";
  // Days chosen on the calendar, instead of the range.
  const fromDay = params.get("from");
  const toDay = params.get("to");
  const days = useMemo(() => rangeOf(fromDay, toDay), [fromDay, toDay]);
  const dates = useMemo(() => boundsOf(days), [days]);
  const status = pick(params.get("status"), STATUSES);
  const severity = pick(params.get("severity"), SEVERITIES);
  const cameraId = params.get("camera");
  const query = params.get("q") ?? "";

  // What is typed, before it is searched for (a moment after typing stops).
  const [typed, setTyped] = useState(query);
  useEffect(() => setTyped(query), [query]);

  /** Change some of the address's settings, keeping the rest. */
  const update = (changes: Record<string, string | null>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === "") next.delete(k);
          else next.set(k, v);
        }
        return next;
      },
      { replace: true },
    );

  useEffect(() => {
    if (typed === query) return;
    const t = setTimeout(() => update({ q: typed.trim() ? typed : null, alert: null }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- update only rewrites the address
  }, [typed, query]);

  const kinds = useMemo<AlertKind[]>(() => {
    const q = fold(query.trim());
    if (!q) return [];
    return Object.entries(kindTitles(text.locale))
      .filter(([, titles]) => titles.some((t) => fold(t).includes(q)))
      .map(([kind]) => kind as AlertKind);
  }, [query, text.locale]);

  const filters: AlertFilters = useMemo(
    () => ({ range, dates, status, severity, cameraId, query, kinds }),
    [range, dates, status, severity, cameraId, query, kinds],
  );
  const summary = useAlertSummary(range, dates);
  const list = useAlertList(filters);
  const alerts = useFlatAlerts(list.data?.pages);

  // The chosen alert, or the newest one listed.
  const chosen = params.get("alert");
  const selectedId = chosen ?? alerts[0]?.id ?? null;
  const loaded = alerts.find((a) => a.id === selectedId);
  const linked = useAlert(selectedId, loaded);
  const selected = loaded ?? linked.data ?? null;

  // On a narrow screen the details are under the list: show them when an alert is picked.
  const detailRef = useRef<HTMLDivElement>(null);
  const select = (id: string) => {
    update({ alert: id });
    if (window.matchMedia?.("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  };

  const onKpi = (k: KpiPick) => {
    if (k === "critical") update({ severity: "critical", status: null, alert: null });
    else update({ status: k === "review" ? "under_review" : k, severity: null, alert: null });
  };

  const filtered = !!(status || severity || cameraId || query);
  const cameraList = useMemo(
    () => (cameras.data ?? []).map((c: { id: string; name: string }) => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)),
    [cameras.data],
  );

  return (
    <div className="mx-auto max-w-[1400px] space-y-6 pb-4" data-testid="alerts-page">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-4xl font-display tracking-wide text-foreground">{text("title")}</h1>
          <p className="mt-2 text-sm tracking-wide text-muted-foreground">{text("subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to="/watchlist"
            title={text("notificationsHint")}
            className="inline-flex h-10 items-center gap-2 rounded px-3 text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BellRing className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            {text("notifications")}
          </Link>
          <Select value={days ? "" : range} onValueChange={(v) => update({ range: v === "day" ? null : v, from: null, to: null, alert: null })}>
            <SelectTrigger
              aria-label={text("rangeLabel")}
              className="h-10 w-56 justify-start gap-2 rounded border-border bg-card px-3 text-sm shadow-sm [&>span]:flex-1 [&>span]:text-start"
            >
              <CalendarDays className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
              <SelectValue placeholder="—" />
            </SelectTrigger>
            <SelectContent>
              {RANGES.map((r) => (
                <SelectItem key={r} value={r}>{text(`range.${r}`)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DateRangeFilter value={days} onChange={(r) => update({ from: r?.from ?? null, to: r?.to ?? null, alert: null })} />
        </div>
      </header>

      <AlertKpis summary={summary.data} onPick={onKpi} />

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,6fr)]">
        <AlertInbox
          alerts={alerts}
          summary={summary.data}
          loading={list.isLoading}
          error={list.error instanceof Error ? list.error.message : null}
          hasMore={!!list.hasNextPage}
          loadingMore={list.isFetchingNextPage}
          onLoadMore={() => list.fetchNextPage()}
          selectedId={selected?.id ?? null}
          onSelect={select}
          search={typed}
          onSearch={setTyped}
          severity={severity}
          onSeverity={(s) => update({ severity: s, alert: null })}
          cameraId={cameraId}
          onCamera={(id) => update({ camera: id, alert: null })}
          cameras={cameraList}
          tab={status}
          onTab={(s) => update({ status: s, alert: null })}
          filtered={filtered}
          onClearFilters={() => {
            setTyped("");
            update({ status: null, severity: null, camera: null, q: null, alert: null });
          }}
        />
        <div ref={detailRef} className="scroll-mt-20 lg:sticky lg:top-20">
          {selected ? (
            <AlertDetail key={selected.id} alert={selected} canAct={canAct} />
          ) : (
            <div className="grid min-h-[16rem] place-items-center rounded border border-dashed border-border bg-card/60 p-8 text-center text-sm text-muted-foreground">
              {list.isLoading ? text("loading") : text("selectHint")}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
