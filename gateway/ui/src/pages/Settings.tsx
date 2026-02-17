import { useEffect, useState } from "react";
import { Save, Loader2, Unlink, Link } from "lucide-react";
import { getStatus, pair, unpair } from "@/lib/api";
import { toast } from "sonner";
import GlassCard from "@/components/GlassCard";
import InputField from "@/components/InputField";
import StatusPill from "@/components/StatusPill";

export default function SettingsPage() {
  const [status, setStatus] = useState<any>(null);
  const [pairingCode, setPairingCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [unpairing, setUnpairing] = useState(false);

  useEffect(() => { getStatus().then(setStatus).catch(() => {}); }, []);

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

      {/* Connection Status */}
      <GlassCard className="overflow-hidden">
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
    </div>
  );
}
