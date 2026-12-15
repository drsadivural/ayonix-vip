import { useState, useCallback, useEffect } from "react";
import { Trash2, Tag, RefreshCw, X, AlertTriangle, Loader2, CheckCircle, XCircle, ArrowRightLeft, Building2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PersonRow } from "@/hooks/useEnrollment";
import { useBulkDeletePersons, useBulkUpdateCategory, useBulkResync, type ResyncProgress } from "@/hooks/useBulkEnrollment";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { invokeFunction } from "@/lib/edgeFunctions";
import { toast } from "@/hooks/use-toast";

interface Props {
  selectedIds: Set<string>;
  filteredPersons: PersonRow[];
  allFilteredIds: string[];
  onToggleAll: () => void;
  onClear: () => void;
}

export default function BulkActionToolbar({ selectedIds, filteredPersons, allFilteredIds, onToggleAll, onClear }: Props) {
  const { isPlatformAdmin } = useAuth();
  const count = selectedIds.size;
  const total = allFilteredIds.length;
  const allSelected = count > 0 && count === total;
  const indeterminate = count > 0 && count < total;

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteAll, setDeleteAll] = useState(false);
  const [deleteMatchHistory, setDeleteMatchHistory] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");

  const [categoryOpen, setCategoryOpen] = useState(false);
  const [newCategory, setNewCategory] = useState("Employee");

  const [resyncOpen, setResyncOpen] = useState(false);
  const [resyncProgress, setResyncProgress] = useState<ResyncProgress | null>(null);

  // Tenant reassignment (super admin only)
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignTenantId, setReassignTenantId] = useState("");
  const [reassignBusy, setReassignBusy] = useState(false);
  const [tenants, setTenants] = useState<{ id: string; company_name: string }[]>([]);

  const bulkDelete = useBulkDeletePersons();
  const bulkCategory = useBulkUpdateCategory();
  const bulkResync = useBulkResync();

  const selectedPersons = filteredPersons.filter(p => selectedIds.has(p.id));

  useEffect(() => {
    if (isPlatformAdmin && reassignOpen && tenants.length === 0) {
      (async () => {
        const { data } = await (supabase as any).from("tenants").select("id, company_name");
        if (data) setTenants(data);
      })();
    }
  }, [isPlatformAdmin, reassignOpen, tenants.length]);

  const handleReassign = useCallback(async () => {
    if (!reassignTenantId || selectedIds.size === 0) return;
    setReassignBusy(true);
    try {
      const { data, error } = await invokeFunction("admin-actions", {
        body: {
          action: "move_enrollments",
          person_ids: Array.from(selectedIds),
          new_tenant_id: reassignTenantId,
        },
      });
      if (error || data?.error) {
        toast({ title: "Error", description: error?.message || data?.error, variant: "destructive" });
      } else {
        toast({ title: "Enrollments moved", description: `${data.moved} person(s) moved to new tenant.` });
        setReassignOpen(false);
        onClear();
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setReassignBusy(false);
  }, [reassignTenantId, selectedIds, onClear]);

  const handleDelete = async () => {
    const ids = deleteAll ? allFilteredIds : Array.from(selectedIds);
    await bulkDelete.mutateAsync({ personIds: ids, deleteMatchHistory });
    setDeleteOpen(false);
    setDeleteAll(false);
    setDeleteMatchHistory(false);
    setDeleteConfirmText("");
    onClear();
  };

  const handleCategoryChange = async () => {
    await bulkCategory.mutateAsync({ personIds: Array.from(selectedIds), category: newCategory });
    setCategoryOpen(false);
    onClear();
  };

  const handleResync = async () => {
    setResyncProgress({ total: selectedPersons.length, done: 0, results: [] });
    await bulkResync.mutateAsync({
      persons: selectedPersons.map(p => ({ id: p.id, display_name: p.display_name })),
      onProgress: setResyncProgress,
    });
  };

  return (
    <>
      <div className="flex items-center gap-3 px-4 py-2.5 bg-primary/5 border border-primary/20 rounded">
        <Checkbox
          checked={allSelected ? true : indeterminate ? "indeterminate" : false}
          onCheckedChange={onToggleAll}
          className="data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground"
        />
        <span className="text-sm text-foreground font-medium">{count} selected</span>
        <div className="h-4 w-px bg-border" />
        <button onClick={() => setCategoryOpen(true)} disabled={count === 0}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded hover:bg-accent/20 transition-colors disabled:opacity-40 disabled:pointer-events-none">
          <Tag className="w-3.5 h-3.5" strokeWidth={1.5} /> Change Category
        </button>
        <button onClick={() => { setDeleteAll(false); setDeleteOpen(true); }} disabled={count === 0}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-destructive/30 text-destructive rounded hover:bg-destructive/10 transition-colors disabled:opacity-40 disabled:pointer-events-none">
          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} /> Remove
        </button>
        <button onClick={() => setResyncOpen(true)} disabled={count === 0}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded hover:bg-accent/20 transition-colors disabled:opacity-40 disabled:pointer-events-none">
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} /> Resync
        </button>
        {isPlatformAdmin && (
          <button onClick={() => setReassignOpen(true)} disabled={count === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded hover:bg-accent/20 transition-colors disabled:opacity-40 disabled:pointer-events-none">
            <ArrowRightLeft className="w-3.5 h-3.5" strokeWidth={1.5} /> Move Tenant
          </button>
        )}
        <div className="h-4 w-px bg-border" />
        <button onClick={onToggleAll}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-foreground/70 hover:text-foreground transition-colors">
          {allSelected ? "Deselect All" : "Select All"}
        </button>
        <button onClick={() => { setDeleteAll(true); setDeleteOpen(true); }}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-destructive/70 hover:text-destructive transition-colors">
          Delete All
        </button>
        <div className="flex-1" />
        <button onClick={onClear} className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">
          <X className="w-3 h-3" /> Clear
        </button>
      </div>

      {/* Delete Confirmation */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-destructive" />
              {deleteAll ? "Delete All Enrolled People" : `Delete ${count} Person(s)`}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {deleteAll
                ? "This will permanently remove ALL enrolled people, their embeddings, and enrollment images."
                : `This will permanently remove ${count} selected person(s), their embeddings, and enrollment images.`}
            </p>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={deleteMatchHistory} onCheckedChange={v => setDeleteMatchHistory(!!v)} />
              Also delete match/verification history for these people
            </label>
            {deleteAll && (
              <div className="space-y-1">
                <p className="text-xs text-destructive">Type <strong>DELETE</strong> to confirm:</p>
                <Input value={deleteConfirmText} onChange={e => setDeleteConfirmText(e.target.value)} placeholder="DELETE" className="max-w-xs" />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>Cancel</Button>
            <Button variant="destructive"
              disabled={bulkDelete.isPending || (deleteAll && deleteConfirmText !== "DELETE")}
              onClick={handleDelete}>
              {bulkDelete.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              {deleteAll ? "Delete All" : `Delete ${count}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Change Category */}
      <Dialog open={categoryOpen} onOpenChange={setCategoryOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change Category for {count} Person(s)</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Select value={newCategory} onValueChange={setNewCategory}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="Employee">Employee</SelectItem>
                <SelectItem value="VIP">VIP</SelectItem>
                <SelectItem value="Visitor">Visitor</SelectItem>
                <SelectItem value="Blacklist">Blacklist</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCategoryOpen(false)}>Cancel</Button>
            <Button onClick={handleCategoryChange} disabled={bulkCategory.isPending}>
              {bulkCategory.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Resync */}
      <Dialog open={resyncOpen} onOpenChange={v => { if (!bulkResync.isPending) setResyncOpen(v); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Resync Embeddings — {count} Person(s)</DialogTitle>
          </DialogHeader>
          {!resyncProgress ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                This will re-extract face embeddings from stored enrollment images for each selected person and re-register them.
              </p>
              <DialogFooter>
                <Button variant="outline" onClick={() => setResyncOpen(false)}>Cancel</Button>
                <Button onClick={handleResync}>Start Resync</Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>Resyncing {resyncProgress.done}/{resyncProgress.total}…</span>
                  <span>{Math.round((resyncProgress.done / resyncProgress.total) * 100)}%</span>
                </div>
                <Progress value={(resyncProgress.done / resyncProgress.total) * 100} className="h-2" />
              </div>
              <div className="max-h-48 overflow-y-auto space-y-1">
                {resyncProgress.results.map(r => (
                  <div key={r.personId} className="flex items-center gap-2 text-xs py-1">
                    {r.success ? <CheckCircle className="w-3.5 h-3.5 text-success flex-shrink-0" /> : <XCircle className="w-3.5 h-3.5 text-destructive flex-shrink-0" />}
                    <span className="truncate">{r.name}</span>
                    {r.reason && <span className="text-muted-foreground ml-auto text-10 truncate max-w-[200px]">{r.reason}</span>}
                  </div>
                ))}
              </div>
              {resyncProgress.done === resyncProgress.total && (
                <DialogFooter>
                  <Button onClick={() => { setResyncOpen(false); setResyncProgress(null); onClear(); }}>Done</Button>
                </DialogFooter>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Reassign Tenant (Super Admin) */}
      <Dialog open={reassignOpen} onOpenChange={(open) => { if (!reassignBusy) setReassignOpen(open); }}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl flex items-center gap-2">
              <ArrowRightLeft className="w-5 h-5" /> Move {count} Person(s) to Another Tenant
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              This will move the selected person records, their face embeddings, enrollment images, and related logs to the target tenant.
              They will no longer be visible or matchable in the current tenant.
            </p>
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground flex items-center gap-1">
                <Building2 className="w-3 h-3" /> Target Tenant
              </Label>
              <Select value={reassignTenantId} onValueChange={setReassignTenantId}>
                <SelectTrigger className="bg-background border-border"><SelectValue placeholder="Select tenant" /></SelectTrigger>
                <SelectContent>
                  {tenants.map((t) => (
                    <SelectItem key={t.id} value={t.id}>{t.company_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReassignOpen(false)}>Cancel</Button>
            <Button onClick={handleReassign} disabled={reassignBusy || !reassignTenantId}>
              {reassignBusy ? "Moving…" : `Move ${count} Person(s)`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
