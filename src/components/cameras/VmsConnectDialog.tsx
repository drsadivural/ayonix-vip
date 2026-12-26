/**
 * Connect to VMS, as a pop-up: the platform, the VMS server's address and
 * login, Test connection (signs in and counts its cameras) and Connect (adds
 * them, read by the chosen device from the VMS's own streams). What a login
 * is differs: HikCentral has a partner key and secret, Genetec also an
 * application ID; each platform says what must be on in it.
 */
import { useState } from "react";
import { Eye, EyeOff, Loader2, MonitorPlay, PlugZap, CheckCircle2, AlertCircle } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/hooks/useGateways";
import { API_BASE, isOfflineMode } from "@/lib/offlineMode";

interface VmsPlatformInfo {
  value: "nx" | "hikcentral" | "milestone" | "genetec";
  label: string;
  user: string;
  password: string;
  host: string;
  /** Genetec's application ID; HikCentral's user the key acts for. */
  app?: { label: string; placeholder: string; required: boolean };
  /** Where the video comes from, when it is a service of its own. */
  video?: { label: string; placeholder: string };
  /** What must be on in the VMS. */
  needs: string;
}

export const VMS_CHOICES: readonly VmsPlatformInfo[] = [
  { value: "nx", label: "Network Optix Nx Witness", user: "Username", password: "Password", host: "192.168.1.20 (port 7001)",
    needs: "Use an Nx user that may view the cameras, with digest authentication allowed for it in Nx (its video needs that)." },
  { value: "hikcentral", label: "Hikvision HikCentral Professional", user: "Partner key (AppKey)", password: "Partner secret (AppSecret)", host: "192.168.1.20 or 192.168.1.20:8080",
    app: { label: "HikCentral user", placeholder: "admin", required: false },
    needs: "Turn on OpenAPI in HikCentral (System, Third-Party Integration, Integrate via OpenAPI Gateway) and add a partner there: it gives the key and secret." },
  { value: "milestone", label: "Milestone XProtect", user: "Basic user", password: "Password", host: "Management server, 192.168.1.20",
    video: { label: "Open Network Bridge (optional)", placeholder: "Same address, port 554" },
    needs: "Needs XProtect's API Gateway and Open Network Bridge installed, and a basic user (not a Windows one) that may view the cameras." },
  { value: "genetec", label: "Genetec Security Center", user: "Username", password: "Password", host: "192.168.1.20 (port 4590)",
    app: { label: "Application ID", placeholder: "From your Genetec SDK certificate", required: true },
    video: { label: "Media Gateway (optional)", placeholder: "Read from Security Center" },
    needs: "Needs the Web-based SDK and Media Gateway roles on, a user allowed to log on using the SDK, and an SDK certificate in the Genetec licence." },
];
export type VmsChoice = VmsPlatformInfo["value"];

export interface VmsDevice {
  id: string;
  name: string;
}

type Check = { kind: "ok"; text: string } | { kind: "error"; text: string } | null;

