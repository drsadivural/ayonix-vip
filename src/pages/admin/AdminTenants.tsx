import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import {
  Building2, AlertCircle, Check, Ban, Plus, Pencil, Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";
import { AccessDenied } from "@/components/RBACGuard";

interface TenantRow {
  id: string;
  company_name: string;
  normalized_company_name: string;
  plan: string;
  region: string;
  industry: string;
  status: string;
  created_at: string;
  updated_at: string;
}

interface TenantFormProps {
  formName: string;
  setFormName: (v: string) => void;
  formPlan: string;
  setFormPlan: (v: string) => void;
  formRegion: string;
  setFormRegion: (v: string) => void;
  formIndustry: string;
  setFormIndustry: (v: string) => void;
  formStatus: string;
  setFormStatus: (v: string) => void;
  isPlatformAdmin: boolean;
  isEditMode: boolean;
  busy: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  submitLabel: string;
}

/* Extracted OUTSIDE the parent component so React identity is stable */
function TenantForm({
  formName, setFormName,
  formPlan, setFormPlan,
  formRegion, setFormRegion,
  formIndustry, setFormIndustry,
  formStatus, setFormStatus,
  isPlatformAdmin, isEditMode,
  busy, onSubmit, onCancel, submitLabel,
}: TenantFormProps) {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label className="text-xs text-muted-foreground">Company Name</Label>
        <Input
          value={formName}
          onChange={(e) => setFormName(e.target.value)}
          placeholder="Acme Corp"
          className="bg-background border-border"
          disabled={!isPlatformAdmin && isEditMode}
        />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Plan</Label>
          <Select value={formPlan} onValueChange={setFormPlan} disabled={!isPlatformAdmin}>
            <SelectTrigger className="bg-background border-border"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="starter">Starter</SelectItem>
              <SelectItem value="pro">Pro</SelectItem>
              <SelectItem value="business">Business</SelectItem>
              <SelectItem value="enterprise">Enterprise</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Status</Label>
          <Select value={formStatus} onValueChange={setFormStatus} disabled={!isPlatformAdmin}>
            <SelectTrigger className="bg-background border-border"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="trial">Trial</SelectItem>
              <SelectItem value="suspended">Suspended</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Region</Label>
          <Input
            value={formRegion}
            onChange={(e) => setFormRegion(e.target.value)}
            placeholder="EU-West"
            className="bg-background border-border"
          />
        </div>
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Industry</Label>
          <Input
            value={formIndustry}
            onChange={(e) => setFormIndustry(e.target.value)}
            placeholder="Finance"
            className="bg-background border-border"
          />
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
        <Button onClick={onSubmit} disabled={busy}>{busy ? "Saving…" : submitLabel}</Button>
      </DialogFooter>
    </div>
  );
}

