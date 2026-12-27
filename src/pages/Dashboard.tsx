import { useState, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import { useI18n } from "@/contexts/I18nContext";
import { useSettings } from "@/stores/settingsStore";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, Users, Zap, Video, UserPlus, Key, Building2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useLicense } from "@/contexts/LicenseContext";
import { getCachedProvider, whenProviderKnown } from "@/lib/preloader";
import { engineDescription } from "@/lib/engineInfo";
import { GatewayHealth } from "@/components/dashboard/GatewayHealth";
import { EventFaceDialog } from "@/components/events/EventFaceDialog";
import { EventThumb } from "@/components/events/EventThumb";
import { useLiveActivity } from "@/hooks/useLiveActivity";
import { useRefreshSignal } from "@/hooks/useMatchHours";
import { rangeLabel } from "@/lib/dateRange";
import { useOverview, usePlaces, useScopeCameras } from "@/components/dashboard/data";
import { hasPlace, parseFilters, writeFilters, type DashboardFilters } from "@/components/dashboard/present";
import { useDashboardText } from "@/components/dashboard/strings";
import { FilterBar } from "@/components/dashboard/FilterBar";
import { OverviewTiles } from "@/components/dashboard/OverviewTiles";
import { EventsChart } from "@/components/dashboard/EventsChart";
import { BusiestCameras } from "@/components/dashboard/BusiestCameras";
import type { RealEvent } from "@/hooks/useEventHistory";

/** Face, time, who, camera, confidence, type. */
const ACTIVITY_COLUMNS = "grid-cols-[56px_96px_minmax(0,1.2fr)_minmax(0,1fr)_96px_104px]";

// Whether the live activity shows matches only: this browser remembers it.
const MATCHED_ONLY_KEY = "ayonix:dashboard:matched-only";
function readMatchedOnly(): boolean {
  try {
    return localStorage.getItem(MATCHED_ONLY_KEY) === "1";
  } catch {
    return false;
  }
}
function saveMatchedOnly(on: boolean): void {
  try {
    localStorage.setItem(MATCHED_ONLY_KEY, on ? "1" : "0");
  } catch {
    // Not kept (a private window): it still applies until the page is left.
  }
}

