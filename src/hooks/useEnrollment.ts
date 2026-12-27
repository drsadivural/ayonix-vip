import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { readAllRows, type RowsPage } from "@/lib/readAllRows";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { toast } from "sonner";
import { resolveEnrollmentImageUrl } from "@/lib/enrollmentImages";
import { getAuthHeaders } from "@/lib/apiAuth";
import { safeUUID } from "@/lib/uuid";
import { API_BASE, isOfflineMode } from "@/lib/offlineMode";
import { SUPABASE_ANON_KEY, SUPABASE_URL, functionUrl } from "@/lib/backend";

const FUNC_URL = functionUrl("verification-api");
const ANON_KEY = SUPABASE_ANON_KEY;

const activeTenantId = (tenantId: string) => isOfflineMode ? "default" : tenantId;
const parseTags = (tags: unknown): string[] => {
  if (Array.isArray(tags)) return tags as string[];
  if (typeof tags === "string") {
    try { return JSON.parse(tags); } catch { return tags ? [tags] : []; }
  }
  return [];
};

export interface PersonRow {
  id: string;
  tenant_id: string;
  display_name: string;
  surname: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  external_id: string | null;
  tags: string[];
  status: string;
  created_at: string;
  updated_at: string;
  /** 'pending' | 'approved' | 'rejected'; absent on a server from before approval. */
  approval?: string | null;
  /** Cameras stop looking for the person at this moment. */
  valid_until?: string | null;
  /** The company's own fields (person_fields), by key. */
  metadata?: Record<string, unknown> | null;
}

export interface EnrollmentImageRow {
  id: string;
  tenant_id: string;
  person_id: string;
  source: "UPLOAD" | "CAMERA_CAPTURE";
  camera_id: string | null;
  image_url: string;
  quality_score: number;
  created_at: string;
}

export function usePersons() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["persons", tenantId],
    queryFn: async () => {
      if (isOfflineMode) {
        const res = await fetch(`${API_BASE}/api/persons?tenant_id=default`);
        const data = await res.json().catch(() => []);
        if (!res.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
        return (Array.isArray(data) ? data : []).map((p: any) => ({
          ...p,
          tags: parseTags(p.tags),
          status: p.status === "active" ? "enrolled" : (p.status || "enrolled"),
        })) as PersonRow[];
      }
      // All of them: the server returns at most 1000 rows a request.
      const rows = await readAllRows<PersonRow>((from, to) =>
        supabase
          .from("persons")
          .select("*", { count: "exact" })
          .eq("tenant_id", tenantId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to) as unknown as PromiseLike<RowsPage<PersonRow>>,
      );
      // A person added while the pages were read can appear twice.
      const seen = new Set<string>();
      return rows.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
    },
    enabled: isOfflineMode || !!tenantId,
  });
}

export function usePersonImages(personId: string | null) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["enrollment-images", tenantId, personId],
    queryFn: async () => {
      if (isOfflineMode) {
        const params = new URLSearchParams({ tenant_id: "default", person_id: personId! });
        const res = await fetch(`${API_BASE}/api/enrollment-images?${params}`);
        const rows = await res.json().catch(() => []);
        if (!res.ok) throw new Error(rows.detail || rows.error || `HTTP ${res.status}`);
        return (Array.isArray(rows) ? rows : []).map((img: any) => ({
          id: img.id,
          tenant_id: img.tenant_id,
          person_id: img.person_id,
          source: img.source || "UPLOAD",
          camera_id: null,
          image_url: img.image_url || `${API_BASE}/api/enrollment-images/${img.id}/file`,
          quality_score: img.quality_score || 100,
          created_at: img.created_at,
        })) as EnrollmentImageRow[];
      }
      const { data, error } = await supabase
        .from("enrollment_images")
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("person_id", personId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      const images = (data ?? []) as EnrollmentImageRow[];

      // Resolve all image URLs (handles legacy public URLs + storage paths)
      const resolved = await Promise.all(
        images.map(async (img) => {
          const signedUrl = await resolveEnrollmentImageUrl(img.image_url);
          return { ...img, image_url: signedUrl ?? img.image_url };
        })
      );
      return resolved;
    },
    enabled: (isOfflineMode || !!tenantId) && !!personId,
  });
}

export function useCreatePerson() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (person: {
      display_name: string;
      surname?: string;
      email?: string | null;
      phone?: string | null;
      notes?: string | null;
      external_id?: string;
      tags?: string[];
    }) => {
      if (isOfflineMode) {
        const res = await fetch(`${API_BASE}/api/persons`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenant_id: activeTenantId(tenantId),
            display_name: person.display_name,
            surname: person.surname || "",
            email: person.email || null,
            phone: person.phone || null,
            notes: person.notes || null,
            external_id: person.external_id || null,
            tags: person.tags || [],
            status: "pending",
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
        return { ...data, tags: parseTags(data.tags) } as PersonRow;
      }
      const { data, error } = await supabase
        .from("persons")
        .insert([{
          tenant_id: tenantId,
          display_name: person.display_name,
          surname: person.surname || "",
          email: person.email || null,
          phone: person.phone || null,
          notes: person.notes || null,
          external_id: person.external_id || null,
          tags: (person.tags || []) as ("Employee" | "VIP" | "Visitor" | "Blacklist")[],
          status: "pending",
        }])
        .select()
        .single();
      if (error) throw error;
      return data as PersonRow;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      toast.success("Person created");
    },
    onError: (err: Error) => {
      toast.error(`Failed to create person: ${err.message}`);
    },
  });
}

