import { useState, useEffect } from "react";
import { Download, Copy, Check, Loader2, Wifi, WifiOff, MoreHorizontal, RefreshCw, X, ExternalLink } from "lucide-react";
import { useGateways, useGeneratePairingCode, usePairingCodes, useRenameGateway, useRevokeGateway, type Gateway } from "@/hooks/useGateways";
import { useI18n } from "@/contexts/I18nContext";
import { useTenant } from "@/contexts/TenantContext";

const API_BASE = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/gateway-api`;

interface ReleaseArtifact {
  url: string;
  sha256: string;
  filename: string;
}

interface ReleaseManifest {
  version: string;
  releaseNotesUrl: string;
  artifacts: {
    windows: ReleaseArtifact;
    macos: ReleaseArtifact;
    linux: ReleaseArtifact;
  };
}

const OS_META: Record<string, { icon: string; label: string }> = {
  windows: { icon: "🪟", label: "Windows" },
  macos: { icon: "🍎", label: "macOS" },
  linux: { icon: "🐧", label: "Linux" },
};

function CommandBlock({ lines, copied, onCopy }: { lines: string[]; copied: string | null; onCopy: (text: string) => void }) {
  const text = lines.join("\n");
  return (
    <div className="relative text-xs text-muted-foreground font-mono bg-background/50 p-4 pr-12 rounded border border-border/20 leading-6">
      {lines.map((l) => (
        <p key={l} className="break-all">{l}</p>
      ))}
      <button
        onClick={() => onCopy(text)}
        className="absolute top-2 right-2 p-2 hover:bg-accent rounded transition-colors"
        aria-label="Copy commands"
      >
        {copied === text ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
      </button>
    </div>
  );
}

const GatewaysSettings = () => {
  const { t } = useI18n();
  const { currentTenant } = useTenant();
  const { data: gateways = [], isLoading } = useGateways();
  const { data: pairingCodes = [] } = usePairingCodes();
  const generateCode = useGeneratePairingCode();
  const renameGw = useRenameGateway();
  const revokeGw = useRevokeGateway();

  const [copied, setCopied] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [manifest, setManifest] = useState<ReleaseManifest | null>(null);
  const [manifestLoading, setManifestLoading] = useState(true);

  // Fetch release manifest
  useEffect(() => {
    fetch(`${API_BASE}/gateway-releases/latest`, {
      headers: {
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}`,
      },
    })
      .then(r => r.json())
      .then(data => {
        if (data.version) setManifest(data);
      })
      .catch(() => {})
      .finally(() => setManifestLoading(false));
  }, []);

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(text);
    setTimeout(() => setCopied(null), 2000);
  };

  const activeCodes = pairingCodes.filter(
    (c: any) => !c.claimed_at && new Date(c.expires_at) > new Date()
  );

  const pairCode = activeCodes[0]?.code ?? "<CODE>";
  const exampleName = "Front office";
  const version = manifest?.version ?? "<version>";
  const windowsFile = manifest?.artifacts.windows?.filename || `AyonixCameraGateway-Setup-${version}.exe`;
  const linuxFile = manifest?.artifacts.linux?.filename || `ayonix-camera-gateway-${version}-linux-x86_64.tar.gz`;
  const linuxDir = linuxFile.replace(/\.tar\.gz$/, "");

  const downloadItems = manifest
    ? Object.entries(manifest.artifacts).map(([os, art]) => ({
        os: OS_META[os]?.label || os,
        icon: OS_META[os]?.icon || "📦",
        file: art.filename,
        sha: art.sha256,
        url: art.url,
      }))
    : [];

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Gateway</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">{currentTenant?.company_name} · Download, pair, and manage camera gateways</p>
      </div>

      {/* Downloads */}
      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in max-w-3xl">
        <div className="px-6 py-5 border-b border-border/30">
          <p className="text-sm text-foreground">Download Gateway</p>
          <p className="text-xs text-muted-foreground mt-0.5">Install on a machine with network access to your cameras</p>
        </div>
        <div className="px-6 py-5 space-y-3">
          {manifestLoading && <Loader2 className="w-5 h-5 text-muted-foreground animate-spin mx-auto" />}
          {downloadItems.map(d => (
            <div key={d.os} className="flex items-center justify-between p-4 border border-border/30 rounded hover:bg-accent/20 transition-colors">
              <div className="flex items-center gap-3">
                <span className="text-xl">{d.icon}</span>
                <div>
                  <p className="text-sm text-foreground">{d.os}</p>
                  <p className="text-xs text-muted-foreground font-mono">{d.file}</p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                {d.sha && <span className="text-[10px] text-muted-foreground font-mono hidden md:block">SHA256: {d.sha}</span>}
                {d.url ? (
                  <a href={d.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors">
                    <Download className="w-3.5 h-3.5" strokeWidth={1.5} />Download
                  </a>
                ) : (
                  <span className="flex items-center gap-2 px-3 py-1.5 text-xs border border-border/30 rounded text-muted-foreground cursor-not-allowed">
                    <Download className="w-3.5 h-3.5" strokeWidth={1.5} />Not available
                  </span>
                )}
              </div>
            </div>
          ))}
          {manifest && (
            <div className="flex items-center gap-3">
              <p className="text-[10px] text-muted-foreground">Version {manifest.version}</p>
              {manifest.releaseNotesUrl && (
                <a href={manifest.releaseNotesUrl} target="_blank" rel="noopener noreferrer"
                  className="text-[10px] text-primary hover:underline flex items-center gap-1">
                  Release notes <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
            </div>
          )}
          {!manifestLoading && (!manifest || !manifest.version) && (
            <p className="text-xs text-muted-foreground text-center py-4">No releases published yet. Use the admin API to publish a release.</p>
          )}
        </div>
      </div>

      {/* Install + pair, per platform. Commands carry the live pairing code
          when there is one, so they can be pasted as they are. */}
      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in max-w-3xl" style={{ animationDelay: "50ms" }}>
        <div className="px-6 py-5 border-b border-border/30">
          <p className="text-sm text-foreground">Install and pair</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {activeCodes.length > 0
              ? "The commands below include your current pairing code."
              : "Generate a pairing code below; it is filled into these commands."}
          </p>
        </div>
        <div className="px-6 py-5 space-y-5">
          <div className="space-y-2">
            <p className="text-sm text-foreground">🪟 Windows 10 / 11, Windows Server 2019+</p>
            <p className="text-xs text-muted-foreground">
              Run <span className="font-mono">{windowsFile}</span>. After installing, setup asks for the pairing code on its
              “Connect to Ayonix FRS” page. For unattended installs:
            </p>
            <CommandBlock
              lines={[`${windowsFile} /VERYSILENT /SUPPRESSMSGBOXES /CODE=${pairCode} /NAME="${exampleName}"`]}
              copied={copied}
              onCopy={copyToClipboard}
            />
          </div>
          <div className="space-y-2">
            <p className="text-sm text-foreground">🐧 Linux — Ubuntu 22.04 / 24.04, Debian 12 (x86_64)</p>
            <CommandBlock
              lines={[
                `tar xzf ${linuxFile}`,
                `cd ${linuxDir}`,
                `sudo ./install.sh --code ${pairCode} --name "${exampleName}"`,
              ]}
              copied={copied}
              onCopy={copyToClipboard}
            />
            <p className="text-xs text-muted-foreground">
              Installs a systemd service that starts on boot. Already installed? <span className="font-mono">sudo ayonix-gateway pair --code {pairCode}</span>
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            The gateway only makes outbound HTTPS connections — no firewall ports to open. Once it appears under Installed
            Gateways, add its cameras in Cameras → Auto Scan; live view streams through the gateway.
          </p>
        </div>
      </div>

      {/* Pairing */}
      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in max-w-3xl" style={{ animationDelay: "150ms" }}>
        <div className="px-6 py-5 border-b border-border/30">
          <p className="text-sm text-foreground">Pair New Gateway</p>
          <p className="text-xs text-muted-foreground mt-0.5">Generate a code, then enter it in the gateway app</p>
        </div>
        <div className="px-6 py-5 space-y-4">
          <button onClick={() => generateCode.mutate()} disabled={generateCode.isPending}
            className="flex items-center gap-2 px-4 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity disabled:opacity-50">
            {generateCode.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" strokeWidth={1.5} />}
            Generate Pairing Code
          </button>

          {activeCodes.length > 0 && (
            <div className="space-y-2">
              {activeCodes.map((c: any) => (
                <div key={c.id} className="flex items-center gap-4 p-4 bg-primary/5 border border-primary/10 rounded">
                  <code className="text-2xl font-mono tracking-[0.3em] text-foreground">{c.code}</code>
                  <button onClick={() => copyToClipboard(c.code)}
                    className="p-2 hover:bg-accent rounded transition-colors">
                    {copied === c.code ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
                  </button>
                  <span className="text-xs text-muted-foreground">
                    Expires {new Date(c.expires_at).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2 text-xs text-muted-foreground">
            <p>1. Download the gateway for Windows or Linux on a machine that can reach your cameras</p>
            <p>2. Enter the code during setup (Windows) or pass it to install.sh (Linux) — see Install and pair above</p>
            <p>3. The gateway appears below within seconds; codes work once and expire after 10 minutes</p>
          </div>
        </div>
      </div>

      {/* Installed Gateways */}
      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in max-w-3xl" style={{ animationDelay: "250ms" }}>
        <div className="px-6 py-5 border-b border-border/30">
          <p className="text-sm text-foreground">Installed Gateways</p>
          <p className="text-xs text-muted-foreground mt-0.5">{gateways.length} gateways registered</p>
        </div>
        <div className="px-6 py-5">
          {isLoading && <Loader2 className="w-5 h-5 text-muted-foreground animate-spin mx-auto" />}
          {!isLoading && gateways.length === 0 && (
            <p className="text-sm text-muted-foreground text-center py-8">No gateways installed yet. Generate a pairing code above.</p>
          )}
          <div className="space-y-3">
            {gateways.map((gw: Gateway) => (
              <div key={gw.id} className="flex items-center justify-between p-4 border border-border/30 rounded hover:bg-accent/20 transition-colors">
                <div className="flex items-center gap-3">
                  {gw.status === "ONLINE" ? (
                    <Wifi className="w-4 h-4 text-success" strokeWidth={1.5} />
                  ) : (
                    <WifiOff className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                  )}
                  <div>
                    {renaming === gw.id ? (
                      <div className="flex items-center gap-2">
                        <input value={renameValue} onChange={e => setRenameValue(e.target.value)}
                          className="bg-background border border-border rounded px-2 py-1 text-sm text-foreground w-40"
                          autoFocus onKeyDown={e => {
                            if (e.key === "Enter") { renameGw.mutate({ id: gw.id, name: renameValue }); setRenaming(null); }
                            if (e.key === "Escape") setRenaming(null);
                          }} />
                        <button onClick={() => setRenaming(null)}><X className="w-3.5 h-3.5 text-muted-foreground" /></button>
                      </div>
                    ) : (
                      <p className="text-sm text-foreground">{gw.name}</p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {gw.os} · v{gw.version} · {gw.status === "ONLINE" ? "Online" : gw.status}
                      {gw.last_seen_at && ` · Last seen ${new Date(gw.last_seen_at).toLocaleString()}`}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => { setRenaming(gw.id); setRenameValue(gw.name); }}
                    className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors">Rename</button>
                  {gw.status !== "REVOKED" && (
                    <button onClick={() => { if (confirm("Revoke this gateway? It will no longer be able to connect.")) revokeGw.mutate(gw.id); }}
                      className="px-2 py-1 text-xs text-destructive hover:text-destructive/80 transition-colors">Revoke</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default GatewaysSettings;
