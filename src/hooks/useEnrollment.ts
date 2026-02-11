import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { toast } from "sonner";

export interface PersonRow {
  id: string;
  tenant_id: string;
  display_name: string;
  external_id: string | null;
  tags: string[];
  status: string;
  created_at: string;
  updated_at: string;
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
      const { data, error } = await supabase
        .from("persons")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as PersonRow[];
    },
    enabled: !!tenantId,
  });
}

export function usePersonImages(personId: string | null) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useQuery({
    queryKey: ["enrollment-images", tenantId, personId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("enrollment_images")
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("person_id", personId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as EnrollmentImageRow[];
    },
    enabled: !!tenantId && !!personId,
  });
}

export function useCreatePerson() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (person: {
      display_name: string;
      external_id?: string;
      tags?: string[];
    }) => {
      const { data, error } = await supabase
        .from("persons")
        .insert([{
          tenant_id: tenantId,
          display_name: person.display_name,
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

export function useUploadEnrollmentImage() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (params: { personId: string; file: File }) => {
      const ext = params.file.name.split(".").pop() || "jpg";
      const path = `${tenantId}/${params.personId}/${crypto.randomUUID()}.${ext}`;

      const { error: uploadError } = await supabase.storage
        .from("enrollment-images")
        .upload(path, params.file, { contentType: params.file.type });
      if (uploadError) throw uploadError;

      const { data: urlData } = supabase.storage
        .from("enrollment-images")
        .getPublicUrl(path);

      // Simple quality score based on file size (placeholder)
      const qualityScore = Math.min(100, Math.round((params.file.size / 500000) * 80 + 20));

      const { data, error } = await supabase
        .from("enrollment_images")
        .insert({
          tenant_id: tenantId,
          person_id: params.personId,
          source: "UPLOAD",
          image_url: urlData.publicUrl,
          quality_score: qualityScore,
        })
        .select()
        .single();
      if (error) throw error;
      return data;
    },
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

export function useDeleteEnrollmentImage() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (params: { id: string; personId: string; imageUrl: string }) => {
      // Delete from storage
      const bucketUrl = supabase.storage.from("enrollment-images").getPublicUrl("").data.publicUrl;
      const storagePath = params.imageUrl.replace(bucketUrl, "");
      if (storagePath) {
        await supabase.storage.from("enrollment-images").remove([storagePath]);
      }

      const { error } = await supabase
        .from("enrollment_images")
        .delete()
        .eq("id", params.id)
        .eq("tenant_id", tenantId);
      if (error) throw error;
    },
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["enrollment-images", tenantId, vars.personId] });
      toast.success("Image removed");
    },
    onError: (err: Error) => {
      toast.error(`Failed to remove image: ${err.message}`);
    },
  });
}

export function useDeletePerson() {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";

  return useMutation({
    mutationFn: async (personId: string) => {
      // Delete all enrollment images for this person first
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
      toast.success("Person deleted");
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
      const { error } = await supabase
        .from("persons")
        .update({ status: "enrolled" })
        .eq("id", personId)
        .eq("tenant_id", tenantId);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      toast.success("Enrollment finalized");
    },
    onError: (err: Error) => {
      toast.error(`Failed to finalize: ${err.message}`);
    },
  });
}
