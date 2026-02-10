import { Building2, AlertCircle, Check, Ban, Eye, ArrowUpRight } from "lucide-react";

const mockTenants = [
  { id: "t1", name: "Noir Industries", plan: "business", status: "active", users: 15, cameras: 42, region: "EU-West", created: "2024-06-15", mrr: 1999 },
  { id: "t2", name: "Apex Security", plan: "pro", status: "active", users: 8, cameras: 28, region: "US-East", created: "2024-09-22", mrr: 799 },
  { id: "t3", name: "Meridian Corp", plan: "starter", status: "trial", users: 3, cameras: 6, region: "APAC", created: "2025-01-10", mrr: 0 },
  { id: "t4", name: "Volta Labs", plan: "enterprise", status: "active", users: 45, cameras: 256, region: "US-West", created: "2024-03-01", mrr: 4999 },
  { id: "t5", name: "Cerberus Inc", plan: "pro", status: "suspended", users: 0, cameras: 0, region: "EU-West", created: "2024-11-15", mrr: 0 },
];

const AdminTenants = () => {
  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Tenants</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">
          {mockTenants.length} organizations · ${mockTenants.reduce((s, t) => s + t.mrr, 0).toLocaleString()} MRR
        </p>
      </div>

      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in">
        <div className="grid grid-cols-[1fr_100px_80px_80px_80px_100px_120px] gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50">
          <span>Organization</span>
          <span>Plan</span>
          <span>Status</span>
          <span>Users</span>
          <span>Cameras</span>
          <span>MRR</span>
          <span>Actions</span>
        </div>
        {mockTenants.map((t) => (
          <div key={t.id} className="grid grid-cols-[1fr_100px_80px_80px_80px_100px_120px] gap-4 px-6 py-4 border-b border-border/30 last:border-0 hover:bg-accent/20 transition-colors">
            <div className="flex items-center gap-3">
              <Building2 className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
              <div>
                <p className="text-sm text-foreground">{t.name}</p>
                <p className="text-[10px] text-muted-foreground">{t.region} · Since {t.created}</p>
              </div>
            </div>
            <span className="text-xs text-primary self-center capitalize">{t.plan}</span>
            <span className="self-center">
              {t.status === "active" ? (
                <span className="text-xs text-success flex items-center gap-1"><Check className="w-3 h-3" />Active</span>
              ) : t.status === "trial" ? (
                <span className="text-xs text-warning flex items-center gap-1"><AlertCircle className="w-3 h-3" />Trial</span>
              ) : (
                <span className="text-xs text-destructive flex items-center gap-1"><Ban className="w-3 h-3" />Suspended</span>
              )}
            </span>
            <span className="text-sm text-muted-foreground self-center">{t.users}</span>
            <span className="text-sm text-muted-foreground self-center">{t.cameras}</span>
            <span className="text-sm text-foreground self-center">${t.mrr.toLocaleString()}</span>
            <div className="flex items-center gap-2 self-center">
              <button className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">
                <Eye className="w-3 h-3" />Impersonate
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default AdminTenants;
