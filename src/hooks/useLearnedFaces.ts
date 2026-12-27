/**
 * Learned faces: the camera faces a person's templates learned from sure
 * matches (supabase/migrations/..._learned_faces.sql), and the company's
 * switch for learning. Read through the database's row rules; forgetting and
 * switching are administrators' (the database checks).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { isOfflineMode } from "@/lib/offlineMode";

export interface LearnedFace {
  id: string;
  templateId: string;
  cameraName: string | null;
  photoUrl: string | null;
  confidence: number;
  learnedAt: string;
  /** Kept for review, not in the template until an approver accepts it. */
  awaiting: boolean;
}

interface CaptureRow {
  id: string;
  face_embedding_id: string;
  camera_id: string | null;
  photo_path: string | null;
  confidence: number;
  created_at: string;
  status?: string | null;
}

// The tables are newer than the generated types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

/** The faces a person's templates learned, newest first, with their photos (links for an hour). */
export function useLearnedFaces(personId: string | null) {
  return useQuery({
    queryKey: ["learned-faces", personId],
    enabled: !!personId && !isOfflineMode,
    queryFn: async (): Promise<LearnedFace[]> => {
      const read = (columns: string) => db
        .from("face_captures")
        .select(columns)
        .eq("person_id", personId)
        .order("created_at", { ascending: false })
        .limit(30);
      let { data, error } = await read("id, face_embedding_id, camera_id, photo_path, confidence, created_at, status");
      // A server from before review: every kept face is in the template.
      if (error && /status/.test(error.message ?? "")) {
        ({ data, error } = await read("id, face_embedding_id, camera_id, photo_path, confidence, created_at"));
      }
      if (error) {
        // A server from before learning: nothing learned.
        if (/face_captures/.test(error.message ?? "")) return [];
        throw error;
      }
      const rows = (data ?? []) as CaptureRow[];
      const cameraIds = [...new Set(rows.map((r) => r.camera_id).filter((x): x is string => !!x))];
      const names = new Map<string, string>();
      if (cameraIds.length) {
        const { data: cams } = await supabase.from("cameras").select("id, name").in("id", cameraIds);
        for (const c of (cams ?? []) as { id: string; name: string }[]) names.set(c.id, c.name);
      }
      const paths = rows.map((r) => r.photo_path).filter((x): x is string => !!x);
      const links = new Map<string, string>();
      if (paths.length) {
        const { data: signed } = await supabase.storage.from("enrollment-images").createSignedUrls(paths, 3600);
        for (const s of signed ?? []) if (s.path && s.signedUrl) links.set(s.path, s.signedUrl);
      }
      return rows.map((r) => ({
        id: r.id,
        templateId: r.face_embedding_id,
        cameraName: r.camera_id ? names.get(r.camera_id) ?? null : null,
        photoUrl: r.photo_path ? links.get(r.photo_path) ?? null : null,
        confidence: Number(r.confidence) || 0,
        learnedAt: r.created_at,
        awaiting: r.status === "pending",
      }));
    },
  });
}

/** Forget what a person's templates learned: their enrolment templates back. */
export function useForgetLearnedFaces() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (personId: string): Promise<number> => {
      const { data, error } = await db.rpc("forget_learned_faces", { p_person_id: personId });
      if (error) throw new Error(error.message);
      return Number(data) || 0;
    },
    onSuccess: (_n, personId) => qc.invalidateQueries({ queryKey: ["learned-faces", personId] }),
  });
}

/** Whether the company's templates learn from camera matches (on unless turned off). */
export function useLearnSetting(tenantId: string | null) {
  return useQuery({
    queryKey: ["learn-from-cameras", tenantId],
    enabled: !!tenantId && !isOfflineMode,
    queryFn: async (): Promise<boolean> => {
      const { data, error } = await db
        .from("recognition_settings")
        .select("learn_from_cameras")
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (error) return true;
      return (data as { learn_from_cameras?: boolean } | null)?.learn_from_cameras !== false;
    },
  });
}

export function useSetLearnSetting(tenantId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (on: boolean): Promise<boolean> => {
      const { error } = await db.rpc("set_learn_from_cameras", { p_tenant_id: tenantId, p_on: on });
      if (error) throw new Error(error.message);
      return on;
    },
    onSuccess: (on) => qc.setQueryData(["learn-from-cameras", tenantId], on),
  });
}
