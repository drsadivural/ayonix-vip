import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { User, Plus, Star, Shield, Eye, UserCheck, X, Loader2, Trash2, LayoutGrid, List, FolderOpen, Search, ImageIcon, Building2 } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { usePersons, useDeletePerson, type PersonRow } from "@/hooks/useEnrollment";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { resolveEnrollmentImageUrls } from "@/lib/enrollmentImages";
import { getAuthHeaders } from "@/lib/apiAuth";
import { API_BASE, isOfflineMode } from "@/lib/offlineMode";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import BatchEnrollDialog from "@/components/enrollment/BatchEnrollDialog";
import CreatePersonDialog from "@/components/enrollment/CreatePersonDialog";
import BulkActionToolbar from "@/components/enrollment/BulkActionToolbar";
import AddToWatchlistButton from "@/components/watchlist/AddToWatchlistButton";

const tagStyles: Record<string, string> = {
  VIP: "bg-primary/20 text-primary",
  Employee: "bg-success/20 text-success",
  Blacklist: "bg-destructive/20 text-destructive",
  Visitor: "bg-muted text-muted-foreground",
};

const tagIcons: Record<string, React.ElementType> = {
  VIP: Star,
  Employee: UserCheck,
  Blacklist: Shield,
  Visitor: Eye,
};

const FUNC_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