/**
 * Store an enrolment photo of a person: the file, and its row. The row (with
 * its id, which a template made from this photo is registered with) is
 * returned. No toast: callers that store several say so once.
 */
export async function uploadEnrollmentPhoto(tenantId: string, personId: string, file: File): Promise<EnrollmentImageRow> {
  const ext = file.name.split(".").pop() || "jpg";
  const path = `${tenantId}/${personId}/${safeUUID()}.${ext}`;

  if (isOfflineMode) {
    const form = new FormData();
    form.append("image", file, file.name || `enrollment.${ext}`);
    form.append("tenant_id", activeTenantId(tenantId));
    form.append("person_id", personId);
    form.append("image_path", path);
    const res = await fetch(`${API_BASE}/api/enrollment-images`, {
      method: "POST",
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
    return data as EnrollmentImageRow;
  }

  const { error: uploadError } = await supabase.storage
    .from("enrollment-images")
    .upload(path, file, { contentType: file.type });
  if (uploadError) throw uploadError;

  // Simple quality score based on file size (placeholder)
  const qualityScore = Math.min(100, Math.round((file.size / 500000) * 80 + 20));

  // Store the storage path (not a public URL) so we use signed URLs for access
  const { data, error } = await supabase
    .from("enrollment_images")
    .insert({
      tenant_id: tenantId,
      person_id: personId,
      source: "UPLOAD",
      image_url: path,
      quality_score: qualityScore,
    })
    .select()
    .single();
  if (error) throw error;
  return data as EnrollmentImageRow;
}

export function useUploadEnrollmentImage() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: (params: { personId: string; file: File }) => uploadEnrollmentPhoto(tenantId, params.personId, params.file),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["enrollment-images", tenantId, vars.personId] });
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      toast.success("Image uploaded");
    },
    onError: (err: Error) => {
      toast.error(`Upload failed: ${err.message}`);
    },
  });
}

/**
 * Remove an enrolment photo. The face template made from it goes with it (the
 * database link cascades; the on-prem server deletes it too), so the person
 * is no longer recognised from that face.
 */
export function useDeleteEnrollmentImage() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (params: { id: string; personId: string; imageUrl: string }): Promise<{ templatesRemoved: number; templatesLeft: number | null }> => {
      if (isOfflineMode) {
        const res = await fetch(`${API_BASE}/api/enrollment-images/${params.id}`, { method: "DELETE" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
        return { templatesRemoved: Number(data.templates_removed ?? 0), templatesLeft: null };
      }
      const { count: linked } = await supabase
        .from("face_embeddings")
        .select("id", { count: "exact", head: true })
        .eq("enrollment_image_id", params.id)
        .eq("tenant_id", tenantId);

      // Delete from storage — imageUrl is now a storage path
      const storagePath = params.imageUrl;
      if (storagePath && !storagePath.startsWith("http")) {
        await supabase.storage.from("enrollment-images").remove([storagePath]);
      } else if (storagePath) {
        // Legacy: extract path from full URL
        const bucketBase = `${SUPABASE_URL}/storage/v1/object/public/enrollment-images/`;
        const extracted = storagePath.replace(bucketBase, "");
        if (extracted !== storagePath) {
          await supabase.storage.from("enrollment-images").remove([extracted]);
        }
      }

      const { error } = await supabase
        .from("enrollment_images")
        .delete()
        .eq("id", params.id)
        .eq("tenant_id", tenantId);
      if (error) throw error;

      const { count: left } = await supabase
        .from("face_embeddings")
        .select("id", { count: "exact", head: true })
        .eq("person_id", params.personId)
        .eq("tenant_id", tenantId);
      return { templatesRemoved: linked ?? 0, templatesLeft: left ?? null };
    },
    onSuccess: (result, vars) => {
      qc.invalidateQueries({ queryKey: ["enrollment-images", tenantId, vars.personId] });
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      toast.success(photoRemovedMessage(result.templatesRemoved, result.templatesLeft));
    },
    onError: (err: Error) => {
      toast.error(`Failed to remove image: ${err.message}`);
    },
  });
}

/** What removing a photo did, in words. */
export function photoRemovedMessage(templatesRemoved: number, templatesLeft: number | null): string {
  const what = templatesRemoved > 0
    ? "Photo removed, with the face template made from it."
    : "Photo removed. No face template was linked to it.";
  return templatesLeft === 0
    ? `${what} This person has no face templates left and will not be recognised until a photo is added.`
    : what;
}

