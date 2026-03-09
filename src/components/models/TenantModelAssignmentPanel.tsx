import { useState, useCallback, memo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";
import { Save, Sparkles, BarChart3, RefreshCw, Undo2 } from "lucide-react";
import TenantProfileForm from "./TenantProfileForm";
import TenantAnalyticsCard from "./TenantAnalyticsCard";
import RecommendationResultCard from "./RecommendationResultCard";
import AssignmentHistoryList from "./AssignmentHistoryList";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

interface TenantOption {
  id: string;
  company_name: string;
}

interface TenantModelAssignmentPanelProps {
  tenants: TenantOption[];
}

const TenantModelAssignmentPanel = memo(({ tenants }: TenantModelAssignmentPanelProps) => {
  const { isPlatformAdmin } = useAuth();
  const [selectedTenantId, setSelectedTenantId] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [recommending, setRecommending] = useState(false);
  const [applying, setApplying] = useState(false);
  const [reverting, setReverting] = useState(false);

  const [profile, setProfile] = useState<any>(null);
  const [snapshot, setSnapshot] = useState<any>(null);
  const [recommendation, setRecommendation] = useState<any>(null);
  const [assignments, setAssignments] = useState<any>(null);

  const [showManualDialog, setShowManualDialog] = useState(false);
  const [manualForm, setManualForm] = useState({
    model_work_type: "",
    model_id: "",
    override_reason: "",
    notes: "",
  });

  const loadTenantData = useCallback(async (tenantId: string) => {
    if (!tenantId || !isPlatformAdmin) return;

    setLoading(true);
    try {
      // Load profile
      const { data: profileData } = await supabase.functions.invoke("model-management", {
        body: { action: "get_tenant_profile", tenant_id: tenantId },
      });
      setProfile(profileData?.profile || null);

      // Load latest snapshot
      const { data: snapshotData } = await supabase
        .from("tenant_model_analytics_snapshot")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      setSnapshot(snapshotData);

      // Load latest recommendation
      const { data: recData } = await supabase
        .from("tenant_model_recommendation")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      setRecommendation(recData);

      // Load assignments
      const { data: assignData } = await supabase.functions.invoke("model-management", {
        body: { action: "get_tenant_assignments", tenant_id: tenantId },
      });
      setAssignments(assignData || null);
    } catch (err: any) {
      console.error("Failed to load tenant data:", err);
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setLoading(false);
  }, [isPlatformAdmin]);

  const handleTenantChange = useCallback((tenantId: string) => {
    setSelectedTenantId(tenantId);
    setProfile(null);
    setSnapshot(null);
    setRecommendation(null);
    setAssignments(null);
    loadTenantData(tenantId);
  }, [loadTenantData]);

  const handleSaveProfile = useCallback(async () => {
    if (!selectedTenantId || !profile) return;

    try {
      const { data, error } = await supabase.functions.invoke("model-management", {
        body: {
          action: "update_tenant_profile",
          tenant_id: selectedTenantId,
          ...profile,
        },
      });

      if (error || data?.error) {
        throw new Error(error?.message || data?.error);
      }

      toast({ title: "Profile saved", description: "Tenant profile updated successfully" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  }, [selectedTenantId, profile]);

  const handleAnalyze = useCallback(async () => {
    if (!selectedTenantId) return;

    setAnalyzing(true);
    try {
      const { data, error } = await supabase.functions.invoke("model-management", {
        body: { action: "analyze_tenant", tenant_id: selectedTenantId },
      });

      if (error || data?.error) {
        throw new Error(error?.message || data?.error);
      }

      setSnapshot(data.snapshot);
      toast({ title: "Analysis complete", description: "Tenant analytics snapshot generated" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setAnalyzing(false);
  }, [selectedTenantId]);

  const handleRecommend = useCallback(async () => {
    if (!selectedTenantId) return;

    setRecommending(true);
    try {
      const { data, error } = await supabase.functions.invoke("model-management", {
        body: { action: "recommend_models", tenant_id: selectedTenantId },
      });

      if (error || data?.error) {
        throw new Error(error?.message || data?.error);
      }

      setRecommendation(data.recommendation);
      toast({ title: "Recommendations ready", description: "LLM model recommendations generated" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setRecommending(false);
  }, [selectedTenantId]);

  const handleApplyRecommendation = useCallback(async () => {
    if (!recommendation?.id) return;

    setApplying(true);
    try {
      const { data, error } = await supabase.functions.invoke("model-management", {
        body: { action: "apply_recommendation", recommendation_id: recommendation.id },
      });

      if (error || data?.error) {
        throw new Error(error?.message || data?.error);
      }

      toast({
        title: "Recommendations applied",
        description: `${data.applied_count} model(s) assigned: ${data.applied_work_types.join(", ")}`,
      });

      // Reload assignments
      loadTenantData(selectedTenantId);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setApplying(false);
  }, [recommendation, selectedTenantId, loadTenantData]);

  const handleManualAssign = useCallback(async () => {
    if (!selectedTenantId || !manualForm.model_work_type || !manualForm.model_id) {
      toast({ title: "Error", description: "Please fill all required fields", variant: "destructive" });
      return;
    }

    try {
      const { data, error } = await supabase.functions.invoke("model-management", {
        body: {
          action: "manual_assign_tenant_model",
          tenant_id: selectedTenantId,
          model_work_type: manualForm.model_work_type,
          model_id: manualForm.model_id,
          override_reason: manualForm.override_reason || null,
          notes: manualForm.notes || null,
        },
      });

      if (error || data?.error) {
        throw new Error(error?.message || data?.error);
      }

      toast({ title: "Model assigned", description: "Manual assignment successful" });
      setShowManualDialog(false);
      setManualForm({ model_work_type: "", model_id: "", override_reason: "", notes: "" });
      loadTenantData(selectedTenantId);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  }, [selectedTenantId, manualForm, loadTenantData]);

  const handleRevertToGlobal = useCallback(async (workType?: string) => {
    if (!selectedTenantId) return;

    setReverting(true);
    try {
      const { data, error } = await supabase.functions.invoke("model-management", {
        body: {
          action: "revert_to_global",
          tenant_id: selectedTenantId,
          model_work_type: workType || null,
        },
      });

      if (error || data?.error) {
        throw new Error(error?.message || data?.error);
      }

      toast({
        title: "Reverted to global",
        description: workType
          ? `Removed tenant override for ${workType}`
          : "Removed all tenant-specific assignments",
      });

      loadTenantData(selectedTenantId);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setReverting(false);
  }, [selectedTenantId, loadTenantData]);

  if (!isPlatformAdmin) {
    return (
      <Card className="p-6">
        <p className="text-muted-foreground">Super Admin access required for tenant model assignment</p>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card className="p-6">
        <div className="space-y-4">
          <div>
            <Label htmlFor="tenant-select">Select Tenant</Label>
            <Select value={selectedTenantId} onValueChange={handleTenantChange}>
              <SelectTrigger id="tenant-select">
                <SelectValue placeholder="Choose a tenant to manage..." />
              </SelectTrigger>
              <SelectContent>
                {tenants.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.company_name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {selectedTenantId && !loading && profile && (
            <>
              <div className="pt-4 border-t">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-medium">Tenant Operational Profile</h3>
                  <Button size="sm" onClick={handleSaveProfile}>
                    <Save className="w-4 h-4 mr-2" />
                    Save Profile
                  </Button>
                </div>
                <TenantProfileForm
                  profile={profile}
                  onChange={(updates) => setProfile({ ...profile, ...updates })}
                />
              </div>

              <div className="flex gap-2 pt-4 border-t">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleAnalyze}
                  disabled={analyzing}
                >
                  <BarChart3 className="w-4 h-4 mr-2" />
                  {analyzing ? "Analyzing..." : "Analyze Tenant"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleRecommend}
                  disabled={recommending || !snapshot}
                >
                  <Sparkles className="w-4 h-4 mr-2" />
                  {recommending ? "Recommending..." : "Recommend Models"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setShowManualDialog(true)}
                >
                  Manual Assign
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handleRevertToGlobal()}
                  disabled={reverting}
                >
                  <Undo2 className="w-4 h-4 mr-2" />
                  Revert to Global
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => loadTenantData(selectedTenantId)}
                >
                  <RefreshCw className="w-4 h-4 mr-2" />
                  Refresh
                </Button>
              </div>
            </>
          )}

          {loading && (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          )}
        </div>
      </Card>

      {selectedTenantId && !loading && (
        <>
          <TenantAnalyticsCard snapshot={snapshot} />
          <RecommendationResultCard
            recommendation={recommendation}
            onApply={handleApplyRecommendation}
            applying={applying}
          />
          <AssignmentHistoryList history={assignments?.history || []} />
        </>
      )}

      {/* Manual Assignment Dialog */}
      <Dialog open={showManualDialog} onOpenChange={setShowManualDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Manual Model Assignment</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="work-type">Model Work Type</Label>
              <Select
                value={manualForm.model_work_type}
                onValueChange={(v) => setManualForm({ ...manualForm, model_work_type: v })}
              >
                <SelectTrigger id="work-type">
                  <SelectValue placeholder="Select type..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="fd">Face Detection (FD)</SelectItem>
                  <SelectItem value="fr">Face Recognition (FR)</SelectItem>
                  <SelectItem value="tracker">Face Tracker</SelectItem>
                  <SelectItem value="expression">Expression Analysis</SelectItem>
                  <SelectItem value="gender_age">Gender/Age Estimation</SelectItem>
                  <SelectItem value="race">Race Analysis</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="model-id">Model ID</Label>
              <Input
                id="model-id"
                placeholder="Enter model UUID"
                value={manualForm.model_id}
                onChange={(e) => setManualForm({ ...manualForm, model_id: e.target.value })}
              />
            </div>

            <div>
              <Label htmlFor="override-reason">Override Reason (optional)</Label>
              <Input
                id="override-reason"
                placeholder="Why override the recommendation?"
                value={manualForm.override_reason}
                onChange={(e) => setManualForm({ ...manualForm, override_reason: e.target.value })}
              />
            </div>

            <div>
              <Label htmlFor="notes">Notes (optional)</Label>
              <Textarea
                id="notes"
                placeholder="Additional context or requirements..."
                value={manualForm.notes}
                onChange={(e) => setManualForm({ ...manualForm, notes: e.target.value })}
                rows={3}
              />
            </div>

            <div className="flex gap-2">
              <Button onClick={handleManualAssign} className="flex-1">
                Assign Model
              </Button>
              <Button variant="outline" onClick={() => setShowManualDialog(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
});

TenantModelAssignmentPanel.displayName = "TenantModelAssignmentPanel";

export default TenantModelAssignmentPanel;