const Enrollment = () => {
  const { t } = useI18n();
  const { data: persons = [], isLoading } = usePersons();
  const { isPlatformAdmin } = useAuth();
  const { currentTenant, tenants, switchTenant } = useTenant();
  const deletePerson = useDeletePerson();

  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [batchOpen, setBatchOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editPerson, setEditPerson] = useState<PersonRow | null>(null);
  const [searchText, setSearchText] = useState("");
  const [photoSearching, setPhotoSearching] = useState(false);
  const [photoMatchIds, setPhotoMatchIds] = useState<string[] | null>(null);
  const photoSearchRef = useRef<HTMLInputElement>(null);

  // Selection state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastClickedRef = useRef<string | null>(null);

  const handleDoubleClick = useCallback((person: PersonRow) => {
    setEditPerson(person);
    setCreateOpen(true);
  }, []);

  const handleDialogClose = useCallback((open: boolean) => {
    setCreateOpen(open);
    if (!open) setEditPerson(null);
  }, []);

  // Thumbnails — generate signed URLs for private bucket
  const [personThumbnails, setPersonThumbnails] = useState<Record<string, string>>({});
  useEffect(() => {
    if (persons.length === 0) return;
    let cancelled = false;
    const fetchThumbnails = async () => {
      const ids = persons.map(p => p.id);
      if (isOfflineMode) {
        const res = await fetch(`${API_BASE}/api/enrollment-images?tenant_id=default`);
        const data = await res.json().catch(() => []);
        if (!Array.isArray(data) || cancelled) return;
        const map: Record<string, string> = {};
        for (const row of data) {
          if (ids.includes(row.person_id) && !map[row.person_id]) {
            map[row.person_id] = row.image_url || `${API_BASE}/api/enrollment-images/${row.id}/file`;
          }
        }
        if (!cancelled) setPersonThumbnails(map);
        return;
      }
      const { data } = await supabase
        .from("enrollment_images")
        .select("person_id, image_url")
        .in("person_id", ids)
        .order("created_at", { ascending: true });
      if (!data || cancelled) return;

      // Dedupe: keep first image per person (oldest)
      const pathMap: Record<string, string> = {};
      for (const row of data) {
        if (!pathMap[row.person_id]) pathMap[row.person_id] = row.image_url;
      }

      const entries = Object.entries(pathMap).map(([personId, rawUrl]) => ({
        key: personId,
        rawUrl,
      }));
      const map = await resolveEnrollmentImageUrls(entries);

      if (!cancelled) setPersonThumbnails(map);
    };
    fetchThumbnails();
    return () => { cancelled = true; };
  }, [persons]);

  // Search
  const filteredPersons = useMemo(() => {
    let list = persons;
    if (photoMatchIds) {
      const idSet = new Set(photoMatchIds);
      list = list.filter(p => idSet.has(p.id));
    }
    if (!searchText.trim()) return list;
    const q = searchText.toLowerCase();
    return list.filter(p =>
      p.display_name.toLowerCase().includes(q) ||
      (p.external_id && p.external_id.toLowerCase().includes(q)) ||
      (p.tags && p.tags.some(t => t.toLowerCase().includes(q))) ||
      p.status.toLowerCase().includes(q)
    );
  }, [persons, searchText, photoMatchIds]);

  const allFilteredIds = useMemo(() => filteredPersons.map(p => p.id), [filteredPersons]);

  // Clean selection when filtered list changes
  useEffect(() => {
    setSelectedIds(prev => {
      const validIds = new Set(allFilteredIds);
      const next = new Set<string>();
      prev.forEach(id => { if (validIds.has(id)) next.add(id); });
      return next.size === prev.size ? prev : next;
    });
  }, [allFilteredIds]);

  // Selection handlers
  const toggleOne = useCallback((id: string, shiftKey?: boolean) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (shiftKey && lastClickedRef.current) {
        const lastIdx = allFilteredIds.indexOf(lastClickedRef.current);
        const curIdx = allFilteredIds.indexOf(id);
        if (lastIdx >= 0 && curIdx >= 0) {
          const [from, to] = lastIdx < curIdx ? [lastIdx, curIdx] : [curIdx, lastIdx];
          for (let i = from; i <= to; i++) next.add(allFilteredIds[i]);
          return next;
        }
      }
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    lastClickedRef.current = id;
  }, [allFilteredIds]);

  const toggleAll = useCallback(() => {
    setSelectedIds(prev => {
      if (prev.size === allFilteredIds.length) return new Set();
      return new Set(allFilteredIds);
    });
  }, [allFilteredIds]);

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  // Photo search
  const handlePhotoSearch = useCallback(async (file: File) => {
    setPhotoSearching(true);
    setPhotoMatchIds(null);
    try {
      const base64 = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.readAsDataURL(file);
      });
      const authHeaders = await getAuthHeaders();
      const embedRes = await fetch(`${FUNC_URL}/extract-embedding`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ image: base64 }),
      });
      const rawText = await embedRes.text();
      let embedData: any = {};
      try { embedData = JSON.parse(rawText); } catch { /* non-JSON */ }
      if (!embedRes.ok) {
        const detail = embedData?.error || rawText?.slice(0, 200) || `HTTP ${embedRes.status}`;
        throw new Error(detail);
      }
      if (embedData.no_face || !embedData.embedding) {
        toast.error("No face detected in the search photo");
        setPhotoSearching(false);
        return;
      }
      const { data, error } = await supabase.rpc("identify_face", {
        p_embedding: embedData.embedding,
        p_tenant_id: currentTenant?.id ?? "",
        p_threshold: 0.3,
        p_limit: 20,
      });
      if (error) throw error;
      const matchedIds = (data ?? []).map((r: any) => r.person_id as string);
      setPhotoMatchIds(matchedIds.length > 0 ? matchedIds : []);
      if (matchedIds.length === 0) toast.info("No matching persons found");
    } catch (err: any) {
      toast.error(`Photo search failed: ${err.message}`);
    } finally {
      setPhotoSearching(false);
    }
  }, [currentTenant?.id]);

  const clearPhotoSearch = useCallback(() => {
    setPhotoMatchIds(null);
    if (photoSearchRef.current) photoSearchRef.current.value = "";
  }, []);

  const hasSelection = selectedIds.size > 0;

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">{t("enrollment.title")}</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">
            {currentTenant?.company_name && <span className="text-foreground/70">{currentTenant.company_name} — </span>}
            {persons.length} {t("enrollment.registeredIdentities")}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {isPlatformAdmin && tenants.length > 1 && (
            <Select value={currentTenant?.id ?? ""} onValueChange={switchTenant}>
              <SelectTrigger className="w-[220px] bg-background border-border">
                <Building2 className="w-4 h-4 mr-2 text-muted-foreground" />
                <SelectValue placeholder="Select tenant" />
              </SelectTrigger>
              <SelectContent>
                {tenants.map((t) => (
                  <SelectItem key={t.id} value={t.id}>{t.company_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <div className="flex items-center border border-border rounded overflow-hidden">
            <button onClick={() => setViewMode("grid")}
              className={`p-2 transition-colors ${viewMode === "grid" ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"}`}>
              <LayoutGrid className="w-4 h-4" strokeWidth={1.5} />
            </button>
            <button onClick={() => setViewMode("list")}
              className={`p-2 transition-colors ${viewMode === "list" ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"}`}>
              <List className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
          <button onClick={() => setBatchOpen(true)}
            className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent/20 transition-colors">
            <FolderOpen className="w-4 h-4" strokeWidth={1.5} />Batch Enroll
          </button>
          <button onClick={() => setCreateOpen(true)}
            className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity">
            <Plus className="w-4 h-4" strokeWidth={1.5} />{t("enrollment.enrollPerson")}
          </button>
        </div>
      </div>

      {/* Search bar */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
          <input value={searchText} onChange={e => setSearchText(e.target.value)}
            placeholder="Search by name, ID, tag, status…"
            className="w-full bg-background border border-border rounded pl-10 pr-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none transition-colors" />
          {searchText && (
            <button onClick={() => setSearchText("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => photoSearchRef.current?.click()} disabled={photoSearching}
            className="flex items-center gap-2 px-3 py-2.5 text-xs border border-border rounded hover:bg-accent/20 transition-colors disabled:opacity-50">
            {photoSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" strokeWidth={1.5} />}
            Search by Photo
          </button>
          <input ref={photoSearchRef} type="file" accept="image/*" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) handlePhotoSearch(f); e.target.value = ""; }} />
          {photoMatchIds !== null && (
            <button onClick={clearPhotoSearch} className="flex items-center gap-1 px-2 py-1 text-xs bg-primary/10 text-primary rounded hover:bg-primary/20 transition-colors">
              <X className="w-3 h-3" /> Clear photo filter ({photoMatchIds.length} match{photoMatchIds.length !== 1 ? "es" : ""})
            </button>
          )}
        </div>
      </div>

      {/* Bulk Action Toolbar */}
      {hasSelection && (
        <BulkActionToolbar
          selectedIds={selectedIds}
          filteredPersons={filteredPersons}
          allFilteredIds={allFilteredIds}
          onToggleAll={toggleAll}
          onClear={clearSelection}
        />
      )}

      {isLoading && (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-6 h-6 text-muted-foreground animate-spin" />
        </div>
      )}

      {!isLoading && persons.length === 0 && (
        <div className="glass-card rounded p-12 text-center opacity-0 animate-fade-in">
          <User className="w-12 h-12 text-muted-foreground/30 mx-auto mb-4" strokeWidth={1} />
          <p className="text-sm text-muted-foreground">No enrolled identities yet.</p>
          <p className="text-xs text-muted-foreground/60 mt-1">Click "Enroll Person" to begin.</p>
        </div>
      )}

      {/* Person list — Grid view */}
      {viewMode === "grid" && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredPersons.map((person, i) => {
            const mainTag = person.tags?.[0] || "Employee";
            const TagIcon = tagIcons[mainTag] || User;
            const thumb = personThumbnails[person.id];
            const isSelected = selectedIds.has(person.id);
            return (
              <div key={person.id}
                onDoubleClick={() => handleDoubleClick(person)}
                className={`glass-card rounded p-5 flex gap-4 hover:border-primary/20 transition-all duration-500 cursor-pointer opacity-0 animate-fade-in group ${isSelected ? "border-primary/40 bg-primary/5" : ""}`}
                style={{ animationDelay: `${i * 80}ms` }}>
                <div className="flex flex-col items-center gap-2 flex-shrink-0">
                  <Checkbox
                    checked={isSelected}
                    onCheckedChange={(checked) => {
                      // handled via onClick for shift-key support
                    }}
                    onClick={(e) => { e.stopPropagation(); e.preventDefault(); toggleOne(person.id, (e as any).shiftKey); }}
                    className="mt-0.5"
                  />
                  <div className="w-14 h-14 rounded bg-background border border-border flex items-center justify-center overflow-hidden">
                    {thumb ? (
                      <img src={thumb} alt={person.display_name} className="w-full h-full object-cover" />
                    ) : (
                      <User className="w-6 h-6 text-muted-foreground/30" strokeWidth={1} />
                    )}
                  </div>
                </div>
                <div className="flex-1 min-w-0 space-y-1.5">
                  <p className="text-sm text-foreground truncate">{person.display_name}</p>
                  <div className="flex items-center gap-2">
                    <span className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded ${tagStyles[mainTag] || "bg-muted text-muted-foreground"}`}>
                      <TagIcon className="w-3 h-3" strokeWidth={1.5} />{mainTag}
                    </span>
                    <span className={`text-[10px] px-2 py-0.5 rounded ${
                      person.status === "enrolled" ? "bg-success/20 text-success" : 
                      person.status === "failed" ? "bg-destructive/20 text-destructive" : 
                      "bg-warning/20 text-warning"
                    }`}>
                      {person.status === "enrolled" ? "completed" : person.status}
                    </span>
                  </div>
                  <p className="text-[10px] text-muted-foreground">{t("enrollment.enrolled")} {new Date(person.created_at).toLocaleDateString()}</p>
                </div>
                <div className="self-start flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  <div onClick={(e) => e.stopPropagation()}>
                    <AddToWatchlistButton personId={person.id} personName={person.display_name} size="sm" variant="ghost" />
                  </div>
                  <button onClick={(e) => {
                  e.stopPropagation();
                  if (confirm("Delete this person and all their data?")) {
                    deletePerson.mutate(person.id);
                  }
                  }} className="p-1 text-destructive hover:bg-destructive/10 rounded">
                  <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Person list — List view */}
      {viewMode === "list" && filteredPersons.length > 0 && (
        <div className="glass-card rounded divide-y divide-border/20">
          {/* List header with select-all */}
          <div className="flex items-center gap-4 px-5 py-2.5 bg-muted/30">
            <Checkbox
              checked={selectedIds.size === allFilteredIds.length && allFilteredIds.length > 0 ? true : selectedIds.size > 0 ? "indeterminate" : false}
              onCheckedChange={toggleAll}
              className="data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground"
            />
            <span className="text-[10px] text-muted-foreground uppercase tracking-wider flex-1">Name</span>
            <span className="text-[10px] text-muted-foreground uppercase tracking-wider w-24">Category</span>
            <span className="text-[10px] text-muted-foreground uppercase tracking-wider w-20">Status</span>
            <span className="text-[10px] text-muted-foreground uppercase tracking-wider w-24 text-right">Date</span>
            <span className="w-8" />
          </div>
          {filteredPersons.map((person) => {
            const mainTag = person.tags?.[0] || "Employee";
            const TagIcon = tagIcons[mainTag] || User;
            const thumb = personThumbnails[person.id];
            const isSelected = selectedIds.has(person.id);
            return (
              <div key={person.id}
                onDoubleClick={() => handleDoubleClick(person)}
                className={`flex items-center gap-4 px-5 py-3 hover:bg-accent/10 transition-colors group cursor-pointer ${isSelected ? "bg-primary/5" : ""}`}>
                <Checkbox
                  checked={isSelected}
                  onCheckedChange={(checked) => {
                    // handled via onClick for shift-key support
                  }}
                  onClick={(e) => { e.stopPropagation(); e.preventDefault(); toggleOne(person.id, (e as any).shiftKey); }}
                />
                <div className="w-10 h-10 rounded bg-background border border-border flex items-center justify-center flex-shrink-0 overflow-hidden">
                  {thumb ? (
                    <img src={thumb} alt={person.display_name} className="w-full h-full object-cover" />
                  ) : (
                    <User className="w-5 h-5 text-muted-foreground/30" strokeWidth={1} />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-foreground truncate">{person.display_name}</p>
                </div>
                <span className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded w-24 ${tagStyles[mainTag] || "bg-muted text-muted-foreground"}`}>
                  <TagIcon className="w-3 h-3" strokeWidth={1.5} />{mainTag}
                </span>
                <span className={`text-[10px] px-2 py-0.5 rounded w-20 text-center ${
                  person.status === "enrolled" ? "bg-success/20 text-success" : 
                  person.status === "failed" ? "bg-destructive/20 text-destructive" : 
                  "bg-warning/20 text-warning"
                }`}>
                  {person.status === "enrolled" ? "completed" : person.status}
                </span>
                <p className="text-[10px] text-muted-foreground w-24 text-right">{new Date(person.created_at).toLocaleDateString()}</p>
                <div onClick={(e) => e.stopPropagation()} className="opacity-0 group-hover:opacity-100 transition-opacity">
                  <AddToWatchlistButton personId={person.id} personName={person.display_name} size="sm" variant="ghost" />
                </div>
                <button onClick={(e) => {
                  e.stopPropagation();
                  if (confirm("Delete this person?")) {
                    deletePerson.mutate(person.id);
                  }
                }} className="opacity-0 group-hover:opacity-100 transition-opacity p-1 text-destructive hover:bg-destructive/10 rounded">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <BatchEnrollDialog open={batchOpen} onOpenChange={setBatchOpen} />
      <CreatePersonDialog 
        open={createOpen} 
        onOpenChange={handleDialogClose} 
        editPerson={editPerson ? {
          id: editPerson.id,
          display_name: editPerson.display_name,
          surname: editPerson.surname || "",
          email: editPerson.email || "",
          phone: editPerson.phone || "",
          notes: editPerson.notes || "",
          tags: editPerson.tags || [],
          external_id: editPerson.external_id || "",
        } : undefined}
      />
    </div>
  );
};

export default Enrollment;
