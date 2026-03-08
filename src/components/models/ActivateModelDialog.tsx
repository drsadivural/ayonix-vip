import { useState, useCallback, memo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/hooks/use-toast";
import { AlertTriangle, Building2 } from "lucide-react";
import type { ModelRow } from "./ModelCard";

interface TenantOption {
  id: string;
  company_name: string;
}

interface Props {
  model: ModelRow | null;
  onClose: () => void;
  onSuccess: () => void;
  tenants: TenantOption[];
}

const ActivateModelDialog = memo(({ model, onClose, onSuccess, tenants }: Props) => {
  const { isPlatformAdmin } = useAuth();
  const { currentTenant } = useTenant();
  const [scope, setScope] = useState(isPlatformAdmin ? "global" : "tenant");
  const [scopeId, setScopeId] = useState(isPlatformAdmin ? "" : currentTenant?.id || "");
  const [busy, setBusy] = useState(false);

  const handleActivate = useCallback(async () => {
    if (!model) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("model-management", {
        body: {
          action: "activate_model",
          model_id: model.id,
          scope_type: scope,
          scope_id: scope === "tenant" ? scopeId : "",
        },
      });

      if (error || data?.error) {
        toast({ title: "Error", description: error?.message || data?.error, variant: "destructive" });
      } else {
        toast({ title: "Model activated", description: `${model.model_name} is now active.` });
        if (data?.warning) {
          toast({ title: "Warning", description: data.warning, variant: "destructive" });
        }
        onClose();
        onSuccess();
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setBusy(false);
  }, [model, scope, scopeId, onClose, onSuccess]);

  if (!model) return null;

  return (
    <Dialog open={!!model} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="bg-card border-border">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">Activate Model</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Activate <strong className="text-foreground">{model.model_name} v{model.version}</strong>
            {model.category === "face" && model.model_work_type && (
              <span> as the active <strong>{model.model_work_type.toUpperCase()}</strong> model</span>
            )}
            {model.category === "llm" && (
              <span> as the active LLM provider</span>
            )}.
          </p>

          {model.category === "face" && model.model_work_type === "fr" && model.embedding_dim !== 512 && (
            <div className="flex items-center gap-2 text-xs text-warning bg-warning/10 rounded px-3 py-2">
              <AlertTriangle className="w-4 h-4" />
              Different embedding dimension ({model.embedding_dim}d). Existing embeddings may need re-generation.
            </div>
          )}

          {isPlatformAdmin && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">Activation Scope</Label>
              <Select value={scope} onValueChange={(v) => { setScope(v); if (v === "global") setScopeId(""); }}>
                <SelectTrigger className="bg-background border-border"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="global">Global (all tenants)</SelectItem>
                  <SelectItem value="tenant">Specific Tenant</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {scope === "tenant" && isPlatformAdmin && (
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground flex items-center gap-1">
                <Building2 className="w-3 h-3" /> Target Tenant
              </Label>
              <Select value={scopeId} onValueChange={setScopeId}>
                <SelectTrigger className="bg-background border-border">
                  <SelectValue placeholder="Select tenant" />
                </SelectTrigger>
                <SelectContent>
                  {tenants.map((t) => (
                    <SelectItem key={t.id} value={t.id}>{t.company_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleActivate} disabled={busy || (scope === "tenant" && !scopeId)}>
            {busy ? "Activating…" : "Confirm Activation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});

ActivateModelDialog.displayName = "ActivateModelDialog";
export default ActivateModelDialog;
