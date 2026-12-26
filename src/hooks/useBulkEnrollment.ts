import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { toast } from "sonner";
import { getAuthHeaders } from "@/lib/apiAuth";
import { functionUrl } from "@/lib/backend";
import { resolveEnrollmentImageUrl } from "@/lib/enrollmentImages";
import { prepareMaskedFacesSoon } from "@/hooks/useMaskedFaces";

const FUNC_URL = functionUrl("verification-api");

export function useBulkDeletePersons() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (params: { personIds: string[]; deleteMatchHistory: boolean }) => {
      const { personIds, deleteMatchHistory } = params;
      if (personIds.length === 0) return;

      if (deleteMatchHistory) {
        await supabase
          .from("verification_logs")
          .delete()
          .in("person_id", personIds)
          .eq("tenant_id", tenantId);
      }

      // Delete face embeddings
      await supabase
        .from("face_embeddings")
        .delete()
        .in("person_id", personIds)
        .eq("tenant_id", tenantId);

      // Delete enrollment images
      await supabase
        .from("enrollment_images")
        .delete()
        .in("person_id", personIds)
        .eq("tenant_id", tenantId);

      // Delete persons
      const { error } = await supabase
        .from("persons")
        .delete()
        .in("id", personIds)
        .eq("tenant_id", tenantId);
      if (error) throw error;
    },
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      toast.success(`${vars.personIds.length} person(s) deleted`);
    },
    onError: (err: Error) => {
      toast.error(`Bulk delete failed: ${err.message}`);
    },
  });
}

export function useBulkUpdateCategory() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (params: { personIds: string[]; category: string }) => {
      const { personIds, category } = params;
      const { error } = await supabase
        .from("persons")
        .update({ tags: [category as "Employee" | "VIP" | "Visitor" | "Blacklist"] })
        .in("id", personIds)
        .eq("tenant_id", tenantId);
      if (error) throw error;
    },
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      toast.success(`${vars.personIds.length} person(s) updated to ${vars.category}`);
    },
    onError: (err: Error) => {
      toast.error(`Bulk update failed: ${err.message}`);
    },
  });
}

export interface ResyncProgress {
  total: number;
  done: number;
  results: { personId: string; name: string; success: boolean; reason?: string }[];
}

export function useBulkResync() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (params: {
      persons: { id: string; display_name: string }[];
      onProgress: (p: ResyncProgress) => void;
    }) => {
      const { persons, onProgress } = params;
      const progress: ResyncProgress = { total: persons.length, done: 0, results: [] };

      for (const person of persons) {
        try {
          const result = await resyncPerson(tenantId, person);
          progress.results.push({ personId: person.id, name: person.display_name, ...result });
        } catch (err: any) {
          progress.results.push({ personId: person.id, name: person.display_name, success: false, reason: err.message });
        }
        progress.done++;
        onProgress({ ...progress });
      }
      return progress;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
    },
  });
}

async function dataUrlOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("could not read the photo"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Rebuild a person's face templates from their stored photos: one template
 * per photo, linked to it (so removing the photo removes it). The person's
 * old templates are deleted only once the new ones are saved; if no photo
 * gives a face, the old ones stay.
 *
 * This used to embed only the first photo, delete every template the person
 * had and save that one, so someone enrolled from several photos was left
 * with one. And it fetched the photo by its storage path, which is not a URL.
 */
export async function resyncPerson(
  tenantId: string,
  person: { id: string; display_name: string },
): Promise<{ success: boolean; reason?: string }> {
  const { data: photos, error } = await supabase
    .from("enrollment_images")
    .select("id, image_url")
    .eq("person_id", person.id)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  if (!photos || photos.length === 0) return { success: false, reason: "No enrollment image" };

  const { data: old } = await supabase
    .from("face_embeddings")
    .select("id")
    .eq("person_id", person.id)
    .eq("tenant_id", tenantId);

  let made = 0;
  for (const photo of photos) {
    const url = await resolveEnrollmentImageUrl(photo.image_url);
    if (!url) continue;
    const imgRes = await fetch(url);
    if (!imgRes.ok) continue;
    const image = await dataUrlOf(await imgRes.blob());

    const embedRes = await fetch(`${FUNC_URL}/extract-embedding`, {
      method: "POST",
      headers: await getAuthHeaders(),
      body: JSON.stringify({ image, closeup_retry: true }),
    });
    if (!embedRes.ok) throw new Error(`Backend error ${embedRes.status}`);
    const embedData = await embedRes.json();
    const emb = embedData.embedding as number[] | null;
    if (!Array.isArray(emb) || embedData.no_face) continue;
    const norm = Math.sqrt(emb.reduce((sum, v) => sum + v * v, 0));
    if (emb.some((v) => !isFinite(v)) || norm === 0) continue;

    const regRes = await fetch(`${FUNC_URL}/register`, {
      method: "POST",
      headers: await getAuthHeaders(),
      body: JSON.stringify({
        tenant_id: tenantId,
        person_id: person.id,
        embedding: emb,
        model_version: typeof embedData.model_version === "string" ? embedData.model_version : undefined,
        enrollment_image_id: photo.id,
      }),
    });
    if (!regRes.ok) throw new Error("Registration failed");
    made++;
  }
  if (made === 0) {
    return { success: false, reason: photos.length === 1 ? "No face detected in the stored photo" : "No face detected in any stored photo" };
  }

  const oldIds = (old ?? []).map((r: { id: string }) => r.id);
  if (oldIds.length) await supabase.from("face_embeddings").delete().in("id", oldIds).eq("tenant_id", tenantId);
  // The new templates' masked and visor-cut versions (the old ones went with the old templates).
  prepareMaskedFacesSoon(tenantId, made);
  await supabase.from("persons").update({ status: "enrolled", updated_at: new Date().toISOString() }).eq("id", person.id).eq("tenant_id", tenantId);
  const faceless = photos.length - made;
  return faceless > 0
    ? { success: true, reason: `${faceless} of ${photos.length} photos had no face` }
    : { success: true };
}
