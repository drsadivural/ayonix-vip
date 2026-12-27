/**
 * What the enrolment record, review, import, settings and named watchlists
 * read and write (supabase/migrations/20270107100000_enrolment_watchlists.sql).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import type { ImportRow } from "@/lib/personImport";
import type { QualityReport } from "@/lib/faceQuality";

// These tables and functions are newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export class PeopleServerError extends Error {
  constructor(message: string, public code?: string) { super(message); }
}
type Answer<T> = { data: T | null; error: { message: string; code?: string } | null };
async function must<T>(query: PromiseLike<Answer<T>>): Promise<T> {
  const { data, error } = await query;
  if (error) throw new PeopleServerError(error.message, error.code);
  return data as T;
}

export function useTenantId(): string {
  const { user } = useAuth();
  return user?.tenantId ?? "";
}

/** Links (for an hour) to stored enrolment photos, by path. */
async function photoLinks(paths: (string | null | undefined)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(paths.filter((p): p is string => !!p && !/^https?:/.test(p)))];
  const links = new Map<string, string>();
  if (!wanted.length) return links;
  const { data } = await supabase.storage.from("enrollment-images").createSignedUrls(wanted, 3600);
  for (const s of data ?? []) if (s.path && s.signedUrl) links.set(s.path, s.signedUrl);
  return links;
}
const linkOf = (links: Map<string, string>, path: string | null | undefined) =>
  !path ? null : /^https?:/.test(path) ? path : links.get(path) ?? null;

// ── Company fields ──────────────────────────────────────────────────────────

export type FieldKind = "text" | "number" | "date" | "choice";
export interface PersonField {
  id: string;
  key: string;
  label: string;
  kind: FieldKind;
  options: string[];
  required: boolean;
  position: number;
}

const fieldsKey = (tenantId: string) => ["people", "fields", tenantId];

export function usePersonFields(enabled = true) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: fieldsKey(tenantId),
    enabled: enabled && !!tenantId,
    queryFn: async (): Promise<PersonField[]> => {
      const rows = await must<Record<string, unknown>[]>(
        db.from("person_fields").select("id, key, label, kind, options, required, position")
          .eq("tenant_id", tenantId).eq("archived", false).order("position").order("label"),
      );
      return (rows ?? []).map((r) => ({
        id: String(r.id), key: String(r.key), label: String(r.label),
        kind: (["text", "number", "date", "choice"].includes(String(r.kind)) ? r.kind : "text") as FieldKind,
        options: Array.isArray(r.options) ? r.options.map(String) : [],
        required: r.required === true, position: Number(r.position) || 0,
      }));
    },
  });
}

export function useSaveField() {
  const tenantId = useTenantId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (f: Omit<PersonField, "id"> & { id?: string }) => {
      const row = { label: f.label.trim(), kind: f.kind, options: f.kind === "choice" ? f.options : [], required: f.required, position: f.position };
      if (f.id) await must(db.from("person_fields").update(row).eq("id", f.id).select("id"));
      else await must(db.from("person_fields").insert({ ...row, key: f.key, tenant_id: tenantId }).select("id"));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: fieldsKey(tenantId) }),
  });
}

/** Hidden, not deleted: the values people already have are kept. */
export function useRemoveField() {
  const tenantId = useTenantId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => { await must(db.from("person_fields").update({ archived: true }).eq("id", id).select("id")); },
    onSuccess: () => qc.invalidateQueries({ queryKey: fieldsKey(tenantId) }),
  });
}

// ── Review ──────────────────────────────────────────────────────────────────

export interface PendingPerson {
  id: string;
  name: string;
  external_id: string | null;
  tags: string[];
  created_at: string;
  requested_by_name: string | null;
  own: boolean;
  photos: number;
  photoUrl: string | null;
}
export interface PendingUpdate {
  id: string;
  person_id: string;
  name: string;
  camera_name: string | null;
  cosine: number | null;
  created_at: string;
  photoUrl: string | null;
  referenceUrl: string | null;
  learned: number;
}
export interface Reviews {
  can_review: boolean;
  require_approval: boolean;
  people: PendingPerson[];
  updates: PendingUpdate[];
}

const reviewsKey = (tenantId: string) => ["people", "reviews", tenantId];
const fullName = (r: Record<string, unknown>) => [r.display_name, r.surname].filter(Boolean).join(" ");

