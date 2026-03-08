import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import {
  Box, RefreshCw, Check, AlertTriangle, ArrowRight, GitCompare, Zap, Building2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";

interface ModelRow {
  id: string;
  model_name: string;
  version: string;
  task_type: string;
  architecture: string;
  embedding_dim: number;
  training_dataset: string;
  status: string;
  metrics: { lfw?: number; cfpFp?: number; ageDb?: number; hash?: string };
  created_at: string;
}

interface ModelAssignment {
  id: string;
  scope_type: string;
  scope_id: string;
  task_type: string;
  model_id: string;
  active: boolean;
}

interface TenantOption {
  id: string;
  company_name: string;
}

const statusStyles: Record<string, string> = {
  active: "bg-success/20 text-success",
  available: "bg-primary/20 text-primary",
  deprecated: "bg-muted text-muted-foreground",
};

const ModelManagement = () => {
  const { isPlatformAdmin, currentRole } = useAuth();
  const { currentTenant } = useTenant();
  const [models, setModels] = useState<ModelRow[]>([]);
  const [assignments, setAssignments] = useState<ModelAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Activation dialog
  const [activateModel, setActivateModel] = useState<ModelRow | null>(null);
  const [activateScope, setActivateScope] = useState("global");
  const [activateScopeId, setActivateScopeId] = useState("");
  const [tenants, setTenants] = useState<TenantOption[]>([]);

  const [compareMode, setCompareMode] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    const [modelsRes, assignRes] = await Promise.all([
      (supabase as any).from("model_registry").select("*").order("created_at", { ascending: false }),
      (supabase as any).from("model_assignments").select("*"),
    ]);
    if (modelsRes.data) setModels(modelsRes.data);
    if (assignRes.data) setAssignments(assignRes.data);

    if (isPlatformAdmin) {
      const { data: t } = await (supabase as any).from("tenants").select("id, company_name");
      if (t) setTenants(t);
    }
    setLoading(false);
  }, [isPlatformAdmin]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const getActiveModelId = (scope: string, scopeId: string, taskType: string) => {
    const a = assignments.find(
      (a) => a.scope_type === scope && a.scope_id === scopeId && a.task_type === taskType && a.active
    );
    return a?.model_id;
  };

  const globalActiveId = getActiveModelId("global", "", "embedding");
  const tenantActiveId = currentTenant ? getActiveModelId("tenant", currentTenant.id, "embedding") : undefined;
  const effectiveActiveId = tenantActiveId || globalActiveId;

  const openActivate = useCallback((m: ModelRow) => {
    setActivateModel(m);
    setActivateScope(isPlatformAdmin ? "global" : "tenant");
    setActivateScopeId(isPlatformAdmin ? "" : currentTenant?.id || "");
  }, [isPlatformAdmin, currentTenant]);

  const handleActivate = useCallback(async () => {
    if (!activateModel) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("admin-actions", {
        body: {
          action: "activate_model",
          model_id: activateModel.id,
          scope_type: activateScope,
          scope_id: activateScope === "tenant" ? activateScopeId : "",
        },
      });
      if (error || data?.error) {
        toast({ title: "Error", description: error?.message || data?.error, variant: "destructive" });
      } else {
        toast({ title: "Model activated", description: `${activateModel.model_name} is now active.` });
        setActivateModel(null);
        fetchData();
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setBusy(false);
  }, [activateModel, activateScope, activateScopeId, fetchData]);

  const isAdminOrAbove = isPlatformAdmin || currentRole === "admin";

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">Model Management</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">Embedding model versions & deployment</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setCompareMode(!compareMode)}
            className={`flex items-center gap-2 px-4 py-2 text-sm rounded border transition-colors ${compareMode ? "border-primary text-primary" : "border-border text-foreground hover:bg-accent"}`}
          >
            <GitCompare className="w-4 h-4" strokeWidth={1.5} />A/B Compare
          </button>
        </div>
      </div>

      {/* Active model banner */}
      {!loading && effectiveActiveId && (
        <div className="flex items-center gap-3 px-4 py-3 bg-success/10 border border-success/20 rounded text-sm">
          <Zap className="w-4 h-4 text-success" />
          <span className="text-foreground">
            Active model: <strong>{models.find(m => m.id === effectiveActiveId)?.model_name || "Unknown"}</strong>
            {tenantActiveId && <span className="text-muted-foreground ml-1">(tenant override)</span>}
            {!tenantActiveId && <span className="text-muted-foreground ml-1">(global)</span>}
          </span>
        </div>
      )}

      {/* Models */}
      <div className="space-y-4">
        {loading ? (
          Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-40 w-full" />)
        ) : models.length === 0 ? (
          <div className="p-12 text-center text-muted-foreground">No models registered.</div>
        ) : (
          models.map((m, i) => {
            const isActive = m.id === effectiveActiveId;
            return (
              <div key={m.id} className="glass-card rounded p-6 opacity-0 animate-fade-in" style={{ animationDelay: `${i * 80}ms` }}>
                <div className="flex items-start justify-between">
                  <div className="flex items-start gap-4">
                    <div className="w-10 h-10 rounded bg-surface-elevated flex items-center justify-center">
                      <Box className="w-5 h-5 text-muted-foreground" strokeWidth={1} />
                    </div>
                    <div>
                      <div className="flex items-center gap-3">
                        <p className="text-lg font-display text-foreground">{m.model_name}</p>
                        <span className="text-xs font-mono text-muted-foreground">v{m.version}</span>
                        <span className={`text-[10px] px-2 py-0.5 rounded uppercase tracking-widest ${statusStyles[m.status] || statusStyles.available}`}>
                          {m.status}
                        </span>
                        {isActive && (
                          <span className="text-[10px] px-2 py-0.5 rounded uppercase tracking-widest bg-success/20 text-success flex items-center gap-1">
                            <Check className="w-3 h-3" /> In Use
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                        <span>{m.architecture}</span>
                        <span>{m.embedding_dim}d</span>
                        <span>{m.training_dataset}</span>
                      </div>
                    </div>
                  </div>
                  <div className="text-right text-xs text-muted-foreground">
                    <p>Registered {new Date(m.created_at).toLocaleDateString()}</p>
                    {m.metrics?.hash && <p className="font-mono mt-1">{m.metrics.hash}</p>}
                  </div>
                </div>

                {/* Benchmark metrics */}
                <div className="grid grid-cols-3 gap-4 mt-5">
                  {[
                    { label: "LFW Accuracy", value: m.metrics?.lfw },
                    { label: "CFP-FP Accuracy", value: m.metrics?.cfpFp },
                    { label: "AgeDB-30 Accuracy", value: m.metrics?.ageDb },
                  ].map(metric => (
                    <div key={metric.label} className="p-3 bg-surface rounded">
                      <p className="text-xs text-muted-foreground">{metric.label}</p>
                      <p className="text-xl font-display text-foreground mt-1">{metric.value ? `${metric.value}%` : "—"}</p>
                    </div>
                  ))}
                </div>

                {/* Actions */}
                {isAdminOrAbove && (
                  <div className="flex items-center gap-3 mt-5">
                    {!isActive && m.status !== "deprecated" && (
                      <Button size="sm" onClick={() => openActivate(m)}>
                        <ArrowRight className="w-4 h-4 mr-1" />Activate
                      </Button>
                    )}
                    {isActive && (
                      <Button variant="outline" size="sm" disabled>
                        <RefreshCw className="w-4 h-4 mr-1" />Re-embed All Identities
                      </Button>
                    )}
                    {compareMode && (
                      <button className="text-xs text-primary hover:opacity-80 transition-opacity">
                        Select for comparison
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Activate Dialog */}
      <Dialog open={!!activateModel} onOpenChange={(open) => { if (!open) setActivateModel(null); }}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">Activate Model</DialogTitle>
          </DialogHeader>
          {activateModel && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Activate <strong className="text-foreground">{activateModel.model_name} v{activateModel.version}</strong> as the primary embedding model.
              </p>
              {activateModel.embedding_dim !== 512 && (
                <div className="flex items-center gap-2 text-xs text-warning bg-warning/10 rounded px-3 py-2">
                  <AlertTriangle className="w-4 h-4" />
                  Different embedding dimension ({activateModel.embedding_dim}d). Existing embeddings may need re-generation.
                </div>
              )}
              {isPlatformAdmin && (
                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">Activation Scope</Label>
                  <Select value={activateScope} onValueChange={(v) => { setActivateScope(v); if (v === "global") setActivateScopeId(""); }}>
                    <SelectTrigger className="bg-background border-border"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="global">Global (all tenants)</SelectItem>
                      <SelectItem value="tenant">Specific Tenant</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
              {activateScope === "tenant" && isPlatformAdmin && (
                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground flex items-center gap-1">
                    <Building2 className="w-3 h-3" /> Target Tenant
                  </Label>
                  <Select value={activateScopeId} onValueChange={setActivateScopeId}>
                    <SelectTrigger className="bg-background border-border"><SelectValue placeholder="Select tenant" /></SelectTrigger>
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
          <DialogFooter>
            <Button variant="outline" onClick={() => setActivateModel(null)}>Cancel</Button>
            <Button onClick={handleActivate} disabled={busy || (activateScope === "tenant" && !activateScopeId)}>
              {busy ? "Activating…" : "Confirm Activation"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default ModelManagement;
