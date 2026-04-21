import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { toast } from "sonner";

const FUNC_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verification-api`;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

async function getAuthHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    apikey: ANON_KEY,
  };
  if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;
  return headers;
}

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
          // Get first enrollment image
          const { data: images } = await supabase
            .from("enrollment_images")
            .select("image_url")
            .eq("person_id", person.id)
            .eq("tenant_id", tenantId)
            .order("created_at", { ascending: true })
            .limit(1);

          if (!images || images.length === 0) {
            progress.results.push({ personId: person.id, name: person.display_name, success: false, reason: "No enrollment image" });
            progress.done++;
            onProgress({ ...progress });
            continue;
          }

          // Fetch and extract embedding
          const imgRes = await fetch(images[0].image_url);
          const blob = await imgRes.blob();
          const base64 = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.readAsDataURL(blob);
          });

          const embedRes = await fetch(`${FUNC_URL}/extract-embedding`, {
            method: "POST",
            headers: { "Content-Type": "application/json", apikey: ANON_KEY },
            body: JSON.stringify({ image: base64 }),
          });

          if (!embedRes.ok) throw new Error(`Backend error ${embedRes.status}`);
          const embedData = await embedRes.json();

          if (!embedData.embedding || embedData.no_face) {
            progress.results.push({ personId: person.id, name: person.display_name, success: false, reason: "No face detected in stored image" });
            progress.done++;
            onProgress({ ...progress });
            continue;
          }

          // Validate
          const emb = embedData.embedding as number[];
          const hasInvalid = emb.some((v: number) => !isFinite(v));
          const norm = Math.sqrt(emb.reduce((s: number, v: number) => s + v * v, 0));

          if (hasInvalid || norm === 0) {
            progress.results.push({ personId: person.id, name: person.display_name, success: false, reason: `Invalid embedding (norm=${norm.toFixed(3)})` });
          } else {
            // Delete old embeddings and re-register
            await supabase.from("face_embeddings").delete().eq("person_id", person.id).eq("tenant_id", tenantId);
            
            const regRes = await fetch(`${FUNC_URL}/register`, {
              method: "POST",
              headers: { "Content-Type": "application/json", apikey: ANON_KEY },
              body: JSON.stringify({
                tenant_id: tenantId,
                person_id: person.id,
                embedding: emb,
                model_version: "arcface-v1.0",
              }),
            });
            if (!regRes.ok) throw new Error("Registration failed");

            await supabase.from("persons").update({ status: "enrolled", updated_at: new Date().toISOString() }).eq("id", person.id).eq("tenant_id", tenantId);
            progress.results.push({ personId: person.id, name: person.display_name, success: true });
          }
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