export function useReviews(enabled = true) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: reviewsKey(tenantId),
    enabled: enabled && !!tenantId,
    queryFn: async (): Promise<Reviews> => {
      const data = await must<Record<string, unknown>>(db.rpc("enrolment_reviews", { p_tenant: tenantId }));
      const people = (Array.isArray(data?.people) ? data.people : []) as Record<string, unknown>[];
      const updates = (Array.isArray(data?.updates) ? data.updates : []) as Record<string, unknown>[];
      const links = await photoLinks([
        ...people.map((p) => p.photo as string | null),
        ...updates.flatMap((u) => [u.photo_path as string | null, u.reference_photo as string | null]),
      ]);
      return {
        can_review: data?.can_review === true,
        require_approval: data?.require_approval === true,
        people: people.map((p) => ({
          id: String(p.id), name: fullName(p), external_id: (p.external_id as string) || null,
          tags: Array.isArray(p.tags) ? p.tags.map(String) : [], created_at: String(p.created_at ?? ""),
          requested_by_name: (p.requested_by_name as string) || null, own: p.own === true,
          photos: Number(p.photos) || 0, photoUrl: linkOf(links, p.photo as string | null),
        })),
        updates: updates.map((u) => ({
          id: String(u.id), person_id: String(u.person_id), name: fullName(u),
          camera_name: (u.camera_name as string) || null,
          cosine: typeof u.cosine === "number" ? u.cosine : null, created_at: String(u.created_at ?? ""),
          photoUrl: linkOf(links, u.photo_path as string | null), referenceUrl: linkOf(links, u.reference_photo as string | null),
          learned: Number(u.learned) || 0,
        })),
      };
    },
  });
}

function useAfterReview() {
  const tenantId = useTenantId();
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: reviewsKey(tenantId) });
    qc.invalidateQueries({ queryKey: ["persons", tenantId] });
    qc.invalidateQueries({ queryKey: ["learned-faces"] });
    qc.invalidateQueries({ queryKey: ["people", "history"] });
  };
}

export function useReviewPerson() {
  const done = useAfterReview();
  return useMutation({
    mutationFn: (v: { id: string; approve: boolean; note?: string }) =>
      must(db.rpc("person_review", { p_person: v.id, p_approve: v.approve, p_note: v.note?.trim() || null })),
    onSuccess: done,
  });
}

export function useReviewUpdate() {
  const done = useAfterReview();
  return useMutation({
    mutationFn: (v: { id: string; approve: boolean }) =>
      must(db.rpc("template_update_review", { p_capture: v.id, p_approve: v.approve })),
    onSuccess: done,
  });
}

export function useSetRequireApproval() {
  const tenantId = useTenantId();
  const done = useAfterReview();
  return useMutation({
    mutationFn: (on: boolean) => must(db.rpc("enrolment_settings_set", { p_tenant: tenantId, p_require_approval: on })),
    onSuccess: done,
  });
}

// ── A person's record ───────────────────────────────────────────────────────

export interface HistoryEntry {
  seq: number;
  action: string;
  summary: string | null;
  details: Record<string, unknown>;
  actor_name: string | null;
  actor_role: string | null;
  at: string;
}

export function usePersonHistory(personId: string | null) {
  return useQuery({
    queryKey: ["people", "history", personId],
    enabled: !!personId,
    queryFn: async (): Promise<HistoryEntry[]> => {
      const rows = await must<Record<string, unknown>[]>(db.rpc("person_history", { p_person: personId }));
      return (rows ?? []).map((r) => ({
        seq: Number(r.seq) || 0, action: String(r.action ?? ""), summary: (r.summary as string) ?? null,
        details: (r.details && typeof r.details === "object" ? r.details : {}) as Record<string, unknown>,
        actor_name: (r.actor_name as string) || null, actor_role: (r.actor_role as string) || null, at: String(r.at ?? ""),
      }));
    },
  });
}

export function useSavePersonRecord() {
  const tenantId = useTenantId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { id: string; valid_until: string | null; metadata: Record<string, string> }) => {
      await must(db.from("persons").update({ valid_until: v.valid_until, metadata: v.metadata }).eq("id", v.id).select("id"));
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      qc.invalidateQueries({ queryKey: ["people", "history", v.id] });
    },
  });
}

export interface PersonPhoto {
  id: string;
  url: string | null;
  created_at: string;
  quality: unknown;
  /** Whether the engine made a template of the photo. */
  template: boolean;
}

const photosKey = (personId: string | null) => ["people", "photos", personId];

export function usePersonPhotos(personId: string | null) {
  return useQuery({
    queryKey: photosKey(personId),
    enabled: !!personId,
    queryFn: async (): Promise<PersonPhoto[]> => {
      const rows = await must<Record<string, unknown>[]>(
        db.from("enrollment_images").select("id, image_url, created_at, quality").eq("person_id", personId).order("created_at", { ascending: false }),
      );
      const ids = (rows ?? []).map((r) => String(r.id));
      const made = new Set<string>();
      if (ids.length) {
        const t = await must<{ enrollment_image_id: string | null }[]>(
          db.from("face_embeddings").select("enrollment_image_id").in("enrollment_image_id", ids),
        );
        for (const e of t ?? []) if (e.enrollment_image_id) made.add(e.enrollment_image_id);
      }
      const links = await photoLinks((rows ?? []).map((r) => r.image_url as string));
      return (rows ?? []).map((r) => ({
        id: String(r.id), url: linkOf(links, r.image_url as string), created_at: String(r.created_at ?? ""),
        quality: r.quality ?? null, template: made.has(String(r.id)),
      }));
    },
  });
}

export function useSaveQuality(personId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { imageId: string; report: QualityReport }) =>
      must(db.rpc("enrollment_image_quality_set", { p_image: v.imageId, p_quality: v.report })),
    onSettled: () => qc.invalidateQueries({ queryKey: photosKey(personId) }),
  });
}

