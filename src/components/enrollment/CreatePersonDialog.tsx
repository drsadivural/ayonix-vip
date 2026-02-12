/**
 * CreatePersonDialog — Full enrollment modal with 3 methods: Image, Camera, YouTube.
 * Handles face detection, enrollment set management, quick match validation, and final enrollment.
 */
import { useState, useCallback, useRef, useMemo } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ImageIcon, Camera, Youtube, Loader2, X, AlertCircle, CheckCircle, Trash2, ShieldCheck, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { useCreatePerson, useUploadEnrollmentImage, useFinalizePerson } from "@/hooks/useEnrollment";
import { useTenant } from "@/contexts/TenantContext";
import { supabase } from "@/integrations/supabase/client";
import ImageMethodPanel from "./ImageMethodPanel";
import CameraMethodPanel from "./CameraMethodPanel";
import YouTubeMethodPanel from "./YouTubeMethodPanel";
import { cosineSimilarity } from "@/lib/faceProcessing";

const FUNC_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const SAME_PERSON_THRESHOLD = 0.65;

export interface EnrollmentFace {
  id: string;
  thumbnail: string; // object URL or data URL
  blob: Blob;
  embedding: number[] | null;
  confidence: number;
  source: "image" | "camera" | "youtube";
}

interface QuickMatchResult {
  status: "idle" | "running" | "pass" | "fail";
  minSim: number;
  avgSim: number;
  outlierIds: string[];
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editPerson?: { id: string; display_name: string; surname?: string; email?: string; phone?: string; notes?: string; tags?: string[]; external_id?: string } | null;
}

