/**
 * Incidents: the figures, the list with its filters and pages, opening an
 * incident, and one incident's panel with its status, assignment, comments,
 * history, linked events and alerts, evidence and exports.
 *
 * The incidents are the database's (supabase/migrations/20261231100000_incidents.sql),
 * which also decides who may do what: view_incidents to see, manage_incidents
 * to change, review_matches to verify a match, export_evidence to export.
 * The filters and the open incident are in the address, so a link (a
 * notification's /incidents?incident=<id>) and the browser's Back bring them back.
 */
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Plus } from "lucide-react";
import { ModuleGate } from "@/components/ModuleGate";
import { useAuth } from "@/contexts/AuthContext";
import { useCameras } from "@/hooks/useCameras";
import { boundsOf, rangeOf } from "@/lib/dateRange";
import {
  useIncidentAssignees, useIncidentList, useIncidentSites, useIncidentSummary, useIncidentsLive,
  type IncidentFilters, type IncidentPriority,
} from "@/components/incidents/data";
import { IncidentCreate, type CameraChoice } from "@/components/incidents/IncidentCreate";
import { IncidentDetailSheet } from "@/components/incidents/IncidentDetail";
import { IncidentKpis, type KpiPick } from "@/components/incidents/IncidentKpis";
import { IncidentList } from "@/components/incidents/IncidentList";
import { PrimaryButton } from "@/components/incidents/parts";
import { AWAITING_STATUSES, CLOSED_STATUSES, OPEN_STATUSES, PRIORITIES, isUuid, parseStatuses } from "@/components/incidents/present";
import { useIncidentsText } from "@/components/incidents/strings";

export default function IncidentsPage() {
  return (
    <ModuleGate module="incidents" permission="view_incidents">
      <IncidentsView />
    </ModuleGate>
  );
}

function IncidentsView() {
  useIncidentsLive();
  const text = useIncidentsText();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("manage_incidents");
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);

  const statusParam = params.get("status");
  const statuses = useMemo(() => parseStatuses(statusParam), [statusParam]);
  const priorityParam = params.get("priority");
  const priority = (PRIORITIES as readonly string[]).includes(priorityParam ?? "") ? (priorityParam as IncidentPriority) : null;
  const siteId = isUuid(params.get("site")) ? params.get("site") : null;
  // A link from a camera (Sites & Maps) narrows the list to that camera's incidents.
  const cameraId = isUuid(params.get("camera")) ? params.get("camera") : null;
  const assigneeId = isUuid(params.get("assignee")) ? params.get("assignee") : null;
  const query = params.get("q") ?? "";
  const fromDay = params.get("from");
  const toDay = params.get("to");
  const days = useMemo(() => rangeOf(fromDay, toDay), [fromDay, toDay]);
  const dates = useMemo(() => boundsOf(days), [days]);
  const page = Math.max(0, (Number.parseInt(params.get("page") ?? "1", 10) || 1) - 1);
  const openId = isUuid(params.get("incident")) ? params.get("incident") : null;

  /** Change some of the address's settings, keeping the rest. Opening an incident is a step Back returns from. */
  const update = (changes: Record<string, string | null>, push = false) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === "") next.delete(k);
          else next.set(k, v);
        }
        return next;
      },
      { replace: !push },
    );
  /** A filter changed: back to the first page. */
  const filter = (changes: Record<string, string | null>) => update({ ...changes, page: null });

  // What is typed, before it is searched for (a moment after typing stops).
  const [typed, setTyped] = useState(query);
  useEffect(() => setTyped(query), [query]);
  useEffect(() => {
    if (typed === query) return;
    const t = setTimeout(() => filter({ q: typed.trim() ? typed : null }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filter only rewrites the address
  }, [typed, query]);

  const filters: IncidentFilters = useMemo(
    () => ({ statuses, priority, siteId, cameraId, assigneeId, query, dates }),
    [statuses, priority, siteId, cameraId, assigneeId, query, dates],
  );
  const summary = useIncidentSummary();
  const list = useIncidentList(filters, page);
  const sites = useIncidentSites();
  const assignees = useIncidentAssignees();
  const cameras = useCameras();

  const cameraList = useMemo<CameraChoice[]>(
    () =>
      ((cameras.data ?? []) as { id: string; name: string; site_id?: string | null }[])
        .map((c) => ({ id: c.id, name: c.name, site_id: c.site_id ?? null }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [cameras.data],
  );
  const places = useMemo(
    () => ({
      siteName: (id: string | null) => (id ? sites.data?.find((s) => s.id === id)?.name ?? null : null),
      cameraName: (id: string | null) => (id ? cameraList.find((c) => c.id === id)?.name ?? null : null),
    }),
    [sites.data, cameraList],
  );

  const onKpi = (k: KpiPick) => {
    const all = { status: null, priority: null, site: null, assignee: null, q: null, from: null, to: null };
    if (k === "total") filter(all);
    else if (k === "open") filter({ ...all, status: OPEN_STATUSES.join(",") });
    else if (k === "critical") filter({ ...all, status: OPEN_STATUSES.join(","), priority: "critical" });
    else if (k === "awaiting") filter({ ...all, status: AWAITING_STATUSES.join(",") });
    else filter({ ...all, status: CLOSED_STATUSES.join(",") });
  };

  const filtered = !!(statuses.length || priority || siteId || cameraId || assigneeId || query || days);

  return (
    <div className="mx-auto max-w-[1400px] space-y-6 pb-4" data-testid="incidents-page">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-4xl font-display tracking-wide text-foreground">{text("title")}</h1>
          <p className="mt-2 text-sm tracking-wide text-muted-foreground">{text("subtitle")}</p>
        </div>
        {canManage && (
          <PrimaryButton icon={Plus} data-testid="incident-new" onClick={() => setCreating(true)}>
            {text("newIncident")}
          </PrimaryButton>
        )}
      </header>

      <IncidentKpis summary={summary.data} onPick={onKpi} />

      <IncidentList
        rows={list.data?.rows ?? []}
        loading={list.isLoading}
        fetching={list.isFetching}
        error={list.error instanceof Error ? list.error.message : null}
        page={page}
        hasMore={!!list.data?.hasMore}
        onPage={(n) => update({ page: n > 0 ? String(n + 1) : null })}
        selectedId={openId}
        onSelect={(id) => update({ incident: id }, true)}
        search={typed}
        onSearch={setTyped}
        statuses={statuses}
        onStatuses={(s) => filter({ status: s.join(",") || null })}
        priority={priority}
        onPriority={(v) => filter({ priority: v })}
        siteId={siteId}
        onSite={(v) => filter({ site: v })}
        sites={sites.data ?? []}
        assigneeId={assigneeId}
        onAssignee={(v) => filter({ assignee: v })}
        assignees={assignees.data ?? []}
        days={days}
        onDays={(r) => filter({ from: r?.from ?? null, to: r?.to ?? null })}
        filtered={filtered}
        onClearFilters={() => {
          setTyped("");
          filter({ status: null, priority: null, site: null, camera: null, assignee: null, q: null, from: null, to: null });
        }}
      />

      {canManage && (
        <IncidentCreate
          open={creating}
          onOpenChange={setCreating}
          sites={sites.data ?? []}
          cameras={cameraList}
          onCreated={(incident) => update({ incident: incident.id }, true)}
        />
      )}
      <IncidentDetailSheet id={openId} onClose={() => update({ incident: null })} places={places} />
    </div>
  );
}
