import { useState, useEffect } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import { useI18n } from "@/contexts/I18nContext";
import { useSettings } from "@/stores/settingsStore";
import { useNavigate } from "react-router-dom";
import {
  Activity, Camera, ScanFace, ShieldCheck, AlertTriangle,
  Users, Zap, Video, UserPlus, Download, Upload, Eye, Key, Building2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { useLicense } from "@/contexts/LicenseContext";
import { scaledPx } from "@/lib/typography";
import { getCachedProvider, whenProviderKnown } from "@/lib/preloader";
import { engineDescription } from "@/lib/engineInfo";
import { GatewayHealth } from "@/components/dashboard/GatewayHealth";

interface KPI {
  label: string;
  value: string | number;
  icon: React.ElementType;
  sub: string;
  color?: string;
}

const Dashboard = () => {
  const { t } = useI18n();
  const { user, isTrial } = useAuth();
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

  const [enrolled, setEnrolled] = useState<number | null>(null);
  const [cameras, setCameras] = useState<number | null>(null);
  const [matchesToday, setMatchesToday] = useState<number | null>(null);
  const [unknownToday, setUnknownToday] = useState<number | null>(null);
  const [recentEvents, setRecentEvents] = useState<any[]>([]);
  const [chartData, setChartData] = useState<{ time: string; matches: number }[]>([]);

  useEffect(() => {
    if (!tenantId) return;

    const fetchData = async () => {
      // Enrolled count (RLS enforces tenant scoping)
      const { count: pCount } = await supabase
        .from("persons")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId);
      setEnrolled(pCount ?? 0);

      // Camera count
      const { count: cCount } = await supabase
        .from("cameras")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId);
      setCameras(cCount ?? 0);

      // Today's matches
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const { count: mCount } = await supabase
        .from("verification_logs")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .eq("matched", true)
        .gte("created_at", todayStart.toISOString());
      setMatchesToday(mCount ?? 0);

      // Today's unknowns
      const { count: uCount } = await supabase
        .from("verification_logs")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .eq("matched", false)
        .gte("created_at", todayStart.toISOString());
      setUnknownToday(uCount ?? 0);

      // Recent events
      const { data: events } = await supabase
        .from("verification_logs")
        .select("id, created_at, matched, confidence, person_id, camera_id, mode")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(20);
      setRecentEvents(events ?? []);

      // Chart: last 24h grouped by hour
      const past24 = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: chartEvents } = await supabase
        .from("verification_logs")
        .select("created_at, matched")
        .eq("tenant_id", tenantId)
        .gte("created_at", past24);
      if (chartEvents) {
        const buckets: Record<string, number> = {};
        for (let i = 23; i >= 0; i--) {
          const h = new Date(Date.now() - i * 60 * 60 * 1000);
          const key = h.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          buckets[key] = 0;
        }
        chartEvents.forEach((e) => {
          if (e.matched) {
            const h = new Date(e.created_at);
            const key = h.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
            const keys = Object.keys(buckets);
            const nearest = keys.reduce((prev, curr) => Math.abs(keys.indexOf(curr) - keys.indexOf(key)) < Math.abs(keys.indexOf(prev) - keys.indexOf(key)) ? curr : prev);
            buckets[nearest] = (buckets[nearest] || 0) + 1;
          }
        });
        setChartData(Object.entries(buckets).map(([time, matches]) => ({ time, matches })));
      }
    };
    fetchData();
  }, [tenantId]);

  const recognitionState = !settings.recognitionEnabled
    ? t("common.disabled")
    : t("common.active");

  const kpis: KPI[] = [
    { label: t("dashboard.totalCameras"), value: enrolled ?? "—", icon: Users, sub: t("enrollment.registeredIdentities") },
    { label: t("dashboard.camerasOnline"), value: cameras ?? "—", icon: Camera, sub: t("cameras.title") },
    { label: t("dashboard.matchesToday"), value: matchesToday ?? "—", icon: ShieldCheck, sub: t("verification.match"), color: "text-success" },
    { label: t("dashboard.unknown"), value: unknownToday ?? "—", icon: AlertTriangle, sub: t("dashboard.unknown"), color: "text-warning" },
  ];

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
          <div className={`w-3 h-3 rounded-full ${recognitionState === "Running" ? "bg-success animate-pulse" : "bg-muted-foreground"}`} />
          <div>
            <p className="text-sm text-foreground">Recognition: <span className="text-primary">{recognitionState}</span></p>
            <p className="text-10 text-muted-foreground tracking-wide">Threshold: {settings.matchThreshold} · FPS: {settings.recognitionFps}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Zap className="w-4 h-4 text-primary" />
          <span className="text-xs text-muted-foreground">{engineText}</span>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((kpi, i) => (
          <div key={kpi.label} className="stat-card opacity-0 animate-fade-in" style={{ animationDelay: `${i * 80}ms` }}>
            <div className="flex items-center justify-between mb-4">
              <kpi.icon className={`w-5 h-5 ${kpi.color || "text-muted-foreground"}`} strokeWidth={1.5} />
            </div>
            {kpi.value === "—" ? (
              <Skeleton className="h-8 w-16" />
            ) : (
              <p className="text-3xl font-display text-foreground">{kpi.value}</p>
            )}
            <p className="text-10 text-muted-foreground mt-2 tracking-wide uppercase">{kpi.sub}</p>
            <p className="text-xs text-muted-foreground mt-1">{kpi.label}</p>
          </div>
        ))}
      </div>

      {/* The gateways: processor, memory, GPU, disk and temperature */}
      <GatewayHealth />

      {/* Chart + Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Chart */}
        <div className="lg:col-span-2 glass-card rounded p-6">
          <h2 className="text-lg font-display text-foreground mb-4">{t("dashboard.matchesToday")}</h2>
          {chartData.length > 0 ? (
            <ResponsiveContainer width="100%" height={200}>
              <AreaChart data={chartData}>
                <defs>
                  <linearGradient id="matchGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="time" tick={{ fill: "hsl(var(--muted-foreground))", fontSize: scaledPx(10) }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                <YAxis tick={{ fill: "hsl(var(--muted-foreground))", fontSize: scaledPx(10) }} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 4, fontSize: scaledPx(12) }} />
                <Area type="monotone" dataKey="matches" stroke="hsl(var(--primary))" fill="url(#matchGrad)" strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-[200px] flex items-center justify-center text-muted-foreground text-sm">{t("common.noData")}</div>
          )}
        </div>

        {/* Quick Actions */}
        <div className="glass-card rounded p-6 space-y-4">
          <h2 className="text-lg font-display text-foreground">{t("common.actions")}</h2>
          <div className="space-y-2">
            <Button variant="outline" className="w-full justify-start gap-3 text-sm" onClick={() => navigate("/verification")}>
              <Video className="w-4 h-4" /> {t("verification.title")}
            </Button>
            <Button variant="outline" className="w-full justify-start gap-3 text-sm" onClick={() => navigate("/enrollment")}>
              <UserPlus className="w-4 h-4" /> {t("enrollment.enrollPerson")}
            </Button>
            <Button variant="outline" className="w-full justify-start gap-3 text-sm" onClick={() => navigate("/users")}>
              <Users className="w-4 h-4" /> {t("nav.userManagement")}
            </Button>
          </div>
        </div>
      </div>

      {/* Recent Activity */}
      <div>
        <h2 className="text-2xl font-display text-foreground mb-6">{t("dashboard.liveActivity")}</h2>
        <div className="glass-card rounded overflow-hidden">
          <div className="grid grid-cols-[100px_1fr_100px_80px] gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50">
            <span>{t("dashboard.time")}</span><span>{t("dashboard.identity")}</span><span>{t("dashboard.confidence")}</span><span>{t("audit.mode")}</span>
          </div>
          {recentEvents.length === 0 ? (
            <div className="p-8 text-center text-muted-foreground text-sm">{t("common.noData")}</div>
          ) : (
            recentEvents.map((event, i) => (
              <div key={event.id} className="grid grid-cols-[100px_1fr_100px_80px] gap-4 px-6 py-4 border-b border-border/30 last:border-0 hover:bg-accent/30 transition-colors duration-300 opacity-0 animate-fade-in" style={{ animationDelay: `${i * 40}ms` }}>
                <span className="text-sm text-muted-foreground font-mono">
                  {new Date(event.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                </span>
                <span className={`text-sm ${event.matched ? "text-foreground" : "text-muted-foreground italic"}`}>
                  {event.matched ? t("dashboard.match") : t("dashboard.unknown")}
                </span>
                <span className="text-sm text-muted-foreground">
                  {event.confidence > 0 ? `${(event.confidence * 100).toFixed(1)}%` : "—"}
                </span>
                <span>
                  <span className={`text-xs px-2 py-0.5 rounded ${event.matched ? "bg-success/20 text-success" : "bg-muted text-muted-foreground"}`}>
                    {event.mode}
                  </span>
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

export default Dashboard;
