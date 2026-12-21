/**
 * Event photos: the face a recognition event shows (Event History, the
 * dashboard's live activity, alerts). They are kept in the private
 * enrollment-images bucket under match-captures/<tenant>/, and each event
 * stores a signed link to its photo. Links expire (the webcam's lasted ten
 * minutes), so the console signs a new one from the photo's storage path:
 * the event's metadata.thumbnail_path, or the path inside the stored link.
 * Links are signed in batches (one request for a page of events) and kept
 * until shortly before they expire.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { isOfflineMode } from "@/lib/offlineMode";
import { PHOTO_BUCKET, photoUrl } from "@/lib/eventPhotoStore";

// Kept apart (eventPhotoStore) for the pages every console loads: the webcam
// stores its photos, and alerts make stored links whole.
export { PHOTO_BUCKET, STORED_LINK_SECONDS, photoUrl, storeEventPhoto } from "@/lib/eventPhotoStore";

/** How long the links the console signs to show a photo last. */
export const PHOTO_LINK_SECONDS = 3600;
/** A link is signed again when it has less than this left. */
const RENEW_MS = 10 * 60_000;
/** A photo that could not be signed (removed, or not the company's) is asked for again after this long. */
const MISSING_RETRY_MS = 10 * 60_000;
/** The most paths one request signs. */
const SIGN_BATCH = 100;
/** The most links kept. */
const MAX_KEPT = 5000;

const MARKERS = ["sign", "public", "authenticated"].map((kind) => `/storage/v1/object/${kind}/${PHOTO_BUCKET}/`);

function cleanPath(path: string): string | null {
  const parts = path.split("/");
  return path && parts.every((p) => p && p !== "." && p !== "..") ? path : null;
}

/** The storage path of an event's photo: from its metadata, or from the link stored with it. */
export function storagePathOf(
  link: string | null | undefined,
  metadata?: Record<string, unknown> | null,
): string | null {
  const stored = metadata?.thumbnail_path;
  if (typeof stored === "string") {
    const path = cleanPath(stored);
    if (path) return path;
  }
  if (!link || link.startsWith("data:")) return null;
  for (const marker of MARKERS) {
    const at = link.indexOf(marker);
    if (at < 0) continue;
    const rest = link.slice(at + marker.length).split(/[?#]/)[0];
    try {
      return cleanPath(rest.split("/").map(decodeURIComponent).join("/"));
    } catch {
      return null;
    }
  }
  return null;
}

interface Signed {
  url: string | null;
  until: number;
}

const signed = new Map<string, Signed>();
const waiting = new Map<string, Promise<string | null>>();
const settle = new Map<string, (url: string | null) => void>();
let queue: string[] = [];

/** A link signed earlier that is still good: the link, null for a photo that is not there, or undefined. */
export function cachedPhotoLink(path: string, now = Date.now()): string | null | undefined {
  const s = signed.get(path);
  if (!s) return undefined;
  if (s.url === null) return now < s.until ? null : undefined;
  return s.until - now > RENEW_MS ? s.url : undefined;
}

function keep(path: string, value: Signed): void {
  signed.delete(path);
  signed.set(path, value);
  if (signed.size <= MAX_KEPT) return;
  const now = Date.now();
  for (const [p, s] of signed) if (s.until <= now) signed.delete(p);
  // Still too many: the oldest go (a Map keeps the order they were added in).
  for (const p of signed.keys()) {
    if (signed.size <= MAX_KEPT) break;
    signed.delete(p);
  }
}

async function signBatch(paths: string[]): Promise<Map<string, string | null>> {
  const links = new Map<string, string | null>();
  try {
    const { data, error } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths, PHOTO_LINK_SECONDS);
    // Not kept: asked for again next time (the server could not be reached, or the session ran out).
    if (error || !data) return links;
    const now = Date.now();
    for (const item of data) {
      if (!item.path) continue;
      const url = item.signedUrl || null;
      keep(item.path, url ? { url, until: now + PHOTO_LINK_SECONDS * 1000 } : { url: null, until: now + MISSING_RETRY_MS });
      links.set(item.path, url);
    }
  } catch {
    // Offline: the stored links are shown.
  }
  return links;
}

function flush(): void {
  const paths = queue;
  queue = [];
  for (let i = 0; i < paths.length; i += SIGN_BATCH) {
    const chunk = paths.slice(i, i + SIGN_BATCH);
    void signBatch(chunk).then((links) => {
      for (const path of chunk) {
        const done = settle.get(path);
        settle.delete(path);
        waiting.delete(path);
        done?.(links.get(path) ?? null);
      }
    });
  }
}

/**
 * A link to show the photo at this path. The photos asked for together (a
 * page of events, the pictures one render shows) are signed in one request.
 */
export function signPhotoPath(path: string): Promise<string | null> {
  if (isOfflineMode) return Promise.resolve(null);
  const known = cachedPhotoLink(path);
  if (known !== undefined) return Promise.resolve(known);
  const pending = waiting.get(path);
  if (pending) return pending;
  const link = new Promise<string | null>((resolve) => settle.set(path, resolve));
  waiting.set(path, link);
  if (queue.length === 0) queueMicrotask(flush);
  queue.push(path);
  return link;
}

/** Forget a photo's link (it would not load): the next ask signs a new one. */
export function forgetPhotoLink(path: string): void {
  signed.delete(path);
}

/** A stored photo: the link kept with the event, and its metadata (which may name the photo's path). */
export interface StoredPhoto {
  link: string | null | undefined;
  metadata?: Record<string, unknown> | null;
}

/** The links to show these photos, in order: newly signed where the photo's path is known, else as stored. */
export async function freshPhotoLinks(photos: StoredPhoto[]): Promise<(string | null)[]> {
  const paths = photos.map((p) => storagePathOf(p.link, p.metadata));
  const links = await Promise.all(paths.map((path) => (path ? signPhotoPath(path) : Promise.resolve(null))));
  return photos.map((p, i) => links[i] ?? photoUrl(p.link));
}

/**
 * One stored photo for an <img> (an event's face, an enrolment photo): a
 * newly signed link where its storage path is known (none while it is
 * signed), else the stored link. When the picture will not load, onError
 * signs a new link once; after that, src is null.
 */
export function useStoredPhoto(
  link: string | null | undefined,
  path: string | null | undefined,
): { src: string | null; onError: () => void } {
  const stored = photoUrl(link);
  const key = !isOfflineMode && path ? path : null;
  const [fresh, setFresh] = useState<string | null | undefined>(() => (key ? cachedPhotoLink(key) : null));
  const [broken, setBroken] = useState(false);
  const retried = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    retried.current = false;
    setBroken(false);
    if (!key) {
      setFresh(null);
      return;
    }
    let current = true;
    const known = cachedPhotoLink(key);
    setFresh(known);
    if (known === undefined) {
      void signPhotoPath(key).then((url) => {
        if (current) setFresh(url);
      });
    }
    return () => {
      current = false;
    };
  }, [key, link]);

  const onError = useCallback(() => {
    if (key && !retried.current) {
      retried.current = true;
      forgetPhotoLink(key);
      setFresh(undefined);
      void signPhotoPath(key).then((url) => {
        if (!alive.current) return;
        if (url) setFresh(url);
        else setBroken(true);
      });
      return;
    }
    setBroken(true);
  }, [key]);

  const src = broken ? null : key ? (fresh === undefined ? null : fresh ?? stored) : stored;
  return { src, onError };
}

/** For tests: forget every link. */
export function resetEventPhotos(): void {
  signed.clear();
  waiting.clear();
  settle.clear();
  queue = [];
}
