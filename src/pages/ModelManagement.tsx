import { useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { invokeFunction } from "@/lib/edgeFunctions";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import { Plus, Zap, Brain, Eye, Users, Video, Box } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "@/hooks/use-toast";
import ModelCard, { type ModelRow } from "@/components/models/ModelCard";
import { workTypeLabels } from "@/components/models/ModelCard";
import AddFaceModelDialog from "@/components/models/AddFaceModelDialog";
import AddLlmModelDialog from "@/components/models/AddLlmModelDialog";
import ActivateModelDialog from "@/components/models/ActivateModelDialog";
import TenantModelAssignmentPanel from "@/components/models/TenantModelAssignmentPanel";

interface TenantOption { id: string; company_name: string; }

/* Subcategory ordering for face models */
const FACE_SUBCATEGORY_ORDER = ["fd", "fr", "illumination", "tracker", "expression", "race", "mask", "gender_age"];

const FACE_SUBCATEGORY_LABELS: Record<string, string> = {
  fd: "Face Detection Models",
  fr: "Face Recognition Models",
  illumination: "Illumination Models",
  tracker: "Face Tracking Models",
  expression: "Face Expression Models",
  race: "Race Analysis Models",
  mask: "Mask Detection Models",
  gender_age: "Gender & Age Models",
};

const ModelManagement = () => {
  const { isPlatformAdmin, currentRole } = useAuth();
  const { currentTenant } = useTenant();
  const [models, setModels] = useState<ModelRow[]>([]);
  const [assignments, setAssignments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [tenants, setTenants] = useState<TenantOption[]>([]);
  const [tab, setTab] = useState("face");

  // Dialogs
  const [showAddFace, setShowAddFace] = useState(false);
  const [showAddLlm, setShowAddLlm] = useState(false);
  const [activateModel, setActivateModel] = useState<ModelRow | null>(null);
  const [removeModel, setRemoveModel] = useState<ModelRow | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await invokeFunction("model-management", {
        body: { action: "list_models" },
      });
      if (data?.models) setModels(data.models);
      if (data?.assignments) setAssignments(data.assignments);
    } catch (err) {
      console.error("Failed to load models", err);
    }

    if (isPlatformAdmin) {
      const { data: t } = await (supabase as any).from("tenants").select("id, company_name");
      if (t) setTenants(t);
    }
    setLoading(false);
  }, [isPlatformAdmin]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const handleRemove = useCallback(async () => {
    if (!removeModel) return;
    try {
      const { data, error } = await invokeFunction("model-management", {
        body: { action: "remove_model", model_id: removeModel.id },
      });
      if (error || data?.error) {
        toast({ title: "Error", description: error?.message || data?.error, variant: "destructive" });
      } else {
        toast({ title: "Model removed" });
        fetchData();
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setRemoveModel(null);
  }, [removeModel, fetchData]);

  const handleTest = useCallback(async (m: ModelRow) => {
    setTesting(m.id);
    try {
      const { data } = await invokeFunction("model-management", {
        body: { action: "test_llm", model_id: m.id },
      });
      if (data?.ok) {
        toast({ title: "Connection OK", description: `${data.message} (${data.latency_ms}ms)` });
      } else {
        toast({ title: "Connection failed", description: data?.message || "Unknown error", variant: "destructive" });
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setTesting(null);
    fetchData();
  }, [fetchData]);

  const handleEdit = useCallback((m: ModelRow) => {
    toast({ title: "Edit", description: "Use remove + re-add to update model configuration." });
  }, []);

  const isAdminOrAbove = isPlatformAdmin || currentRole === "admin";
  const faceModels = models.filter(m => m.category === "face");
  const llmModels = models.filter(m => m.category === "llm");
  const videoModels = models.filter(m => m.category === "video_analytics");
  const otherModels = models.filter(m => !["face", "llm", "video_analytics"].includes(m.category));

  /* Group face models by subcategory (model_work_type) */
  const faceSubcategories = useMemo(() => {
    const groups: { key: string; label: string; models: ModelRow[] }[] = [];
    const byType = new Map<string, ModelRow[]>();
    for (const m of faceModels) {
      const wt = m.model_work_type || "other";
      if (!byType.has(wt)) byType.set(wt, []);
      byType.get(wt)!.push(m);
    }
    // Ordered subcategories first
    for (const key of FACE_SUBCATEGORY_ORDER) {
      if (byType.has(key)) {
        groups.push({ key, label: FACE_SUBCATEGORY_LABELS[key] || key, models: byType.get(key)! });
        byType.delete(key);
      }
    }
    // Any remaining
    for (const [key, ms] of byType) {
      groups.push({ key, label: workTypeLabels[key]?.label || key, models: ms });
    }
    return groups;
  }, [faceModels]);

  const activeFaceModels = faceModels.filter(m =>
    assignments.some(a => a.model_id === m.id && a.active)
  );
  const activeLlmModels = llmModels.filter(m =>
    assignments.some(a => a.model_id === m.id && a.active)
  );

  const renderModelList = (list: ModelRow[], onTestFn?: (m: ModelRow) => void) =>
    list.map((m, i) => (
      <ModelCard
        key={m.id}
        model={m}
        isActive={assignments.some(a => a.model_id === m.id && a.active)}
        isAdmin={isAdminOrAbove}
        index={i}
        onActivate={setActivateModel}
        onEdit={handleEdit}
        onRemove={setRemoveModel}
        onTest={onTestFn}
      />
    ));

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">Model Management</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">
            Face recognition & LLM model registry — only one model per subcategory can be active
          </p>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <div className="flex items-center justify-between flex-wrap gap-2">
          <TabsList>
            <TabsTrigger value="face" className="gap-2">
              <Eye className="w-4 h-4" />Face Models
              <span className="text-xs text-muted-foreground">({faceModels.length})</span>
            </TabsTrigger>
            <TabsTrigger value="llm" className="gap-2">
              <Brain className="w-4 h-4" />LLM Models
              <span className="text-xs text-muted-foreground">({llmModels.length})</span>
            </TabsTrigger>
            <TabsTrigger value="video" className="gap-2">
              <Video className="w-4 h-4" />Video Analytics
              <span className="text-xs text-muted-foreground">({videoModels.length})</span>
            </TabsTrigger>
            <TabsTrigger value="other" className="gap-2">
              <Box className="w-4 h-4" />Others
              <span className="text-xs text-muted-foreground">({otherModels.length})</span>
            </TabsTrigger>
            {isPlatformAdmin && (
              <TabsTrigger value="tenant_assignments" className="gap-2">
                <Users className="w-4 h-4" />Tenant Assignments
                <span className="text-xs text-muted-foreground">({tenants.length})</span>
              </TabsTrigger>
            )}
          </TabsList>

          {isAdminOrAbove && (tab === "face" || tab === "llm") && (
            <Button
              size="sm"
              onClick={() => tab === "face" ? setShowAddFace(true) : setShowAddLlm(true)}
            >
              <Plus className="w-4 h-4 mr-1" />
              Add {tab === "face" ? "Face Model" : "LLM Provider"}
            </Button>
          )}
        </div>

        {/* Active models banner */}
        {!loading && (
          <div className="mt-4 space-y-2">
            {activeFaceModels.length > 0 && tab === "face" && (
              <div className="flex items-center gap-3 px-4 py-3 bg-success/10 border border-success/20 rounded text-sm flex-wrap">
                <Zap className="w-4 h-4 text-success" />
                <span className="text-foreground">
                  Active: {activeFaceModels.map(m => (
                    <span key={m.id} className="font-medium">
                      {m.model_name} ({m.model_work_type?.toUpperCase()})
                    </span>
                  )).reduce((prev, curr, i) => i === 0 ? [curr] : [...prev, ", ", curr], [] as any[])}
                </span>
              </div>
            )}
            {activeLlmModels.length > 0 && tab === "llm" && (
              <div className="flex items-center gap-3 px-4 py-3 bg-success/10 border border-success/20 rounded text-sm flex-wrap">
                <Brain className="w-4 h-4 text-success" />
                <span className="text-foreground">
                  Active LLM: {activeLlmModels.map(m => (
                    <span key={m.id} className="font-medium">
                      {m.model_name} ({m.provider_type})
                    </span>
                  )).reduce((prev, curr, i) => i === 0 ? [curr] : [...prev, ", ", curr], [] as any[])}
                </span>
              </div>
            )}
          </div>
        )}

        {/* ─── Face Models Tab (grouped by subcategory) ─── */}
        <TabsContent value="face" className="space-y-6 mt-4">
          {loading ? (
            Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-40 w-full" />)
          ) : faceModels.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground">
              No face models registered.
              {isAdminOrAbove && " Click 'Add Face Model' to get started."}
            </div>
          ) : (
            faceSubcategories.map(group => (
              <div key={group.key} className="space-y-3">
                <div className="flex items-center gap-3">
                  <h3 className="text-sm font-semibold uppercase tracking-widest text-muted-foreground">
                    {group.label}
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    ({group.models.length}) — 1 active max
                  </span>
                </div>
                <div className="space-y-3">
                  {renderModelList(group.models)}
                </div>
              </div>
            ))
          )}
        </TabsContent>

        {/* ─── LLM Models Tab ─── */}
        <TabsContent value="llm" className="space-y-4 mt-4">
          {loading ? (
            Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-40 w-full" />)
          ) : llmModels.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground">
              No LLM providers configured.
              {isAdminOrAbove && " Click 'Add LLM Provider' to get started."}
            </div>
          ) : (
            renderModelList(llmModels, handleTest)
          )}
        </TabsContent>

        {/* ─── Video Analytics Tab ─── */}
        <TabsContent value="video" className="space-y-4 mt-4">
          {loading ? (
            <Skeleton className="h-40 w-full" />
          ) : videoModels.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground">
              No video analytics models registered.
            </div>
          ) : (
            renderModelList(videoModels)
          )}
        </TabsContent>

        {/* ─── Others Tab ─── */}
        <TabsContent value="other" className="space-y-4 mt-4">
          {loading ? (
            <Skeleton className="h-40 w-full" />
          ) : otherModels.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground">
              No other models registered.
            </div>
          ) : (
            renderModelList(otherModels)
          )}
        </TabsContent>

        {/* ─── Tenant Assignments Tab ─── */}
        {isPlatformAdmin && (
          <TabsContent value="tenant_assignments" className="mt-4">
            {loading ? (
              <Skeleton className="h-64 w-full" />
            ) : (
              <TenantModelAssignmentPanel tenants={tenants} />
            )}
          </TabsContent>
        )}
      </Tabs>

      {/* Dialogs */}
      <AddFaceModelDialog open={showAddFace} onOpenChange={setShowAddFace} onSuccess={fetchData} />
      <AddLlmModelDialog open={showAddLlm} onOpenChange={setShowAddLlm} onSuccess={fetchData} />
      <ActivateModelDialog
        model={activateModel}
        onClose={() => setActivateModel(null)}
        onSuccess={fetchData}
        tenants={tenants}
      />

      {/* Remove Confirmation */}
      <AlertDialog open={!!removeModel} onOpenChange={(o) => { if (!o) setRemoveModel(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Model</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to remove <strong>{removeModel?.model_name}</strong>?
              This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleRemove} className="bg-destructive text-destructive-foreground">
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default ModelManagement;
