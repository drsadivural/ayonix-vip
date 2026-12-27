import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { invokeFunction } from "@/lib/edgeFunctions";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import {
  Search, Plus, MoreHorizontal, Shield, Eye, Wrench, Trash2, Building2,
  Pencil, KeyRound, ArrowRightLeft,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";
import { ShieldOff } from "lucide-react";
import { message, useResetMfa, useSignInSecurity } from "@/components/security/data";
import { useSecurityText } from "@/components/security/strings";

interface UserRow {
  id: string;
  full_name: string;
  email: string;
  status: string;
  created_at: string;
  role: string;
  tenant_id: string | null;
  tenant_name?: string;
}

interface TenantOption {
  id: string;
  company_name: string;
}

const ROLE_ICONS: Record<string, React.ElementType> = { admin: Shield, operator: Wrench, viewer: Eye };
const ROLE_COLORS: Record<string, string> = {
  admin: "bg-primary/20 text-primary",
  operator: "bg-accent text-accent-foreground",
  viewer: "bg-muted text-muted-foreground",
};

/* ─── Stable extracted form components ─── */

interface CreateFormProps {
  newName: string; setNewName: (v: string) => void;
  newEmail: string; setNewEmail: (v: string) => void;
  newPw: string; setNewPw: (v: string) => void;
  newRole: string; setNewRole: (v: string) => void;
  tenantName?: string;
  busy: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

function CreateUserForm({
  newName, setNewName, newEmail, setNewEmail, newPw, setNewPw,
  newRole, setNewRole, tenantName, busy, onSubmit, onCancel,
}: CreateFormProps) {
  return (
    <>
      <div className="space-y-4">
        {tenantName && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/50 rounded px-3 py-2">
            <Building2 className="w-3.5 h-3.5" />
            User will be assigned to <span className="text-foreground font-medium">{tenantName}</span>
          </div>
        )}
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Full Name</Label>
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="John Doe" className="bg-background border-border" />
        </div>
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Email</Label>
          <Input type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="john@example.com" className="bg-background border-border" />
        </div>
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Temporary Password</Label>
          <Input type="password" value={newPw} onChange={(e) => setNewPw(e.target.value)} placeholder="••••••••" minLength={6} className="bg-background border-border" />
        </div>
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Role</Label>
          <Select value={newRole} onValueChange={setNewRole}>
            <SelectTrigger className="bg-background border-border"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="admin">Admin</SelectItem>
              <SelectItem value="operator">Operator</SelectItem>
              <SelectItem value="viewer">Viewer</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
        <Button onClick={onSubmit} disabled={busy}>{busy ? "Creating…" : "Create User"}</Button>
      </DialogFooter>
    </>
  );
}

interface EditFormProps {
  editName: string; setEditName: (v: string) => void;
  editEmail: string; setEditEmail: (v: string) => void;
  editRole: string; setEditRole: (v: string) => void;
  editStatus: string; setEditStatus: (v: string) => void;
  editPassword: string; setEditPassword: (v: string) => void;
  editTenantId: string; setEditTenantId: (v: string) => void;
  isPlatformAdmin: boolean;
  tenants: TenantOption[];
  busy: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

function EditUserForm({
  editName, setEditName, editEmail, setEditEmail,
  editRole, setEditRole, editStatus, setEditStatus,
  editPassword, setEditPassword, editTenantId, setEditTenantId,
  isPlatformAdmin, tenants, busy, onSubmit, onCancel,
}: EditFormProps) {
  return (
    <>
      <div className="space-y-4">
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Full Name</Label>
          <Input value={editName} onChange={(e) => setEditName(e.target.value)} className="bg-background border-border" />
        </div>
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Email</Label>
          <Input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} className="bg-background border-border" />
        </div>
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">New Password (leave blank to keep current)</Label>
          <Input type="password" value={editPassword} onChange={(e) => setEditPassword(e.target.value)} placeholder="••••••••" className="bg-background border-border" />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Role</Label>
            <Select value={editRole} onValueChange={setEditRole}>
              <SelectTrigger className="bg-background border-border"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="admin">Admin</SelectItem>
                <SelectItem value="operator">Operator</SelectItem>
                <SelectItem value="viewer">Viewer</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Status</Label>
            <Select value={editStatus} onValueChange={setEditStatus}>
              <SelectTrigger className="bg-background border-border"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="disabled">Disabled</SelectItem>
                <SelectItem value="suspended">Suspended</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {isPlatformAdmin && (
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground flex items-center gap-1">
              <ArrowRightLeft className="w-3 h-3" /> Tenant Assignment
            </Label>
            <Select value={editTenantId} onValueChange={setEditTenantId}>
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
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
        <Button onClick={onSubmit} disabled={busy}>{busy ? "Saving…" : "Save Changes"}</Button>
      </DialogFooter>
    </>
  );
}

/* ─── Main Component ─── */

export default function UserManagement() {
  const { currentRole, isPlatformAdmin, user } = useAuth();
  const { currentTenant } = useTenant();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("all");

  // Who has a second step at sign-in; empty on a server that does not know yet.
  const { text } = useSecurityText();
  const signIn = useSignInSecurity(currentRole === "admin" || isPlatformAdmin);
  const members = new Map((signIn.data?.members ?? []).map((m) => [m.user_id, m]));
  const missing = (id: string) => !!members.get(id)?.required && !members.get(id)?.enrolled;
  const resetMfa = useResetMfa();

  // Dialog states
  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editUserId, setEditUserId] = useState<string | null>(null);
  const [deleteUser, setDeleteUser] = useState<UserRow | null>(null);

  // Create form state
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState<string>("viewer");
  const [newPw, setNewPw] = useState("");
  const [busy, setBusy] = useState(false);

  // Edit form state
  const [editName, setEditName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editRole, setEditRole] = useState("");
  const [editStatus, setEditStatus] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [editTenantId, setEditTenantId] = useState("");

  // Tenant list for super admin
  const [allTenants, setAllTenants] = useState<TenantOption[]>([]);

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    const { data: profiles } = await supabase.from("profiles").select("*").order("created_at", { ascending: false });
    if (!profiles) { setLoading(false); return; }

    const { data: roles } = await supabase.from("user_roles").select("user_id, role");
    const roleMap: Record<string, string> = {};
    roles?.forEach((r) => { roleMap[r.user_id] = r.role; });

    // Fetch tenant names if platform admin
    let tenantMap: Record<string, string> = {};
    if (isPlatformAdmin) {
      const { data: tenants } = await (supabase as any).from("tenants").select("id, company_name");
      tenants?.forEach((t: any) => { tenantMap[t.id] = t.company_name; });
      setAllTenants((tenants || []).map((t: any) => ({ id: t.id, company_name: t.company_name })));
    }

    setUsers(profiles.map((p: any) => ({
      id: p.id,
      full_name: p.full_name,
      email: p.email,
      status: p.status,
      created_at: p.created_at,
      role: roleMap[p.id] || "viewer",
      tenant_id: p.tenant_id || null,
      tenant_name: p.tenant_id ? tenantMap[p.tenant_id] : undefined,
    })));
    setLoading(false);
  }, [isPlatformAdmin]);

  useEffect(() => { fetchUsers(); }, [fetchUsers]);

  const filtered = users.filter((u) => {
    const matchesSearch = !search || u.full_name.toLowerCase().includes(search.toLowerCase()) || u.email.toLowerCase().includes(search.toLowerCase());
    const matchesRole = roleFilter === "all" || u.role === roleFilter;
    return matchesSearch && matchesRole;
  });

  const handleCreate = useCallback(async () => {
    if (!newEmail || !newName || !newPw) return;
    setBusy(true);
    try {
      const { data, error } = await invokeFunction("create-user", {
        body: { email: newEmail, password: newPw, full_name: newName, role: newRole },
      });
      if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); setBusy(false); return; }
      if (data?.error) { toast({ title: "Error", description: data.error, variant: "destructive" }); setBusy(false); return; }
      toast({ title: "User created", description: `${newName} has been added.` });
      setCreateOpen(false);
      setNewEmail(""); setNewName(""); setNewPw(""); setNewRole("viewer");
      fetchUsers();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setBusy(false);
  }, [newEmail, newName, newPw, newRole, fetchUsers]);

  const openEdit = useCallback((u: UserRow) => {
    setEditUserId(u.id);
    setEditName(u.full_name);
    setEditEmail(u.email);
    setEditRole(u.role);
    setEditStatus(u.status);
    setEditPassword("");
    setEditTenantId(u.tenant_id || "");
    setEditOpen(true);
  }, []);

  const handleSaveEdit = useCallback(async () => {
    if (!editUserId) return;
    setBusy(true);
    try {
      // Find original user
      const orig = users.find(u => u.id === editUserId);

      // Update user data via edge function
      const { data, error } = await invokeFunction("admin-actions", {
        body: {
          action: "update_user",
          user_id: editUserId,
          full_name: editName,
          email: editEmail,
          password: editPassword || undefined,
          status: editStatus,
        },
      });
      if (error || data?.error) {
        toast({ title: "Error", description: error?.message || data?.error, variant: "destructive" });
        setBusy(false);
        return;
      }

      // Update role if changed
      if (orig && editRole !== orig.role) {
        await supabase.from("user_roles").update({ role: editRole as any }).eq("user_id", editUserId);
      }

      // Reassign tenant if changed (super admin only)
      if (isPlatformAdmin && orig && editTenantId && editTenantId !== orig.tenant_id) {
        const { data: reassignData, error: reassignErr } = await invokeFunction("admin-actions", {
          body: { action: "reassign_user_tenant", user_id: editUserId, new_tenant_id: editTenantId },
        });
        if (reassignErr || reassignData?.error) {
          toast({ title: "Tenant reassignment failed", description: reassignErr?.message || reassignData?.error, variant: "destructive" });
        }
      }

      toast({ title: "User updated" });
      setEditOpen(false);
      fetchUsers();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setBusy(false);
  }, [editUserId, editName, editEmail, editPassword, editStatus, editRole, editTenantId, isPlatformAdmin, users, fetchUsers]);

  const resetSecondStep = (u: UserRow) => {
    if (!window.confirm(text("users.resetAsk", { name: u.full_name || u.email }))) return;
    resetMfa.mutate(u.id, {
      onSuccess: () => toast({ title: text("users.resetDone") }),
      onError: (e) => toast({ title: "Error", description: message(e), variant: "destructive" }),
    });
  };

  const handleDelete = useCallback(async () => {
    if (!deleteUser) return;
    await supabase.from("profiles").update({ status: "disabled" }).eq("id", deleteUser.id);
    toast({ title: "User disabled" });
    setDeleteUser(null);
    fetchUsers();
  }, [deleteUser, fetchUsers]);

  if (currentRole !== "admin" && !isPlatformAdmin) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="text-center space-y-4">
          <h1 className="text-3xl font-display text-foreground">Access Restricted</h1>
          <p className="text-sm text-muted-foreground">Only administrators can manage users.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">User Management</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">
          {users.length} registered users
          {currentTenant && !isPlatformAdmin && (
            <span className="ml-2 inline-flex items-center gap-1 text-primary">
              <Building2 className="w-3 h-3" /> {currentTenant.company_name}
            </span>
          )}
        </p>
      </div>

      {/* Toolbar */}
      <div className="flex items-center gap-4 flex-wrap">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input placeholder="Search users…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9 bg-card border-border" />
        </div>
        <Select value={roleFilter} onValueChange={setRoleFilter}>
          <SelectTrigger className="w-36 bg-card border-border"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Roles</SelectItem>
            <SelectItem value="admin">Admin</SelectItem>
            <SelectItem value="operator">Operator</SelectItem>
            <SelectItem value="viewer">Viewer</SelectItem>
          </SelectContent>
        </Select>
        <Button onClick={() => setCreateOpen(true)} size="sm">
          <Plus className="w-4 h-4 mr-1" /> Add User
        </Button>
      </div>

      {/* Table */}
      <div className="glass-card rounded overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-4">
            {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-muted-foreground text-sm">No users found.</div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="border-border/50">
                <TableHead className="text-xs tracking-widest uppercase text-muted-foreground">Name</TableHead>
                <TableHead className="text-xs tracking-widest uppercase text-muted-foreground">Email</TableHead>
                <TableHead className="text-xs tracking-widest uppercase text-muted-foreground">Role</TableHead>
                {isPlatformAdmin && <TableHead className="text-xs tracking-widest uppercase text-muted-foreground">Tenant</TableHead>}
                <TableHead className="text-xs tracking-widest uppercase text-muted-foreground">Status</TableHead>
                {members.size > 0 && <TableHead className="text-xs tracking-widest uppercase text-muted-foreground">{text("users.column")}</TableHead>}
                <TableHead className="text-xs tracking-widest uppercase text-muted-foreground">Created</TableHead>
                <TableHead className="text-xs tracking-widest uppercase text-muted-foreground w-12"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((u) => {
                const RoleIcon = ROLE_ICONS[u.role] || Eye;
                return (
                  <TableRow key={u.id} className="border-border/30 hover:bg-accent/30 transition-colors">
                    <TableCell className="text-sm text-foreground font-medium">{u.full_name || "—"}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{u.email}</TableCell>
                    <TableCell>
                      <Badge variant="secondary" className={`text-10 uppercase tracking-wider ${ROLE_COLORS[u.role] || ""}`}>
                        <RoleIcon className="w-3 h-3 mr-1" />{u.role}
                      </Badge>
                    </TableCell>
                    {isPlatformAdmin && (
                      <TableCell className="text-xs text-muted-foreground">{u.tenant_name || "—"}</TableCell>
                    )}
                    <TableCell>
                      <span className={`text-xs px-2 py-0.5 rounded ${u.status === "active" ? "bg-success/20 text-success" : "bg-destructive/20 text-destructive"}`}>
                        {u.status}
                      </span>
                    </TableCell>
                    {members.size > 0 && (
                      <TableCell className={`text-xs ${missing(u.id) ? "text-destructive" : "text-muted-foreground"}`} data-testid="mfa-state">
                        {!members.has(u.id) ? "—" : text(members.get(u.id)!.enrolled ? "users.on" : missing(u.id) ? "users.missing" : "users.off")}
                      </TableCell>
                    )}
                    <TableCell className="text-xs text-muted-foreground">
                      {new Date(u.created_at).toLocaleDateString()}
                    </TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="w-8 h-8">
                            <MoreHorizontal className="w-4 h-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => openEdit(u)}>
                            <Pencil className="w-4 h-4 mr-1" /> Edit User
                          </DropdownMenuItem>
                          {members.get(u.id)?.enrolled && u.id !== user?.id && (
                            <DropdownMenuItem onClick={() => resetSecondStep(u)}>
                              <ShieldOff className="w-4 h-4 mr-1" /> {text("users.reset")}
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem onClick={() => setDeleteUser(u)} className="text-destructive">
                            <Trash2 className="w-4 h-4 mr-1" /> Deactivate
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>

      {/* Create User Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">Create User</DialogTitle>
          </DialogHeader>
          <CreateUserForm
            newName={newName} setNewName={setNewName}
            newEmail={newEmail} setNewEmail={setNewEmail}
            newPw={newPw} setNewPw={setNewPw}
            newRole={newRole} setNewRole={setNewRole}
            tenantName={currentTenant?.company_name}
            busy={busy} onSubmit={handleCreate} onCancel={() => setCreateOpen(false)}
          />
        </DialogContent>
      </Dialog>

      {/* Edit User Dialog */}
      <Dialog open={editOpen} onOpenChange={(open) => { if (!open) setEditOpen(false); }}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">Edit User</DialogTitle>
          </DialogHeader>
          <EditUserForm
            editName={editName} setEditName={setEditName}
            editEmail={editEmail} setEditEmail={setEditEmail}
            editRole={editRole} setEditRole={setEditRole}
            editStatus={editStatus} setEditStatus={setEditStatus}
            editPassword={editPassword} setEditPassword={setEditPassword}
            editTenantId={editTenantId} setEditTenantId={setEditTenantId}
            isPlatformAdmin={isPlatformAdmin}
            tenants={allTenants}
            busy={busy} onSubmit={handleSaveEdit} onCancel={() => setEditOpen(false)}
          />
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog open={!!deleteUser} onOpenChange={() => setDeleteUser(null)}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl text-destructive">Confirm Deactivation</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This will deactivate <strong className="text-foreground">{deleteUser?.full_name}</strong>. This action can be reversed.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteUser(null)}>Cancel</Button>
            <Button variant="destructive" onClick={handleDelete}>Deactivate User</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
