import { useState, useEffect, useRef } from "react";
import { Search, Loader2, Plus, Wifi, X } from "lucide-react";
import { startDiscovery, getDiscoveryResult, getOnvifProfiles, getOnvifStreamUri, testRtsp, addCamera } from "@/lib/api";
import { toast } from "sonner";
import GlassCard from "@/components/GlassCard";
import InputField from "@/components/InputField";

interface Device {
  ip: string;
  port: number;
  xaddr: string;
  manufacturer: string;
  model: string;
  authRequired: boolean;
}

export default function CameraDiscovery() {
  const [scanning, setScanning] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]);
  const pollRef = useRef<ReturnType<typeof setInterval>>();

  const [adding, setAdding] = useState<Device | null>(null);
  const [creds, setCreds] = useState({ username: "", password: "" });
  const [profiles, setProfiles] = useState<any[]>([]);
  const [selectedProfile, setSelectedProfile] = useState("");
  const [rtspUrl, setRtspUrl] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<any>(null);
  const [saving, setSaving] = useState(false);

  const handleScan = async () => {
    setScanning(true);
    setDevices([]);
    try {
      const { jobId } = await startDiscovery(15);
      pollRef.current = setInterval(async () => {
        try {
          const job = await getDiscoveryResult(jobId);
          if (job.status === "done") {
            clearInterval(pollRef.current);
            setDevices(job.result?.found || []);
            setScanning(false);
          }
        } catch {
          clearInterval(pollRef.current);
          setScanning(false);
        }
      }, 1500);
    } catch (e: any) {
      toast.error(e.message);
      setScanning(false);
    }
  };

  useEffect(() => () => clearInterval(pollRef.current), []);

  const handleAdd = (dev: Device) => {
    setAdding(dev);
    setCreds({ username: "", password: "" });
    setProfiles([]);
    setSelectedProfile("");
    setRtspUrl("");
    setTestResult(null);
  };

  const handleFetchProfiles = async () => {
    if (!adding) return;
    try {
      const res = await getOnvifProfiles(adding.xaddr, creds.username, creds.password);
      setProfiles(res.profiles || []);
      if (res.profiles?.length > 0) setSelectedProfile(res.profiles[0].token);
    } catch (e: any) { toast.error(e.message); }
  };

  const handleGetUri = async () => {
    if (!adding || !selectedProfile) return;
    try {
      const res = await getOnvifStreamUri(adding.xaddr, creds.username, creds.password, selectedProfile);
      setRtspUrl(res.rtspUrl || "");
    } catch (e: any) { toast.error(e.message); }
  };

  const handleTest = async () => {
    if (!rtspUrl) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testRtsp(rtspUrl);
      setTestResult(res);
    } catch (e: any) { toast.error(e.message); }
    setTesting(false);
  };

  const handleSave = async () => {
    if (!adding) return;
    setSaving(true);
    try {
      await addCamera({
        name: `${adding.manufacturer} ${adding.model}`,
        type: "ONVIF",
        ip: adding.ip,
        port: adding.port,
        rtsp_url: rtspUrl,
        onvif_username: creds.username,
        onvif_password: creds.password,
        xaddr: adding.xaddr,
        status: testResult?.ok ? "ONLINE" : "UNKNOWN",
      });
      toast.success("Camera added");
      setAdding(null);
    } catch (e: any) { toast.error(e.message); }
    setSaving(false);
  };

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Camera Discovery</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">Scan local network for ONVIF cameras</p>
      </div>

      <button onClick={handleScan} disabled={scanning}
        className="flex items-center gap-2 px-5 py-3 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity disabled:opacity-50">
        {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" strokeWidth={1.5} />}
        {scanning ? "Scanning…" : "Scan Network"}
      </button>

      {scanning && (
        <GlassCard className="p-5">
          <div className="flex items-center gap-3">
            <Loader2 className="w-5 h-5 text-primary animate-spin" />
            <span className="text-sm text-foreground">Scanning network for ONVIF devices…</span>
          </div>
        </GlassCard>
      )}

      {/* Adding device panel */}
      {adding && (
        <GlassCard className="p-6 border-primary/20">
          <div className="flex items-center justify-between mb-5">
            <p className="text-sm text-foreground">{adding.manufacturer} {adding.model} — {adding.ip}</p>
            <button onClick={() => setAdding(null)}><X className="w-4 h-4 text-muted-foreground" /></button>
          </div>
          <div className="grid grid-cols-2 gap-4 mb-4">
            <InputField label="Username" value={creds.username} onChange={v => setCreds(c => ({ ...c, username: v }))} placeholder="admin" />
            <InputField label="Password" value={creds.password} onChange={v => setCreds(c => ({ ...c, password: v }))} placeholder="••••••" />
          </div>
          <div className="flex gap-2 flex-wrap mb-4">
            <button onClick={handleFetchProfiles} className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors">Get Profiles</button>
            {profiles.length > 0 && (
              <>
                <select value={selectedProfile} onChange={e => setSelectedProfile(e.target.value)}
                  className="bg-background border border-border rounded px-2 py-1 text-xs text-foreground">
                  {profiles.map((p: any) => <option key={p.token} value={p.token}>{p.name}</option>)}
                </select>
                <button onClick={handleGetUri} className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors">Get Stream URI</button>
              </>
            )}
          </div>
          {rtspUrl && (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground font-mono break-all">{rtspUrl}</p>
              {testResult && (
                <div className={`text-xs p-3 rounded border ${testResult.ok ? "border-success/30 text-success" : "border-destructive/30 text-destructive"}`}>
                  {testResult.ok ? `✓ Connected — ${testResult.details?.codec} ${testResult.details?.resolution} ${testResult.details?.fps}` : `✗ ${testResult.details?.error || "Failed"}`}
                </div>
              )}
              <div className="flex gap-2">
                <button onClick={handleTest} disabled={testing}
                  className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors disabled:opacity-50">
                  {testing ? <Loader2 className="w-3 h-3 animate-spin inline mr-1" /> : <Wifi className="w-3 h-3 inline mr-1" />} Test
                </button>
                <button onClick={handleSave} disabled={saving}
                  className="px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
                  {saving ? <Loader2 className="w-3 h-3 animate-spin inline mr-1" /> : <Plus className="w-3 h-3 inline mr-1" />} Save Camera
                </button>
              </div>
            </div>
          )}
        </GlassCard>
      )}

      {/* Results */}
      {!scanning && devices.length > 0 && (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">{devices.length} device(s) found</p>
          {devices.map((d, i) => (
            <GlassCard key={i} delay={i * 60} className="p-4 flex items-center justify-between">
              <div>
                <p className="text-sm text-foreground">{d.manufacturer} {d.model}</p>
                <p className="text-xs text-muted-foreground font-mono">{d.ip}:{d.port}</p>
                {d.authRequired && <p className="text-[10px] text-warning mt-1">Auth required</p>}
              </div>
              <button onClick={() => handleAdd(d)} className="px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded hover:opacity-90">Add</button>
            </GlassCard>
          ))}
        </div>
      )}

      {!scanning && devices.length === 0 && (
        <GlassCard className="p-12 text-center" delay={100}>
          <Search className="w-12 h-12 text-muted-foreground/20 mx-auto mb-4" strokeWidth={1} />
          <p className="text-sm text-muted-foreground">Click "Scan Network" to discover ONVIF cameras on the local network.</p>
        </GlassCard>
      )}
    </div>
  );
}
