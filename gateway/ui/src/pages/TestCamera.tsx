import { useState } from "react";
import { Wifi, Loader2, Camera, Image } from "lucide-react";
import { testRtsp, getSnapshot } from "@/lib/api";
import { toast } from "sonner";
import GlassCard from "@/components/GlassCard";
import InputField from "@/components/InputField";

export default function TestCamera() {
  const [url, setUrl] = useState("");
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const [loadingSnap, setLoadingSnap] = useState(false);

  const handleTest = async () => {
    if (!url) { toast.error("Enter an RTSP URL"); return; }
    setTesting(true); setResult(null); setSnapshot(null);
    try { setResult(await testRtsp(url)); }
    catch (e: any) { toast.error(e.message); }
    setTesting(false);
  };

  const handleSnapshot = async () => {
    if (!url) return;
    setLoadingSnap(true);
    try {
      const res = await getSnapshot(url);
      if (res.imageBase64) setSnapshot(res.imageBase64);
      else toast.error(res.error || "Failed");
    } catch (e: any) { toast.error(e.message); }
    setLoadingSnap(false);
  };

  return (
    <div className="space-y-10 max-w-3xl">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Test Camera</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">Verify RTSP connection, preview snapshot, check codec/FPS</p>
      </div>

      <GlassCard className="p-6 space-y-5">
        <InputField label="RTSP URL" value={url} onChange={setUrl} placeholder="rtsp://user:pass@192.168.1.100:554/stream1" />
        <div className="flex gap-3">
          <button onClick={handleTest} disabled={testing || !url}
            className="flex items-center gap-2 px-5 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
            {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wifi className="w-4 h-4" strokeWidth={1.5} />}
            Test Connection
          </button>
          <button onClick={handleSnapshot} disabled={loadingSnap || !url}
            className="flex items-center gap-2 px-5 py-2.5 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors disabled:opacity-50">
            {loadingSnap ? <Loader2 className="w-4 h-4 animate-spin" /> : <Image className="w-4 h-4" strokeWidth={1.5} />}
            Capture Snapshot
          </button>
        </div>
      </GlassCard>

      {result && (
        <GlassCard className="p-6" delay={100}>
          <h3 className="font-display text-xl text-foreground mb-4">Connection Result</h3>
          <div className={`p-4 rounded border ${result.ok ? "border-success/30" : "border-destructive/30"}`}>
            <p className={`text-sm ${result.ok ? "text-success" : "text-destructive"}`}>
              {result.ok ? "✓ Connection successful" : "✗ Connection failed"}
            </p>
            {result.details && (
              <div className="mt-3 grid grid-cols-3 gap-4">
                {result.details.codec && (
                  <div><p className="text-[10px] text-muted-foreground uppercase tracking-widest">Codec</p><p className="text-sm text-foreground mt-1">{result.details.codec}</p></div>
                )}
                {result.details.resolution && (
                  <div><p className="text-[10px] text-muted-foreground uppercase tracking-widest">Resolution</p><p className="text-sm text-foreground mt-1">{result.details.resolution}</p></div>
                )}
                {result.details.fps && (
                  <div><p className="text-[10px] text-muted-foreground uppercase tracking-widest">FPS</p><p className="text-sm text-foreground mt-1">{result.details.fps}</p></div>
                )}
                {result.details.error && (
                  <div className="col-span-3"><p className="text-xs text-destructive">{result.details.error}</p></div>
                )}
              </div>
            )}
          </div>
        </GlassCard>
      )}

      {snapshot && (
        <GlassCard className="overflow-hidden" delay={200}>
          <div className="px-6 py-4 border-b border-border/30">
            <p className="text-sm text-foreground">Snapshot Preview</p>
          </div>
          <div className="aspect-video bg-background">
            <img src={snapshot} alt="Camera snapshot" className="w-full h-full object-contain" />
          </div>
        </GlassCard>
      )}

      {!result && !snapshot && (
        <GlassCard className="p-12 text-center" delay={100}>
          <Camera className="w-12 h-12 text-muted-foreground/20 mx-auto mb-4" strokeWidth={1} />
          <p className="text-sm text-muted-foreground">Enter an RTSP URL and click "Test Connection" to verify.</p>
        </GlassCard>
      )}
    </div>
  );
}
