import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getAuthHeaders } from "@/lib/apiAuth";
import { functionUrl } from "@/lib/backend";

const FUNC_URL = functionUrl("watchlist-api");

export type ChannelType = "email" | "http" | "whatsapp";

export interface AlertChannel {
  id?: string;
  type: ChannelType;
  enabled: boolean;
  config: Record<string, any>;
}

export interface WatchlistItem {
  id: string;
  person_id: string;
  enrollment_id: string | null;
  status: string;
  cooldown_seconds: number;
  last_alert_sent_at: string | null;
  notes: string | null;
  created_at: string;
  person?: { display_name?: string; surname?: string; tags?: string[] };
  channels: AlertChannel[];
  last_log?: { created_at: string; status: string; channel_type: string } | null;
}

async function call(path: string, init: RequestInit = {}) {
  const headers = await getAuthHeaders();
  const r = await fetch(`${FUNC_URL}${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const ct = r.headers.get("content-type") || "";
  const data = ct.includes("application/json") ? await r.json() : await r.text();
  if (!r.ok) throw new Error((data as any)?.error || `HTTP ${r.status}`);
  return data;
}

export function useWatchlist() {
  return useQuery({
    queryKey: ["watchlist"],
    queryFn: async () => {
      const d = (await call("?action=list", { method: "GET" })) as { items: WatchlistItem[] };
      return d.items || [];
    },
    refetchInterval: 30000,
  });
}

export function useCreateWatchlistItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: any) => call("?action=create", { method: "POST", body: JSON.stringify(payload) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["watchlist"] }),
  });
}

export function useUpdateWatchlistItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: any) => call("?action=update", { method: "POST", body: JSON.stringify(payload) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["watchlist"] }),
  });
}

export function useRemoveWatchlistItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call("?action=remove", { method: "POST", body: JSON.stringify({ id }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["watchlist"] }),
  });
}

export function useWatchlistLogs(id: string | null) {
  return useQuery({
    queryKey: ["watchlist-logs", id],
    queryFn: async () => {
      const d = (await call(`?action=logs&id=${id}`, { method: "GET" })) as { logs: any[] };
      return d.logs || [];
    },
    enabled: !!id,
  });
}

export async function testChannel(type: ChannelType, config: Record<string, any>) {
  return call("?action=test_channel", { method: "POST", body: JSON.stringify({ type, config }) });
}
