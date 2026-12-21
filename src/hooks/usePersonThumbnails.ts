/**
 * The Enrolment page's pictures: each person's newest enrolment photo (the
 * best face of their last enrolment: lib/enrolFaces stores it last). They
 * are looked up for a few people at a time (a long list of ids does not fit
 * in one address, and the server returns at most 1000 rows a request), only
 * for the people not looked up yet, and shown as each lookup comes back. A
 * person with no photo yet is looked up again when the list changes: their
 * photos are stored after the person is created. Links are signed where the
 * picture is shown (useStoredPhoto), many to a request.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { API_BASE, isOfflineMode } from "@/lib/offlineMode";
import { storagePathOf } from "@/lib/eventPhotos";
import { readAllRows, type RowsPage } from "@/lib/readAllRows";

/** People looked up in one request. */
export const IDS_PER_REQUEST = 150;

/** A person's picture: a link as stored, and the storage path to sign one from. */
export interface PersonPhoto {
  link: string | null;
  path: string | null;
}

/** An enrolment photo as stored: a storage path, or (from older consoles) a link with one inside. */
export function enrolmentPhotoOf(raw: string | null | undefined): PersonPhoto | null {
  if (!raw) return null;
  const inLink = storagePathOf(raw);
  if (inLink) return { link: raw, path: inLink };
  if (/^(https?:|data:|blob:)/i.test(raw)) return { link: raw, path: null };
  return { link: null, path: raw.replace(/^\/+/, "") };
}

interface ImageRow {
  id: string;
  person_id: string;
  image_url: string | null;
}

/** Each of these people's newest photo, by person. */
async function latestPhotos(personIds: string[]): Promise<Map<string, string>> {
  const rows = await readAllRows<ImageRow>((from, to) =>
    supabase
      .from("enrollment_images")
      .select("id, person_id, image_url", { count: "exact" })
      .in("person_id", personIds)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to) as unknown as PromiseLike<RowsPage<ImageRow>>,
  );
  const first = new Map<string, string>();
  for (const row of rows) if (row.image_url && !first.has(row.person_id)) first.set(row.person_id, row.image_url);
  return first;
}

/** Offline: the inference server's photos, each person's first listed. */
async function offlinePhotos(): Promise<Map<string, PersonPhoto>> {
  const res = await fetch(`${API_BASE}/api/enrollment-images?tenant_id=default`);
  const data = await res.json().catch(() => []);
  const out = new Map<string, PersonPhoto>();
  if (!Array.isArray(data)) return out;
  for (const row of data) {
    if (!row?.person_id || out.has(row.person_id)) continue;
    out.set(row.person_id, { link: row.image_url || `${API_BASE}/api/enrollment-images/${row.id}/file`, path: null });
  }
  return out;
}

export function usePersonThumbnails(persons: { id: string }[], tenantId: string) {
  const [photos, setPhotos] = useState<Record<string, PersonPhoto>>({});
  // The people whose photo was found, for this company.
  const found = useRef<{ tenant: string; ids: Set<string> }>({ tenant: tenantId, ids: new Set() });
  const [again, setAgain] = useState(0);

  useEffect(() => {
    if (found.current.tenant !== tenantId) {
      found.current = { tenant: tenantId, ids: new Set() };
      setPhotos({});
    }
    const ids = persons.map((p) => p.id).filter((id) => !found.current.ids.has(id));
    if (ids.length === 0) return;
    let current = true;

    const show = (chunk: string[], got: Map<string, PersonPhoto>) => {
      for (const id of got.keys()) found.current.ids.add(id);
      setPhotos((prev) => {
        const next = { ...prev };
        // A person whose photos were all removed shows none.
        for (const id of chunk) if (!got.has(id)) delete next[id];
        for (const [id, photo] of got) next[id] = photo;
        return next;
      });
    };

    void (async () => {
      try {
        if (isOfflineMode) {
          const all = await offlinePhotos();
          if (current) show(ids, new Map(ids.filter((id) => all.has(id)).map((id) => [id, all.get(id)!])));
          return;
        }
        for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
          const chunk = ids.slice(i, i + IDS_PER_REQUEST);
          const first = await latestPhotos(chunk);
          if (!current) return;
          const got = new Map<string, PersonPhoto>();
          for (const [id, raw] of first) {
            const photo = enrolmentPhotoOf(raw);
            if (photo) got.set(id, photo);
          }
          show(chunk, got);
        }
      } catch (e) {
        console.warn("[Enrollment] Could not read the people's photos:", (e as Error).message);
      }
    })();
    return () => {
      current = false;
    };
  }, [persons, tenantId, again]);

  /** Look a person's photo up again (their photos changed). */
  const refresh = useCallback((personId: string) => {
    found.current.ids.delete(personId);
    setAgain((n) => n + 1);
  }, []);

  return { photos, refresh };
}
