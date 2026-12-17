import { useState } from "react";
import { Plus, Loader2, Wifi } from "lucide-react";
import { addCamera, testRtsp } from "@/lib/api";
import { toast } from "sonner";
import GlassCard from "@/components/GlassCard";
import InputField from "@/components/InputField";

export default function AddCamera() {
  const [form, setForm] = useState({
    name: "", type: "RTSP" as "ONVIF" | "RTSP" | "WEBCAM",
    ip: "", port: 80, rtsp_url: "", onvif_username: "", onvif_password: "",
    xaddr: "", location: "", tags: "",
  });
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<any>(null);

  const handleTest = async () => {
    if (!form.rtsp_url) { toast.error("Enter an RTSP URL first"); return; }
    setTesting(true); setTestResult(null);
    try { setTestResult(await testRtsp(form.rtsp_url)); }
    catch (e: any) { toast.error(e.message); }
    setTesting(false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) { toast.error("Name required"); return; }
    setSaving(true);
    try {
      await addCamera({ ...form, port: Number(form.port), status: testResult?.ok ? "ONLINE" : "UNKNOWN" });
      toast.success("Camera added");
      setForm({ name: "", type: "RTSP", ip: "", port: 80, rtsp_url: "", onvif_username: "", onvif_password: "", xaddr: "", location: "", tags: "" });
      setTestResult(null);
    } catch (e: any) { toast.error(e.message); }
    setSaving(false);
  };

  const set = (k: string) => (v: string) => setForm(f => ({ ...f, [k]: v }));

  return (
    <div className="space-y-10 max-w-2xl">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Add Camera</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">Manual RTSP / ONVIF camera input</p>
      </div>

      <form onSubmit={handleSave}>
        <GlassCard className="p-6 space-y-5">
          <InputField label="Camera Name" value={form.name} onChange={set("name")} placeholder="e.g., Entrance A" />

          <div>
            <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">Type</label>
            <div className="flex gap-2">
              {(["RTSP", "ONVIF", "WEBCAM"] as const).map(tp => (
                <button key={tp} type="button" onClick={() => setForm(f => ({ ...f, type: tp }))}
                  className={`px-4 py-2 text-xs rounded border transition-all ${form.type === tp ? "border-primary bg-primary/5 text-brand" : "border-border text-muted-foreground hover:border-primary/30"}`}>
                  {tp}
                </button>
              ))}
            </div>
          </div>

          {form.type !== "WEBCAM" && (
            <InputField label="RTSP URL" value={form.rtsp_url} onChange={set("rtsp_url")} placeholder="rtsp://192.168.1.100:554/stream1" />
          )}

          {form.type === "ONVIF" && (
            <>
              <div className="grid grid-cols-2 gap-4">
                <InputField label="IP Address" value={form.ip} onChange={set("ip")} placeholder="192.168.1.100" />
                <InputField label="Port" value={form.port} onChange={set("port")} type="number" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <InputField label="ONVIF Username" value={form.onvif_username} onChange={set("onvif_username")} placeholder="admin" />
                <InputField label="ONVIF Password" value={form.onvif_password} onChange={set("onvif_password")} placeholder="••••••" />
              </div>
              <InputField label="ONVIF Endpoint (xaddr)" value={form.xaddr} onChange={set("xaddr")} placeholder="http://192.168.1.100:80/onvif/device_service" />
            </>
          )}

          <div className="grid grid-cols-2 gap-4">
            <InputField label="Location" value={form.location} onChange={set("location")} placeholder="Building A, Floor 2" />
            <InputField label="Tags" value={form.tags} onChange={set("tags")} placeholder="entrance, outdoor" />
          </div>

          {testResult && (
            <div className={`text-xs p-3 rounded border ${testResult.ok ? "border-success/30 text-success" : "border-destructive/30 text-destructive"}`}>
              {testResult.ok ? `✓ Connected — ${testResult.details?.codec} ${testResult.details?.resolution} ${testResult.details?.fps}` : `✗ ${testResult.details?.error || "Connection failed"}`}
            </div>
          )}

          <div className="flex gap-3 pt-2">
            {form.type !== "WEBCAM" && (
              <button type="button" onClick={handleTest} disabled={testing || !form.rtsp_url}
                className="flex items-center gap-2 px-4 py-2.5 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors disabled:opacity-50">
                {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wifi className="w-4 h-4" strokeWidth={1.5} />}
                Test Connection
              </button>
            )}
            <button type="submit" disabled={saving || !form.name.trim()}
              className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" strokeWidth={1.5} />}
              Save Camera
            </button>
          </div>
        </GlassCard>
      </form>
    </div>
  );
}
