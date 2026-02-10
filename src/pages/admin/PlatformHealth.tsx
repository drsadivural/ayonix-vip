import { Activity, Camera, Cpu, Database, AlertTriangle, Check } from "lucide-react";

const metrics = [
  { label: "Camera Ingest", value: "326 streams", status: "healthy", icon: Camera },
  { label: "Recognition Pipeline", value: "12ms avg", status: "healthy", icon: Cpu },
  { label: "Event Throughput", value: "2,847/min", status: "healthy", icon: Activity },
  { label: "Database", value: "42% capacity", status: "healthy", icon: Database },
  { label: "Error Rate", value: "0.02%", status: "warning", icon: AlertTriangle },
];

const recentErrors = [
  { time: "14:28:33", service: "Camera Ingest", message: "RTSP timeout on 192.168.1.106", severity: "warning" },
  { time: "14:15:01", service: "Recognition", message: "Face embedding cache miss (batch 1204)", severity: "info" },
  { time: "13:52:47", service: "Event Store", message: "Write latency spike: 45ms → 120ms", severity: "warning" },
];

const PlatformHealth = () => {
  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Platform Health</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">System-wide monitoring</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4">
        {metrics.map((m, i) => (
          <div key={m.label} className="stat-card opacity-0 animate-fade-in" style={{ animationDelay: `${i * 80}ms` }}>
            <div className="flex items-center justify-between mb-3">
              <m.icon className="w-5 h-5 text-muted-foreground" strokeWidth={1.5} />
              {m.status === "healthy" ? (
                <Check className="w-4 h-4 text-success" strokeWidth={1.5} />
              ) : (
                <AlertTriangle className="w-4 h-4 text-warning" strokeWidth={1.5} />
              )}
            </div>
            <p className="text-xl font-display text-foreground">{m.value}</p>
            <p className="text-xs text-muted-foreground mt-1">{m.label}</p>
          </div>
        ))}
      </div>

      <div>
        <h2 className="text-2xl font-display text-foreground mb-4">Recent Issues</h2>
        <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in" style={{ animationDelay: "300ms" }}>
          {recentErrors.map((e, i) => (
            <div key={i} className="flex items-center gap-6 px-6 py-4 border-b border-border/30 last:border-0">
              <span className="text-sm text-muted-foreground font-mono w-20">{e.time}</span>
              <span className="text-sm text-foreground w-32">{e.service}</span>
              <span className="text-sm text-muted-foreground flex-1">{e.message}</span>
              <span className={`text-xs px-2 py-0.5 rounded ${e.severity === "warning" ? "bg-warning/20 text-warning" : "bg-muted text-muted-foreground"}`}>
                {e.severity}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default PlatformHealth;