export function useUpdatePerson() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (params: {
      id: string;
      display_name?: string;
      surname?: string;
      email?: string | null;
      phone?: string | null;
      notes?: string | null;
      external_id?: string | null;
      tags?: ("Employee" | "VIP" | "Visitor" | "Blacklist")[];
      status?: string;
    }) => {
      const { id, ...updates } = params;
      if (isOfflineMode) {
        const res = await fetch(`${API_BASE}/api/persons/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tenant_id: activeTenantId(tenantId), ...updates }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
        return { ...data, tags: parseTags(data.tags) } as PersonRow;
      }
      const { data, error } = await supabase
        .from("persons")
        .update(updates)
        .eq("id", id)
        .eq("tenant_id", tenantId)
        .select()
        .single();
      if (error) throw error;
      return data as PersonRow;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      toast.success("Person updated");
    },
    onError: (err: Error) => {
      toast.error(`Failed to update person: ${err.message}`);
    },
  });
}

export function useDeletePerson() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (personId: string) => {
      if (isOfflineMode) {
        const res = await fetch(`${API_BASE}/api/persons/${personId}`, { method: "DELETE" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
        return;
      }
      // Delete face embeddings
      await supabase
        .from("face_embeddings")
        .delete()
        .eq("person_id", personId)
        .eq("tenant_id", tenantId);

      // Delete all enrollment images for this person
      const { error: imgError } = await supabase
        .from("enrollment_images")
        .delete()
        .eq("person_id", personId)
        .eq("tenant_id", tenantId);
      if (imgError) throw imgError;

      const { error } = await supabase
        .from("persons")
        .delete()
        .eq("id", personId)
        .eq("tenant_id", tenantId);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      toast.success("Person and embeddings deleted");
    },
    onError: (err: Error) => {
      toast.error(`Failed to delete: ${err.message}`);
    },
  });
}

export function useFinalizePerson() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (personId: string) => {
      // 1. Get first enrollment image for this person
      const { data: images, error: imgErr } = await supabase
        .from("enrollment_images")
        .select("id, image_url")
        .eq("person_id", personId)
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: true })
        .limit(1);
      if (imgErr) throw imgErr;
      if (!images || images.length === 0) throw new Error("No enrollment image found. Upload or capture a face image first.");

      // 2. Fetch the image as base64 (use signed URL for private bucket)
      const rawUrl = images[0].image_url;
      let imageUrl = rawUrl;
      if (!rawUrl.startsWith("http")) {
        // It's a storage path — create a signed URL
        const { data: signedData, error: signError } = await supabase.storage
          .from("enrollment-images")
          .createSignedUrl(rawUrl, 300); // 5 min TTL
        if (signError || !signedData?.signedUrl) throw new Error("Failed to get signed URL for enrollment image");
        imageUrl = signedData.signedUrl;
      }
      const imgResponse = await fetch(imageUrl);
      const imgBlob = await imgResponse.blob();
      const base64 = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.readAsDataURL(imgBlob);
      });

      // 3. Extract the face embedding via edge function
      const authHeaders = await getAuthHeaders();

      const embedRes = await fetch(`${FUNC_URL}/extract-embedding`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ image: base64, closeup_retry: true }),
      });

      if (!embedRes.ok) {
        const errText = await embedRes.text();
        throw new Error(`Embedding extraction failed: ${errText}`);
      }

      const embedData = await embedRes.json();
      if (!embedData.embedding || !Array.isArray(embedData.embedding)) {
        if (embedData.no_face) {
          throw new Error("No face detected in the enrollment image. Please upload a clear face photo.");
        }
        throw new Error("Failed to extract face embedding from the image.");
      }

      // 4. Register embedding via edge function
      const regRes = await fetch(`${FUNC_URL}/register`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          tenant_id: tenantId,
          person_id: personId,
          embedding: embedData.embedding,
          // The engine's own version; left out, the server records its default.
          model_version: typeof embedData.model_version === "string" ? embedData.model_version : undefined,
          enrollment_image_id: images[0].id,
        }),
      });

      if (!regRes.ok) {
        const errText = await regRes.text();
        throw new Error(`Embedding registration failed: ${errText}`);
      }

      // 5. Set status to enrolled
      if (isOfflineMode) {
        const res = await fetch(`${API_BASE}/api/persons/${personId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tenant_id: activeTenantId(tenantId), status: "enrolled" }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
        return;
      }
      const { error } = await supabase
        .from("persons")
        .update({ status: "enrolled" })
        .eq("id", personId)
        .eq("tenant_id", tenantId);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      toast.success("Enrollment finalized — face embedding stored");
    },
    onError: (err: Error) => {
      toast.error(`Failed to finalize: ${err.message}`);
    },
  });
}
