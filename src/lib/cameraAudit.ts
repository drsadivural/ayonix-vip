import { supabase } from "@/integrations/supabase/client";

export type CameraAuditAction =
  | "ip_accept"
  | "ip_ignore"
  | "manual_edit"
  | "auto_blocked";

/**
 * Persist a single camera-configuration change to `camera_change_audit`.
 * Failures are logged but never block the calling UI flow — the audit table
 * is best-effort; a missing row will not cause a registry change to be
 * rejected (the underlying `cameras` UPDATE is the source of truth).
 */
export async function logCameraChange(input: {
  tenantId: string;
  cameraId: string;
  action: CameraAuditAction;
  field?: string;
  oldValue?: string | null;
  newValue?: string | null;
  metadata?: Record<string, unknown>;
}) {
  try {
    const { data: userRes } = await supabase.auth.getUser();
    const actor = userRes?.user;
    const { error } = await supabase.from("camera_change_audit").insert([
      {
        tenant_id: input.tenantId,
        camera_id: input.cameraId,
        action: input.action,
        field_name: input.field ?? null,
        old_value: input.oldValue ?? null,
        new_value: input.newValue ?? null,
        source: "user",
        actor_id: actor?.id ?? null,
        actor_email: actor?.email ?? null,
        metadata: (input.metadata ?? {}) as never,
      },
    ]);
    if (error) console.warn("[cameraAudit] insert failed:", error.message);
  } catch (e) {
    console.warn("[cameraAudit] unexpected:", e);
  }
}