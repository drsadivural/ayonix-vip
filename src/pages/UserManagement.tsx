import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import { Search, Plus, MoreHorizontal, Shield, Eye, Wrench, Trash2, Building2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";

interface UserRow {
  id: string;
  full_name: string;
  email: string;
  status: string;
  created_at: string;
  role: string;
  tenant_id: string | null;
}

const ROLE_ICONS: Record<string, React.ElementType> = { admin: Shield, operator: Wrench, viewer: Eye };
const ROLE_COLORS: Record<string, string> = { admin: "bg-primary/20 text-primary", operator: "bg-accent text-accent-foreground", viewer: "bg-muted text-muted-foreground" };

export default function UserManagement() {
  const { currentRole, isPlatformAdmin, user } = useAuth();
  const { currentTenant } = useTenant();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [editUser, setEditUser] = useState<UserRow | null>(null);
  const [deleteUser, setDeleteUser] = useState<UserRow | null>(null);

  // Create form state
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState<string>("viewer");
  const [newPw, setNewPw] = useState("");
  const [busy, setBusy] = useState(false);

  const fetchUsers = async () => {
    setLoading(true);
    // Profiles RLS already filters by tenant for non-platform admins
    const { data: profiles } = await supabase.from("profiles").select("*").order("created_at", { ascending: false });
    if (!profiles) { setLoading(false); return; }

    const { data: roles } = await supabase.from("user_roles").select("user_id, role");
    const roleMap: Record<string, string> = {};
    roles?.forEach((r) => { roleMap[r.user_id] = r.role; });

    setUsers(profiles.map((p: any) => ({
      id: p.id,
      full_name: p.full_name,
      email: p.email,
      status: p.status,
      created_at: p.created_at,
      role: roleMap[p.id] || "viewer",
      tenant_id: p.tenant_id || null,
    })));
    setLoading(false);
  };

  useEffect(() => { fetchUsers(); }, []);

  const filtered = users.filter((u) => {
    const matchesSearch = !search || u.full_name.toLowerCase().includes(search.toLowerCase()) || u.email.toLowerCase().includes(search.toLowerCase());
    const matchesRole = roleFilter === "all" || u.role === roleFilter;
    return matchesSearch && matchesRole;
  });

  const handleCreate = async () => {
    if (!newEmail || !newName || !newPw) return;
    setBusy(true);

    try {
      // Use the create-user edge function to avoid session switching
      const { data, error } = await supabase.functions.invoke("create-user", {
        body: {
          email: newEmail,
          password: newPw,
          full_name: newName,
          role: newRole,
        },
      });

      if (error) {
        toast({ title: "Error", description: error.message, variant: "destructive" });
        setBusy(false);
        return;
      }

      if (data?.error) {
        toast({ title: "Error", description: data.error, variant: "destructive" });
        setBusy(false);
        return;
      }

      toast({ title: "User created", description: `${newName} has been added to your organization.` });
      setCreateOpen(false);
      setNewEmail(""); setNewName(""); setNewPw(""); setNewRole("viewer");
      fetchUsers();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setBusy(false);
  };

  const handleUpdateRole = async (userId: string, role: string) => {
    await supabase.from("user_roles").update({ role: role as any }).eq("user_id", userId);
    toast({ title: "Role updated" });
    fetchUsers();
  };

  const handleToggleStatus = async (u: UserRow) => {
    const newStatus = u.status === "active" ? "disabled" : "active";
    await supabase.from("profiles").update({ status: newStatus }).eq("id", u.id);
    toast({ title: `User ${newStatus}` });
    fetchUsers();
  };

  const handleDelete = async () => {
    if (!deleteUser) return;
    await supabase.from("profiles").update({ status: "disabled" }).eq("id", deleteUser.id);
    toast({ title: "User disabled", description: "User has been deactivated." });
    setDeleteUser(null);
    fetchUsers();
  };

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
          <SelectTrigger className="w-36 bg-card border-border">
            <SelectValue />
          </SelectTrigger>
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
                <TableHead className="text-xs tracking-widest uppercase text-muted-foreground">Status</TableHead>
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
                      <Badge variant="secondary" className={`text-[10px] uppercase tracking-wider ${ROLE_COLORS[u.role] || ""}`}>
                        <RoleIcon className="w-3 h-3 mr-1" />
                        {u.role}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <span className={`text-xs px-2 py-0.5 rounded ${u.status === "active" ? "bg-success/20 text-success" : "bg-destructive/20 text-destructive"}`}>
                        {u.status}
                      </span>
                    </TableCell>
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
                          <DropdownMenuItem onClick={() => setEditUser(u)}>Edit Role</DropdownMenuItem>
                          <DropdownMenuItem onClick={() => handleToggleStatus(u)}>
                            {u.status === "active" ? "Disable" : "Enable"}
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setDeleteUser(u)} className="text-destructive">
                            <Trash2 className="w-4 h-4 mr-1" /> Delete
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
          <div className="space-y-4">
            {currentTenant && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/50 rounded px-3 py-2">
                <Building2 className="w-3.5 h-3.5" />
                User will be assigned to <span className="text-foreground font-medium">{currentTenant.company_name}</span>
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
                <SelectTrigger className="bg-background border-border">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="operator">Operator</SelectItem>
                  <SelectItem value="viewer">Viewer</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button onClick={handleCreate} disabled={busy}>{busy ? "Creating…" : "Create User"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Role Dialog */}
      <Dialog open={!!editUser} onOpenChange={() => setEditUser(null)}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">Edit Role</DialogTitle>
          </DialogHeader>
          {editUser && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">{editUser.full_name} ({editUser.email})</p>
              <Select value={editUser.role} onValueChange={(v) => setEditUser({ ...editUser, role: v })}>
                <SelectTrigger className="bg-background border-border">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="operator">Operator</SelectItem>
                  <SelectItem value="viewer">Viewer</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditUser(null)}>Cancel</Button>
            <Button onClick={() => { if (editUser) { handleUpdateRole(editUser.id, editUser.role); setEditUser(null); } }}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog open={!!deleteUser} onOpenChange={() => setDeleteUser(null)}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl text-destructive">Confirm Deletion</DialogTitle>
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
