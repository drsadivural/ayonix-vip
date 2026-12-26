import { useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { invokeFunction } from "@/lib/edgeFunctions";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import {
  Menu, Eye, EyeOff, Building2, Save, RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";
import { AccessDenied } from "@/components/RBACGuard";

// All possible menu items matching AppSidebar
const ALL_MENU_ITEMS = [
  { key: "dashboard", label: "Dashboard", path: "/" },
  { key: "cameras", label: "Cameras", path: "/cameras" },
  { key: "enrollment", label: "Enrollment", path: "/enrollment" },
  { key: "verification", label: "Verification", path: "/verification" },
  { key: "events", label: "Event History", path: "/events" },
  { key: "calendar", label: "Calendar", path: "/calendar" },
  { key: "gateway", label: "Gateways", path: "/gateway" },
  { key: "billing", label: "Billing", path: "/billing" },
  { key: "integrations", label: "Integrations", path: "/integrations" },
  { key: "settings", label: "Settings", path: "/settings" },
  { key: "users", label: "User Management", path: "/users" },
  { key: "pipeline", label: "Pipeline Config", path: "/pipeline" },
  { key: "models", label: "Model Management", path: "/models" },
  { key: "evaluation", label: "Evaluation", path: "/evaluation" },
  { key: "index", label: "Index Management", path: "/index" },
  { key: "pipeline-audit", label: "Pipeline Audit", path: "/pipeline-audit" },
  { key: "admin-tenants", label: "Tenants", path: "/admin/tenants" },
  { key: "admin-health", label: "Platform Health", path: "/admin/health" },
  { key: "admin-audit", label: "Audit Logs", path: "/admin/audit" },
  { key: "admin-system", label: "System Design", path: "/admin/system" },
  { key: "admin-settings", label: "Platform Settings", path: "/admin/settings" },
  { key: "admin-menu", label: "Menu Configuration", path: "/admin/menu" },
];

interface VisibilityRow {
  menu_item: string;
  visible: boolean;
  display_order: number;
}

interface TenantOption {
  id: string;
  company_name: string;
}

export default function MenuVisibility() {
  const { isPlatformAdmin, currentRole } = useAuth();
  const { currentTenant } = useTenant();

  const [scopeType, setScopeType] = useState("global");
  const [scopeId, setScopeId] = useState("");
  const [tenants, setTenants] = useState<TenantOption[]>([]);
  const [visibilityMap, setVisibilityMap] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const isAdmin = currentRole === "admin";

  // Non-platform admins can only manage their own tenant
  const effectiveScopeType = isPlatformAdmin ? scopeType : "tenant";
  const effectiveScopeId = isPlatformAdmin ? scopeId : (currentTenant?.id || "");

  const fetchVisibility = useCallback(async () => {
    setLoading(true);
    const { data } = await (supabase as any)
      .from("menu_visibility")
      .select("menu_item, visible, display_order")
      .eq("visibility_scope", effectiveScopeType)
      .eq("scope_id", effectiveScopeId);

    const map: Record<string, boolean> = {};
    // Default all to visible
    ALL_MENU_ITEMS.forEach(item => { map[item.key] = true; });
    // Override with DB values
    (data || []).forEach((row: VisibilityRow) => {
      map[row.menu_item] = row.visible;
    });
    setVisibilityMap(map);
    setDirty(false);
    setLoading(false);
  }, [effectiveScopeType, effectiveScopeId]);

  useEffect(() => { fetchVisibility(); }, [fetchVisibility]);

  useEffect(() => {
    if (isPlatformAdmin) {
      (async () => {
        const { data } = await (supabase as any).from("tenants").select("id, company_name");
        if (data) setTenants(data);
      })();
    }
  }, [isPlatformAdmin]);

  const toggleItem = useCallback((key: string) => {
    setVisibilityMap(prev => ({ ...prev, [key]: !prev[key] }));
    setDirty(true);
  }, []);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const items = ALL_MENU_ITEMS.map((item, i) => ({
        menu_item: item.key,
        visible: visibilityMap[item.key] ?? true,
        display_order: i,
      }));

      const { data, error } = await invokeFunction("admin-actions", {
        body: {
          action: "update_menu_visibility",
          items,
          scope_type: effectiveScopeType,
          scope_id: effectiveScopeId,
        },
      });

      if (error || data?.error) {
        toast({ title: "Error", description: error?.message || data?.error, variant: "destructive" });
      } else {
        toast({ title: "Menu visibility saved" });
        setDirty(false);
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setSaving(false);
  }, [visibilityMap, effectiveScopeType, effectiveScopeId]);

  const visibleCount = Object.values(visibilityMap).filter(Boolean).length;
  const hiddenCount = ALL_MENU_ITEMS.length - visibleCount;

  if (!isPlatformAdmin && !isAdmin) return <AccessDenied />;

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">Menu Configuration</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">
            Control which menu items are visible • {visibleCount} visible, {hiddenCount} hidden
          </p>
        </div>
        <Button onClick={handleSave} disabled={!dirty || saving} size="sm">
          <Save className="w-4 h-4 mr-1" /> {saving ? "Saving…" : "Save Changes"}
        </Button>
      </div>

      {/* Scope selector (super admin only) */}
      {isPlatformAdmin && (
        <div className="flex items-center gap-4">
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Scope</Label>
            <Select value={scopeType} onValueChange={(v) => { setScopeType(v); if (v === "global") setScopeId(""); }}>
              <SelectTrigger className="w-40 bg-card border-border"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="global">Global Default</SelectItem>
                <SelectItem value="tenant">Tenant Override</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {scopeType === "tenant" && (
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground flex items-center gap-1">
                <Building2 className="w-3 h-3" /> Tenant
              </Label>
              <Select value={scopeId} onValueChange={setScopeId}>
                <SelectTrigger className="w-56 bg-card border-border"><SelectValue placeholder="Select tenant" /></SelectTrigger>
                <SelectContent>
                  {tenants.map((t) => (
                    <SelectItem key={t.id} value={t.id}>{t.company_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
      )}

      {/* Menu items list */}
      <div className="glass-card rounded divide-y divide-border/30">
        {loading ? (
          <div className="p-6 space-y-4">
            {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
          </div>
        ) : (
          ALL_MENU_ITEMS.map((item) => {
            const isVisible = visibilityMap[item.key] ?? true;
            return (
              <div key={item.key} className="flex items-center justify-between px-6 py-4 hover:bg-accent/10 transition-colors">
                <div className="flex items-center gap-3">
                  <Menu className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                  <div>
                    <p className="text-sm text-foreground">{item.label}</p>
                    <p className="text-10 text-muted-foreground font-mono">{item.path}</p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  {isVisible ? (
                    <Eye className="w-4 h-4 text-success" strokeWidth={1.5} />
                  ) : (
                    <EyeOff className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                  )}
                  <Switch checked={isVisible} onCheckedChange={() => toggleItem(item.key)} />
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
