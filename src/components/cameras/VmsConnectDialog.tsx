/**
 * Connect to VMS, as a pop-up: the platform, the VMS server's address and
 * login, Test connection (signs in and counts its cameras) and Connect (adds
 * them, read by the chosen device). Network Optix Nx Witness is read today;
 * Genetec Security Center and Milestone XProtect are listed, and say so.
 */
import { useState } from "react";
import { Eye, EyeOff, Loader2, MonitorPlay, PlugZap, CheckCircle2, AlertCircle } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/hooks/useGateways";
import { API_BASE, isOfflineMode } from "@/lib/offlineMode";

export const VMS_CHOICES = [
  { value: "nx", label: "Network Optix Nx Witness", ready: true },
  { value: "genetec", label: "Genetec Security Center", ready: false },
  { value: "milestone", label: "Milestone XProtect", ready: false },
] as const;
export type VmsChoice = (typeof VMS_CHOICES)[number]["value"];

export interface VmsDevice {
  id: string;
  name: string;
}

type Check = { kind: "ok"; text: string } | { kind: "error"; text: string } | null;

/** Ask the server (online) or the local engine (offline) to test or connect. */
export async function vmsRequest(body: {
  tenant_id: string; gateway_id: string; platform: VmsChoice; host: string; username: string; password: string; test: boolean;
}): Promise<{ cameras?: number; online?: number; found?: number; added?: number; refused?: { name: string; error: string }[] }> {
  if (isOfflineMode) {
    const res = await fetch(`${API_BASE}/api/cameras/import-nx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nx_url: /^https?:\/\//i.test(body.host) ? body.host : `https://${body.host.includes(":") ? body.host : `${body.host}:7001`}`, nx_user: body.username, nx_password: body.password, test: body.test }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    return body.test ? { cameras: data.cameras } : { found: (data.added ?? 0) + (data.existing ?? 0), added: data.added ?? 0, refused: [] };
  }
  return api("/vms", { method: "POST", body: JSON.stringify(body) });
}

export function VmsConnectDialog({ open, onOpenChange, tenantId, devices, defaultDeviceId }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId: string;
  /** The devices that can read the cameras (online gateways). */
  devices: VmsDevice[];
  defaultDeviceId: string | null;
}) {
  const queryClient = useQueryClient();
  const [platform, setPlatform] = useState<VmsChoice | "">("");
  const [host, setHost] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [deviceId, setDeviceId] = useState<string>(defaultDeviceId ?? devices[0]?.id ?? "");
  const [busy, setBusy] = useState<"test" | "connect" | null>(null);
  const [check, setCheck] = useState<Check>(null);

  const choice = VMS_CHOICES.find((c) => c.value === platform);
  const reader = isOfflineMode ? "local" : deviceId || defaultDeviceId || devices[0]?.id || "";
  const missing = !platform ? "Choose the VMS platform"
    : !choice?.ready ? `${choice?.label} can't be connected yet: add its cameras by RTSP, or as an NVR`
    : !host.trim() ? "Enter the VMS server's IP address or hostname"
    : !username.trim() ? "Enter the username"
    : null;
  const needsDevice = !isOfflineMode && !reader;

  const run = async (test: boolean) => {
    if (missing || !platform) return;
    if (!test && needsDevice) return;
    setBusy(test ? "test" : "connect");
    setCheck(null);
    try {
      const out = await vmsRequest({ tenant_id: tenantId, gateway_id: reader, platform, host: host.trim(), username: username.trim(), password, test });
      if (test) {
        const n = out.cameras ?? 0;
        setCheck({ kind: "ok", text: `Connected: ${n} camera${n === 1 ? "" : "s"} found${out.online != null ? `, ${out.online} online` : ""}` });
      } else {
        const refused = out.refused ?? [];
        const already = refused.filter((r) => r.error === "already added").length;
        toast.success(`${out.added ?? 0} camera${out.added === 1 ? "" : "s"} added from ${choice?.label}`, {
          description: [already ? `${already} already added` : "", refused.length - already ? `${refused.length - already} not added: ${refused.find((r) => r.error !== "already added")?.error}` : ""].filter(Boolean).join(" · ") || undefined,
        });
        queryClient.invalidateQueries({ queryKey: ["cameras"] });
        onOpenChange(false);
      }
    } catch (e) {
      setCheck({ kind: "error", text: (e as Error).message.replace(/^\[HTTP \d+\]\s*/, "") });
    } finally {
      setBusy(null);
    }
  };

  const field = "w-full rounded border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none";
  const label = "block text-xs text-muted-foreground mb-1.5";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="vms-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><MonitorPlay className="h-5 w-5 text-brand" strokeWidth={1.5} />Connect to VMS</DialogTitle>
          <DialogDescription>Add the cameras of a video management system.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(false); }}>
          <div>
            <label htmlFor="vms-platform" className={label}>VMS platform</label>
            <select id="vms-platform" value={platform} onChange={(e) => { setPlatform(e.target.value as VmsChoice); setCheck(null); }} className={field}>
              <option value="">Select VMS</option>
              {VMS_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}{c.ready ? "" : " (coming soon)"}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="vms-host" className={label}>IP address / hostname</label>
            <input id="vms-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.20 or vms.example.local" className={field} autoComplete="off" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="vms-user" className={label}>Username</label>
              <input id="vms-user" value={username} onChange={(e) => setUsername(e.target.value)} className={field} autoComplete="off" />
            </div>
            <div>
              <label htmlFor="vms-password" className={label}>Password</label>
              <div className="relative">
                <input id="vms-password" type={showPassword ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} className={`${field} pr-9`} autoComplete="new-password" />
                <button type="button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  {showPassword ? <EyeOff className="h-4 w-4" strokeWidth={1.5} /> : <Eye className="h-4 w-4" strokeWidth={1.5} />}
                </button>
              </div>
            </div>
          </div>
          {!isOfflineMode && (
            <div>
              <label htmlFor="vms-device" className={label}>Cameras read by</label>
              <select id="vms-device" value={reader} onChange={(e) => setDeviceId(e.target.value)} className={field} disabled={devices.length === 0}>
                {devices.length === 0 && <option value="">No gateway online</option>}
                {devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
          )}

          {(check || (platform && missing)) && (
            <p role="status" data-testid="vms-status"
              className={`flex items-start gap-2 rounded border px-3 py-2 text-xs ${check?.kind === "ok" ? "border-success/30 bg-success/10 text-success" : check?.kind === "error" ? "border-destructive/30 bg-destructive/10 text-destructive" : "border-border bg-muted/30 text-muted-foreground"}`}>
              {check?.kind === "ok" ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
              {check ? check.text : missing}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => run(true)} disabled={!!missing || busy !== null} data-testid="vms-test"
              className="flex items-center gap-2 rounded border border-border px-4 py-2 text-sm text-foreground hover:bg-accent transition-colors disabled:opacity-50">
              {busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" strokeWidth={1.5} />}Test connection
            </button>
            <button type="submit" disabled={!!missing || needsDevice || busy !== null} data-testid="vms-connect"
              title={needsDevice ? "A gateway must be online to read the cameras" : undefined}
              className="flex items-center gap-2 rounded bg-primary px-4 py-2 text-sm text-primary-foreground hover:opacity-90 transition-opacity disabled:opacity-50">
              {busy === "connect" && <Loader2 className="h-4 w-4 animate-spin" />}Connect
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
