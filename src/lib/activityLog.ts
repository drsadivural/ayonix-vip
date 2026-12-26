/**
 * A video, photo, photo search or batch processed, kept for the Calendar
 * (processing_runs): the file's name and counts. The file and its faces are
 * not kept. Never in the way of the work itself: when it cannot be written,
 * only the Calendar misses it.
 */
import { supabase } from "@/integrations/supabase/client";
import { isOfflineMode } from "@/lib/offlineMode";

export type RunKind = "video" | "image" | "photo_search" | "batch_enrol";

export interface ProcessingRun {
  kind: RunKind;
  fileName?: string | null;
  faces?: number | null;
  matched?: number | null;
  details?: Record<string, number | string | boolean>;
}

export async function recordRun(tenantId: string | null | undefined, run: ProcessingRun): Promise<void> {
  if (isOfflineMode || !tenantId) return;
  try {
    // The table is newer than the generated database types.
    const db = supabase as unknown as { from(t: string): { insert(row: object): PromiseLike<{ error: { message: string } | null }> } };
    const { error } = await db.from("processing_runs").insert({
      tenant_id: tenantId,
      kind: run.kind,
      file_name: run.fileName?.slice(0, 300) || null,
      faces: run.faces ?? null,
      matched: run.matched ?? null,
      details: run.details ?? {},
    });
    if (error) console.warn("[Calendar] not recorded:", error.message);
  } catch (e) {
    console.warn("[Calendar] not recorded:", e);
  }
}
