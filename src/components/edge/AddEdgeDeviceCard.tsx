/**
 * Gateways → Add NVR / AI box: pick what it is, then either give its address
 * and login and let this server install the agent on it (Add automatically,
 * where the server is on the devices' network), or pick its operating system,
 * make a connection code, and get the command (Linux, Mac) or the installer
 * (Windows) to run on it.
 */
import { useState } from "react";
import { Check, Copy, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useCreateConnectionCode, useInstallerAvailable } from "@/hooks/useGateways";
import { AutoAddDevice } from "./AutoAddDevice";
import { SUPABASE_URL } from "@/lib/backend";
import {
  KIND_LABEL,
  PLATFORM_LABEL,
  sha256Hex,
  unixCommand,
  windowsInstaller,
  type ConnectionCode,
  type EdgeKind,
  type EdgePlatform,
} from "@/lib/edgeInstall";

const KINDS: EdgeKind[] = ["aibox", "nvr", "gateway"];
const PLATFORMS: EdgePlatform[] = ["windows", "macos", "linux"];

const ABOUT: Record<EdgePlatform, string> = {
  linux:
    "Installs the Ayonix agent as a service on Ubuntu or Debian (x86-64 or ARM64). It runs the cameras you give it — finds and follows faces, and does what each camera's role says — and reports to this server. It only makes outbound connections; no ports need opening.",
  macos:
    "Installs the Ayonix agent as a service that starts with the Mac (it needs Python 3.9 or later). It runs the cameras you give it and reports to this server, making outbound connections only.",
  windows:
    "Installs the Ayonix agent on Windows 10, 11 or Server 2019+, with its own copy of Python, as a task that starts with Windows. It runs the cameras you give it and reports to this server, making outbound connections only.",
};

const STEPS: Record<EdgePlatform, string[]> = {
  linux: [
    "Open a terminal on the device.",
    "Paste the command and press Enter. It installs the agent and connects it to this server.",
    "This page shows the device within a minute. Then click Cameras on it to scan its network.",
  ],
  macos: [
    "Open Terminal on the Mac.",
    "Paste the command and press Enter. It installs the agent and connects it to this server.",
    "This page shows the device within a minute. Then click Cameras on it to scan its network.",
  ],
  windows: [
    "Download the installer on the Windows computer and open it. The code is already filled in.",
    "If Windows shows “Windows protected your PC”, choose More info → Run anyway (the installer is not yet code-signed). Approve the administrator prompt.",
    "Check the code and press Enter to install. This page shows the device within a few minutes.",
  ],
};

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      toast.error("Could not copy: select the text and copy it instead");
    }
  };
  return { copied, copy };
}

