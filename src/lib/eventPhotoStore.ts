/**
 * Keeping an event's photo, and making a stored link whole: the small part
 * of lib/eventPhotos that the pages loaded with every console use (the
 * webcam's recognition, the match notifications), apart from the signing
 * and its cache, which only the pages that show event photos load.
 */
import { supabase } from "@/integrations/supabase/client";
import { SUPABASE_URL } from "@/lib/backend";
import { safeUUID } from "@/lib/uuid";

export const PHOTO_BUCKET = "enrollment-images";

/** How long the link stored with a webcam event lasts: as the devices' events (gateway-api). */
export const STORED_LINK_SECONDS = 30 * 24 * 3600;

/** A stored link as one the browser can open: the functions store them relative to the API's address. */
export function photoUrl(url: string | null | undefined, base = SUPABASE_URL): string | null {
  if (!url) return null;
  return url.startsWith("/") ? `${base.replace(/\/+$/, "")}${url}` : url;
}

/** A link as stored with an event: relative, as the devices' (the console may be opened at another address). */
function relative(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}

/**
 * Keep the face photo of an event (a JPEG data URL) as the devices' events
 * do: in match-captures/<tenant>/<day>/, with a link that lasts 30 days. The
 * event stores both; the path lets the console sign a new link later.
 */
export async function storeEventPhoto(
  tenantId: string,
  dataUrl: string,
): Promise<{ url: string | null; path: string | null }> {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const path = `match-captures/${tenantId}/${new Date().toISOString().slice(0, 10)}/${safeUUID()}.jpg`;
    const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: "image/jpeg" });
    if (error) return { url: null, path: null };
    const { data } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrl(path, STORED_LINK_SECONDS);
    return { url: data?.signedUrl ? relative(data.signedUrl) : null, path };
  } catch {
    return { url: null, path: null };
  }
}
