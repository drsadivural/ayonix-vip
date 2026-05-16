import { useEffect, useState } from "react";
import { Loader2, Play, Pause, RotateCcw, Activity } from "lucide-react";
import { toast } from "sonner";
import { API_BASE, isOfflineMode } from "@/lib/offlineMode";

interface WorkerRow {
  camera_id: string;
  name: string;
  enabled: boolean;
  running: boolean;
  last_frame_at?: string | null;
  fps?: number | null;
  faces_seen?: number | null;
  last_error?: string | null;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/api${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const text = await res.text();
  let data: any = {};
  try { data = text ? JSON.parse(text) : {}; } catch {}
  if (!res.ok) throw new Error(data?.detail || data?.error || `HTTP ${res.status}`);
  return data as T;
}

export default function CameraWorkersPanel() {
  const [rows, setRows] = useState<WorkerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    try {
      const data = await api<{ workers: WorkerRow[] }>("/camera-workers/status");
      setRows(data.workers || []);
    } catch (e: any) {
      // silent — backend may be down
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOfflineMode) return;
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, []);

  if (!isOfflineMode) return null;

  const act = async (id: string, op: "enable" | "disable" | "restart-worker") => {
    setBusy(id + op);
    try {
      await api(`/cameras/${id}/${op}`, { method: "POST" });
      toast.success(`Worker ${op}d`);
      await load();
    } catch (e: any) {
      toast.error(e.message || "Failed");
    } finally {
      setBusy(null);
    }
  };

  if (loading || rows.length === 0) return null;

  return (
    <div className="glass-card rounded p-4 space-y-3">
      <div className="flex items-center gap-2 text-sm text-foreground">
        <Activity className="w-4 h-4 text-gold" strokeWidth={1.5} />
        <span className="font-medium">Always-On Recognition Workers</span>
        <span className="text-xs text-muted-foreground ml-auto">
          {rows.filter((r) => r.running).length}/{rows.length} running
        </span>
      </div>
      <div className="divide-y divide-border/30">
        {rows.map((r) => (
          <div key={r.camera_id} className="flex items-center gap-3 py-2 text-xs">
            <span
              className={`w-2 h-2 rounded-full ${
                r.running ? "bg-emerald-400 animate-pulse" : r.enabled ? "bg-amber-400" : "bg-muted-foreground/40"
              }`}
            />
            <span className="text-foreground flex-1 truncate">{r.name}</span>
            <span className="text-muted-foreground tabular-nums w-14 text-right">
              {r.fps ? `${r.fps.toFixed(1)} fps` : "—"}
            </span>
            <span className="text-muted-foreground tabular-nums w-16 text-right">
              {r.faces_seen != null ? `${r.faces_seen} faces` : "—"}
            </span>
            <button
              onClick={() => act(r.camera_id, r.enabled ? "disable" : "enable")}
              disabled={busy === r.camera_id + (r.enabled ? "disable" : "enable")}
              className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
              title={r.enabled ? "Disable worker" : "Enable worker"}
            >
              {r.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>
            <button
              onClick={() => act(r.camera_id, "restart-worker")}
              disabled={busy === r.camera_id + "restart-worker"}
              className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
              title="Restart worker"
            >
              {busy === r.camera_id + "restart-worker" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        ))}
      </div>
      {rows.some((r) => r.last_error) && (
        <p className="text-[10px] text-amber-400/80">
          One or more workers reported errors. Check inference-server logs.
        </p>
      )}
    </div>
  );
}