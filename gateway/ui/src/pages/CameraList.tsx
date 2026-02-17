import { useEffect, useState } from "react";
import { Camera, Trash2, RefreshCw, Upload, Loader2 } from "lucide-react";
import { getCameras, deleteCamera, syncCameras } from "@/lib/api";
import { toast } from "sonner";
import GlassCard from "@/components/GlassCard";
import StatusPill from "@/components/StatusPill";

interface LocalCamera {
  id: string;
  name: string;
  type: string;
  ip: string;
  port: number;
  rtsp_url: string;
  status: string;
  location?: string;
  tags?: string;
  xaddr?: string;
  created_at?: string;
}

export default function CameraList() {
  const [cameras, setCameras] = useState<LocalCamera[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const load = async () => {
    setLoading(true);
    try { setCameras(await getCameras()); }
    catch { /* not available yet */ }
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const handleDelete = async (id: string) => {
    if (!confirm("Remove this camera?")) return;
    try { await deleteCamera(id); toast.success("Camera removed"); load(); }
    catch (e: any) { toast.error(e.message); }
  };

  const handleSync = async () => {
    setSyncing(true);
    try { await syncCameras(); toast.success("Cameras synced to FRS"); }
    catch (e: any) { toast.error(e.message); }
    setSyncing(false);
  };

  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">Cameras</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide">{cameras.length} camera(s) registered</p>
        </div>
        <div className="flex gap-3">
          <button onClick={load} className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
            <RefreshCw className="w-4 h-4" strokeWidth={1.5} /> Refresh
          </button>
          <button onClick={handleSync} disabled={syncing}
            className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
            {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" strokeWidth={1.5} />}
            Sync to FRS
          </button>
        </div>
      </div>

      {loading && (
        <div className="flex justify-center py-20"><Loader2 className="w-6 h-6 text-muted-foreground animate-spin" /></div>
      )}

      {!loading && cameras.length === 0 && (
        <GlassCard className="p-12 text-center">
          <Camera className="w-12 h-12 text-muted-foreground/20 mx-auto mb-4" strokeWidth={1} />
          <p className="text-sm text-muted-foreground">No cameras registered yet. Use Discovery or Add Camera.</p>
        </GlassCard>
      )}

      <div className="space-y-3">
        {cameras.map((cam, i) => (
          <GlassCard key={cam.id} delay={i * 60} className="p-4 flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className="w-10 h-10 bg-background rounded flex items-center justify-center">
                <Camera className="w-5 h-5 text-muted-foreground/30" strokeWidth={1} />
              </div>
              <div>
                <p className="text-sm text-foreground">{cam.name}</p>
                <p className="text-xs text-muted-foreground font-mono">
                  {cam.ip || cam.rtsp_url || "—"} · {cam.type}
                  {cam.location && ` · ${cam.location}`}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              {cam.tags && <span className="text-[10px] text-muted-foreground">{cam.tags}</span>}
              <StatusPill status={cam.status} />
              <button onClick={() => handleDelete(cam.id)} className="text-destructive/60 hover:text-destructive transition-colors">
                <Trash2 className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
          </GlassCard>
        ))}
      </div>
    </div>
  );
}
