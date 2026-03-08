import { useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import { FileText, User, Settings, Shield, RefreshCw, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AccessDenied } from "@/components/RBACGuard";

interface AuditLog {
  id: string;
  actor_email: string;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  old_value: any;
  new_value: any;
  tenant_context: string;
  created_at: string;
}

const actionLabels: Record<string, string> = {
  user_tenant_reassigned: "User Tenant Reassigned",
  enrollments_moved: "Enrollments Moved",
  user_data_updated: "User Data Updated",
  model_activated: "Model Activated",
  menu_visibility_updated: "Menu Visibility Updated",
  tenant_created: "Tenant Created",
  tenant_updated: "Tenant Updated",
  tenant_suspended: "Tenant Suspended",
};

const typeIcons: Record<string, React.ElementType> = {
  user: User,
  person: User,
  model: Settings,
  menu: Settings,
  tenant: Shield,
};

const AdminAuditLogs = () => {
  const { isPlatformAdmin, currentRole } = useAuth();
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    const { data, error } = await (supabase as any)
      .from("admin_audit_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    if (!error && data) setLogs(data as AuditLog[]);
    setLoading(false);
  }, []);

  useEffect(() => { fetchLogs(); }, [fetchLogs]);

  if (!isPlatformAdmin && currentRole !== "admin") return <AccessDenied />;

  const filtered = logs.filter((l) => {
    const matchSearch = !search || l.action.toLowerCase().includes(search.toLowerCase())
      || l.actor_email.toLowerCase().includes(search.toLowerCase())
      || l.entity_id.toLowerCase().includes(search.toLowerCase());
    const matchType = typeFilter === "all" || l.entity_type === typeFilter;
    return matchSearch && matchType;
  });

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">Audit Logs</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">Administrative action history</p>
        </div>
        <Button variant="outline" size="sm" onClick={fetchLogs}>
          <RefreshCw className="w-4 h-4 mr-1" /> Refresh
        </Button>
      </div>

      <div className="flex items-center gap-4">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input placeholder="Search logs…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9 bg-card border-border" />
        </div>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="w-36 bg-card border-border"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Types</SelectItem>
            <SelectItem value="user">User</SelectItem>
            <SelectItem value="person">Enrollment</SelectItem>
            <SelectItem value="model">Model</SelectItem>
            <SelectItem value="menu">Menu</SelectItem>
            <SelectItem value="tenant">Tenant</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in">
        <div className="grid grid-cols-[140px_160px_1fr_100px_120px] gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50">
          <span>Timestamp</span>
          <span>Actor</span>
          <span>Action</span>
          <span>Type</span>
          <span>Details</span>
        </div>

        {loading ? (
          <div className="p-6 space-y-4">
            {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-muted-foreground text-sm">No audit logs found.</div>
        ) : (
          filtered.map((log) => {
            const Icon = typeIcons[log.entity_type] || FileText;
            const time = new Date(log.created_at);
            return (
              <div key={log.id} className="grid grid-cols-[140px_160px_1fr_100px_120px] gap-4 px-6 py-4 border-b border-border/30 last:border-0 hover:bg-accent/20 transition-colors">
                <div>
                  <span className="text-xs text-muted-foreground font-mono block">{time.toLocaleDateString()}</span>
                  <span className="text-[10px] text-muted-foreground font-mono">{time.toLocaleTimeString()}</span>
                </div>
                <div>
                  <span className="text-sm text-foreground block truncate">{log.actor_email}</span>
                  <span className="text-[10px] text-muted-foreground">{log.actor_role}</span>
                </div>
                <span className="text-sm text-muted-foreground self-center">
                  {actionLabels[log.action] || log.action}
                </span>
                <span className="flex items-center gap-1 text-xs text-muted-foreground self-center">
                  <Icon className="w-3 h-3" strokeWidth={1.5} />{log.entity_type}
                </span>
                <span className="text-[10px] text-muted-foreground self-center truncate" title={log.entity_id}>
                  {log.entity_id ? log.entity_id.substring(0, 12) + "…" : "—"}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default AdminAuditLogs;
