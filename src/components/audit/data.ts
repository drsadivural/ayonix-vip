/**
 * The company's audit trail (supabase/migrations/20261230100000_audit_trail.sql):
 * the list, newest first, a page at a time; the check of the chain; and the
 * record that the list was exported. Rows are only ever added by the server.
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";

export interface AuditRow {
  tenant_id: string;
  /** 1, 2, 3 ... within the company. */
  seq: number;
  action: string;
  entity_type: string;
  entity_id: string | null;
  summary: string;
  details: Record<string, unknown>;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  created_at: string;
  prev_hash: string;
  hash: string;
}

export interface AuditFilters {
  since: string | null;
  until: string | null;
  /** An action, or the first part of one ("match" finds match.confirmed, match.rejected ...). */
  action: string | null;
  actorId: string | null;
  query: string;
}

export interface AuditCheck {
  ok: boolean;
  checked: number;
  /** The first entry that is missing, out of place or altered. */
  broken_seq: number | null;
  head_seq: number | null;
  head_hash: string | null;
}

export interface AuditActor {
  id: string;
  name: string;
  role: string | null;
}

// The audit functions and table are newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

async function settle<T>(call: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await call;
  if (error) throw new Error(error.message);
  return data as T;
}

export const PAGE_SIZE = 50;
/** The most entries one export takes. */
export const EXPORT_LIMIT = 10_000;

export function useTenantId(): string {
  const { currentTenant } = useTenant();
  return currentTenant?.id ?? "";
}

const asRow = (r: AuditRow): AuditRow => ({ ...r, seq: Number(r.seq), details: r.details ?? {} });

export async function fetchAuditPage(tenantId: string, f: AuditFilters, beforeSeq: number | null, limit = PAGE_SIZE): Promise<AuditRow[]> {
  const rows = await settle<AuditRow[]>(db.rpc("audit_list", {
    p_tenant: tenantId,
    p_since: f.since,
    p_until: f.until,
    p_action: f.action,
    p_actor: f.actorId,
    p_query: f.query.trim() || null,
    p_limit: limit,
    p_before_seq: beforeSeq,
  }));
  return (rows ?? []).map(asRow);
}

/** The trail, newest first; "load more" asks for the entries before the last one shown. */
export function useAuditList(filters: AuditFilters) {
  const tenantId = useTenantId();
  return useInfiniteQuery({
    queryKey: ["audit", "list", tenantId, filters],
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => fetchAuditPage(tenantId, filters, pageParam),
    getNextPageParam: (last) => (last.length < PAGE_SIZE ? undefined : last[last.length - 1].seq),
    enabled: !!tenantId,
  });
}

/** Every entry the filters find (up to EXPORT_LIMIT), for the export. */
export async function fetchAllAudit(tenantId: string, f: AuditFilters): Promise<{ rows: AuditRow[]; truncated: boolean }> {
  const rows: AuditRow[] = [];
  let before: number | null = null;
  for (;;) {
    const page = await fetchAuditPage(tenantId, f, before, 500);
    rows.push(...page);
    if (page.length < 500) return { rows, truncated: false };
    if (rows.length >= EXPORT_LIMIT) return { rows: rows.slice(0, EXPORT_LIMIT), truncated: true };
    before = page[page.length - 1].seq;
  }
}

/** Checks the chain from its start: intact, or where it breaks. */
export function useAuditVerify() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["audit", "verify", tenantId],
    queryFn: async () => {
      const rows = await settle<AuditCheck[]>(db.rpc("audit_verify", { p_tenant: tenantId }));
      const r = rows?.[0];
      if (!r) throw new Error("audit_verify gave no answer");
      return {
        ok: r.ok === true,
        checked: Number(r.checked ?? 0),
        broken_seq: r.broken_seq === null || r.broken_seq === undefined ? null : Number(r.broken_seq),
        head_seq: r.head_seq === null || r.head_seq === undefined ? null : Number(r.head_seq),
        head_hash: r.head_hash ?? null,
      } satisfies AuditCheck;
    },
    enabled: !!tenantId,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

/** Who appears in the recent trail (its newest 1000 entries), for the "who" filter. */
export function useAuditActors() {
  const tenantId = useTenantId();
  return useQuery({
    queryKey: ["audit", "actors", tenantId],
    queryFn: async () => {
      const rows = await settle<{ actor_id: string | null; actor_name: string | null; actor_role: string | null }[]>(
        db.from("audit_trail").select("actor_id, actor_name, actor_role").eq("tenant_id", tenantId).order("seq", { ascending: false }).limit(1000),
      );
      const seen = new Map<string, AuditActor>();
      for (const r of rows ?? []) {
        if (r.actor_id && !seen.has(r.actor_id)) seen.set(r.actor_id, { id: r.actor_id, name: r.actor_name ?? r.actor_id.slice(0, 8), role: r.actor_role });
      }
      return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
    },
    enabled: !!tenantId,
    staleTime: 60_000,
  });
}

/** That the trail was taken out as a file: itself an entry in the trail. */
export function recordAuditExport(tenantId: string, summary: string, details: Record<string, unknown>): Promise<number> {
  return settle<number>(db.rpc("audit_log_action", {
    p_tenant: tenantId,
    p_action: "audit.exported",
    p_entity_type: "audit",
    p_entity_id: null,
    p_summary: summary,
    p_details: details,
  }));
}
