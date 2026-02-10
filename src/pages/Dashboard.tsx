import { Activity, Camera, ScanFace, ShieldCheck, AlertTriangle } from "lucide-react";

const stats = [
  { label: "Total Cameras", value: "24", icon: Camera, change: "+2 this week" },
  { label: "Cameras Online", value: "21", icon: Activity, change: "87.5% uptime" },
  { label: "Faces Detected", value: "1,847", icon: ScanFace, change: "Today" },
  { label: "Matches Today", value: "342", icon: ShieldCheck, change: "+12% vs avg" },
  { label: "Active Alerts", value: "3", icon: AlertTriangle, change: "2 blacklist" },
];

const recentEvents = [
  { time: "14:32:07", camera: "Entrance A", person: "Dr. Sarah Chen", confidence: 98.7, type: "match" },
  { time: "14:31:45", camera: "Lobby B", person: "Unknown", confidence: 0, type: "detect" },
  { time: "14:30:22", camera: "Parking C", person: "James Okoro", confidence: 95.2, type: "match" },
  { time: "14:29:58", camera: "Gate D", person: "Marcus Webb", confidence: 97.1, type: "blacklist" },
  { time: "14:28:33", camera: "Entrance A", person: "Unknown", confidence: 0, type: "detect" },
  { time: "14:27:10", camera: "Lobby B", person: "Elena Vasquez", confidence: 93.8, type: "match" },
  { time: "14:25:47", camera: "Hall E", person: "Unknown", confidence: 0, type: "detect" },
];

const Dashboard = () => {
  return (
    <div className="space-y-10">
      {/* Header */}
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Dashboard</h1>
        <p className="text-muted-foreground text-sm mt-2 font-body tracking-wide">
          System overview · Real-time monitoring
        </p>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4">
        {stats.map((stat, i) => (
          <div
            key={stat.label}
            className="stat-card opacity-0 animate-fade-in"
            style={{ animationDelay: `${i * 100}ms` }}
          >
            <div className="flex items-center justify-between mb-4">
              <stat.icon className="w-5 h-5 text-muted-foreground" strokeWidth={1.5} />
              {stat.label === "Active Alerts" && Number(stat.value) > 0 && (
                <span className="w-2 h-2 rounded-full bg-warning animate-pulse" />
              )}
            </div>
            <p className="text-3xl font-display text-foreground">{stat.value}</p>
            <p className="text-xs text-muted-foreground mt-2 tracking-wide">{stat.change}</p>
          </div>
        ))}
      </div>

      {/* Activity Feed */}
      <div>
        <h2 className="text-2xl font-display text-foreground mb-6">Live Activity</h2>
        <div className="glass-card rounded overflow-hidden">
          <div className="grid grid-cols-[100px_1fr_1fr_100px_80px] gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50">
            <span>Time</span>
            <span>Camera</span>
            <span>Identity</span>
            <span>Confidence</span>
            <span>Type</span>
          </div>
          {recentEvents.map((event, i) => (
            <div
              key={i}
              className="grid grid-cols-[100px_1fr_1fr_100px_80px] gap-4 px-6 py-4 border-b border-border/30 last:border-0 hover:bg-accent/30 transition-colors duration-300 opacity-0 animate-fade-in"
              style={{ animationDelay: `${300 + i * 80}ms` }}
            >
              <span className="text-sm text-muted-foreground font-mono">{event.time}</span>
              <span className="text-sm text-foreground">{event.camera}</span>
              <span className={`text-sm ${event.person === "Unknown" ? "text-muted-foreground italic" : "text-foreground"}`}>
                {event.person}
              </span>
              <span className="text-sm text-muted-foreground">
                {event.confidence > 0 ? `${event.confidence}%` : "—"}
              </span>
              <span>
                {event.type === "blacklist" ? (
                  <span className="text-xs px-2 py-0.5 rounded bg-destructive/20 text-destructive">Alert</span>
                ) : event.type === "match" ? (
                  <span className="text-xs px-2 py-0.5 rounded bg-success/20 text-success">Match</span>
                ) : (
                  <span className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground">Detect</span>
                )}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default Dashboard;