const AdminTenants = () => {
  const { isPlatformAdmin, currentRole, user } = useAuth();
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTenant, setEditTenant] = useState<TenantRow | null>(null);
  const [deleteTenant, setDeleteTenant] = useState<TenantRow | null>(null);

  // Form state
  const [formName, setFormName] = useState("");
  const [formPlan, setFormPlan] = useState("starter");
  const [formRegion, setFormRegion] = useState("");
  const [formIndustry, setFormIndustry] = useState("");
  const [formStatus, setFormStatus] = useState("active");
  const [busy, setBusy] = useState(false);

  const fetchTenants = useCallback(async () => {
    setLoading(true);
    const { data, error } = await (supabase as any)
      .from("tenants")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) {
      console.error("Failed to fetch tenants:", error.message);
    }
    setTenants((data || []) as TenantRow[]);
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchTenants();
  }, [fetchTenants]);

  // Non-platform-admin admins see only their own tenant
  const isAdmin = currentRole === "admin";
  if (!isPlatformAdmin && !isAdmin) {
    return <AccessDenied />;
  }

  const visibleTenants = isPlatformAdmin
    ? tenants
    : tenants.filter((t) => t.id === user?.tenantId);

  const openCreate = () => {
    setFormName("");
    setFormPlan("starter");
    setFormRegion("");
    setFormIndustry("");
    setFormStatus("active");
    setCreateOpen(true);
  };

  const openEdit = (t: TenantRow) => {
    setFormName(t.company_name);
    setFormPlan(t.plan);
    setFormRegion(t.region);
    setFormIndustry(t.industry);
    setFormStatus(t.status);
    setEditTenant(t);
  };

  const handleCreate = async () => {
    if (!formName.trim()) return;
    setBusy(true);
    const normalized = formName.trim().replace(/\s+/g, " ").toLowerCase();
    const { error } = await (supabase as any).from("tenants").insert({
      company_name: formName.trim(),
      normalized_company_name: normalized,
      plan: formPlan,
      region: formRegion,
      industry: formIndustry,
      status: formStatus,
    });
    if (error) {
      if (error.message.includes("unique") || error.message.includes("duplicate")) {
        toast({ title: "Error", description: "A tenant with this name already exists.", variant: "destructive" });
      } else {
        toast({ title: "Error", description: error.message, variant: "destructive" });
      }
    } else {
      toast({ title: "Tenant created" });
      setCreateOpen(false);
      fetchTenants();
    }
    setBusy(false);
  };

  const handleUpdate = async () => {
    if (!editTenant || !formName.trim()) return;
    setBusy(true);
    const normalized = formName.trim().replace(/\s+/g, " ").toLowerCase();
    const { error } = await (supabase as any)
      .from("tenants")
      .update({
        company_name: formName.trim(),
        normalized_company_name: normalized,
        plan: formPlan,
        region: formRegion,
        industry: formIndustry,
        status: formStatus,
      })
      .eq("id", editTenant.id);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    } else {
      toast({ title: "Tenant updated" });
      setEditTenant(null);
      fetchTenants();
    }
    setBusy(false);
  };

  const handleDelete = async () => {
    if (!deleteTenant) return;
    setBusy(true);
    const { error } = await (supabase as any)
      .from("tenants")
      .update({ status: "suspended" })
      .eq("id", deleteTenant.id);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    } else {
      toast({ title: "Tenant suspended" });
      setDeleteTenant(null);
      fetchTenants();
    }
    setBusy(false);
  };

  const closeCreate = () => setCreateOpen(false);
  const closeEdit = () => setEditTenant(null);

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">Tenants</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">
            {visibleTenants.length} organization{visibleTenants.length !== 1 ? "s" : ""}
          </p>
        </div>
        {isPlatformAdmin && (
          <Button onClick={openCreate} size="sm">
            <Plus className="w-4 h-4 mr-1" /> Add Tenant
          </Button>
        )}
      </div>

      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in">
        <div className="grid grid-cols-[1fr_100px_80px_100px_100px_120px] gap-4 px-6 py-3 text-xs text-muted-foreground tracking-widest uppercase border-b border-border/50">
          <span>Organization</span>
          <span>Plan</span>
          <span>Status</span>
          <span>Region</span>
          <span>Industry</span>
          <span>Actions</span>
        </div>

        {loading ? (
          <div className="p-6 space-y-4">
            {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}
          </div>
        ) : visibleTenants.length === 0 ? (
          <div className="p-12 text-center text-muted-foreground text-sm">No tenants found.</div>
        ) : (
          visibleTenants.map((t) => (
            <div key={t.id} className="grid grid-cols-[1fr_100px_80px_100px_100px_120px] gap-4 px-6 py-4 border-b border-border/30 last:border-0 hover:bg-accent/20 transition-colors">
              <div className="flex items-center gap-3">
                <Building2 className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                <div>
                  <p className="text-sm text-foreground">{t.company_name}</p>
                  <p className="text-[10px] text-muted-foreground">Since {new Date(t.created_at).toLocaleDateString()}</p>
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
              <span className="text-xs text-muted-foreground self-center">{t.region || "—"}</span>
              <span className="text-xs text-muted-foreground self-center">{t.industry || "—"}</span>
              <div className="flex items-center gap-2 self-center">
                <button onClick={() => openEdit(t)} className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">
                  <Pencil className="w-3 h-3" /> Edit
                </button>
                {isPlatformAdmin && (
                  <button onClick={() => setDeleteTenant(t)} className="text-xs text-destructive hover:text-destructive/80 transition-colors flex items-center gap-1">
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Create Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">Create Tenant</DialogTitle>
          </DialogHeader>
          <TenantForm
            formName={formName} setFormName={setFormName}
            formPlan={formPlan} setFormPlan={setFormPlan}
            formRegion={formRegion} setFormRegion={setFormRegion}
            formIndustry={formIndustry} setFormIndustry={setFormIndustry}
            formStatus={formStatus} setFormStatus={setFormStatus}
            isPlatformAdmin={isPlatformAdmin}
            isEditMode={false}
            busy={busy}
            onSubmit={handleCreate}
            onCancel={closeCreate}
            submitLabel="Create Tenant"
          />
        </DialogContent>
      </Dialog>

      {/* Edit Dialog */}
      <Dialog open={!!editTenant} onOpenChange={(open) => { if (!open) setEditTenant(null); }}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">Edit Tenant</DialogTitle>
          </DialogHeader>
          <TenantForm
            formName={formName} setFormName={setFormName}
            formPlan={formPlan} setFormPlan={setFormPlan}
            formRegion={formRegion} setFormRegion={setFormRegion}
            formIndustry={formIndustry} setFormIndustry={setFormIndustry}
            formStatus={formStatus} setFormStatus={setFormStatus}
            isPlatformAdmin={isPlatformAdmin}
            isEditMode={true}
            busy={busy}
            onSubmit={handleUpdate}
            onCancel={closeEdit}
            submitLabel="Save Changes"
          />
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog open={!!deleteTenant} onOpenChange={(open) => { if (!open) setDeleteTenant(null); }}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl text-destructive">Suspend Tenant</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This will suspend <strong className="text-foreground">{deleteTenant?.company_name}</strong>.
            All users and data will be preserved but access will be restricted.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTenant(null)}>Cancel</Button>
            <Button variant="destructive" onClick={handleDelete} disabled={busy}>
              {busy ? "Suspending…" : "Suspend Tenant"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default AdminTenants;