const Dashboard = () => {
  const { t } = useI18n();
  const text = useDashboardText();
  const { isTrial } = useAuth();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const { settings } = useSettings();
  const navigate = useNavigate();
  const { isLicensed, license } = useLicense();

  // Show trial data-deletion warning once on entry
  useEffect(() => {
    if (isTrial) {
      toast.warning("Free Test Mode", {
        description: "Your data (enrollments, cameras, matches) will be deleted when you close or leave the browser.",
        duration: 10000,
      });
    }
  }, [isTrial]);

  // The recognition engine the server runs, as the status line names it.
  const [engineText, setEngineText] = useState(() => {
    const cached = getCachedProvider();
    return cached.ready ? engineDescription(cached.engine, cached.provider) : engineDescription(null, "checking");
  });
  useEffect(() => {
    let live = true;
    whenProviderKnown()
      .then((c) => { if (live) setEngineText(engineDescription(c.engine, c.provider)); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  // The latest events with their faces, live; a click shows one large (by
  // id, so events arriving at the top do not swap it for another). With
  // "Matched only", the latest matches.
  const [matchedOnly, setMatchedOnly] = useState(readMatchedOnly);
  const activity = useLiveActivity(undefined, { matchedOnly });
  const [viewingId, setViewingId] = useState<string | null>(null);
  const viewingIndex = viewingId ? activity.events.findIndex((e) => e.id === viewingId) : -1;

  // Where and when the figures are for: in the address, so a view can be shared and survives a reload.
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => parseFilters(params), [params]);
  const setFilters = (next: DashboardFilters) => setParams((current) => writeFilters(current, next), { replace: true });
  const places = usePlaces();
  const overview = useOverview(filters);
  const scopeCameras = useScopeCameras(filters);
  // Read again every minute, and as new events come in.
  const refresh = useRefreshSignal(activity.events[0]?.id);
  const refetchOverview = overview.refetch;
  useEffect(() => {
    if (refresh > 0) void refetchOverview();
  }, [refresh, refetchOverview]);

  // Figures are shown only when they are the database's answer: after a
  // failure with nothing received for this place and period, none are.
  const failed = overview.isError && (overview.isPlaceholderData || !overview.data);
  const figures = failed ? undefined : overview.data;
  const dimmed = !failed && overview.isPlaceholderData;
  const stale = overview.isError && !failed;
  const errorMessage = overview.error instanceof Error ? overview.error.message : "";
  const periodLabel = filters.period === "custom" && filters.from && filters.to
    ? rangeLabel({ from: filters.from, to: filters.to })
    : text(`period.${filters.period}`);

  const recognitionOn = !!settings.recognitionEnabled;
  const recognitionState = recognitionOn ? t("common.active") : t("common.disabled");

  return (
    <div className="space-y-8">
      {/* Header */}
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">{t("dashboard.title")}</h1>
        <p className="text-muted-foreground text-sm mt-2 font-body tracking-wide">
          {t("dashboard.subtitle")}
          {currentTenant && (
            <span className="ms-2 inline-flex items-center gap-1 text-primary">
              <Building2 className="w-3 h-3" /> {currentTenant.company_name}
            </span>
          )}
        </p>
      </div>

      {/* License Warning — hidden for trial users */}
      {!isLicensed && !isTrial && (
        <div className="rounded border border-warning/40 bg-warning/10 p-4 flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-warning flex-shrink-0" strokeWidth={1.5} />
            <div>
             <p className="text-sm text-foreground font-medium">{t("settings.license")} {license.status === "expired" ? t("settings.licenseExpired") : t("settings.licenseNotActivated")}</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {license.status === "expired"
                  ? t("errors.activationFailed")
                  : t("settings.licenseNotActivated")}
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" className="gap-2 border-warning/40 text-warning hover:bg-warning/10" onClick={() => navigate("/license")}>
            <Key className="w-3.5 h-3.5" />
            {t("settings.openLicenseManagement")}
          </Button>
        </div>
      )}

      {/* System Status */}
      <div className="glass-card rounded p-5 flex items-center justify-between flex-wrap gap-4">
        <div className="flex items-center gap-4">
          <div className={`w-3 h-3 rounded-full ${recognitionOn ? "bg-success animate-pulse" : "bg-muted-foreground"}`} />
          <div>
            <p className="text-sm text-foreground">{text("recognition")}: <span className="text-primary">{recognitionState}</span></p>
            <p className="text-10 text-muted-foreground tracking-wide">{text("threshold")}: {settings.matchThreshold} · {text("fps")}: {settings.recognitionFps}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Zap className="w-4 h-4 text-primary" />
          <span className="text-xs text-muted-foreground">{engineText}</span>
        </div>
      </div>

      {/* Where and when the figures below are for */}
      <FilterBar
        filters={filters}
        places={places.data}
        onChange={setFilters}
        covered={figures ? { since: figures.since, until: figures.until } : null}
      />

      {failed ? (
        <div role="alert" className="rounded border border-destructive/40 bg-destructive/10 p-5 flex items-center justify-between flex-wrap gap-4" data-testid="dashboard-error">
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="w-5 h-5 text-destructive flex-shrink-0 mt-0.5" strokeWidth={1.5} aria-hidden />
            <div className="min-w-0">
              <p className="text-sm text-foreground font-medium">{text("errorTitle")}</p>
              <p className="text-xs text-muted-foreground mt-1 break-words">{text("errorText", { error: errorMessage })}</p>
            </div>
          </div>
          <Button variant="outline" size="sm" className="gap-2 h-10" disabled={overview.isFetching} onClick={() => void overview.refetch()} data-testid="dashboard-retry">
            <RefreshCw className={`w-3.5 h-3.5 ${overview.isFetching ? "animate-spin" : ""}`} aria-hidden />
            {text("retry")}
          </Button>
        </div>
      ) : (
        <>
          {stale && figures && (
            <div role="status" className="rounded border border-warning/40 bg-warning/10 px-4 py-3 flex items-center justify-between flex-wrap gap-3" data-testid="dashboard-stale">
              <p className="text-xs text-foreground break-words min-w-0">{text("stale", { time: text.clock(overview.dataUpdatedAt), error: errorMessage })}</p>
              <Button variant="outline" size="sm" className="gap-2 h-10" disabled={overview.isFetching} onClick={() => void overview.refetch()}>
                <RefreshCw className={`w-3.5 h-3.5 ${overview.isFetching ? "animate-spin" : ""}`} aria-hidden />
                {text("retry")}
              </Button>
            </div>
          )}

          {/* Every figure is security_overview's, for the place and period chosen */}
          <OverviewTiles overview={figures} filters={filters} periodLabel={periodLabel} dimmed={dimmed} />

          {/* Above the cards that follow: the chart's tooltip hangs below its card. */}
          <div className="relative z-20 grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="relative z-10 lg:col-span-2 min-w-0">
              <EventsChart
                overview={figures}
                tenantId={tenantId}
                periodLabel={periodLabel}
                cameraIds={hasPlace(filters) ? scopeCameras : undefined}
                dimmed={dimmed}
              />
            </div>
            <div className="min-w-0">
              <BusiestCameras overview={figures} periodLabel={periodLabel} dimmed={dimmed} />
            </div>
          </div>
        </>
      )}

      {/* The gateways: processor, memory, GPU, disk and temperature */}
      <GatewayHealth />

      {/* Quick Actions */}
      <div className="glass-card rounded p-4 sm:p-6 space-y-4">
        <h2 className="text-lg font-display text-foreground">{t("common.actions")}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <Button variant="outline" className="w-full justify-start gap-3 text-sm h-10" onClick={() => navigate("/verification")}>
            <Video className="w-4 h-4" /> {t("verification.title")}
          </Button>
          <Button variant="outline" className="w-full justify-start gap-3 text-sm h-10" onClick={() => navigate("/enrollment")}>
            <UserPlus className="w-4 h-4" /> {t("enrollment.enrollPerson")}
          </Button>
          <Button variant="outline" className="w-full justify-start gap-3 text-sm h-10" onClick={() => navigate("/users")}>
            <Users className="w-4 h-4" /> {t("nav.userManagement")}
          </Button>
        </div>
      </div>

      {/* Live activity: the latest events, each with the face it caught */}
      <section aria-labelledby="live-activity-title">
        <div className="mb-6 flex items-center justify-between gap-4">
          <h2 id="live-activity-title" className="text-2xl font-display text-foreground">{t("dashboard.liveActivity")}</h2>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <Switch
                id="activity-matched-only"
                checked={matchedOnly}
                onCheckedChange={(on) => {
                  setMatchedOnly(on);
                  saveMatchedOnly(on);
                }}
                data-testid="activity-matched-only"
              />
              <label htmlFor="activity-matched-only" className="cursor-pointer text-sm text-muted-foreground">
                {t("dashboard.matchedOnly")}
              </label>
            </div>
            {activity.live && (
              <span className="inline-flex items-center gap-1.5 text-xs text-success" data-testid="activity-live">
                <span aria-hidden className="h-2 w-2 rounded-full bg-success animate-pulse" />
                {t("dashboard.liveNow")}
              </span>
            )}
            <Button variant="ghost" size="sm" onClick={() => navigate("/events")}>
              {t("dashboard.viewAll")}
            </Button>
          </div>
        </div>
        <div className="glass-card rounded overflow-x-auto">
          <div className="min-w-[640px]">
            <div className={`grid ${ACTIVITY_COLUMNS} gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50`}>
              <span>{t("dashboard.face")}</span>
              <span>{t("dashboard.time")}</span>
              <span>{t("dashboard.identity")}</span>
              <span>{t("dashboard.camera")}</span>
              <span>{t("dashboard.confidence")}</span>
              <span>{t("dashboard.type")}</span>
            </div>
            {activity.loading && activity.events.length === 0 ? (
              Array.from({ length: 3 }, (_, i) => (
                <div key={i} className={`grid ${ACTIVITY_COLUMNS} gap-4 px-6 py-3 border-b border-border/30 last:border-0`}>
                  <Skeleton className="h-10 w-10" />
                  <Skeleton className="h-4 w-16 self-center" />
                  <Skeleton className="h-4 w-28 self-center" />
                  <Skeleton className="h-4 w-20 self-center" />
                  <Skeleton className="h-4 w-12 self-center" />
                  <Skeleton className="h-5 w-16 self-center" />
                </div>
              ))
            ) : activity.events.length === 0 ? (
              <div className="p-8 text-center text-muted-foreground text-sm">{matchedOnly ? t("dashboard.noMatchesYet") : t("common.noData")}</div>
            ) : (
              activity.events.map((event, i) => (
                <ActivityRow key={event.id} event={event} index={i} onOpen={() => setViewingId(event.id)} />
              ))
            )}
          </div>
        </div>
      </section>

      <EventFaceDialog
        events={activity.events}
        index={viewingIndex >= 0 ? viewingIndex : null}
        onIndexChange={(i) => setViewingId(i === null ? null : activity.events[i]?.id ?? null)}
      />
    </div>
  );
};

/** One event in the live activity: its face, when, who, where, how sure, and whether it was a match. */
function ActivityRow({ event, index, onOpen }: { event: RealEvent; index: number; onOpen: () => void }) {
  const { t } = useI18n();
  const matched = event.matched && !!event.personId;
  const who = matched ? event.personName || t("dashboard.match") : t("dashboard.unknown");
  const time = new Date(event.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      aria-label={`${who}, ${event.cameraName}, ${time}: see the face larger`}
      className={`grid ${ACTIVITY_COLUMNS} gap-4 px-6 py-3 border-b border-border/30 last:border-0 hover:bg-accent/30 transition-colors duration-300 cursor-pointer focus-visible:outline-none focus-visible:bg-accent/30 opacity-0 animate-fade-in`}
      style={{ animationDelay: `${Math.min(index, 10) * 40}ms` }}
      data-testid="activity-row"
    >
      <span className="flex items-center">
        <EventThumb event={event} />
      </span>
      <span className="self-center text-sm text-muted-foreground font-mono">{time}</span>
      <span className={`self-center truncate text-sm ${matched ? "text-foreground" : "text-muted-foreground italic"}`}>{who}</span>
      <span className="self-center truncate text-sm text-muted-foreground">{event.cameraName}</span>
      <span className="self-center text-sm text-muted-foreground tabular-nums">
        {event.confidence > 0 ? `${(event.confidence * 100).toFixed(1)}%` : "—"}
      </span>
      <span className="self-center">
        <span className={`text-xs px-2 py-0.5 rounded ${matched ? "bg-success/20 text-success" : "bg-muted text-muted-foreground"}`}>
          {matched ? t("dashboard.match") : t("dashboard.unknown")}
        </span>
      </span>
    </div>
  );
}

export default Dashboard;