// ── Import ──────────────────────────────────────────────────────────────────

export interface ImportResultRow {
  row: number;
  action: "create" | "update" | "error";
  name: string;
  external_id: string | null;
  errors: string[];
}
export interface ImportResult {
  committed: boolean;
  created: number;
  updated: number;
  failed: number;
  rows: ImportResultRow[];
}

export function useImportPeople() {
  const tenantId = useTenantId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { rows: ImportRow[]; commit: boolean }): Promise<ImportResult> => {
      const data = await must<Record<string, unknown>>(db.rpc("persons_import", { p_tenant: tenantId, p_rows: v.rows, p_commit: v.commit }));
      const rows = (Array.isArray(data?.rows) ? data.rows : []) as Record<string, unknown>[];
      return {
        committed: data?.committed === true, created: Number(data?.created) || 0, updated: Number(data?.updated) || 0,
        failed: Number(data?.failed) || 0,
        rows: rows.map((r) => ({
          row: Number(r.row) || 0, action: (["create", "update"].includes(String(r.action)) ? r.action : "error") as ImportResultRow["action"],
          name: String(r.name ?? ""), external_id: (r.external_id as string) || null,
          errors: Array.isArray(r.errors) ? r.errors.map(String) : [],
        })),
      };
    },
    onSuccess: (r) => {
      if (!r.committed) return;
      qc.invalidateQueries({ queryKey: ["persons", tenantId] });
      qc.invalidateQueries({ queryKey: ["people"] });
    },
  });
}

// ── Named watchlists ────────────────────────────────────────────────────────

export interface NamedList {
  id: string;
  name: string;
  description: string;
  status: "active" | "paused";
  site_ids: string[];
  valid_until: string | null;
  members: number;
}
export interface ListMember { person_id: string; watchlist_id: string }

const listsKey = (tenantId: string) => ["people", "lists", tenantId];

export function useNamedLists(enabled = true) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: listsKey(tenantId),
    enabled: enabled && !!tenantId,
    queryFn: async (): Promise<{ lists: NamedList[]; members: ListMember[] }> => {
      const [lists, members] = await Promise.all([
        must<Record<string, unknown>[]>(
          db.from("watchlists").select("id, name, description, status, site_ids, valid_until").eq("tenant_id", tenantId).order("name"),
        ),
        must<ListMember[]>(db.from("watchlist_members").select("person_id, watchlist_id").eq("tenant_id", tenantId).limit(20000)),
      ]);
      const count = new Map<string, number>();
      for (const m of members ?? []) count.set(m.watchlist_id, (count.get(m.watchlist_id) ?? 0) + 1);
      return {
        members: members ?? [],
        lists: (lists ?? []).map((l) => ({
          id: String(l.id), name: String(l.name), description: String(l.description ?? ""),
          status: l.status === "paused" ? "paused" : "active",
          site_ids: Array.isArray(l.site_ids) ? l.site_ids.map(String) : [],
          valid_until: (l.valid_until as string) || null, members: count.get(String(l.id)) ?? 0,
        })),
      };
    },
  });
}

export function useSites(enabled = true) {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["people", "sites", tenantId],
    enabled: enabled && !!tenantId,
    queryFn: () => must<{ id: string; name: string }[]>(db.from("sites").select("id, name").eq("tenant_id", tenantId).order("name")),
  });
}

function useListsChanged() {
  const tenantId = useTenantId();
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: listsKey(tenantId) });
    qc.invalidateQueries({ queryKey: ["people", "history"] });
  };
}

export function useSaveList() {
  const tenantId = useTenantId();
  const done = useListsChanged();
  return useMutation({
    mutationFn: async (l: { id?: string; name: string; description: string; status: "active" | "paused"; site_ids: string[]; valid_until: string | null }) => {
      const row = { name: l.name.trim(), description: l.description.trim() || null, status: l.status, site_ids: l.site_ids, valid_until: l.valid_until };
      if (l.id) await must(db.from("watchlists").update(row).eq("id", l.id).select("id"));
      else await must(db.from("watchlists").insert({ ...row, tenant_id: tenantId }).select("id"));
    },
    onSuccess: done,
  });
}

export function useDeleteList() {
  const done = useListsChanged();
  return useMutation({
    mutationFn: async (id: string) => { await must(db.from("watchlists").delete().eq("id", id).select("id")); },
    onSuccess: done,
  });
}

export function useListMembership() {
  const done = useListsChanged();
  return useMutation({
    mutationFn: async (v: { listId: string; personId: string; on: boolean }) => {
      if (v.on) await must(db.from("watchlist_members").insert({ watchlist_id: v.listId, person_id: v.personId }).select("person_id"));
      else await must(db.from("watchlist_members").delete().eq("watchlist_id", v.listId).eq("person_id", v.personId).select("person_id"));
    },
    onSuccess: done,
  });
}

/** Whether a list applies now: active and not past its end date. */
export function listState(l: Pick<NamedList, "status" | "valid_until">, now: Date = new Date()): "active" | "paused" | "expired" {
  if (l.valid_until && new Date(l.valid_until).getTime() <= now.getTime()) return "expired";
  return l.status;
}