export function AddEdgeDeviceCard({ onAddCameras }: { onAddCameras?: (gatewayId: string) => void } = {}) {
  const create = useCreateConnectionCode();
  const installer = useInstallerAvailable();
  const canAuto = installer.data?.available === true;
  const [mode, setMode] = useState<"auto" | "command" | null>(null);
  // Automatic where the server can reach the devices; the command elsewhere.
  const shown = mode ?? (canAuto ? "auto" : "command");
  const [kind, setKind] = useState<EdgeKind>("aibox");
  const [platform, setPlatform] = useState<EdgePlatform>("linux");
  const [name, setName] = useState("");
  const [code, setCode] = useState<ConnectionCode | null>(null);
  const [downloading, setDownloading] = useState(false);
  const { copied, copy } = useCopy();

  const makeCode = () => {
    create.mutate({ name: name.trim(), kind, platform }, { onSuccess: (c) => setCode(c) });
  };

  let command: string | null = null;
  let commandError: string | null = null;
  if (code && platform !== "windows") {
    try {
      command = unixCommand(platform, code);
    } catch (e) {
      commandError = (e as Error).message;
    }
  }

  const downloadWindows = async () => {
    if (!code) return;
    setDownloading(true);
    try {
      const base = SUPABASE_URL.replace(/\/+$/, "");
      const scriptRes = await fetch(`${base}/edge/install.ps1`, { cache: "no-store" });
      if (!scriptRes.ok) throw new Error(`the server has no Windows installer (HTTP ${scriptRes.status})`);
      const script = await scriptRes.text();
      let caPem: string | null = null;
      if (code.server.tls === "internal") {
        const caRes = await fetch(`${base}/edge/ca.crt`, { cache: "no-store" });
        if (!caRes.ok) throw new Error(`could not read the server's certificate (HTTP ${caRes.status})`);
        caPem = await caRes.text();
        if (!code.server.ca_sha256 || (await sha256Hex(caPem)) !== code.server.ca_sha256.toLowerCase()) {
          throw new Error("the server's certificate does not match its fingerprint");
        }
      }
      const text = windowsInstaller({ url: code.server.url, caPem, script, code: code.code });
      const blob = new Blob([text], { type: "application/octet-stream" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "ayonix-edge-setup.cmd";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      toast.error(`Could not make the installer: ${(e as Error).message}`);
    } finally {
      setDownloading(false);
    }
  };

  const pill = (active: boolean) =>
    `px-4 py-1.5 text-sm rounded-full border transition-colors ${
      active ? "bg-primary border-primary text-primary-foreground" : "border-border/60 text-muted-foreground hover:bg-accent/30"
    }`;
  const smallPill = (active: boolean) =>
    `px-3 py-1 text-xs rounded-full border transition-colors ${
      active ? "border-primary text-foreground bg-primary/10" : "border-border/50 text-muted-foreground hover:bg-accent/30"
    }`;

  return (
    <div className="glass-card rounded overflow-hidden max-w-5xl" data-testid="add-edge-device">
      <div className="px-6 py-5 space-y-4">
        <p className="text-sm text-foreground font-medium">Add NVR / AI box</p>

        <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Device type">
          {KINDS.map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} className={smallPill(kind === k)} onClick={() => setKind(k)}>
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 border-b border-border/30 pb-3" role="tablist" aria-label="How to add it">
          <button type="button" role="tab" aria-selected={shown === "auto"} className={pill(shown === "auto")} onClick={() => setMode("auto")}
            disabled={!canAuto} title={canAuto ? undefined : "This server cannot reach your devices by itself: use the install command"}>
            Add automatically
          </button>
          <button type="button" role="tab" aria-selected={shown === "command"} className={pill(shown === "command")} onClick={() => setMode("command")}>
            Install command
          </button>
        </div>

        {shown === "auto" ? (
          <AutoAddDevice kind={kind} onAddCameras={onAddCameras} onUseCommand={() => setMode("command")} />
        ) : (
        <>
        {installer.data && !canAuto && (
          <p className="text-xs text-muted-foreground">
            Adding by address and login needs a server on your devices' network ({installer.data.reason ?? "not available here"}):
            run the command on the device instead.
          </p>
        )}
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Operating system">
          {PLATFORMS.map((p) => (
            <button key={p} type="button" role="tab" aria-selected={platform === p} className={pill(platform === p)} onClick={() => setPlatform(p)}>
              {PLATFORM_LABEL[p]}
            </button>
          ))}
        </div>

        <p className="text-xs text-muted-foreground">{ABOUT[platform]}</p>

        {platform !== "linux" && (
          <div className="border-s-2 border-primary bg-accent/20 rounded px-4 py-3 text-xs text-foreground">
            Preview: the Windows and Mac installers have not yet been verified on real customer computers.
          </div>
        )}

        <div className="space-y-1.5">
          <label htmlFor="edge-device-name" className="text-xs text-muted-foreground">Name</label>
          <div className="flex flex-wrap items-center gap-3">
            <input
              id="edge-device-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
              placeholder={kind === "nvr" ? "e.g. Warehouse NVR" : "e.g. Entrance AI box"}
              className="w-64 bg-background border border-border rounded px-3 py-2 text-sm text-foreground"
            />
            <button
              type="button"
              onClick={makeCode}
              disabled={create.isPending}
              className="flex items-center gap-2 px-5 py-2 text-sm bg-primary text-primary-foreground rounded-full hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {create.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              Create connection code
            </button>
          </div>
        </div>

        {code && (
          <div className="space-y-3">
            <p className="text-xs text-foreground">Connection code</p>
            <code
              className="inline-block text-3xl font-mono tracking-[0.15em] text-foreground bg-background/60 border border-border/40 rounded px-4 py-2"
              data-testid="connection-code"
            >
              {code.code}
            </code>

            {platform === "windows" ? (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => copy(code.code)} className="flex items-center gap-1.5 px-4 py-1.5 text-sm border border-border rounded-full hover:bg-accent">
                  {copied === code.code ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4" />} Copy
                </button>
                <button
                  type="button"
                  onClick={downloadWindows}
                  disabled={downloading}
                  className="flex items-center gap-2 px-4 py-1.5 text-sm bg-primary text-primary-foreground rounded-full hover:opacity-90 disabled:opacity-50"
                >
                  {downloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" strokeWidth={1.5} />}
                  Download installer for Windows
                </button>
              </div>
            ) : command ? (
              <div className="relative text-xs text-muted-foreground font-mono bg-background/50 p-4 pr-12 rounded border border-border/20 leading-6">
                <p className="break-all" data-testid="install-command">{command}</p>
                <button
                  type="button"
                  onClick={() => copy(command as string)}
                  className="absolute top-2 right-2 p-2 hover:bg-accent rounded transition-colors"
                  aria-label="Copy command"
                >
                  {copied === command ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
                </button>
              </div>
            ) : (
              <p className="text-xs text-destructive">Cannot make the command: {commandError}</p>
            )}

            <p className="text-xs text-muted-foreground">
              Valid for 24 hours (until {new Date(code.expires_at).toLocaleString()}), for one device.
              {platform === "windows" ? " The installer carries the code" : " The command carries a one-time key"}: share it
              only with whoever installs this device.
            </p>
            <ol className="space-y-1.5 text-xs text-foreground list-decimal ps-5">
              {STEPS[platform].map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </div>
        )}
        </>
        )}
      </div>
    </div>
  );
}
