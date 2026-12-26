/**
 * CreatePersonDialog — Full enrollment modal with 3 methods: Image, Camera, Video.
 * Includes embedding engine status, extraction diagnostics, and post-enrollment verification.
 */
import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ImageIcon, Camera, Video, Loader2, X, AlertCircle, CheckCircle, Trash2, ShieldCheck, ShieldAlert, Cpu, Info } from "lucide-react";
import { toast } from "sonner";
import { useCreatePerson, uploadEnrollmentPhoto, useUpdatePerson, usePersonImages, useDeleteEnrollmentImage } from "@/hooks/useEnrollment";
import { storeFacesAsPhotos } from "@/lib/enrolFaces";
import { useQueryClient } from "@tanstack/react-query";
import { useTenant } from "@/contexts/TenantContext";
import { supabase } from "@/integrations/supabase/client";
import { getAuthHeaders, AuthSessionError } from "@/lib/apiAuth";
import { API_BASE, isOfflineMode } from "@/lib/offlineMode";
import ImageMethodPanel from "./ImageMethodPanel";
import CameraMethodPanel from "./CameraMethodPanel";
import VideoMethodPanel from "./VideoMethodPanel";
import LearnedFaces from "./LearnedFaces";
import DuplicatePersonDialog from "./DuplicatePersonDialog";
import { detailsToFill, fillPersonDetails, findDuplicates, type DuplicateCandidate, type DuplicateDecision } from "@/lib/enrolDuplicates";
import { cosineSimilarity } from "@/lib/faceProcessing";
import { SUPABASE_ANON_KEY, functionUrl } from "@/lib/backend";
import { engineLabel, parseEngineInfo, type EngineInfo } from "@/lib/engineInfo";
import { isCalibration, sameFaceThreshold, type Calibration } from "@/lib/calibration";
import { prepareMaskedFacesSoon } from "@/hooks/useMaskedFaces";

const FUNC_URL = isOfflineMode ? `${API_BASE}/api` : functionUrl("verification-api");
const ANON_KEY = SUPABASE_ANON_KEY;
// Same person, for engines that publish no calibration (raw cosine). An
// engine that does is judged by its own 1:1 gate instead (sameFaceThreshold).
const SAME_PERSON_THRESHOLD = 0.65;

const apiHeaders = async () => isOfflineMode ? { "Content-Type": "application/json" } : getAuthHeaders();

export interface EnrollmentFace {
  id: string;
  thumbnail: string;
  blob: Blob;
  embedding: number[] | null;
  /** The template version of the engine that made `embedding` ("ayonix-frs-003"). */
  modelVersion?: string | null;
  /** The engine's calibration for `embedding`, when it publishes one. */
  calibration?: Calibration | null;
  confidence: number;
  source: "image" | "camera" | "video";
}

interface QuickMatchResult {
  status: "idle" | "running" | "pass" | "fail";
  minSim: number;
  avgSim: number;
  outlierIds: string[];
}

interface EmbeddingEngineStatus {
  status: "checking" | "available" | "unavailable" | "error";
  provider: string;
  hasDetect: boolean;
  hasEmbed: boolean;
  message: string;
  embeddingDim: number | null;
  /** The recognition engine the server runs, when it says. */
  engine: EngineInfo | null;
}

interface EmbeddingVerification {
  selfSimilarity: number;
  dim: number;
  norm: number;
  allFinite: boolean;
  inferenceTimeMs: number;
  passed: boolean;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editPerson?: { id: string; display_name: string; surname?: string; email?: string; phone?: string; notes?: string; tags?: string[]; external_id?: string } | null;
  /** Start from this photo and name (a batch photo enrolled by hand). */
  initialPhoto?: { file: File; name: string; category?: string } | null;
  /** Told who was enrolled, once it is done. */
  onEnrolled?: (person: { id: string; displayName: string }) => void;
}

