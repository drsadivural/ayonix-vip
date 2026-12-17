import { useEffect, useState } from "react";
import { Activity, Camera, Clock, Server } from "lucide-react";
import { getStatus } from "@/lib/api";
import GlassCard from "@/components/GlassCard";
import StatusPill from "@/components/StatusPill";

export default function Dashboard() {
  const [status, setStatus] = useState<any>(null);
  const [uptime, setUptime] = useState("—");
  const [cameraCount, setCameraCount] = useState(0);

  useEffect(() => {
    getStatus().then(setStatus).catch(() => {});
    // Placeholder for camera count
    fetch("/api/v1/cameras")
      .then((r) => r.json())
      .then((d) => setCameraCount(Array.isArray(d) ? d.length : 0))
      .catch(() => {});
  }, []);

  const stats = [
    {
      label: "Status",
      value: status?.paired ? "Paired" : "Not Paired",
      icon: Server,
      accent: status?.paired,
    },
    { label: "Version", value: status?.version || "—", icon: Activity },
    { label: "Cameras", value: String(cameraCount), icon: Camera },
    { label: "Tenant", value: status?.tenant_name || "—", icon: Clock },
  ];

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">
          Dashboard
        </h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">
          Ayonix Camera Gateway overview
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((s, i) => (
          <GlassCard key={s.label} delay={i * 80} className="p-6">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs text-muted-foreground tracking-widest uppercase">
                  {s.label}
                </p>
                <p className="text-2xl font-display text-foreground mt-2">
                  {s.value}
                </p>
              </div>
              <s.icon
                className={`w-5 h-5 ${s.accent ? "text-success" : "text-muted-foreground/40"}`}
                strokeWidth={1.5}
              />
            </div>
          </GlassCard>
        ))}
      </div>

      {status && !status.paired && (
        <GlassCard delay={400} className="p-6 border-warning/20">
          <p className="text-sm text-foreground">Gateway not paired</p>
          <p className="text-xs text-muted-foreground mt-1">
            Go to <span className="text-brand">Settings</span> to pair this
            gateway with your Ayonix FRS tenant.
          </p>
        </GlassCard>
      )}

      {status?.paired && (
        <GlassCard delay={400} className="p-6">
          <div className="flex items-center gap-3">
            <StatusPill status="ONLINE" />
            <span className="text-sm text-foreground">
              Connected to {status.tenant_name}
            </span>
          </div>
          <p className="text-xs text-muted-foreground mt-2 font-mono">
            Gateway ID: {status.gateway_id}
          </p>
        </GlassCard>
      )}
    </div>
  );
}
