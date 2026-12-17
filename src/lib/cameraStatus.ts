import type { CameraRow } from "@/hooks/useCameras";

/**
 * A camera on an AI box or NVR (an edge device): the device reads it, and
 * says how with each heartbeat, which keeps the camera ONLINE (gateway-api).
 */
export function isEdgeCamera(cam: Pick<CameraRow, "edge_role" | "gateway_id">): boolean {
  return !!cam.edge_role && !!cam.gateway_id;
}

/** Heartbeats come every 30 s: this long without one and the device is gone. */
export const EDGE_STALE_MS = 3 * 60_000;

/**
 * The camera's status as it is now. An edge camera's ONLINE lasts only while
 * its device keeps saying so: a device that went away leaves it OFFLINE.
 */
export function liveStatus(
  cam: Pick<CameraRow, "status" | "last_seen_at" | "edge_role" | "gateway_id">,
  now = Date.now(),
): CameraRow["status"] {
  if (isEdgeCamera(cam) && cam.status === "ONLINE") {
    const seen = cam.last_seen_at ? Date.parse(cam.last_seen_at) : NaN;
    if (!Number.isFinite(seen) || now - seen > EDGE_STALE_MS) return "OFFLINE";
  }
  return cam.status;
}
