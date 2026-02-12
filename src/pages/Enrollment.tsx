import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { Upload, Camera, User, Plus, Star, Shield, Eye, UserCheck, X, Loader2, Trash2, CheckCircle, ChevronDown, LayoutGrid, List, FolderOpen, Search, ImageIcon } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { usePersons, useCreatePerson, useUploadEnrollmentImage, usePersonImages, useDeleteEnrollmentImage, useFinalizePerson, useDeletePerson, type PersonRow } from "@/hooks/useEnrollment";
import { useCameras } from "@/hooks/useCameras";
import { useOnlineGateways, useCreateCommand, usePollCommand } from "@/hooks/useGateways";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { toast } from "sonner";
import WebcamCapturePanel from "@/components/enrollment/WebcamCapturePanel";
import BatchEnrollDialog from "@/components/enrollment/BatchEnrollDialog";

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

const Enrollment = () => {
  const { t } = useI18n();
  const { data: persons = [], isLoading } = usePersons();
  const { currentTenant } = useTenant();
  const createPerson = useCreatePerson();
  const uploadImage = useUploadEnrollmentImage();
  const finalize = useFinalizePerson();
  const deletePerson = useDeletePerson();
  const { data: cameras = [] } = useCameras();
  const onlineGateways = useOnlineGateways();
  const createCommand = useCreateCommand();

  const [showForm, setShowForm] = useState(false);
  const [selectedPerson, setSelectedPerson] = useState<PersonRow | null>(null);
  const [formName, setFormName] = useState("");
  const [formExternalId, setFormExternalId] = useState("");
  const [formTag, setFormTag] = useState<string>("Employee");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [batchOpen, setBatchOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [photoSearching, setPhotoSearching] = useState(false);
  const [photoMatchIds, setPhotoMatchIds] = useState<string[] | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const photoSearchRef = useRef<HTMLInputElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const savedScrollRef = useRef(0);

  // Capture state (gateway-based)
  const [captureCamera, setCaptureCamera] = useState<string>("");
  const [captureCommandId, setCaptureCommandId] = useState<string | null>(null);
  const { data: captureCmd } = usePollCommand(captureCommandId);

  const { data: personImages = [], isLoading: imagesLoading } = usePersonImages(selectedPerson?.id ?? null);
  const deleteImage = useDeleteEnrollmentImage();

  // Fetch first image for each person for thumbnail display
  const [personThumbnails, setPersonThumbnails] = useState<Record<string, string>>({});
  useEffect(() => {
    if (persons.length === 0) return;
    const fetchThumbnails = async () => {
      const ids = persons.map(p => p.id);
      const { data } = await supabase
        .from("enrollment_images")
        .select("person_id, image_url")
        .in("person_id", ids)
        .order("created_at", { ascending: true });
      if (data) {
        const map: Record<string, string> = {};
        for (const row of data) {
          if (!map[row.person_id]) map[row.person_id] = row.image_url;
        }
        setPersonThumbnails(map);
      }
    };
    fetchThumbnails();
  }, [persons]);

  // Handle capture result (gateway-based)
  useEffect(() => {
    if (captureCmd?.status === "DONE" && captureCmd.result && selectedPerson) {
      const result = captureCmd.result as any;
      if (result.imageBase64) {
        fetch(result.imageBase64)
          .then(r => r.blob())
          .then(blob => {
            const file = new File([blob], `capture-${Date.now()}.jpg`, { type: "image/jpeg" });
            uploadImage.mutate({ personId: selectedPerson.id, file });
          });
      }
      setCaptureCommandId(null);
      toast.success("Snapshot captured");
    }
    if (captureCmd?.status === "ERROR") {
      toast.error(`Capture failed: ${captureCmd.error}`);
      setCaptureCommandId(null);
    }
  }, [captureCmd?.status]);

  const handleCreatePerson = async () => {
    if (!formName.trim()) return;
    const person = await createPerson.mutateAsync({
      display_name: formName.trim(),
      external_id: formExternalId.trim() || undefined,
      tags: [formTag],
    });
    setFormName("");
    setFormExternalId("");
    setFormTag("Employee");
    setShowForm(false);
    setSelectedPerson(person as PersonRow);
  };

  const handleFileUpload = useCallback(async (files: FileList | null) => {
    if (!files || !selectedPerson) return;
    for (const file of Array.from(files)) {
      await uploadImage.mutateAsync({ personId: selectedPerson.id, file });
    }
  }, [selectedPerson, uploadImage]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    handleFileUpload(e.dataTransfer.files);
  }, [handleFileUpload]);

  const handleWebcamCapture = useCallback((blob: Blob) => {
    if (!selectedPerson) return;
    const file = new File([blob], `webcam-${Date.now()}.jpg`, { type: "image/jpeg" });
    uploadImage.mutate({ personId: selectedPerson.id, file });
  }, [selectedPerson, uploadImage]);

  const handleGatewayCapture = async () => {
    if (!captureCamera || !selectedPerson) {
      toast.error("Select a camera first");
      return;
    }
    const cam = cameras.find(c => c.id === captureCamera);
    if (!cam?.rtsp_url) {
      toast.error("Camera has no RTSP URL");
      return;
    }
    const gw = onlineGateways[0];
    if (!gw) {
      toast.error("No online gateway available");
      return;
    }
    try {
      const cmd = await createCommand.mutateAsync({
        gateway_id: gw.id,
        command_type: "SNAPSHOT",
        params: { rtspUrl: cam.rtsp_url, width: 1280 },
      });
      setCaptureCommandId(cmd.id);
    } catch {}
  };

  // Handle selecting a person for editing — scroll to top
  const handleSelectPerson = useCallback((person: PersonRow) => {
    savedScrollRef.current = window.scrollY;
    setSelectedPerson(person);
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }, []);

  const handleClosePerson = useCallback(() => {
    setSelectedPerson(null);
    requestAnimationFrame(() => {
      window.scrollTo({ top: savedScrollRef.current, behavior: "smooth" });
    });
  }, []);

  // --- Search: text filter ---
  const filteredPersons = useMemo(() => {
    let list = persons;
    // Photo search narrows to matched IDs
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

  // --- Search: photo-based ---
  const FUNC_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;
  const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  const handlePhotoSearch = useCallback(async (file: File) => {
    setPhotoSearching(true);
    setPhotoMatchIds(null);
    try {
      // Convert to base64
      const base64 = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.readAsDataURL(file);
      });

      // Extract embedding
      const embedRes = await fetch(`${FUNC_URL}/extract-embedding`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: ANON_KEY },
        body: JSON.stringify({ image: base64 }),
      });
      if (!embedRes.ok) throw new Error("Embedding extraction failed");
      const embedData = await embedRes.json();
      if (!embedData.embedding || embedData.no_face) {
        toast.error("No face detected in the search photo");
        setPhotoSearching(false);
        return;
      }

      // Identify against enrolled faces
      const { data, error } = await supabase.rpc("identify_face", {
        p_embedding: embedData.embedding,
        p_tenant_id: currentTenant?.id ?? "",
        p_threshold: 0.3,
        p_limit: 20,
      });
      if (error) throw error;
      const matchedIds = (data ?? []).map((r: any) => r.person_id as string);
      setPhotoMatchIds(matchedIds.length > 0 ? matchedIds : []);
      if (matchedIds.length === 0) toast.info("No matching persons found for this photo");
    } catch (err: any) {
      toast.error(`Photo search failed: ${err.message}`);
    } finally {
      setPhotoSearching(false);
    }
  }, [FUNC_URL, ANON_KEY, currentTenant?.id]);

  const clearPhotoSearch = useCallback(() => {
    setPhotoMatchIds(null);
    if (photoSearchRef.current) photoSearchRef.current.value = "";
  }, []);

  return (
    <div className="space-y-10" ref={topRef}>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">{t("enrollment.title")}</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">{persons.length} {t("enrollment.registeredIdentities")}</p>
        </div>
        <div className="flex items-center gap-3">
          {/* View mode toggle */}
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
          <button onClick={() => setShowForm(!showForm)}
            className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity">
            <Plus className="w-4 h-4" strokeWidth={1.5} />{t("enrollment.enrollPerson")}
          </button>
        </div>
      </div>

      {/* Search bar */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
          <input
            value={searchText}
            onChange={e => setSearchText(e.target.value)}
            placeholder="Search by name, ID, tag, status…"
            className="w-full bg-background border border-border rounded pl-10 pr-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none transition-colors"
          />
          {searchText && (
            <button onClick={() => setSearchText("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => photoSearchRef.current?.click()}
            disabled={photoSearching}
            className="flex items-center gap-2 px-3 py-2.5 text-xs border border-border rounded hover:bg-accent/20 transition-colors disabled:opacity-50"
          >
            {photoSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" strokeWidth={1.5} />}
            Search by Photo
          </button>
          <input
            ref={photoSearchRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={e => {
              const f = e.target.files?.[0];
              if (f) handlePhotoSearch(f);
              e.target.value = "";
            }}
          />
          {photoMatchIds !== null && (
            <button onClick={clearPhotoSearch} className="flex items-center gap-1 px-2 py-1 text-xs bg-primary/10 text-primary rounded hover:bg-primary/20 transition-colors">
              <X className="w-3 h-3" /> Clear photo filter ({photoMatchIds.length} match{photoMatchIds.length !== 1 ? "es" : ""})
            </button>
          )}
        </div>
      </div>

      {/* Create Person Form */}
      {showForm && (
        <div className="glass-card rounded p-8 opacity-0 animate-fade-in space-y-6">
          <h3 className="font-display text-2xl text-foreground">{t("enrollment.newEnrollment")}</h3>
          <div className="space-y-5 max-w-lg">
            <div>
              <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">{t("enrollment.fullName")}</label>
              <input value={formName} onChange={e => setFormName(e.target.value)}
                className="w-full bg-background border border-border rounded px-4 py-3 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">{t("enrollment.idNumber")}</label>
              <input value={formExternalId} onChange={e => setFormExternalId(e.target.value)}
                className="w-full bg-background border border-border rounded px-4 py-3 text-sm text-foreground focus:border-primary/50 focus:outline-none transition-colors" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">{t("enrollment.category")}</label>
              <div className="flex gap-2">
                {["Employee", "VIP", "Visitor", "Blacklist"].map(tag => (
                  <button key={tag} type="button" onClick={() => setFormTag(tag)}
                    className={`px-3 py-1.5 text-xs rounded border transition-colors ${formTag === tag ? "border-primary bg-primary/5" : "border-border hover:border-primary/30"} ${tagStyles[tag]}`}>
                    {tag}
                  </button>
                ))}
              </div>
            </div>
            <button onClick={handleCreatePerson} disabled={createPerson.isPending || !formName.trim()}
              className="px-6 py-3 bg-primary text-primary-foreground text-sm rounded hover:opacity-90 transition-opacity tracking-wide disabled:opacity-50 flex items-center gap-2">
              {createPerson.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              {t("enrollment.registerIdentity")}
            </button>
          </div>
        </div>
      )}

      {/* Person Detail / Image Upload Panel */}
      {selectedPerson && (
        <div className="glass-card rounded p-8 opacity-0 animate-fade-in space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display text-2xl text-foreground">{selectedPerson.display_name}</h3>
              <div className="flex items-center gap-2 mt-1">
                {selectedPerson.tags?.map(tag => {
                  const TagIcon = tagIcons[tag] || User;
                  return (
                    <span key={tag} className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded ${tagStyles[tag] || "bg-muted text-muted-foreground"}`}>
                      <TagIcon className="w-3 h-3" strokeWidth={1.5} />{tag}
                    </span>
                  );
                })}
                <span className={`text-[10px] px-2 py-0.5 rounded ${selectedPerson.status === "enrolled" ? "bg-success/20 text-success" : "bg-muted text-muted-foreground"}`}>
                  {selectedPerson.status}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-3">
              {selectedPerson.status !== "enrolled" && personImages.length > 0 && (
                <button onClick={() => finalize.mutate(selectedPerson.id)} disabled={finalize.isPending}
                  className="flex items-center gap-2 px-4 py-2 text-sm bg-success/20 text-success rounded hover:bg-success/30 transition-colors disabled:opacity-50">
                  {finalize.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                  Finalize
                </button>
              )}
              <button onClick={() => {
                if (confirm("Delete this person and all their images?")) {
                  deletePerson.mutate(selectedPerson.id, { onSuccess: handleClosePerson });
                }
              }} disabled={deletePerson.isPending}
                className="flex items-center gap-2 px-3 py-2 text-sm bg-destructive/10 text-destructive rounded hover:bg-destructive/20 transition-colors disabled:opacity-50">
                {deletePerson.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              </button>
              <button onClick={handleClosePerson} className="text-muted-foreground hover:text-foreground"><X className="w-5 h-5" strokeWidth={1.5} /></button>
            </div>
          </div>

          {/* Upload + Capture zone */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <div className="space-y-4">
              <div onDrop={handleDrop} onDragOver={e => e.preventDefault()}
                onClick={() => fileInputRef.current?.click()}
                className="aspect-square max-w-[300px] bg-background border border-dashed border-border rounded flex flex-col items-center justify-center gap-3 cursor-pointer hover:border-primary/30 transition-colors">
                {uploadImage.isPending ? (
                  <Loader2 className="w-8 h-8 text-primary animate-spin" />
                ) : (
                  <>
                    <Upload className="w-8 h-8 text-muted-foreground/40" strokeWidth={1} />
                    <span className="text-sm text-muted-foreground">{t("enrollment.dropImage")}</span>
                    <span className="text-xs text-muted-foreground/50">{t("enrollment.multipleRecommended")}</span>
                  </>
                )}
              </div>
              <input ref={fileInputRef} type="file" accept="image/*" multiple className="hidden"
                onChange={e => handleFileUpload(e.target.files)} />

              {/* Browser webcam capture */}
              <WebcamCapturePanel
                onCapture={handleWebcamCapture}
                disabled={uploadImage.isPending}
              />

              {/* Gateway-based capture (RTSP cameras) */}
              {cameras.filter(c => c.rtsp_url).length > 0 && (
                <div className="border border-border/30 rounded p-4 space-y-3">
                  <p className="text-xs text-muted-foreground tracking-widest uppercase">Capture from network camera</p>
                  <div className="flex gap-2 items-center">
                    <div className="relative flex-1">
                      <select value={captureCamera} onChange={e => setCaptureCamera(e.target.value)}
                        className="appearance-none w-full bg-background border border-border rounded px-3 py-2 pr-8 text-xs text-foreground">
                        <option value="">Select camera…</option>
                        {cameras.filter(c => c.rtsp_url).map(c => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                      <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
                    </div>
                    <button onClick={handleGatewayCapture}
                      disabled={!captureCamera || captureCmd?.status === "IN_PROGRESS" || captureCmd?.status === "PENDING"}
                      className="flex items-center gap-2 px-3 py-2 text-xs bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
                      {captureCmd?.status === "IN_PROGRESS" || captureCmd?.status === "PENDING" ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Camera className="w-3.5 h-3.5" strokeWidth={1.5} />
                      )}
                      Capture
                    </button>
                  </div>
                  {onlineGateways.length === 0 && (
                    <p className="text-[10px] text-muted-foreground">No gateway online. Install one from Settings → Gateways.</p>
                  )}
                </div>
              )}
            </div>

            {/* Uploaded images grid */}
            <div>
              <p className="text-xs text-muted-foreground tracking-widest uppercase mb-3">Enrolled Images ({personImages.length})</p>
              {imagesLoading ? (
                <Loader2 className="w-5 h-5 text-muted-foreground animate-spin" />
              ) : personImages.length === 0 ? (
                <p className="text-sm text-muted-foreground/60">No images yet. Upload or capture to begin enrollment.</p>
              ) : (
                <div className="grid grid-cols-3 gap-3">
                  {personImages.map(img => (
                    <div key={img.id} className="relative group rounded overflow-hidden border border-border/30">
                      <img src={img.image_url} alt="Face" className="aspect-square w-full object-cover" />
                      <div className="absolute inset-0 bg-background/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <button onClick={() => deleteImage.mutate({ id: img.id, personId: selectedPerson.id, imageUrl: img.image_url })}
                          className="p-2 rounded bg-destructive/20 text-destructive hover:bg-destructive/30"><Trash2 className="w-4 h-4" /></button>
                      </div>
                      <div className="absolute bottom-1 left-1">
                        <span className="text-[9px] bg-background/80 px-1.5 py-0.5 rounded text-muted-foreground">Q:{Math.round(img.quality_score)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {isLoading && (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-6 h-6 text-muted-foreground animate-spin" />
        </div>
      )}

      {!isLoading && persons.length === 0 && !showForm && (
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
            return (
              <div key={person.id} onClick={() => handleSelectPerson(person)}
                className="glass-card rounded p-5 flex gap-4 hover:border-primary/20 transition-all duration-500 cursor-pointer opacity-0 animate-fade-in"
                style={{ animationDelay: `${i * 80}ms` }}>
                <div className="w-16 h-16 rounded bg-background border border-border flex items-center justify-center flex-shrink-0 overflow-hidden">
                  {thumb ? (
                    <img src={thumb} alt={person.display_name} className="w-full h-full object-cover" />
                  ) : (
                    <User className="w-7 h-7 text-muted-foreground/30" strokeWidth={1} />
                  )}
                </div>
                <div className="flex-1 min-w-0 space-y-1.5">
                  <p className="text-sm text-foreground truncate">{person.display_name}</p>
                  <div className="flex items-center gap-2">
                    <span className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded ${tagStyles[mainTag] || "bg-muted text-muted-foreground"}`}>
                      <TagIcon className="w-3 h-3" strokeWidth={1.5} />{mainTag}
                    </span>
                    <span className={`text-[10px] px-2 py-0.5 rounded ${person.status === "enrolled" ? "bg-success/20 text-success" : "bg-muted text-muted-foreground"}`}>
                      {person.status}
                    </span>
                  </div>
                  <p className="text-[10px] text-muted-foreground">{t("enrollment.enrolled")} {new Date(person.created_at).toLocaleDateString()}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Person list — List view */}
      {viewMode === "list" && filteredPersons.length > 0 && (
        <div className="glass-card rounded divide-y divide-border/20">
          {filteredPersons.map((person) => {
            const mainTag = person.tags?.[0] || "Employee";
            const TagIcon = tagIcons[mainTag] || User;
            const thumb = personThumbnails[person.id];
            return (
              <div key={person.id} onClick={() => handleSelectPerson(person)}
                className="flex items-center gap-4 px-5 py-3 hover:bg-accent/10 transition-colors cursor-pointer">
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
                <span className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded ${tagStyles[mainTag] || "bg-muted text-muted-foreground"}`}>
                  <TagIcon className="w-3 h-3" strokeWidth={1.5} />{mainTag}
                </span>
                <span className={`text-[10px] px-2 py-0.5 rounded ${person.status === "enrolled" ? "bg-success/20 text-success" : "bg-muted text-muted-foreground"}`}>
                  {person.status}
                </span>
                <p className="text-[10px] text-muted-foreground w-24 text-right">{new Date(person.created_at).toLocaleDateString()}</p>
              </div>
            );
          })}
        </div>
      )}
      <BatchEnrollDialog open={batchOpen} onOpenChange={setBatchOpen} />
    </div>
  );
};

export default Enrollment;