export default function CreatePersonDialog({ open, onOpenChange, editPerson }: Props) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const createPerson = useCreatePerson();
  const uploadImage = useUploadEnrollmentImage();
  const finalize = useFinalizePerson();

  // Form state
  const [name, setName] = useState(editPerson?.display_name?.split(" ")[0] || "");
  const [surname, setSurname] = useState(editPerson?.surname || editPerson?.display_name?.split(" ").slice(1).join(" ") || "");
  const [email, setEmail] = useState(editPerson?.email || "");
  const [phone, setPhone] = useState(editPerson?.phone || "");
  const [notes, setNotes] = useState(editPerson?.notes || "");
  const [category, setCategory] = useState(editPerson?.tags?.[0] || "Employee");
  const [externalId, setExternalId] = useState(editPerson?.external_id || "");

  // Enrollment set
  const [enrollmentSet, setEnrollmentSet] = useState<EnrollmentFace[]>([]);
  const [quickMatch, setQuickMatch] = useState<QuickMatchResult>({ status: "idle", minSim: 0, avgSim: 0, outlierIds: [] });
  const [enrolling, setEnrolling] = useState(false);
  const [extractingEmbeddings, setExtractingEmbeddings] = useState(false);

  // Validation
  const nameError = name.trim().length === 0;
  const surnameError = surname.trim().length === 0;
  const emailError = email.trim().length > 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const phoneError = phone.trim().length > 0 && !/^[\d\s\+\-\(\)]{6,20}$/.test(phone);

  const canEnroll = !nameError && !surnameError && !emailError && !phoneError
    && enrollmentSet.length >= 1
    && (enrollmentSet.length === 1 || quickMatch.status === "pass");

  // Add faces to enrollment set
  const addFaces = useCallback((faces: EnrollmentFace[]) => {
    setEnrollmentSet(prev => [...prev, ...faces]);
    setQuickMatch({ status: "idle", minSim: 0, avgSim: 0, outlierIds: [] });
  }, []);

  const removeFace = useCallback((id: string) => {
    setEnrollmentSet(prev => prev.filter(f => f.id !== id));
    setQuickMatch({ status: "idle", minSim: 0, avgSim: 0, outlierIds: [] });
  }, []);

  const clearEnrollmentSet = useCallback(() => {
    enrollmentSet.forEach(f => {
      if (f.thumbnail.startsWith("blob:")) URL.revokeObjectURL(f.thumbnail);
    });
    setEnrollmentSet([]);
    setQuickMatch({ status: "idle", minSim: 0, avgSim: 0, outlierIds: [] });
  }, [enrollmentSet]);

  // Extract embeddings for faces that don't have them yet
  const extractEmbeddings = useCallback(async (faces: EnrollmentFace[]): Promise<EnrollmentFace[]> => {
    const updated = [...faces];
    for (let i = 0; i < updated.length; i++) {
      if (updated[i].embedding) continue;
      const base64 = await blobToBase64(updated[i].blob);
      try {
        const res = await fetch(`${FUNC_URL}/extract-embedding`, {
          method: "POST",
          headers: { "Content-Type": "application/json", apikey: ANON_KEY },
          body: JSON.stringify({ image: base64 }),
        });
        if (!res.ok) throw new Error("Extraction failed");
        const data = await res.json();
        if (data.embedding && Array.isArray(data.embedding)) {
          updated[i] = { ...updated[i], embedding: data.embedding };
        } else if (data.no_face) {
          toast.error(`No face detected in face ${i + 1}`);
        }
      } catch (err) {
        console.error("Embedding extraction error:", err);
      }
    }
    return updated;
  }, []);

  // Quick match validation
  const runQuickMatch = useCallback(async () => {
    if (enrollmentSet.length < 2) {
      setQuickMatch({ status: "pass", minSim: 1, avgSim: 1, outlierIds: [] });
      return;
    }

    setQuickMatch({ status: "running", minSim: 0, avgSim: 0, outlierIds: [] });
    setExtractingEmbeddings(true);

    try {
      // Extract embeddings for any that don't have them
      const withEmbeddings = await extractEmbeddings(enrollmentSet);
      setEnrollmentSet(withEmbeddings);

      const validFaces = withEmbeddings.filter(f => f.embedding !== null);
      if (validFaces.length < 2) {
        setQuickMatch({ status: "fail", minSim: 0, avgSim: 0, outlierIds: [] });
        toast.error("Not enough faces with valid embeddings for comparison");
        return;
      }

      // Compute pairwise similarities
      let minSim = 1;
      let totalSim = 0;
      let pairCount = 0;
      const avgSims: Record<string, number[]> = {};

      for (let i = 0; i < validFaces.length; i++) {
        avgSims[validFaces[i].id] = [];
        for (let j = i + 1; j < validFaces.length; j++) {
          const sim = cosineSimilarity(validFaces[i].embedding!, validFaces[j].embedding!);
          minSim = Math.min(minSim, sim);
          totalSim += sim;
          pairCount++;
          avgSims[validFaces[i].id].push(sim);
          if (!avgSims[validFaces[j].id]) avgSims[validFaces[j].id] = [];
          avgSims[validFaces[j].id].push(sim);
        }
      }

      const avgOverall = pairCount > 0 ? totalSim / pairCount : 0;

      // Find outliers (faces with lowest average similarity)
      const outlierIds: string[] = [];
      for (const [id, sims] of Object.entries(avgSims)) {
        const avg = sims.reduce((a, b) => a + b, 0) / sims.length;
        if (avg < SAME_PERSON_THRESHOLD) outlierIds.push(id);
      }

      const passed = minSim >= SAME_PERSON_THRESHOLD;
      setQuickMatch({
        status: passed ? "pass" : "fail",
        minSim,
        avgSim: avgOverall,
        outlierIds,
      });

      if (!passed) {
        toast.error("Quick match failed — some faces may not be the same person");
      } else {
        toast.success("Quick match passed — all faces verified as same person");
      }
    } catch (err) {
      console.error("Quick match error:", err);
      setQuickMatch({ status: "fail", minSim: 0, avgSim: 0, outlierIds: [] });
    } finally {
      setExtractingEmbeddings(false);
    }
  }, [enrollmentSet, extractEmbeddings]);

  // Final enrollment
  const handleEnroll = useCallback(async () => {
    if (!canEnroll || enrolling) return;
    setEnrolling(true);

    try {
      // 1. Extract all embeddings
      const withEmbeddings = await extractEmbeddings(enrollmentSet);
      const validFaces = withEmbeddings.filter(f => f.embedding !== null);
      if (validFaces.length === 0) {
        toast.error("No valid face embeddings extracted");
        setEnrolling(false);
        return;
      }

      // 2. Choose best thumbnail (highest confidence)
      const bestFace = validFaces.reduce((best, f) => f.confidence > best.confidence ? f : best, validFaces[0]);

      // 3. Create person
      const displayName = `${name.trim()} ${surname.trim()}`;
      const person = await createPerson.mutateAsync({
        display_name: displayName,
        external_id: externalId.trim() || undefined,
        tags: [category],
      });

      // 4. Update additional fields
      await supabase.from("persons").update({
        surname: surname.trim(),
        email: email.trim() || null,
        phone: phone.trim() || null,
        notes: notes.trim() || null,
      }).eq("id", person.id).eq("tenant_id", tenantId);

      // 5. Upload best thumbnail image
      const thumbFile = new File([bestFace.blob], `thumb-${Date.now()}.jpg`, { type: "image/jpeg" });
      await uploadImage.mutateAsync({ personId: person.id, file: thumbFile });

      // 6. Register embeddings via edge function
      for (const face of validFaces) {
        await fetch(`${FUNC_URL}/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json", apikey: ANON_KEY },
          body: JSON.stringify({
            tenant_id: tenantId,
            person_id: person.id,
            embedding: face.embedding,
            model_version: "arcface-v1.0",
          }),
        });
      }

      // 7. Set status to enrolled
      await supabase.from("persons").update({ status: "enrolled" }).eq("id", person.id).eq("tenant_id", tenantId);

      toast.success(`${displayName} enrolled successfully`);
      handleClose();
    } catch (err: any) {
      toast.error(`Enrollment failed: ${err.message}`);
    } finally {
      setEnrolling(false);
    }
  }, [canEnroll, enrolling, enrollmentSet, name, surname, email, phone, notes, category, externalId, tenantId, createPerson, uploadImage, extractEmbeddings]);

  const handleClose = useCallback(() => {
    clearEnrollmentSet();
    setName("");
    setSurname("");
    setEmail("");
    setPhone("");
    setNotes("");
    setCategory("Employee");
    setExternalId("");
    setQuickMatch({ status: "idle", minSim: 0, avgSim: 0, outlierIds: [] });
    onOpenChange(false);
  }, [clearEnrollmentSet, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="bg-card border-border max-w-4xl max-h-[90vh] overflow-y-auto p-0">
        <DialogHeader className="px-6 pt-6 pb-0">
          <DialogTitle className="font-display text-2xl">Create Person</DialogTitle>
        </DialogHeader>

        <div className="px-6 pb-6 space-y-6">
          {/* Person Form */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs tracking-widest uppercase text-muted-foreground">Name *</Label>
              <Input value={name} onChange={e => setName(e.target.value)} placeholder="First name"
                className={nameError && name !== "" ? "border-destructive" : ""} />
              {nameError && name !== "" && <p className="text-xs text-destructive">Name is required</p>}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs tracking-widest uppercase text-muted-foreground">Surname *</Label>
              <Input value={surname} onChange={e => setSurname(e.target.value)} placeholder="Last name"
                className={surnameError && surname !== "" ? "border-destructive" : ""} />
              {surnameError && surname !== "" && <p className="text-xs text-destructive">Surname is required</p>}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs tracking-widest uppercase text-muted-foreground">Email</Label>
              <Input value={email} onChange={e => setEmail(e.target.value)} placeholder="email@example.com" type="email"
                className={emailError ? "border-destructive" : ""} />
              {emailError && <p className="text-xs text-destructive">Invalid email format</p>}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs tracking-widest uppercase text-muted-foreground">Phone</Label>
              <Input value={phone} onChange={e => setPhone(e.target.value)} placeholder="+1 234 567 890"
                className={phoneError ? "border-destructive" : ""} />
              {phoneError && <p className="text-xs text-destructive">Invalid phone format</p>}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs tracking-widest uppercase text-muted-foreground">Category</Label>
              <Select value={category} onValueChange={setCategory}>
                <SelectTrigger className="bg-background border-border"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Employee">Employee</SelectItem>
                  <SelectItem value="VIP">VIP</SelectItem>
                  <SelectItem value="Visitor">Visitor</SelectItem>
                  <SelectItem value="Blacklist">Blacklist</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs tracking-widest uppercase text-muted-foreground">External ID</Label>
              <Input value={externalId} onChange={e => setExternalId(e.target.value)} placeholder="Optional ID" />
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <Label className="text-xs tracking-widest uppercase text-muted-foreground">Notes</Label>
              <Textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes…" rows={2} className="resize-none" />
            </div>
          </div>

          {/* Method Tabs */}
          <Tabs defaultValue="image" className="w-full">
            <TabsList className="w-full grid grid-cols-3">
              <TabsTrigger value="image" className="gap-2"><ImageIcon className="w-4 h-4" />Image</TabsTrigger>
              <TabsTrigger value="camera" className="gap-2"><Camera className="w-4 h-4" />Camera</TabsTrigger>
              <TabsTrigger value="youtube" className="gap-2"><Youtube className="w-4 h-4" />YouTube</TabsTrigger>
            </TabsList>
            <TabsContent value="image">
              <ImageMethodPanel onAddFaces={addFaces} />
            </TabsContent>
            <TabsContent value="camera">
              <CameraMethodPanel onAddFaces={addFaces} />
            </TabsContent>
            <TabsContent value="youtube">
              <YouTubeMethodPanel onAddFaces={addFaces} />
            </TabsContent>
          </Tabs>

          {/* Enrollment Set */}
          {enrollmentSet.length > 0 && (
            <div className="space-y-3 border border-border rounded p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs tracking-widest uppercase text-muted-foreground">
                  Enrollment Set ({enrollmentSet.length} face{enrollmentSet.length !== 1 ? "s" : ""})
                </p>
                <Button variant="ghost" size="sm" onClick={clearEnrollmentSet} className="text-xs h-7 text-destructive hover:text-destructive">
                  <Trash2 className="w-3 h-3 mr-1" /> Clear All
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                {enrollmentSet.map(face => (
                  <div key={face.id} className={`relative group w-20 h-20 rounded overflow-hidden border-2 ${
                    quickMatch.outlierIds.includes(face.id) ? "border-destructive" : "border-border/30"
                  }`}>
                    <img src={face.thumbnail} alt="" className="w-full h-full object-cover" />
                    <button onClick={() => removeFace(face.id)}
                      className="absolute top-0.5 right-0.5 p-0.5 rounded bg-background/80 opacity-0 group-hover:opacity-100 transition-opacity">
                      <X className="w-3 h-3 text-foreground" />
                    </button>
                    {face.embedding && (
                      <div className="absolute bottom-0.5 left-0.5">
                        <CheckCircle className="w-3 h-3 text-[hsl(var(--success))]" />
                      </div>
                    )}
                    {quickMatch.outlierIds.includes(face.id) && (
                      <div className="absolute inset-0 bg-destructive/20 flex items-center justify-center">
                        <AlertCircle className="w-5 h-5 text-destructive" />
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Quick Match */}
              {enrollmentSet.length >= 2 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-3">
                    <Button variant="outline" size="sm" onClick={runQuickMatch}
                      disabled={quickMatch.status === "running" || extractingEmbeddings}
                      className="text-xs h-8">
                      {quickMatch.status === "running" || extractingEmbeddings ? (
                        <><Loader2 className="w-3 h-3 mr-1 animate-spin" /> Validating…</>
                      ) : (
                        <><ShieldCheck className="w-3 h-3 mr-1" /> Run Quick Match</>
                      )}
                    </Button>
                    {quickMatch.status === "pass" && (
                      <span className="flex items-center gap-1 text-xs text-[hsl(var(--success))]">
                        <CheckCircle className="w-3.5 h-3.5" />
                        PASS — min: {quickMatch.minSim.toFixed(3)}, avg: {quickMatch.avgSim.toFixed(3)}
                      </span>
                    )}
                    {quickMatch.status === "fail" && (
                      <span className="flex items-center gap-1 text-xs text-destructive">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        FAIL — min: {quickMatch.minSim.toFixed(3)}, avg: {quickMatch.avgSim.toFixed(3)}
                        {quickMatch.outlierIds.length > 0 && ` (${quickMatch.outlierIds.length} outlier${quickMatch.outlierIds.length > 1 ? "s" : ""} highlighted)`}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Enroll Button */}
          <div className="flex items-center justify-between border-t border-border pt-4">
            <div className="text-xs text-muted-foreground space-y-0.5">
              {enrollmentSet.length === 0 && <p>Add at least 1 face to the enrollment set</p>}
              {(nameError || surnameError) && <p className="text-destructive">Name and surname are required</p>}
              {enrollmentSet.length >= 2 && quickMatch.status !== "pass" && (
                <p className="text-destructive">Run Quick Match to validate multiple faces</p>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={handleClose}>Cancel</Button>
              <Button onClick={handleEnroll} disabled={!canEnroll || enrolling}>
                {enrolling ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" /> Enrolling…</> : "Enroll Person"}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.readAsDataURL(blob);
  });
}