export default function CreatePersonDialog({ open, onOpenChange, editPerson, initialPhoto, onEnrolled }: Props) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const queryClient = useQueryClient();
  const createPerson = useCreatePerson();
  const updatePerson = useUpdatePerson();
  const deleteEnrollmentImage = useDeleteEnrollmentImage();
  const isEditMode = !!editPerson?.id;

  const rollbackCreatedPerson = useCallback(async (personId: string) => {
    try {
      if (isOfflineMode) {
        await fetch(`${API_BASE}/api/persons/${personId}`, { method: "DELETE" });
      } else {
        await supabase.from("face_embeddings").delete().eq("person_id", personId).eq("tenant_id", tenantId);
        await supabase.from("enrollment_images").delete().eq("person_id", personId).eq("tenant_id", tenantId);
        await supabase.from("persons").delete().eq("id", personId).eq("tenant_id", tenantId);
      }
      queryClient.invalidateQueries({ queryKey: ["persons", tenantId] });
    } catch (rollbackErr) {
      console.error("[Enrollment] rollback failed:", rollbackErr);
    }
  }, [queryClient, tenantId]);

  const initialFiles = useMemo(() => (open && initialPhoto ? [initialPhoto.file] : undefined), [open, initialPhoto]);

  // Load existing images for edit mode
  const { data: existingImages = [] } = usePersonImages(isEditMode ? editPerson!.id : null);

  // Form state
  const [name, setName] = useState("");
  const [surname, setSurname] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [category, setCategory] = useState("Employee");
  const [externalId, setExternalId] = useState("");

  // Sync form state when editPerson changes (e.g. double-click to edit)
  useEffect(() => {
    if (editPerson) {
      setName(editPerson.display_name?.split(" ")[0] || "");
      setSurname(editPerson.surname || editPerson.display_name?.split(" ").slice(1).join(" ") || "");
      setEmail(editPerson.email || "");
      setPhone(editPerson.phone || "");
      setNotes(editPerson.notes || "");
      setCategory(editPerson.tags?.[0] || "Employee");
      setExternalId(editPerson.external_id || "");
    } else {
      // A photo handed in (a batch photo enrolled by hand): its name fills
      // the form, first word then the rest.
      const words = initialPhoto ? initialPhoto.name.trim().split(/\s+/) : [];
      setName(words[0] ?? "");
      setSurname(words.slice(1).join(" "));
      setEmail("");
      setPhone("");
      setNotes("");
      setCategory(initialPhoto?.category || "Employee");
      setExternalId("");
    }
  }, [editPerson, initialPhoto]);

  // Enrollment set
  const [enrollmentSet, setEnrollmentSet] = useState<EnrollmentFace[]>([]);
  const [quickMatch, setQuickMatch] = useState<QuickMatchResult>({ status: "idle", minSim: 0, avgSim: 0, outlierIds: [] });
  const [enrolling, setEnrolling] = useState(false);
  const [extractingEmbeddings, setExtractingEmbeddings] = useState(false);

  // Already enrolled? The people who may be this one, while the user decides.
  const [duplicates, setDuplicates] = useState<{ candidates: DuplicateCandidate[]; faceChecked: boolean } | null>(null);
  const decideRef = useRef<((d: DuplicateDecision) => void) | null>(null);
  const askAboutDuplicates = useCallback(
    (candidates: DuplicateCandidate[], faceChecked: boolean) =>
      new Promise<DuplicateDecision>((resolve) => {
        decideRef.current = resolve;
        setDuplicates({ candidates, faceChecked });
      }),
    [],
  );
  const decideDuplicates = useCallback((decision: DuplicateDecision) => {
    const resolve = decideRef.current;
    decideRef.current = null;
    setDuplicates(null);
    resolve?.(decision);
  }, []);
  // Closing the enrolment dialog while asking: cancelled.
  useEffect(() => {
    if (!open && decideRef.current) decideDuplicates({ action: "cancel" });
  }, [open, decideDuplicates]);

  // Embedding engine status
  const [engineStatus, setEngineStatus] = useState<EmbeddingEngineStatus>({
    status: "checking", provider: "", hasDetect: false, hasEmbed: false, message: "", embeddingDim: null, engine: null,
  });

  // Post-enrollment verification
  const [verification, setVerification] = useState<EmbeddingVerification | null>(null);
  const [extractionError, setExtractionError] = useState<string | null>(null);

  // Check embedding engine on mount
  useEffect(() => {
    if (!open) return;
    (async () => {
      try {
        if (isOfflineMode) {
          const res = await fetch(`${API_BASE}/api/health`);
          if (!res.ok) {
            const txt = await res.text().catch(() => "");
            throw new Error(`Status check failed: ${res.status} ${txt.slice(0, 80)}`);
          }
          const ctype = res.headers.get("content-type") || "";
          if (!ctype.includes("application/json")) {
            throw new Error("Offline server unreachable (proxy returned non-JSON). Check nginx /api/ proxy and inference server.");
          }
          const data = await res.json();
          const engine = parseEngineInfo(data.recognition);
          setEngineStatus({
            status: data.status === "ok" ? "available" : "error",
            provider: "fastapi",
            hasDetect: true,
            hasEmbed: true,
            message: data.status === "ok" ? "Local offline inference server" : (data.detail || "Offline server unavailable"),
            embeddingDim: engine?.dim ?? 512,
            engine,
          });
          return;
        }
        const res = await fetch(`${FUNC_URL}/provider-status`, {
          headers: { apikey: ANON_KEY },
        });
        if (!res.ok) throw new Error(`Status check failed: ${res.status}`);
        const data = await res.json();
        const engine = parseEngineInfo(data.engine);
        setEngineStatus({
          status: data.provider === "disabled" ? "unavailable" : "available",
          provider: data.provider || "unknown",
          hasDetect: data.has_detect || false,
          hasEmbed: data.has_embed || false,
          message: data.message || "",
          // The engine's own length when it says; 512 is what the others make.
          embeddingDim: engine?.dim ?? 512,
          engine,
        });
      } catch (err: any) {
        setEngineStatus({
          status: "error", provider: "unknown", hasDetect: false, hasEmbed: false,
          message: err.message, embeddingDim: null, engine: null,
        });
      }
    })();
  }, [open]);

  // Validation
  const nameError = name.trim().length === 0;
  const surnameError = surname.trim().length === 0;
  const emailError = email.trim().length > 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const phoneError = phone.trim().length > 0 && !/^[\d\s\+\-\(\)]{6,20}$/.test(phone);

  const canEnroll = !nameError && !surnameError && !emailError && !phoneError
    && enrollmentSet.length >= 1
    && (enrollmentSet.length === 1 || quickMatch.status === "pass")
    && engineStatus.status === "available";

  const addFaces = useCallback((faces: EnrollmentFace[]) => {
    setEnrollmentSet(prev => [...prev, ...faces]);
    setQuickMatch({ status: "idle", minSim: 0, avgSim: 0, outlierIds: [] });
    setVerification(null);
    setExtractionError(null);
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
    setVerification(null);
    setExtractionError(null);
  }, [enrollmentSet]);

  /**
   * Preprocess face crop for ArcFace: ensure minimum size only.
   * Face crops from detection already include generous padding (50%),
   * so we must NOT add artificial padding which corrupts embeddings.
   */
  const preprocessFaceCrop = useCallback(async (blob: Blob): Promise<Blob> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const minSize = 112;
        // If already large enough, return as-is
        if (img.naturalWidth >= minSize && img.naturalHeight >= minSize) {
          resolve(blob);
          URL.revokeObjectURL(img.src);
          return;
        }

        // Only upscale small crops to minimum size, no artificial padding
        const scale = Math.max(minSize / img.naturalWidth, minSize / img.naturalHeight);
        const w = Math.round(img.naturalWidth * scale);
        const h = Math.round(img.naturalHeight * scale);

        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0, w, h);

        canvas.toBlob(b => {
          URL.revokeObjectURL(img.src);
          if (b) resolve(b);
          else reject(new Error("Failed to create preprocessed blob"));
        }, "image/jpeg", 0.95);
      };
      img.onerror = () => reject(new Error("Failed to load face crop"));
      img.src = URL.createObjectURL(blob);
    });
  }, []);

  /**
   * Extract embedding for a single face via the backend.
   * Returns the embedding array or null with detailed error info.
   */
  const extractSingleEmbedding = useCallback(async (blob: Blob, faceIndex: number): Promise<{
    embedding: number[] | null;
    modelVersion?: string | null;
    calibration?: Calibration | null;
    error: string | null;
    inferenceTimeMs: number;
  }> => {
    const versionOf = (d: { model_version?: unknown }) => (typeof d.model_version === "string" ? d.model_version : null);
    const calibrationOf = (d: { calibration?: unknown }) => (isCalibration(d.calibration) ? d.calibration : null);
    const t0 = performance.now();

    try {
      // Preprocess the crop
      const processedBlob = await preprocessFaceCrop(blob);
      const base64 = await blobToBase64(processedBlob);

      const res = await fetch(`${FUNC_URL}/extract-embedding`, {
        method: "POST",
        headers: await apiHeaders(),
        body: JSON.stringify({ image: base64, closeup_retry: true }),
      });

      const elapsed = performance.now() - t0;

      if (!res.ok) {
        const text = await res.text();
        return { embedding: null, error: `Backend error (${res.status}): ${text}`, inferenceTimeMs: elapsed };
      }

      const data = await res.json();

      if (data.no_face) {
        // Retry with original (unpadded) crop
        console.warn(`[Embedding] Face ${faceIndex + 1}: no face found in the padded crop, retrying with original…`);
        const origBase64 = await blobToBase64(blob);
        const retryRes = await fetch(`${FUNC_URL}/extract-embedding`, {
          method: "POST",
          headers: await apiHeaders(),
          body: JSON.stringify({ image: origBase64, closeup_retry: true }),
        });
        const retryElapsed = performance.now() - t0;
        if (retryRes.ok) {
          const retryData = await retryRes.json();
          if (retryData.embedding && Array.isArray(retryData.embedding)) {
            return { embedding: retryData.embedding, modelVersion: versionOf(retryData), calibration: calibrationOf(retryData), error: null, inferenceTimeMs: retryElapsed };
          }
        }
        return { embedding: null, error: `No face detected in crop ${faceIndex + 1} (tried padded + original)`, inferenceTimeMs: retryElapsed };
      }

      if (!data.embedding || !Array.isArray(data.embedding)) {
        return { embedding: null, error: `Invalid response shape for face ${faceIndex + 1}`, inferenceTimeMs: elapsed };
      }

      // Validate embedding
      const emb = data.embedding as number[];
      const expectedDim = engineStatus.embeddingDim || 512;

      if (emb.length !== expectedDim && emb.length > 0) {
        console.warn(`[Embedding] Unexpected dim: got ${emb.length}, expected ${expectedDim}. Using actual.`);
      }

      const hasNaN = emb.some(v => !isFinite(v));
      if (hasNaN) {
        return { embedding: null, error: `Embedding contains NaN/Infinity values for face ${faceIndex + 1}`, inferenceTimeMs: elapsed };
      }

      const norm = Math.sqrt(emb.reduce((s, v) => s + v * v, 0));
      if (norm === 0) {
        return { embedding: null, error: `Embedding is all zeros for face ${faceIndex + 1}`, inferenceTimeMs: elapsed };
      }

      // L2-normalize
      const normalized = emb.map(v => v / norm);
      return { embedding: normalized, modelVersion: versionOf(data), calibration: calibrationOf(data), error: null, inferenceTimeMs: elapsed };
    } catch (err: any) {
      return { embedding: null, error: err.message, inferenceTimeMs: performance.now() - t0 };
    }
  }, [engineStatus.embeddingDim, preprocessFaceCrop]);

  // Extract embeddings for all faces
  const extractEmbeddings = useCallback(async (faces: EnrollmentFace[]): Promise<EnrollmentFace[]> => {
    const updated = [...faces];
    const errors: string[] = [];

    for (let i = 0; i < updated.length; i++) {
      if (updated[i].embedding) continue;
      const result = await extractSingleEmbedding(updated[i].blob, i);
      if (result.embedding) {
        updated[i] = { ...updated[i], embedding: result.embedding, modelVersion: result.modelVersion ?? null, calibration: result.calibration ?? null };
      } else {
        errors.push(result.error || `Unknown error for face ${i + 1}`);
      }
    }

    if (errors.length > 0) {
      setExtractionError(errors.join("; "));
    } else {
      setExtractionError(null);
    }

    return updated;
  }, [extractSingleEmbedding]);

  // Quick match validation
  const runQuickMatch = useCallback(async () => {
    if (enrollmentSet.length < 2) {
      setQuickMatch({ status: "pass", minSim: 1, avgSim: 1, outlierIds: [] });
      return;
    }

    setQuickMatch({ status: "running", minSim: 0, avgSim: 0, outlierIds: [] });
    setExtractingEmbeddings(true);

    try {
      const withEmbeddings = await extractEmbeddings(enrollmentSet);
      setEnrollmentSet(withEmbeddings);

      const validFaces = withEmbeddings.filter(f => f.embedding !== null);
      // The engine's own 1:1 gate when it has one: its genuine pairs score
      // 0.4-0.7, so the raw 0.65 tuned for the interim engine refused many.
      const sameThreshold = sameFaceThreshold(validFaces.map(f => f.calibration), SAME_PERSON_THRESHOLD);
      if (validFaces.length < 2) {
        setQuickMatch({ status: "fail", minSim: 0, avgSim: 0, outlierIds: [] });
        toast.error("Not enough faces with valid embeddings for comparison");
        return;
      }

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
      const outlierIds: string[] = [];
      for (const [id, sims] of Object.entries(avgSims)) {
        const avg = sims.reduce((a, b) => a + b, 0) / sims.length;
        if (avg < sameThreshold) outlierIds.push(id);
      }

      const passed = minSim >= sameThreshold;
      setQuickMatch({ status: passed ? "pass" : "fail", minSim, avgSim: avgOverall, outlierIds });

      if (!passed) toast.error("Quick match failed — some faces may not be the same person");
      else toast.success("Quick match passed — all faces verified as same person");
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
    setVerification(null);
    setExtractionError(null);
    let createdPersonId: string | null = null;

    try {
      const t0 = performance.now();

      // 1. Extract all embeddings
      const withEmbeddings = await extractEmbeddings(enrollmentSet);
      setEnrollmentSet(withEmbeddings);
      const validFaces = withEmbeddings.filter(f => f.embedding !== null);

      if (validFaces.length === 0) {
        const errorDetail = extractionError || "No valid face embeddings extracted. Check the embedding engine status above.";
        toast.error(errorDetail);
        setEnrolling(false);
        return;
      }

      // 2. Run post-extraction verification
      const firstEmb = validFaces[0].embedding!;
      const selfSim = cosineSimilarity(firstEmb, firstEmb);
      const norm = Math.sqrt(firstEmb.reduce((s, v) => s + v * v, 0));
      const allFinite = firstEmb.every(v => isFinite(v));
      const inferenceTime = performance.now() - t0;

      const verResult: EmbeddingVerification = {
        selfSimilarity: selfSim,
        dim: firstEmb.length,
        norm,
        allFinite,
        inferenceTimeMs: Math.round(inferenceTime),
        passed: selfSim >= 0.999 && allFinite && norm > 0.9,
      };
      setVerification(verResult);

      if (!verResult.passed) {
        toast.error(`Embedding verification failed: self-similarity=${selfSim.toFixed(4)}, norm=${norm.toFixed(4)}, finite=${allFinite}`);
        setEnrolling(false);
        return;
      }

      // 3. Choose best thumbnail
      const bestFace = validFaces.reduce((best, f) => f.confidence > best.confidence ? f : best, validFaces[0]);

      const displayName = `${name.trim()} ${surname.trim()}`;
      let personId: string;

      // 4. A new person: are they enrolled already? Their face (the best few)
      // and their name are looked for; if someone matches, the user chooses:
      // add these photos to that record, enroll a new person, or go back.
      let mergeInto: DuplicateCandidate | null = null;
      if (!isEditMode) {
        const probes = [bestFace, ...validFaces.filter((f) => f !== bestFace)]
          .slice(0, 3)
          .map((f) => ({ embedding: f.embedding!, calibration: f.calibration ?? null }));
        const found = await findDuplicates({
          tenantId,
          displayName,
          probes,
          threshold: sameFaceThreshold(validFaces.map((f) => f.calibration), SAME_PERSON_THRESHOLD),
          funcUrl: FUNC_URL,
          headers: await apiHeaders(),
          offline: isOfflineMode,
        });
        if (found.candidates.length > 0) {
          const decision = await askAboutDuplicates(found.candidates, found.faceChecked);
          if (decision.action === "cancel") return;
          if (decision.action === "merge") {
            mergeInto = found.candidates.find((c) => c.personId === decision.personId) ?? null;
          }
        }
      }

      if (mergeInto) {
        // Merged: the photos go to that record; its name and category stay,
        // and only the details it lacks are filled in from the form.
        personId = mergeInto.personId;
        await fillPersonDetails(
          personId,
          tenantId,
          detailsToFill(mergeInto, { email, phone, notes, externalId }),
          isOfflineMode,
        );
      } else if (isEditMode) {
        // Edit mode: update existing person
        personId = editPerson!.id;
        await updatePerson.mutateAsync({
          id: personId,
          display_name: displayName,
          surname: surname.trim(),
          email: email.trim() || null,
          phone: phone.trim() || null,
          notes: notes.trim() || null,
          external_id: externalId.trim() || null,
          tags: [category as "Employee" | "VIP" | "Visitor" | "Blacklist"],
        });
      } else {
        // Create mode — save all fields in one call
        const person = await createPerson.mutateAsync({
          display_name: displayName,
          surname: surname.trim(),
          email: email.trim() || null,
          phone: phone.trim() || null,
          notes: notes.trim() || null,
          external_id: externalId.trim() || undefined,
          tags: [category],
        });
        personId = person.id;
        createdPersonId = person.id;
      }

      // 6. Store each face as a photo, its template linked to it (see storeFacesAsPhotos).
      await storeFacesAsPhotos(
        validFaces,
        bestFace,
        (file) => uploadEnrollmentPhoto(tenantId, personId, file),
        async (face, photoId) => {
          const regRes = await fetch(`${FUNC_URL}/register`, {
            method: "POST",
            headers: await apiHeaders(),
            body: JSON.stringify({
              tenant_id: isOfflineMode ? "default" : tenantId,
              person_id: personId,
              embedding: face.embedding,
              // The engine's own version; left out, the server records its default.
              model_version: face.modelVersion ?? engineStatus.engine?.modelVersion ?? undefined,
              enrollment_image_id: photoId,
            }),
          });
          if (!regRes.ok) {
            const errText = await regRes.text();
            throw new Error(`Embedding registration failed: ${errText}`);
          }
        },
      );
      queryClient.invalidateQueries({ queryKey: ["enrollment-images", tenantId, personId] });
      // The new photos' masked and visor-cut versions, for faces in a mask (in the background).
      prepareMaskedFacesSoon(tenantId, validFaces.length);

      // 8. Verify round-trip: read back the embedding from DB
      if (!isOfflineMode) {
        const { data: savedEmbeddings } = await supabase
          .from("face_embeddings")
          .select("embedding")
          .eq("person_id", personId)
          .eq("tenant_id", tenantId)
          .limit(1)
          .single();

        if (savedEmbeddings?.embedding) {
          const roundTripSim = cosineSimilarity(firstEmb, savedEmbeddings.embedding);
          if (roundTripSim < 0.999) {
            console.warn(`[Enrollment] Round-trip similarity: ${roundTripSim.toFixed(4)} — possible serialization issue`);
          } else {
            console.log(`[Enrollment] Round-trip verification PASS: similarity=${roundTripSim.toFixed(4)}`);
          }
        }
      }

      // 9. Set status to enrolled and invalidate cache
      if (isOfflineMode) {
        const statusRes = await fetch(`${API_BASE}/api/persons/${personId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tenant_id: "default", status: "enrolled" }),
        });
        const statusData = await statusRes.json().catch(() => ({}));
        if (!statusRes.ok) throw new Error(statusData.detail || statusData.error || `Status update failed (${statusRes.status})`);
      } else {
        await supabase.from("persons").update({ status: "enrolled" }).eq("id", personId).eq("tenant_id", tenantId);
      }
      queryClient.invalidateQueries({ queryKey: ["persons", tenantId] });

      if (mergeInto) {
        toast.success(`Added ${validFaces.length} photo${validFaces.length === 1 ? "" : "s"} to ${mergeInto.displayName}`);
        queryClient.invalidateQueries({ queryKey: ["person-thumbnail", tenantId, personId] });
        onEnrolled?.({ id: personId, displayName: mergeInto.displayName });
      } else {
        toast.success(`${displayName} enrolled successfully with ${validFaces.length} embedding(s)`);
        onEnrolled?.({ id: personId, displayName });
      }
      handleClose();
    } catch (err: any) {
      if (createdPersonId) {
        await rollbackCreatedPerson(createdPersonId);
      }
      toast.error(`Enrollment failed: ${err.message}`);
    } finally {
      setEnrolling(false);
    }
  }, [canEnroll, enrolling, enrollmentSet, name, surname, email, phone, notes, category, externalId, tenantId, createPerson, updatePerson, extractEmbeddings, extractionError, engineStatus.engine, isEditMode, editPerson, queryClient, rollbackCreatedPerson, onEnrolled, askAboutDuplicates]);

  // Handle edit-mode profile-only save (no new faces)
  const handleSaveProfile = useCallback(async () => {
    if (!isEditMode || !editPerson) return;
    try {
      const displayName = `${name.trim()} ${surname.trim()}`;
      await updatePerson.mutateAsync({
        id: editPerson.id,
        display_name: displayName,
        surname: surname.trim(),
        email: email.trim() || null,
        phone: phone.trim() || null,
        notes: notes.trim() || null,
        external_id: externalId.trim() || null,
        tags: [category as "Employee" | "VIP" | "Visitor" | "Blacklist"],
      });
      handleClose();
    } catch (err: any) {
      toast.error(`Update failed: ${err.message}`);
    }
  }, [isEditMode, editPerson, name, surname, email, phone, notes, category, externalId, updatePerson]);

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
    setVerification(null);
    setExtractionError(null);
    onOpenChange(false);
  }, [clearEnrollmentSet, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="bg-card border-border max-w-4xl max-h-[90vh] overflow-y-auto p-0">
        <DialogHeader className="px-6 pt-6 pb-0">
          <DialogTitle className="font-display text-2xl">{isEditMode ? "Edit Person" : "Create Person"}</DialogTitle>
        </DialogHeader>

        <div className="px-6 pb-6 space-y-6">
          {/* Embedding Engine Status */}
          <div className="flex items-center justify-between flex-wrap gap-2 text-xs text-muted-foreground bg-muted/30 rounded px-3 py-2">
            <div className="flex items-center gap-2 flex-wrap">
              <Cpu className="w-3.5 h-3.5 text-muted-foreground/60" />
              <span className="font-semibold text-foreground/80">Embedding Engine:</span>
              {engineStatus.status === "checking" && (
                <span className="flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> Checking…</span>
              )}
              {engineStatus.status === "available" && (
                <>
                  <span className="text-emerald-500 flex items-center gap-1"><CheckCircle className="w-3 h-3" /> {engineLabel(engineStatus.engine, engineStatus.provider)}</span>
                  <span className="text-muted-foreground/60">|</span>
                  <span>{engineStatus.engine?.modelVersion ? `${engineStatus.engine.modelVersion} ` : ""}({engineStatus.embeddingDim || "?"}d)</span>
                  <span className="text-muted-foreground/60">|</span>
                  <span>Detect: {engineStatus.hasDetect ? "✅" : "❌"}</span>
                  <span>Embed: {engineStatus.hasEmbed ? "✅" : "❌"}</span>
                </>
              )}
              {engineStatus.status === "unavailable" && (
                <span className="text-destructive flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" /> Not configured
                </span>
              )}
              {engineStatus.status === "error" && (
                <span className="text-destructive flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" /> Error: {engineStatus.message}
                </span>
              )}
            </div>
            {engineStatus.embeddingDim && (
              <span className="text-10 text-muted-foreground/60">Embedding size: {engineStatus.embeddingDim}</span>
            )}
          </div>

          {engineStatus.status === "unavailable" && (
            <div className="flex items-start gap-2 text-xs text-destructive p-3 bg-destructive/10 rounded border border-destructive/30">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Embedding engine not configured</p>
                <p className="text-destructive/70 mt-1">{engineStatus.message}</p>
                <p className="text-destructive/70">Enrollment is blocked until the backend is configured.</p>
              </div>
            </div>
          )}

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
              <TabsTrigger value="video" className="gap-2"><Video className="w-4 h-4" />Video</TabsTrigger>
            </TabsList>
            <TabsContent value="image">
              <ImageMethodPanel onAddFaces={addFaces} initialFiles={initialFiles} />
            </TabsContent>
            <TabsContent value="camera">
              <CameraMethodPanel onAddFaces={addFaces} />
            </TabsContent>
            <TabsContent value="video">
              <VideoMethodPanel onAddFaces={addFaces} />
            </TabsContent>
          </Tabs>

          {/* Existing Enrollment Images (edit mode) */}
          {isEditMode && existingImages.length > 0 && (
            <div className="space-y-2 border border-border rounded p-4">
              <p className="text-xs tracking-widest uppercase text-muted-foreground">Existing Enrollment Media ({existingImages.length})</p>
              <p className="text-xs text-muted-foreground">
                Removing a photo also removes the face template made from it, so this person is no longer recognised from that face.
              </p>
              <div className="flex flex-wrap gap-2">
                {existingImages.map((img, i) => (
                  <div key={img.id} className="relative group w-20 h-20 rounded overflow-hidden border border-border/30">
                    <img src={img.image_url} alt="" className="w-full h-full object-cover" />
                    <button onClick={() => deleteEnrollmentImage.mutate({ id: img.id, personId: editPerson!.id, imageUrl: img.image_url })}
                      aria-label={`Remove photo ${i + 1} and its face template`}
                      title="Remove this photo and its face template"
                      className="absolute top-0.5 right-0.5 p-0.5 rounded bg-background/80 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity">
                      <X className="w-3 h-3 text-destructive" />
                    </button>
                    <span className="absolute bottom-0 left-0 right-0 text-8 text-center bg-background/70 text-muted-foreground">{img.source}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Camera faces the person's templates learned (edit mode, server consoles) */}
          {isEditMode && !isOfflineMode && (
            <LearnedFaces personId={editPerson!.id} name={[name, surname].filter(Boolean).join(" ") || editPerson!.display_name} />
          )}

          {/* Extraction Error */}
          {extractionError && (
            <div className="flex items-start gap-2 text-xs text-destructive p-3 bg-destructive/10 rounded border border-destructive/20">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Embedding extraction issue</p>
                <p className="text-destructive/70 mt-1">{extractionError}</p>
              </div>
            </div>
          )}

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
                        <CheckCircle className="w-3 h-3 text-emerald-500" />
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
                      <span className="flex items-center gap-1 text-xs text-emerald-500">
                        <CheckCircle className="w-3.5 h-3.5" />
                        PASS — min: {quickMatch.minSim.toFixed(3)}, avg: {quickMatch.avgSim.toFixed(3)}
                      </span>
                    )}
                    {quickMatch.status === "fail" && (
                      <span className="flex items-center gap-1 text-xs text-destructive">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        FAIL — min: {quickMatch.minSim.toFixed(3)}, avg: {quickMatch.avgSim.toFixed(3)}
                        {quickMatch.outlierIds.length > 0 && ` (${quickMatch.outlierIds.length} outlier${quickMatch.outlierIds.length > 1 ? "s" : ""})`}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Embedding Verification Panel */}
          {verification && (
            <div className="border border-border rounded p-3 bg-muted/20 space-y-1 text-xs font-mono">
              <p className="text-xs font-sans font-medium text-foreground flex items-center gap-1 mb-2">
                <Info className="w-3 h-3" /> Embedding Verification
              </p>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-muted-foreground">
                <span>Self-similarity:</span>
                <span className={verification.selfSimilarity >= 0.999 ? "text-emerald-500" : "text-destructive"}>
                  {verification.selfSimilarity.toFixed(6)} {verification.selfSimilarity >= 0.999 ? "✅ PASS" : "❌ FAIL"}
                </span>
                <span>Dimension:</span>
                <span className="text-foreground">{verification.dim}</span>
                <span>L2 norm:</span>
                <span className={verification.norm > 0.9 ? "text-foreground" : "text-destructive"}>
                  {verification.norm.toFixed(4)}
                </span>
                <span>All finite:</span>
                <span className={verification.allFinite ? "text-emerald-500" : "text-destructive"}>
                  {verification.allFinite ? "✅ Yes" : "❌ No"}
                </span>
                <span>Inference time:</span>
                <span className="text-foreground">{verification.inferenceTimeMs} ms</span>
                <span>Overall:</span>
                <span className={verification.passed ? "text-emerald-500 font-bold" : "text-destructive font-bold"}>
                  {verification.passed ? "✅ PASS" : "❌ FAIL — enrollment blocked"}
                </span>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center justify-between border-t border-border pt-4">
            <div className="text-xs text-muted-foreground space-y-0.5">
              {!isEditMode && enrollmentSet.length === 0 && <p>Add at least 1 face to the enrollment set</p>}
              {(nameError || surnameError) && <p className="text-destructive">Name and surname are required</p>}
              {enrollmentSet.length >= 2 && quickMatch.status !== "pass" && (
                <p className="text-destructive">Run Quick Match to validate multiple faces</p>
              )}
              {enrollmentSet.length > 0 && engineStatus.status !== "available" && (
                <p className="text-destructive">Embedding engine not available — enrollment blocked</p>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={handleClose}>Cancel</Button>
              {isEditMode && enrollmentSet.length === 0 && (
                <Button onClick={handleSaveProfile} disabled={nameError || surnameError}>
                  Save Profile
                </Button>
              )}
              {(enrollmentSet.length > 0 || !isEditMode) && (
                <Button onClick={handleEnroll} disabled={!canEnroll || enrolling}>
                  {enrolling ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" /> Enrolling…</> : isEditMode ? "Update & Re-enroll" : "Enroll Person"}
                </Button>
              )}
            </div>
          </div>
        </div>

        <DuplicatePersonDialog
          candidates={duplicates?.candidates ?? null}
          faceChecked={duplicates?.faceChecked ?? true}
          newName={`${name.trim()} ${surname.trim()}`.trim()}
          onDecide={decideDuplicates}
        />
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
