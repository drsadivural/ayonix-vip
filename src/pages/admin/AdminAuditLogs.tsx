import { FileText, User, Settings, Shield } from "lucide-react";

const mockLogs = [
  { time: "2025-02-10 14:32:07", user: "Alexandra Noir", action: "Impersonated tenant: Apex Security", type: "admin", ip: "10.0.1.42" },
  { time: "2025-02-10 14:28:15", user: "James Okoro", action: "Updated face recognition threshold to 85%", type: "settings", ip: "10.0.2.18" },
  { time: "2025-02-10 14:22:33", user: "Alexandra Noir", action: "Suspended tenant: Cerberus Inc", type: "admin", ip: "10.0.1.42" },
  { time: "2025-02-10 14:15:01", user: "Elena Vasquez", action: "Created API key: Production API", type: "integration", ip: "10.0.3.7" },
  { time: "2025-02-10 13:58:44", user: "Alexandra Noir", action: "Added user: Aisha Patel (Viewer)", type: "user", ip: "10.0.1.42" },
  { time: "2025-02-10 13:45:22", user: "Director Li Wei", action: "Exported events CSV (Jan 2025)", type: "data", ip: "10.0.4.15" },
  { time: "2025-02-10 13:30:11", user: "Alexandra Noir", action: "Upgraded Noir Industries to Business plan", type: "billing", ip: "10.0.1.42" },
];

const typeIcons: Record<string, React.ElementType> = {
  admin: Shield,
  settings: Settings,
  user: User,
  integration: Settings,
  data: FileText,
  billing: FileText,
};

const AdminAuditLogs = () => {
  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Audit Logs</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">Administrative action history</p>
      </div>

      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in">
        <div className="grid grid-cols-[160px_160px_1fr_80px_120px] gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50">
          <span>Timestamp</span>
          <span>User</span>
          <span>Action</span>
          <span>Type</span>
          <span>IP</span>
        </div>
        {mockLogs.map((log, i) => {
          const Icon = typeIcons[log.type] || FileText;
          return (
            <div key={i} className="grid grid-cols-[160px_160px_1fr_80px_120px] gap-4 px-6 py-4 border-b border-border/30 last:border-0 hover:bg-accent/20 transition-colors">
              <span className="text-sm text-muted-foreground font-mono">{log.time.split(" ")[1]}</span>
              <span className="text-sm text-foreground">{log.user}</span>
              <span className="text-sm text-muted-foreground">{log.action}</span>
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <Icon className="w-3 h-3" strokeWidth={1.5} />{log.type}
              </span>
              <span className="text-xs text-muted-foreground font-mono">{log.ip}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default AdminAuditLogs;
