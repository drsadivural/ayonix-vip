/**
 * The company's licence: what it allows (cameras, until when), activating a
 * key, replacing it, removing it. The server checks every key; without a
 * valid licence it detects and recognises no faces, and the console stops.
 */
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useLicense } from "@/contexts/LicenseContext";
import { useAuth } from "@/contexts/AuthContext";
import { BrandLogo } from "@/components/BrandLogo";
import { ShieldCheck, ShieldAlert, ShieldX, Key, AlertTriangle, Loader2, Camera, WifiOff, Server, Copy, Check, Cpu, Clock } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import type { LicenseStatus } from "@/lib/license";

const statusConfig: Record<LicenseStatus, { icon: React.ElementType; color: string; label: string }> = {
  active: { icon: ShieldCheck, color: "text-primary", label: "Active" },
  trial: { icon: ShieldCheck, color: "text-primary", label: "Free test" },
  expired: { icon: ShieldAlert, color: "text-amber-500", label: "Expired" },
  invalid: { icon: ShieldX, color: "text-destructive", label: "Invalid" },
  not_activated: { icon: Key, color: "text-muted-foreground", label: "Not activated" },
  unreachable: { icon: WifiOff, color: "text-amber-500", label: "Could not be checked" },
};

export default function LicensePage() {
  const { license, activate, deactivate, loading, isLicensed } = useLicense();
  const { currentRole, isPlatformAdmin } = useAuth();
  const isAdmin = isPlatformAdmin || currentRole === "admin";
  const navigate = useNavigate();
  const [keyInput, setKeyInput] = useState("");
  const [activating, setActivating] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justActivated, setJustActivated] = useState(false);

  // Into the console once a key is taken.
  useEffect(() => {
    if (justActivated && !loading && isLicensed) navigate("/", { replace: true });
  }, [justActivated, isLicensed, loading, navigate]);

  const cfg = statusConfig[license.status] ?? statusConfig.not_activated;
  const StatusIcon = cfg.icon;
  const showForm = isAdmin && (!isLicensed || replacing);

  const handleActivate = async () => {
    if (!keyInput.trim()) return;
    // The generator also prints the licence's ID, which is easy to copy instead.
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(keyInput.trim())) {
      setError("That is the licence's ID, not its key: paste the long key, one line of about 560 characters that starts with eyJ.");
      return;
    }
    setActivating(true);
    setError(null);
    try {
      const result = await activate(keyInput.trim());
      if (result.message) {
        // A clock reset: what it did; the licence is shown as it now stands.
        toast.success(result.message);
        setKeyInput("");
        setReplacing(false);
        if (result.status === "active") setJustActivated(true);
      } else if (result.status === "active") {
        toast.success("Licence activated");
        if (result.warning) toast.warning(result.warning, { duration: 15_000 });
        setKeyInput("");
        setReplacing(false);
        setJustActivated(true);
      } else {
        setError(result.errorMessage || "The licence was not taken.");
      }
    } finally {
      setActivating(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center p-6">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  const p = license.payload;
  const cams = license.cameras;
  const camShare = cams.max ? Math.min(100, Math.round((cams.used / cams.max) * 100)) : 0;

  return (
    <div className="flex items-center justify-center p-6">
      <div className="w-full max-w-lg space-y-8">
        <div className="text-center space-y-3">
          <div className="flex justify-center">
            <BrandLogo size={64} />
          </div>
          <h1 className="text-3xl font-display tracking-widest text-foreground uppercase">Ayonix FRS</h1>
          <p className="text-sm text-muted-foreground tracking-wide">License Management</p>
        </div>

        <div className="glass-card rounded overflow-hidden" data-testid="licence-status">
          <div className="px-6 py-5 border-b border-border/30">
            <div className="flex items-center gap-3">
              <StatusIcon className={`w-6 h-6 ${cfg.color}`} strokeWidth={1.5} />
              <div>
                <p className={`text-sm font-medium ${cfg.color}`}>{cfg.label}</p>
                <p className="text-xs text-muted-foreground mt-0.5">License Status</p>
              </div>
            </div>
          </div>

          <div className="px-6 py-5 space-y-4">
            {p && (
              <div className="space-y-3">
                {p.customerName && <Row label="Licensed to" value={p.customerName} />}
                {p.edition && <Row label="Edition" value={p.edition} />}
                <Row label="License ID" value={p.licenseId} mono />
                <Row
                  label="Expires"
                  value={new Date(p.expiryUtc).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}
                />
                {license.status === "active" && <Row label="Days remaining" value={String(license.daysRemaining)} highlight />}
                {p.binding === "machine" && (
                  <Row
                    label="Bound to"
                    value={license.match
                      ? `This machine (${license.match.score} of ${license.match.total} points match)`
                      : license.problem === "machine" ? "Another machine" : "This machine"}
                  />
                )}
                {p.serverId && <Row label="For server" value={p.serverId} mono />}
              </div>
            )}

            {cams.max !== null && (license.status === "active" || cams.used > 0) && (
              <div className="pt-2 border-t border-border/20 space-y-2" data-testid="licence-cameras">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Camera className="w-3.5 h-3.5" strokeWidth={1.5} /> Cameras
                  </span>
                  <span className={cams.used > cams.max ? "text-destructive" : "text-foreground"}>
                    {cams.used} of {cams.max} in use
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                  <div
                    className={`h-full rounded-full ${cams.used > cams.max ? "bg-destructive" : "bg-primary"}`}
                    style={{ width: `${cams.used > cams.max ? 100 : camShare}%` }}
                  />
                </div>
                {cams.used > cams.max && (
                  <p className="text-xs text-destructive">
                    The {cams.used - cams.max} cameras added last are not processed: remove some, or activate a licence for more.
                  </p>
                )}
              </div>
            )}

            {p?.features && (
              <div className="flex flex-wrap gap-2">
                {p.features.onvif && <FeaturePill label="ONVIF" />}
                {p.features.rtsp && <FeaturePill label="RTSP" />}
                {p.features.faceRecognition && <FeaturePill label="Face Recognition" />}
              </div>
            )}

            {license.errorMessage && license.status !== "active" && (
              <div className="flex items-start gap-2 p-3 rounded bg-destructive/10 border border-destructive/20">
                <AlertTriangle className="w-4 h-4 text-destructive mt-0.5 flex-shrink-0" strokeWidth={1.5} />
                <p className="text-xs text-destructive">
                  {license.errorMessage}
                  {license.status !== "unreachable" && license.problem !== "clock" &&
                    " Face detection and recognition are stopped until a valid licence is activated."}
                  {license.problem === "clock" && " Face detection and recognition wait until then."}
                </p>
              </div>
            )}

            {(license.problem === "clock" || license.clock?.problem === "clock") && license.clock?.code && (
              <div className="space-y-2 pt-2 border-t border-border/20" data-testid="clock-code">
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Clock className="w-3.5 h-3.5" strokeWidth={1.5} />
                  {license.problem === "clock"
                    ? "The clock is right, and was set ahead once by mistake? Send Ayonix this clock code for a clock reset, then paste the reset below as you would a licence."
                    : "This server has seen a later date than its clock shows: the licence may have run out only by that date. If the clock was set ahead once by mistake and is right now, send Ayonix this clock code for a clock reset, then paste the reset below as you would a licence."}
                </p>
                <CopyCode code={license.clock.code} label="Copy the clock code" />
              </div>
            )}
          </div>
        </div>

        {showForm && (
          <div className="glass-card rounded overflow-hidden">
            <div className="px-6 py-5 border-b border-border/30">
              <p className="text-sm text-foreground">{isLicensed ? "Replace the licence" : "Activate License"}</p>
              <p className="text-xs text-muted-foreground mt-0.5">Paste your license key below</p>
            </div>
            <div className="px-6 py-5 space-y-4">
              <textarea
                value={keyInput}
                onChange={(e) => { setKeyInput(e.target.value); setError(null); }}
                placeholder="Paste the licence key (or a clock reset) here..."
                rows={4}
                aria-label="License key"
                className="w-full bg-background border border-border rounded px-4 py-3 text-sm text-foreground font-mono focus:border-primary/50 focus:outline-none transition-colors resize-none"
              />
              {error && (
                <p role="alert" className="text-xs text-destructive">{error}</p>
              )}
              <div className="flex gap-2">
                {replacing && (
                  <button
                    onClick={() => { setReplacing(false); setKeyInput(""); setError(null); }}
                    className="px-5 py-3 text-sm border border-border rounded hover:bg-accent/50 transition-colors"
                  >
                    Cancel
                  </button>
                )}
                <button
                  onClick={handleActivate}
                  disabled={activating || !keyInput.trim()}
                  className="flex-1 flex items-center justify-center gap-2 px-5 py-3 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50 transition-opacity"
                >
                  {activating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Key className="w-4 h-4" strokeWidth={1.5} />}
                  Activate
                </button>
              </div>
            </div>
          </div>
        )}

        {license.machine ? (
          <div className="glass-card rounded overflow-hidden" data-testid="machine-code">
            <div className="px-6 py-4 space-y-3">
              <div className="flex items-start gap-3">
                <Cpu className="w-4 h-4 text-muted-foreground flex-shrink-0 mt-0.5" strokeWidth={1.5} />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm text-foreground">This machine's code</p>
                  <p className="text-xs text-muted-foreground">
                    A licence is made for one machine: send this code to Ayonix with your order. It holds only hashes of
                    the machine's hardware identifiers, nothing that names them.
                  </p>
                </div>
              </div>
              <CopyCode code={license.machine.code} label="Copy this machine's code" />
              {!license.machine.enough && (
                <p className="text-xs text-warning" role="status">
                  Too little of this machine's hardware can be read to bind a licence to it.
                  {license.machine.note ? ` ${license.machine.note}` : ""}
                </p>
              )}
            </div>
          </div>
        ) : license.serverId && !license.strict ? (
          <div className="glass-card rounded overflow-hidden">
            <div className="px-6 py-4 space-y-2">
              <div className="flex items-center gap-3">
                <Server className="w-4 h-4 text-muted-foreground flex-shrink-0" strokeWidth={1.5} />
                <p className="text-xs text-muted-foreground">Server ID: a licence for this server names it</p>
              </div>
              <CopyCode code={license.serverId} label="Copy the server ID" testId="server-id" />
            </div>
          </div>
        ) : null}

        {!isAdmin && !isLicensed && (
          <p className="text-center text-sm text-muted-foreground">
            Ask your administrator to activate the company's licence.
          </p>
        )}

        {isAdmin && isLicensed && license.status === "active" && !replacing && (
          <div className="glass-card rounded overflow-hidden">
            <div className="px-6 py-5 flex items-center justify-between gap-4">
              <button onClick={() => setReplacing(true)} className="text-sm text-primary hover:underline">
                Replace with another key
              </button>
              <button
                onClick={async () => {
                  if (!confirm("Remove this licence? Face detection and recognition stop until a licence is activated again.")) return;
                  try {
                    await deactivate();
                    toast("Licence removed");
                  } catch (e) {
                    toast.error((e as Error).message);
                  }
                }}
                className="text-sm text-destructive hover:text-destructive/80 transition-colors"
              >
                Remove the licence
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** A code to send to Ayonix, with a button that copies it. */
function CopyCode({ code, label, testId }: { code: string; label: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2">
      <p className="flex-1 min-w-0 rounded bg-background/60 border border-border/40 px-3 py-2 text-xs text-foreground font-mono break-all select-all" data-testid={testId}>
        {code}
      </p>
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            toast.error("Copy it by hand: the browser did not allow copying.");
          }
        }}
        className="p-2 rounded hover:bg-accent/40 transition-colors flex-shrink-0"
        aria-label={label}
      >
        {copied ? <Check className="w-4 h-4 text-primary" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
      </button>
    </div>
  );
}

function Row({ label, value, mono, highlight }: { label: string; value: string; mono?: boolean; highlight?: boolean }) {
  return (
    <div className="flex justify-between items-center gap-4">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={`text-xs text-right ${highlight ? "text-primary font-medium" : "text-foreground"} ${mono ? "font-mono break-all" : ""}`}>{value}</span>
    </div>
  );
}

function FeaturePill({ label }: { label: string }) {
  return <span className="text-10 px-2 py-0.5 rounded bg-primary/10 text-primary tracking-wide">{label}</span>;
}
