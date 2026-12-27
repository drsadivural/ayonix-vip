import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { User, Plus, Star, Shield, Eye, UserCheck, X, Loader2, Trash2, LayoutGrid, List, FolderOpen, Search, ImageIcon, Building2, FileUp, ClipboardCheck, Settings2, FileText } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { usePersons, useDeletePerson, type PersonRow } from "@/hooks/useEnrollment";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { usePersonThumbnails, type PersonPhoto } from "@/hooks/usePersonThumbnails";
import { useStoredPhoto } from "@/lib/eventPhotos";
import { getAuthHeaders } from "@/lib/apiAuth";
import { API_BASE, isOfflineMode } from "@/lib/offlineMode";
import { isCalibration, matchFloor } from "@/lib/calibration";
import { occludedSearch } from "@/lib/occludedFaces";
import { getSettings } from "@/stores/settingsStore";
import { DateRangeFilter } from "@/components/dates/DateRangeFilter";
import { useDateRangeParam } from "@/hooks/useDateRangeParam";
import { isWithin } from "@/lib/dateRange";
import { recordRun } from "@/lib/activityLog";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import BatchEnrollDialog from "@/components/enrollment/BatchEnrollDialog";
import CreatePersonDialog from "@/components/enrollment/CreatePersonDialog";
import BulkActionToolbar from "@/components/enrollment/BulkActionToolbar";
import AddToWatchlistButton from "@/components/watchlist/AddToWatchlistButton";
import { SUPABASE_ANON_KEY, functionUrl } from "@/lib/backend";
import { isSearchedFor, personState, type PersonState } from "@/lib/personState";
import { usePeopleText, type PeopleKey } from "@/components/people/strings";
import { useReviews } from "@/components/people/data";
import PersonRecordSheet from "@/components/people/PersonRecordSheet";
import { STATE_STYLE } from "@/components/people/present";
import ReviewQueueDialog from "@/components/people/ReviewQueueDialog";
import ImportPeopleDialog from "@/components/people/ImportPeopleDialog";
import EnrolmentSettingsDialog from "@/components/people/EnrolmentSettingsDialog";

type StateFilter = "all" | "searched" | "awaiting_approval" | "refused" | "expired" | "expiring";
const STATE_FILTERS: StateFilter[] = ["all", "searched", "awaiting_approval", "refused", "expired", "expiring"];
/** The states worth a chip of their own: the others are what the status chip already says. */
const CHIP_STATES: PersonState[] = ["awaiting_approval", "refused", "expired", "expiring"];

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

const FUNC_URL = functionUrl("verification-api");
const ANON_KEY = SUPABASE_ANON_KEY;

/** A person's picture: their first enrolment photo, with a link signed now; an outline when there is none. */
function PersonThumb({ photo, name, iconClass }: { photo: PersonPhoto | undefined; name: string; iconClass: string }) {
  const shown = useStoredPhoto(photo?.link, photo?.path);
  return shown.src ? (
    <img src={shown.src} alt={name} loading="lazy" onError={shown.onError} className="w-full h-full object-cover" data-testid="person-thumb" />
  ) : (
    <User className={`${iconClass} text-muted-foreground/30`} strokeWidth={1} />
  );
}

