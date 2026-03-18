/**
 * Resolves an enrollment image URL to a working signed URL.
 * Handles both:
 * - Storage paths (e.g. "tenantId/personId/uuid.jpg")
 * - Legacy full public URLs (e.g. "https://...supabase.co/storage/v1/object/public/enrollment-images/...")
 */
import { supabase } from "@/integrations/supabase/client";

const BUCKET_NAME = "enrollment-images";
const PUBLIC_URL_MARKER = `/storage/v1/object/public/${BUCKET_NAME}/`;
const SIGNED_URL_TTL = 600; // 10 minutes

export async function resolveEnrollmentImageUrl(rawUrl: string): Promise<string | null> {
  if (!rawUrl) return null;

  let storagePath: string;

  if (rawUrl.includes(PUBLIC_URL_MARKER)) {
    // Legacy full public URL — extract the storage path
    storagePath = rawUrl.split(PUBLIC_URL_MARKER)[1];
    if (!storagePath) return null;
  } else if (rawUrl.startsWith("http")) {
    // Some other http URL (e.g. already signed or external) — return as-is
    return rawUrl;
  } else {
    // Already a storage path
    storagePath = rawUrl;
  }

  const { data } = await supabase.storage
    .from(BUCKET_NAME)
    .createSignedUrl(storagePath, SIGNED_URL_TTL);

  return data?.signedUrl ?? null;
}

/**
 * Batch resolve multiple enrollment image URLs.
 */
export async function resolveEnrollmentImageUrls(
  entries: { key: string; rawUrl: string }[]
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  await Promise.all(
    entries.map(async ({ key, rawUrl }) => {
      const resolved = await resolveEnrollmentImageUrl(rawUrl);
      if (resolved) result[key] = resolved;
    })
  );
  return result;
}