/** Ask the server (online) or the local engine (offline) to test or connect. */
export async function vmsRequest(body: {
  tenant_id: string; gateway_id: string; platform: VmsChoice; host: string; username: string; password: string; app_id?: string; video_host?: string; test: boolean;
}): Promise<{ note?: string; cameras?: number; online?: number; found?: number; added?: number; refused?: { name: string; error: string }[] }> {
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
  const [appId, setAppId] = useState("");
  const [videoHost, setVideoHost] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [deviceId, setDeviceId] = useState<string>(defaultDeviceId ?? devices[0]?.id ?? "");
  const [busy, setBusy] = useState<"test" | "connect" | null>(null);
  const [check, setCheck] = useState<Check>(null);

  const choice = VMS_CHOICES.find((c) => c.value === platform);
  const reader = isOfflineMode ? "local" : deviceId || defaultDeviceId || devices[0]?.id || "";
  const missing = !platform ? "Choose the VMS platform"
    : isOfflineMode && platform !== "nx" ? `${choice?.label} needs the online server: this offline console connects Nx Witness`
    : !host.trim() ? "Enter the VMS server's IP address or hostname"
    : !username.trim() ? `Enter the ${platform === "hikcentral" ? "partner key" : "username"}`
    : choice?.app?.required && !appId.trim() ? `Enter the ${choice.app.label.toLowerCase()}`
    : null;
  const needsDevice = !isOfflineMode && !reader;

  const run = async (test: boolean) => {
    if (missing || !platform) return;
    if (!test && needsDevice) return;
    setBusy(test ? "test" : "connect");
    setCheck(null);
    try {
      const out = await vmsRequest({ tenant_id: tenantId, gateway_id: reader, platform, host: host.trim(), username: username.trim(), password,
        ...(choice?.app && appId.trim() ? { app_id: appId.trim() } : {}),
        ...(choice?.video && videoHost.trim() ? { video_host: videoHost.trim() } : {}),
        test });
      if (test) {
        const n = out.cameras ?? 0;
        setCheck({ kind: "ok", text: `Connected: ${n} camera${n === 1 ? "" : "s"} found${out.online != null ? `, ${out.online} online` : ""}${out.note ? `. ${out.note}` : ""}` });
      } else {
        const refused = out.refused ?? [];
        const already = refused.filter((r) => r.error === "already added").length;
        toast.success(`${out.added ?? 0} camera${out.added === 1 ? "" : "s"} added from ${choice?.label}`, {
          description: [already ? `${already} already added` : "", refused.length - already ? `${refused.length - already} not added: ${refused.find((r) => r.error !== "already added")?.error}` : "", out.note ?? ""].filter(Boolean).join(" · ") || undefined,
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
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto" data-testid="vms-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><MonitorPlay className="h-5 w-5 text-brand" strokeWidth={1.5} />Connect to VMS</DialogTitle>
          <DialogDescription>Add the cameras of a video management system.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(false); }}>
          <div>
            <label htmlFor="vms-platform" className={label}>VMS platform</label>
            <select id="vms-platform" value={platform} onChange={(e) => { setPlatform(e.target.value as VmsChoice); setCheck(null); setAppId(""); setVideoHost(""); }} className={field}>
              <option value="">Select VMS</option>
              {VMS_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            {choice && <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground" data-testid="vms-needs">{choice.needs}</p>}
          </div>
          <div>
            <label htmlFor="vms-host" className={label}>IP address / hostname</label>
            <input id="vms-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder={choice?.host ?? "192.168.1.20 or vms.example.local"} className={field} autoComplete="off" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="vms-user" className={label}>{choice?.user ?? "Username"}</label>
              <input id="vms-user" value={username} onChange={(e) => setUsername(e.target.value)} className={field} autoComplete="off" />
            </div>
            <div>
              <label htmlFor="vms-password" className={label}>{choice?.password ?? "Password"}</label>
              <div className="relative">
                <input id="vms-password" type={showPassword ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} className={`${field} pr-9`} autoComplete="new-password" />
                <button type="button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  {showPassword ? <EyeOff className="h-4 w-4" strokeWidth={1.5} /> : <Eye className="h-4 w-4" strokeWidth={1.5} />}
                </button>
              </div>
            </div>
          </div>
          {choice?.app && (
            <div>
              <label htmlFor="vms-app" className={label}>{choice.app.label}</label>
              <input id="vms-app" value={appId} onChange={(e) => setAppId(e.target.value)} placeholder={choice.app.placeholder} className={field} autoComplete="off" />
            </div>
          )}
          {choice?.video && (
            <div>
              <label htmlFor="vms-video" className={label}>{choice.video.label}</label>
              <input id="vms-video" value={videoHost} onChange={(e) => setVideoHost(e.target.value)} placeholder={choice.video.placeholder} className={field} autoComplete="off" />
            </div>
          )}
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