const Enrollment = () => {
  const { t } = useI18n();
  const { data: persons = [], isLoading } = usePersons();
  const { isPlatformAdmin, hasPermission } = useAuth();
  const people = usePeopleText();
  const reviews = useReviews(!isOfflineMode);
  const waiting = (reviews.data?.people.length ?? 0) + (reviews.data?.updates.length ?? 0);
  const { currentTenant, tenants, switchTenant } = useTenant();
  const deletePerson = useDeletePerson();

  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [batchOpen, setBatchOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editPerson, setEditPerson] = useState<PersonRow | null>(null);
  const [searchText, setSearchText] = useState("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [recordPerson, setRecordPerson] = useState<PersonRow | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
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

  // Each person's picture: looked up a few people at a time, shown as it comes.
  const thumbs = usePersonThumbnails(persons, currentTenant?.id ?? "");

  // Search, and the days they were enrolled
  const { range, bounds, setRange } = useDateRangeParam();
  const filteredPersons = useMemo(() => {
    let list = persons;
    if (photoMatchIds) {
      const idSet = new Set(photoMatchIds);
      list = list.filter(p => idSet.has(p.id));
    }
    if (bounds) list = list.filter((p) => isWithin(p.created_at, bounds));
    if (stateFilter === "searched") list = list.filter((p) => isSearchedFor(p));
    else if (stateFilter !== "all") list = list.filter((p) => personState(p) === stateFilter);
    if (!searchText.trim()) return list;
    const q = searchText.toLowerCase();
    return list.filter(p =>
      p.display_name.toLowerCase().includes(q) ||
      (p.external_id && p.external_id.toLowerCase().includes(q)) ||
      (p.tags && p.tags.some(t => t.toLowerCase().includes(q))) ||
      p.status.toLowerCase().includes(q)
    );
  }, [persons, searchText, photoMatchIds, bounds, stateFilter]);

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
      // identify_face compares raw cosines. With a calibrated engine, ask for
      // this probe's cosine of the match bar, never below the engine's 1:1
      // gate (matchFloor): the old 0.3 sat under the gate (0.34), so the
      // search listed strangers. An engine without calibration keeps 0.3.
      const threshold = isCalibration(embedData.calibration)
        ? matchFloor(embedData.calibration, getSettings().matchThreshold)
        : 0.3;
      // A photo of a face in a mask also finds people by the masked and
      // visor-cut versions of their enrolment photos.
      const occluded = occludedSearch(embedData.calibration, embedData.occlusion, threshold);
      const { data, error } = await supabase.rpc("identify_face", {
        p_embedding: embedData.embedding,
        p_tenant_id: currentTenant?.id ?? "",
        p_threshold: threshold,
        p_limit: 20,
        ...(occluded
          ? { p_occluded: true, p_threshold_occ: occluded.threshold_occ, p_occ_delta: occluded.occ_delta }
          : {}),
      });
      if (error) throw error;
      const matchedIds = (data ?? []).map((r: any) => r.person_id as string);
      setPhotoMatchIds(matchedIds.length > 0 ? matchedIds : []);
      void recordRun(currentTenant?.id, { kind: "photo_search", fileName: file.name, faces: 1, matched: matchedIds.length, details: { of: "people" } });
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
        <div className="flex items-center gap-3 flex-wrap">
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
          {!isOfflineMode && (
            <>
              <button onClick={() => setReviewOpen(true)} data-testid="open-review"
                className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent/20 transition-colors">
                <ClipboardCheck className="w-4 h-4" strokeWidth={1.5} />{people("page.review")}
                {waiting > 0 && <span className="text-xs px-1.5 rounded bg-warning/20 text-warning">{waiting}</span>}
              </button>
              <button onClick={() => setImportOpen(true)} data-testid="open-import"
                className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent/20 transition-colors">
                <FileUp className="w-4 h-4" strokeWidth={1.5} />{people("page.import")}
              </button>
              {hasPermission("manage_settings") && (
                <button onClick={() => setSettingsOpen(true)} aria-label={people("page.settings")} title={people("page.settings")} data-testid="open-enrolment-settings"
                  className="p-2 border border-border text-foreground rounded hover:bg-accent/20 transition-colors">
                  <Settings2 className="w-4 h-4" strokeWidth={1.5} />
                </button>
              )}
            </>
          )}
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
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[14rem] max-w-md">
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
        <DateRangeFilter value={range} onChange={setRange} label={t("dates.enrolled")} />
        {!isOfflineMode && (
          <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value as StateFilter)} aria-label={people("page.show")} data-testid="state-filter"
            className="bg-background border border-border rounded px-3 py-2.5 text-xs text-foreground focus:border-primary/50 focus:outline-none">
            {STATE_FILTERS.map((f) => <option key={f} value={f}>{people(`filter.${f}` as PeopleKey)}</option>)}
          </select>
        )}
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

      {!isLoading && persons.length > 0 && (bounds || stateFilter !== "all") && filteredPersons.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("dates.none")}</p>
      )}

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
            const thumb = thumbs.photos[person.id];
            const isSelected = selectedIds.has(person.id);
            return (
              <div key={person.id}
                onDoubleClick={() => handleDoubleClick(person)}
                className={`glass-card rounded p-5 flex gap-4 hover:border-primary/20 transition-all duration-500 cursor-pointer opacity-0 animate-fade-in group ${isSelected ? "border-primary/40 bg-primary/5" : ""}`}
                style={{ animationDelay: `${Math.min(i, 12) * 60}ms` }}>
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
                    <PersonThumb photo={thumb} name={person.display_name} iconClass="w-6 h-6" />
                  </div>
                </div>
                <div className="flex-1 min-w-0 space-y-1.5">
                  <p className="text-sm text-foreground truncate">{person.display_name}</p>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`inline-flex items-center gap-1 text-10 px-2 py-0.5 rounded ${tagStyles[mainTag] || "bg-muted text-muted-foreground"}`}>
                      <TagIcon className="w-3 h-3" strokeWidth={1.5} />{mainTag}
                    </span>
                    <span className={`text-10 px-2 py-0.5 rounded ${
                      person.status === "enrolled" ? "bg-success/20 text-success" : 
                      person.status === "failed" ? "bg-destructive/20 text-destructive" : 
                      "bg-warning/20 text-warning"
                    }`}>
                      {person.status === "enrolled" ? "completed" : person.status}
                    </span>
                    {(() => {
                      const st = personState(person);
                      return CHIP_STATES.includes(st) ? (
                        <span data-testid="state-chip" className={`text-10 whitespace-nowrap px-2 py-0.5 rounded ${STATE_STYLE[st]}`}>
                          {people(`state.${st}` as PeopleKey, { date: person.valid_until ? new Date(new Date(person.valid_until).getTime() - 1).toLocaleDateString() : "" })}
                        </span>
                      ) : null;
                    })()}
                  </div>
                  <p className="text-10 text-muted-foreground">{t("enrollment.enrolled")} {new Date(person.created_at).toLocaleDateString()}</p>
                </div>
                <div className="self-start flex items-center gap-1 opacity-0 max-md:opacity-100 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                  {!isOfflineMode && <button onClick={(e) => { e.stopPropagation(); setRecordPerson(person); }} aria-label={`${people("page.record")}: ${person.display_name}`} title={people("page.record")}
                    data-testid="open-record" className="p-1 text-muted-foreground hover:text-foreground hover:bg-accent/20 rounded">
                    <FileText className="w-3.5 h-3.5" />
                  </button>}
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
            <span className="text-10 text-muted-foreground uppercase tracking-wider flex-1">Name</span>
            <span className="text-10 text-muted-foreground uppercase tracking-wider w-24">Category</span>
            <span className="text-10 text-muted-foreground uppercase tracking-wider w-20">Status</span>
            <span className="text-10 text-muted-foreground uppercase tracking-wider w-24 text-right">Date</span>
            <span className="w-8" />
          </div>
          {filteredPersons.map((person) => {
            const mainTag = person.tags?.[0] || "Employee";
            const TagIcon = tagIcons[mainTag] || User;
            const thumb = thumbs.photos[person.id];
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
                  <PersonThumb photo={thumb} name={person.display_name} iconClass="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0 flex items-center gap-2">
                  <p className="text-sm text-foreground truncate">{person.display_name}</p>
                  {(() => {
                    const st = personState(person);
                    return CHIP_STATES.includes(st) ? (
                      <span data-testid="state-chip" className={`text-10 whitespace-nowrap px-2 py-0.5 rounded ${STATE_STYLE[st]}`}>
                        {people(`state.${st}` as PeopleKey, { date: person.valid_until ? new Date(new Date(person.valid_until).getTime() - 1).toLocaleDateString() : "" })}
                      </span>
                    ) : null;
                  })()}
                </div>
                <span className={`inline-flex items-center gap-1 text-10 px-2 py-0.5 rounded w-24 ${tagStyles[mainTag] || "bg-muted text-muted-foreground"}`}>
                  <TagIcon className="w-3 h-3" strokeWidth={1.5} />{mainTag}
                </span>
                <span className={`text-10 px-2 py-0.5 rounded w-20 text-center ${
                  person.status === "enrolled" ? "bg-success/20 text-success" : 
                  person.status === "failed" ? "bg-destructive/20 text-destructive" : 
                  "bg-warning/20 text-warning"
                }`}>
                  {person.status === "enrolled" ? "completed" : person.status}
                </span>
                <p className="text-10 text-muted-foreground w-24 text-right">{new Date(person.created_at).toLocaleDateString()}</p>
                {!isOfflineMode && <span className="opacity-0 max-md:opacity-100 group-hover:opacity-100 focus-within:opacity-100 transition-opacity"><button onClick={(e) => { e.stopPropagation(); setRecordPerson(person); }} aria-label={`${people("page.record")}: ${person.display_name}`} title={people("page.record")}
                    data-testid="open-record" className="p-1 text-muted-foreground hover:text-foreground hover:bg-accent/20 rounded">
                    <FileText className="w-3.5 h-3.5" />
                  </button></span>}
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
      {!isOfflineMode && (
        <>
          <PersonRecordSheet open={!!recordPerson} onOpenChange={(o) => !o && setRecordPerson(null)}
            person={recordPerson ? persons.find((p) => p.id === recordPerson.id) ?? recordPerson : null} />
          <ReviewQueueDialog open={reviewOpen} onOpenChange={setReviewOpen} />
          <ImportPeopleDialog open={importOpen} onOpenChange={setImportOpen} />
          <EnrolmentSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
        </>
      )}
      <CreatePersonDialog 
        open={createOpen} 
        onOpenChange={(open) => {
          // Photos may have been added or removed: the picture is looked up again.
          if (!open && editPerson) thumbs.refresh(editPerson.id);
          handleDialogClose(open);
        }}
        onEnrolled={({ id }) => thumbs.refresh(id)}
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
