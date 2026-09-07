import { useCallback, useEffect, useState } from "react";
import { Save, Loader2, Unlink, Link, RefreshCw, Trash2, Download, ShieldCheck, ArrowUpCircle, ExternalLink } from "lucide-react";
import {
  getStatus,
  pair,
  unpair,
  getServiceManagerStatus,
  cleanupDuplicateServices,
  restartCanonicalService,
  exportServiceLogsUrl,
  checkForUpdate,
  applyUpdate,
  getToken,
  setToken,
  type UpdateInfo,
  type ServiceManagerStatus,
} from "@/lib/api";
import { toast } from "sonner";
import GlassCard from "@/components/GlassCard";
import InputField from "@/components/InputField";
import StatusPill from "@/components/StatusPill";

export default function SettingsPage() {
  const [status, setStatus] = useState<any>(null);
  const [pairingCode, setPairingCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [unpairing, setUnpairing] = useState(false);
  const [svcStatus, setSvcStatus] = useState<ServiceManagerStatus | null>(null);
  const [svcLoading, setSvcLoading] = useState(false);
  const [svcAction, setSvcAction] = useState<"" | "cleanup" | "restart">("");
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateApplying, setUpdateApplying] = useState(false);
  // Injected by the gateway when this page is opened on the gateway machine.
  // Opened from elsewhere on the LAN, the operator pastes it once.
  const [apiKey, setApiKey] = useState("");
  const keyIsInjected = typeof window !== "undefined" && !!window.__AYONIX_GATEWAY_TOKEN__;

  useEffect(() => { setApiKey(getToken()); }, []);

  const handleSaveKey = () => {
    setToken(apiKey);
    toast.success("API key saved for this browser");
    getStatus().then(setStatus).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)));
  };

  useEffect(() => { getStatus().then(setStatus).catch(() => {}); }, []);

  const refreshSvc = useCallback(async () => {
    setSvcLoading(true);
    try { setSvcStatus(await getServiceManagerStatus()); }
    catch (e: any) { toast.error(`Service status: ${e.message}`); }
    setSvcLoading(false);
  }, []);

  useEffect(() => { refreshSvc(); }, [refreshSvc]);

  const handleCheckUpdate = useCallback(async () => {
    setUpdateChecking(true);
    try {
      const info = await checkForUpdate();
      setUpdateInfo(info);
      if (!info.update_available) toast.success(`Up to date (v${info.current})`);
    } catch (e: any) { toast.error(`Update check failed: ${e.message}`); }
    setUpdateChecking(false);
  }, []);

  // Auto-check on mount
  useEffect(() => { handleCheckUpdate(); }, [handleCheckUpdate]);

  const handleApplyUpdate = async () => {
    if (!updateInfo?.update_available) return;
    if (!confirm(`Update gateway from v${updateInfo.current} to v${updateInfo.latest}?\n\nThe service will briefly restart. Your pairing and cameras will be preserved.`)) return;
    setUpdateApplying(true);
    try {
      const res = await applyUpdate();
      toast.success(res.message || "Update launched");
    } catch (e: any) { toast.error(e.message); }
    setUpdateApplying(false);
  };

  const handleCleanup = async () => {
    setSvcAction("cleanup");
    try {
      const res: any = await cleanupDuplicateServices();
      const n = (res?.deleted_services || []).length;
      toast.success(`Removed ${n} duplicate service${n === 1 ? "" : "s"}`);
      await refreshSvc();
    } catch (e: any) { toast.error(e.message); }
    setSvcAction("");
  };

  const handleRestart = async () => {
    setSvcAction("restart");
    try {
      await restartCanonicalService();
      toast.success("Restarted Ayonix Camera Gateway");
      await refreshSvc();
    } catch (e: any) { toast.error(e.message); }
    setSvcAction("");
  };

  const handlePair = async () => {
    if (!pairingCode.trim()) { toast.error("Enter a pairing code"); return; }
    setPairing(true);
    try {
      await pair(pairingCode.trim());
      toast.success("Gateway paired successfully");
      setPairingCode("");
      setStatus(await getStatus());
    } catch (e: any) { toast.error(e.message); }
    setPairing(false);
  };

  const handleUnpair = async () => {
    if (!confirm("Unpair from current tenant? Cameras will stop syncing.")) return;
    setUnpairing(true);
    try { await unpair(); toast.success("Unpaired"); setStatus(await getStatus()); }
    catch (e: any) { toast.error(e.message); }
    setUnpairing(false);
  };

  return (
    <div className="space-y-10 max-w-2xl">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Settings</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">Gateway configuration and FRS connection</p>
      </div>

      {/* Gateway API key */}
      <GlassCard className="overflow-hidden">
        <div className="px-6 py-5 border-b border-border/30">
          <p className="text-sm text-foreground">Gateway API Key</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Required for every request to this gateway
          </p>
        </div>
        <div className="px-6 py-5 space-y-4">
          {keyIsInjected ? (
            <p className="text-xs text-muted-foreground leading-relaxed">
              This console is running on the gateway machine, so the key is applied
              automatically. To manage this gateway from another computer, copy the key
              from <code className="text-foreground">~/.ayonix-gateway/api_key</code> and
              paste it into that browser&apos;s Settings page.
            </p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Paste the key from <code className="text-foreground">~/.ayonix-gateway/api_key</code> on
                the gateway machine. It is stored in this browser only.
              </p>
              <InputField
                label="API Key"
                type="password"
                value={apiKey}
                onChange={setApiKey}
                placeholder="Paste the gateway API key"
              />
              <button
                onClick={handleSaveKey}
                className="px-5 py-2.5 bg-primary text-primary-foreground rounded text-sm tracking-wide hover:opacity-90 transition-opacity"
              >
                Save Key
              </button>
            </>
          )}
        </div>
      </GlassCard>

      {/* Connection Status */}
      <GlassCard className="overflow-hidden" delay={50}>
        <div className="px-6 py-5 border-b border-border/30">
          <p className="text-sm text-foreground">FRS Connection</p>
          <p className="text-xs text-muted-foreground mt-0.5">Link this gateway to your Ayonix FRS tenant</p>
        </div>
        <div className="px-6 py-5 space-y-4">
          {status?.paired ? (
            <>
              <div className="flex items-center gap-3">
                <StatusPill status="ONLINE" />
                <span className="text-sm text-foreground">Connected to {status.tenant_name}</span>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground font-mono">Gateway ID: {status.gateway_id}</p>
                <p className="text-xs text-muted-foreground font-mono">API: {status.cloud_api_base}</p>
              </div>
              <button onClick={handleUnpair} disabled={unpairing}
                className="flex items-center gap-2 px-4 py-2 text-sm border border-destructive/30 text-destructive rounded hover:bg-destructive/10 transition-colors disabled:opacity-50">
                {unpairing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Unlink className="w-4 h-4" strokeWidth={1.5} />}
                Unpair
              </button>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">Not paired. Enter a pairing code from your FRS dashboard.</p>
              <InputField label="Pairing Code" value={pairingCode} onChange={setPairingCode} placeholder="ABCD1234" />
              <button onClick={handlePair} disabled={pairing}
                className="flex items-center gap-2 px-5 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
                {pairing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link className="w-4 h-4" strokeWidth={1.5} />}
                Pair Gateway
              </button>
            </>
          )}
        </div>
      </GlassCard>

      {/* Gateway Info */}
      <GlassCard className="overflow-hidden" delay={100}>
        <div className="px-6 py-5 border-b border-border/30">
          <p className="text-sm text-foreground">Gateway Info</p>
        </div>
        <div className="px-6 py-5 space-y-3">
          <div className="flex justify-between"><span className="text-xs text-muted-foreground">Version</span><span className="text-xs text-foreground">{status?.version || "—"}</span></div>
          <div className="flex justify-between"><span className="text-xs text-muted-foreground">Service Port</span><span className="text-xs text-foreground font-mono">127.0.0.1:17610</span></div>
          <div className="flex justify-between"><span className="text-xs text-muted-foreground">Config Dir</span><span className="text-xs text-foreground font-mono">~/.ayonix-gateway/</span></div>
        </div>
      </GlassCard>

      {/* Updates */}
      <GlassCard className="overflow-hidden" delay={150}>
        <div className="px-6 py-5 border-b border-border/30 flex items-center justify-between">
          <div>
            <p className="text-sm text-foreground flex items-center gap-2">
              <ArrowUpCircle className="w-4 h-4" strokeWidth={1.5} />
              Updates
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">Update the gateway in place — pairing and cameras are preserved</p>
          </div>
          <button
            onClick={handleCheckUpdate}
            disabled={updateChecking}
            className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 disabled:opacity-50"
          >
            {updateChecking ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" strokeWidth={1.5} />}
            Check
          </button>
        </div>
        <div className="px-6 py-5 space-y-4">
          <div className="text-xs space-y-1">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Current version</span>
              <span className="font-mono text-foreground">v{updateInfo?.current || status?.version || "—"}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Latest version</span>
              <span className="font-mono text-foreground">{updateInfo?.latest ? `v${updateInfo.latest}` : "—"}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Platform</span>
              <span className="font-mono text-foreground">{updateInfo?.platform || "—"}</span>
            </div>
          </div>

          {updateInfo?.update_available ? (
            <div className="space-y-3">
              <div className="p-3 rounded border border-primary/30 bg-primary/5 text-xs text-foreground">
                A new version is available. Click <span className="font-medium">Update now</span> to download and install it automatically.
                {updateInfo.platform !== "windows" && (
                  <span className="block text-muted-foreground mt-1">
                    On {updateInfo.platform}, the installer will be downloaded; you'll need to open it to complete the update.
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={handleApplyUpdate}
                  disabled={updateApplying}
                  className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
                >
                  {updateApplying ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowUpCircle className="w-4 h-4" strokeWidth={1.5} />}
                  Update now
                </button>
                {updateInfo.release_notes_url && (
                  <a
                    href={updateInfo.release_notes_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 px-4 py-2 text-sm border border-border/40 rounded hover:bg-secondary/40 transition-colors"
                  >
                    <ExternalLink className="w-4 h-4" strokeWidth={1.5} />
                    Release notes
                  </a>
                )}
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {updateInfo ? "You're on the latest version." : "Checking for updates…"}
            </p>
          )}
        </div>
      </GlassCard>

      {/* Startup */}
      <GlassCard className="overflow-hidden" delay={200}>
        <div className="px-6 py-5 border-b border-border/30">
          <p className="text-sm text-foreground">Startup & Service</p>
        </div>
        <div className="px-6 py-5 space-y-2">
          <p className="text-xs text-muted-foreground">The gateway service is managed by systemd. It starts automatically on boot and restarts on failure.</p>
          <p className="text-xs text-muted-foreground font-mono">sudo systemctl status ayonix-gateway</p>
          <p className="text-xs text-muted-foreground font-mono">sudo journalctl -u ayonix-gateway -f</p>
        </div>
      </GlassCard>

      {/* Service Manager (Windows) */}
      <GlassCard className="overflow-hidden" delay={300}>
        <div className="px-6 py-5 border-b border-border/30 flex items-center justify-between">
          <div>
            <p className="text-sm text-foreground flex items-center gap-2">
              <ShieldCheck className="w-4 h-4" strokeWidth={1.5} />
              Service Manager
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Enforce a single canonical Windows Service: <span className="font-mono">AyonixCameraGateway</span>
            </p>
          </div>
          <button
            onClick={refreshSvc}
            className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1"
            disabled={svcLoading}
          >
            {svcLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" strokeWidth={1.5} />}
            Refresh
          </button>
        </div>
        <div className="px-6 py-5 space-y-4">
          {!svcStatus ? (
            <p className="text-xs text-muted-foreground">Loading service status…</p>
          ) : svcStatus.platform !== "Windows" ? (
            <p className="text-xs text-muted-foreground">
              Service Manager actions are only available on Windows. This host is <span className="font-mono">{svcStatus.platform}</span>.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 rounded border border-border/40">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Services</p>
                  <p className="text-2xl font-display text-foreground">{svcStatus.service_count}</p>
                  <p className="text-[10px] text-muted-foreground mt-0.5">
                    {svcStatus.duplicate_count} duplicate{svcStatus.duplicate_count === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="p-3 rounded border border-border/40">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Processes</p>
                  <p className="text-2xl font-display text-foreground">{svcStatus.process_count}</p>
                  <p className="text-[10px] text-muted-foreground mt-0.5">gateway exes running</p>
                </div>
              </div>

              <div className="text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Canonical state</span>
                  <span className="font-mono text-foreground">{svcStatus.canonical_state}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Scheduled tasks</span>
                  <span className="font-mono text-foreground">{svcStatus.scheduled_task_count}</span>
                </div>
              </div>

              {svcStatus.duplicates.length > 0 && (
                <div className="text-xs">
                  <p className="text-muted-foreground mb-1">Duplicate services detected:</p>
                  <ul className="space-y-1">
                    {svcStatus.duplicates.map((d, i) => (
                      <li key={i} className="font-mono text-foreground">
                        {d.Name} <span className="text-muted-foreground">— {d.DisplayName} ({d.State})</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  onClick={handleCleanup}
                  disabled={!!svcAction}
                  className="flex items-center gap-2 px-4 py-2 text-sm border border-destructive/30 text-destructive rounded hover:bg-destructive/10 transition-colors disabled:opacity-50"
                >
                  {svcAction === "cleanup" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" strokeWidth={1.5} />}
                  Cleanup duplicates
                </button>
                <button
                  onClick={handleRestart}
                  disabled={!!svcAction}
                  className="flex items-center gap-2 px-4 py-2 text-sm border border-border/40 rounded hover:bg-secondary/40 transition-colors disabled:opacity-50"
                >
                  {svcAction === "restart" ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" strokeWidth={1.5} />}
                  Restart single service
                </button>
                <a
                  href={exportServiceLogsUrl()}
                  className="flex items-center gap-2 px-4 py-2 text-sm border border-border/40 rounded hover:bg-secondary/40 transition-colors"
                >
                  <Download className="w-4 h-4" strokeWidth={1.5} />
                  Export service logs
                </a>
              </div>
            </>
          )}
        </div>
      </GlassCard>
    </div>
  );
}
