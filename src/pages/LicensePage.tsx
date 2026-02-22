import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useLicense } from "@/contexts/LicenseContext";
import { getMachineId } from "@/lib/license";
import {
  Scan, ShieldCheck, ShieldAlert, ShieldX, Clock, Fingerprint,
  Key, AlertTriangle, Loader2, Copy, Check,
} from "lucide-react";
import { toast } from "@/components/ui/sonner";

const statusConfig: Record<string, { icon: React.ElementType; color: string; label: string }> = {
  active: { icon: ShieldCheck, color: "text-primary", label: "Active" },
  expired: { icon: ShieldAlert, color: "text-amber-500", label: "Expired" },
  invalid: { icon: ShieldX, color: "text-destructive", label: "Invalid" },
  not_activated: { icon: Key, color: "text-muted-foreground", label: "Not Activated" },
  clock_error: { icon: AlertTriangle, color: "text-destructive", label: "Clock Error" },
  machine_mismatch: { icon: Fingerprint, color: "text-destructive", label: "Machine Mismatch" },
};

export default function LicensePage() {
  const { license, activate, deactivate, loading } = useLicense();
  const navigate = useNavigate();
  const [keyInput, setKeyInput] = useState("");
  const [activating, setActivating] = useState(false);
  const [copied, setCopied] = useState(false);

  // Only auto-redirect on first load if license is already active and user didn't navigate here intentionally
  const [justActivated, setJustActivated] = useState(false);
  useEffect(() => {
    if (justActivated && !loading && license.status === "active") {
      navigate("/", { replace: true });
    }
  }, [justActivated, license.status, loading, navigate]);

  const cfg = statusConfig[license.status] || statusConfig.not_activated;
  const StatusIcon = cfg.icon;

  const handleActivate = async () => {
    if (!keyInput.trim()) {
      toast.error("Please enter a license key");
      return;
    }
    setActivating(true);
    try {
      const result = await activate(keyInput.trim());
      if (result.status === "active") {
        toast.success("License activated successfully");
        setKeyInput("");
        setJustActivated(true);
      } else {
        toast.error(result.errorMessage || "Activation failed");
      }
    } catch {
      toast.error("Activation failed");
    }
    setActivating(false);
  };

  const handleCopyMachineId = async () => {
    const mid = await getMachineId();
    await navigator.clipboard.writeText(mid);
    setCopied(true);
    toast.success("Machine ID copied");
    setTimeout(() => setCopied(false), 2000);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-6">
      <div className="w-full max-w-lg space-y-8">
        {/* Header */}
        <div className="text-center space-y-3">
          <div className="flex justify-center">
            <Scan className="w-10 h-10 text-primary" />
          </div>
          <h1 className="text-3xl font-display tracking-widest text-foreground uppercase">
            Ayonix FRS
          </h1>
          <p className="text-sm text-muted-foreground tracking-wide">License Management</p>
        </div>

        {/* Status Card */}
        <div className="glass-card rounded overflow-hidden">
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
            {license.payload && (
              <div className="space-y-3">
                {license.payload.customerName && (
                  <Row label="Licensed to" value={license.payload.customerName} />
                )}
                <Row label="Edition" value={license.payload.edition} />
                <Row label="License ID" value={license.payload.licenseId} mono />
                {license.expiryDate && (
                  <Row
                    label="Expires"
                    value={new Date(license.expiryDate).toLocaleDateString("en-US", {
                      year: "numeric", month: "long", day: "numeric",
                      hour: "2-digit", minute: "2-digit",
                    })}
                  />
                )}
                {license.status === "active" && (
                  <Row
                    label="Days remaining"
                    value={license.daysRemaining === Infinity ? "Unlimited" : String(license.daysRemaining)}
                    highlight
                  />
                )}
                {license.payload.machineBinding?.enabled && (
                  <Row label="Machine bound" value="Yes" />
                )}
                {license.payload.features && (
                  <div className="pt-2 border-t border-border/20 space-y-2">
                    <p className="text-[10px] text-muted-foreground tracking-widest uppercase">Features</p>
                    <div className="flex flex-wrap gap-2">
                      {license.payload.features.maxCameras != null && (
                        <FeaturePill label={`${license.payload.features.maxCameras} cameras`} />
                      )}
                      {license.payload.features.onvif && <FeaturePill label="ONVIF" />}
                      {license.payload.features.rtsp && <FeaturePill label="RTSP" />}
                      {license.payload.features.faceRecognition && <FeaturePill label="Face Recognition" />}
                    </div>
                  </div>
                )}
              </div>
            )}

            {license.errorMessage && (
              <div className="flex items-start gap-2 p-3 rounded bg-destructive/10 border border-destructive/20">
                <AlertTriangle className="w-4 h-4 text-destructive mt-0.5 flex-shrink-0" strokeWidth={1.5} />
                <p className="text-xs text-destructive">{license.errorMessage}</p>
              </div>
            )}
          </div>
        </div>

        {/* Activation Card */}
        {license.status !== "active" && (
          <div className="glass-card rounded overflow-hidden">
            <div className="px-6 py-5 border-b border-border/30">
              <p className="text-sm text-foreground">Activate License</p>
              <p className="text-xs text-muted-foreground mt-0.5">Paste your license key below</p>
            </div>
            <div className="px-6 py-5 space-y-4">
              <textarea
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="Paste license key here..."
                rows={4}
                className="w-full bg-background border border-border rounded px-4 py-3 text-sm text-foreground font-mono focus:border-primary/50 focus:outline-none transition-colors resize-none"
              />
              <button
                onClick={handleActivate}
                disabled={activating || !keyInput.trim()}
                className="w-full flex items-center justify-center gap-2 px-5 py-3 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50 transition-opacity"
              >
                {activating ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Key className="w-4 h-4" strokeWidth={1.5} />
                )}
                Activate
              </button>
            </div>
          </div>
        )}

        {/* Deactivate */}
        {license.status === "active" && (
          <div className="glass-card rounded overflow-hidden">
            <div className="px-6 py-5 space-y-3">
              <p className="text-xs text-muted-foreground">Need to transfer this license to another machine?</p>
              <button
                onClick={() => {
                  if (confirm("Deactivate this license? You will need to re-enter the key.")) {
                    deactivate();
                    toast("License deactivated");
                  }
                }}
                className="text-sm text-destructive hover:text-destructive/80 transition-colors"
              >
                Deactivate License
              </button>
            </div>
          </div>
        )}

        {/* Machine ID */}
        <div className="glass-card rounded overflow-hidden">
          <div className="px-6 py-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Fingerprint className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
              <div>
                <p className="text-xs text-muted-foreground">Machine ID</p>
                <p className="text-[11px] text-foreground font-mono truncate max-w-[280px]">
                  {license.machineId ? `${license.machineId.slice(0, 16)}...${license.machineId.slice(-8)}` : "Computing..."}
                </p>
              </div>
            </div>
            <button
              onClick={handleCopyMachineId}
              className="p-2 rounded hover:bg-accent/20 transition-colors"
              title="Copy full Machine ID"
            >
              {copied ? <Check className="w-4 h-4 text-primary" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, mono, highlight }: { label: string; value: string; mono?: boolean; highlight?: boolean }) {
  return (
    <div className="flex justify-between items-center">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={`text-xs ${highlight ? "text-primary font-medium" : "text-foreground"} ${mono ? "font-mono" : ""}`}>{value}</span>
    </div>
  );
}

function FeaturePill({ label }: { label: string }) {
  return (
    <span className="text-[10px] px-2 py-0.5 rounded bg-primary/10 text-primary tracking-wide">
      {label}
    </span>
  );
}
