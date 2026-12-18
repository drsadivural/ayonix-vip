/**
 * A device's Modify and Remove dialogs (Gateways → Devices).
 *
 * Modify: its name and type, and the address and login this server uses to
 * reach it; and updating its agent, which signs in and runs the install again
 * (the newest agent, the same pairing).
 * Remove: it leaves the console, its key stops working, and its cameras go
 * with it or stay to be given to another device; optionally the agent is
 * removed from the device first, by signing in to it.
 */
import { useEffect, useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  ApiError,
  useAgentRelease,
  useInstallerAvailable,
  useRemoveGateway,
  useUpdateGateway,
  type Gateway,
  type InstallJob,
} from "@/hooks/useGateways";
import { useDeviceInstall, useStartDeviceInstall } from "@/hooks/useDeviceInstall";
import type { CameraRow } from "@/hooks/useCameras";
import { newJobId } from "@/lib/deviceJobs";
import { KIND_LABEL, type EdgeKind } from "@/lib/edgeInstall";
import { InstallProgress } from "./InstallProgress";
import { installOutcome } from "./helpers";

const field = "w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground";
const KINDS: EdgeKind[] = ["aibox", "nvr", "gateway"];

/**
 * Starting a job and following it, for the dialogs. The job's id is made here,
 * so each step shows as it comes, signing in included; an update is followed
 * until the device is back on the agent this server installs (`expected`).
 */
function useJob(action: "update" | "uninstall", expected?: string | null) {
  const start = useStartDeviceInstall();
  const [attempt, setAttempt] = useState<{ host: string; jobId: string | null; pairingId: string | null; signedIn: boolean } | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [failedIn, setFailedIn] = useState<InstallJob["state"] | null>(null);
  const { data: job } = useDeviceInstall(attempt?.jobId ?? null, attempt?.pairingId ?? null, action === "update" ? { expected } : undefined);
  const outcome = attempt ? installOutcome(action, job, startError) : null;
  const run = (req: { gateway_id: string; host: string; port: number; username: string; password: string }) => {
    const jobId = newJobId();
    setStartError(null);
    setFailedIn(null);
    setAttempt({ host: req.host, jobId, pairingId: null, signedIn: false });
    start.mutate(
      { action, job_id: jobId, ...req },
      {
        onSuccess: (r) => setAttempt({ host: req.host, jobId: r.id, pairingId: r.pairing_id, signedIn: true }),
        onError: (e) => {
          setStartError(e.message);
          const where = e instanceof ApiError ? e.data?.failed_in : null;
          setFailedIn(typeof where === "string" ? (where as InstallJob["state"]) : null);
          // The refusal says where it stopped: nothing more to follow.
          setAttempt((a) => (a ? { ...a, jobId: null } : a));
        },
      },
    );
  };
  const reset = () => {
    setAttempt(null);
    setStartError(null);
    setFailedIn(null);
  };
  return { run, reset, attempt, job, outcome, startError, failedIn };
}

export function DeviceSettingsDialog({ device, forUpdate = false, onClose }: {
  device: Gateway | null;
  /** Opened by the device's update icon: its agent is too old to update itself, so it is updated here once
   * (the password field has the focus). */
  forUpdate?: boolean;
  onClose: () => void;
}) {
  const update = useUpdateGateway();
  const installer = useInstallerAvailable();
  const { data: release } = useAgentRelease();
  const job = useJob("update", release?.agent ?? null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<EdgeKind>("aibox");
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("22");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (!device) return;
    setName(device.name);
    setKind((device.kind ?? "gateway") as EdgeKind);
    setAddress(device.address ?? "");
    setPort(String(device.ssh_port ?? 22));
    setUser(device.ssh_user ?? "");
    setPassword("");
    job.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id]);

  if (!device) return null;
  const changes: Parameters<typeof update.mutate>[0] = { id: device.id };
  if (name.trim() && name.trim() !== device.name) changes.name = name.trim();
  if (kind !== (device.kind ?? "gateway")) changes.kind = kind;
  if (address.trim() !== (device.address ?? "")) changes.address = address.trim() || null;
  if (user.trim() !== (device.ssh_user ?? "")) changes.ssh_user = user.trim() || null;
  if ((Number(port) || 22) !== (device.ssh_port ?? 22) && address.trim()) changes.ssh_port = Number(port) || 22;
  const dirty = Object.keys(changes).length > 1;
  const updating = job.outcome === "running";

  const save = () => {
    if (!dirty) {
      onClose();
      return;
    }
    update.mutate(changes, {
      onSuccess: () => {
        toast.success(`${changes.name ?? device.name} saved`);
        onClose();
      },
      onError: (e) => toast.error(e.message),
    });
  };

  const runUpdate = () => {
    job.run({ gateway_id: device.id, host: address.trim(), port: Number(port) || 22, username: user.trim(), password });
    setPassword("");
  };

  return (
    <Dialog open={!!device} onOpenChange={(o) => !o && !updating && onClose()}>
      {/* Wide enough for its text (the console's text is 1.2 times its design size, its widths are not), and
          one column never wider than the dialog: long text wraps rather than push Save out of sight. On a
          screen too short for it all, the fields scroll and Cancel and Save stay in view. */}
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto grid-cols-[minmax(0,1fr)] gap-3">
        <DialogHeader>
          <DialogTitle>Modify {device.name}</DialogTitle>
          <DialogDescription>Its name and type, and where and how this server signs in to it.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block min-w-0 space-y-1.5">
            <span className="text-xs text-muted-foreground">Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} className={field} />
          </label>
          <div className="min-w-0 space-y-1.5">
            <span className="text-xs text-muted-foreground">Type</span>
            <div className="flex flex-wrap gap-2 pt-0.5" role="radiogroup" aria-label="Type">
              {KINDS.map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
                  className={`rounded-full border px-3 py-1 text-xs ${kind === k ? "border-primary bg-primary/10 text-foreground" : "border-border/50 text-muted-foreground hover:bg-accent/30"}`}>
                  {KIND_LABEL[k]}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* How this server signs in to it: address, login, password (for the update only), port. */}
        <div className="grid gap-3 border-t border-border/30 pt-4 sm:grid-cols-2" data-testid="device-login">
          <label className="block min-w-0 space-y-1.5">
            <span className="text-xs text-muted-foreground">IP address</span>
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="192.168.1.50" spellCheck={false}
              className={`${field} font-mono`} />
          </label>
          <label className="block min-w-0 space-y-1.5">
            <span className="text-xs text-muted-foreground">Username</span>
            <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="e.g. pi" spellCheck={false} autoComplete="off" className={field} />
          </label>
          {installer.data?.available && (
            <label className="block min-w-0 space-y-1.5">
              <span className="text-xs text-muted-foreground">Password</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password"
                disabled={updating} autoFocus={forUpdate} className={field} />
            </label>
          )}
          <label className="block min-w-0 space-y-1.5">
            <span className="text-xs text-muted-foreground">SSH port</span>
            <input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))} inputMode="numeric"
              className={`${field} font-mono`} />
          </label>
        </div>

        <div className="space-y-3" data-testid="update-the-agent">
          {installer.data?.available ? (
            <button type="button" onClick={runUpdate} disabled={updating || !address.trim() || !user.trim() || !password}
              className="flex items-center gap-2 rounded border border-border px-4 py-2 text-sm hover:bg-accent disabled:opacity-50">
              {updating && <Loader2 className="h-4 w-4 animate-spin" />}
              Update the agent
            </button>
          ) : (
            <p className="text-xs text-muted-foreground">
              This server cannot sign in to devices by itself: run the install command on the device again instead.
            </p>
          )}
          {job.attempt && (
            <InstallProgress action="update" host={job.attempt.host} startError={job.startError} job={job.job} showHostKey={false}
              signedIn={job.attempt.signedIn} failedIn={job.failedIn} deviceName={device.name} expectedVersion={release?.agent ?? null} />
          )}
        </div>

        <DialogFooter className="sticky -bottom-6 -mx-6 -mb-6 mt-1 gap-2 border-t border-border/30 bg-background px-6 py-4">
          <button type="button" onClick={onClose} disabled={updating} className="rounded border border-border px-4 py-2 text-sm hover:bg-accent disabled:opacity-50">
            {job.outcome === "done" ? "Close" : "Cancel"}
          </button>
          <button type="button" onClick={save} disabled={update.isPending || updating || !name.trim()}
            className="flex items-center justify-center gap-2 rounded bg-primary px-4 py-2 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50">
            {update.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Save
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RemoveDeviceDialog({ device, cameras, onClose }: { device: Gateway | null; cameras: CameraRow[]; onClose: () => void }) {
  const remove = useRemoveGateway();
  const installer = useInstallerAvailable();
  const job = useJob("uninstall");
  const [withCameras, setWithCameras] = useState(true);
  const [uninstall, setUninstall] = useState(false);
  const [address, setAddress] = useState("");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!device) return;
    setWithCameras(true);
    setUninstall(false);
    setAddress(device.address ?? "");
    setUser(device.ssh_user ?? "");
    setPassword("");
    setError(null);
    job.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id]);

  const finish = () => {
    if (!device) return;
    remove.mutate(
      { id: device.id, removeCameras: withCameras },
      {
        onSuccess: () => {
          toast.success(`${device.name} removed`);
          onClose();
        },
        onError: (e) => setError(e.message),
      },
    );
  };

  // The agent is off the device: now the console forgets it.
  useEffect(() => {
    if (job.outcome === "done") finish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.outcome]);

  if (!device) return null;
  const mine = cameras.filter((c) => c.gateway_id === device.id);
  const working = remove.isPending || job.outcome === "running";

  const go = () => {
    setError(null);
    if (uninstall) {
      job.run({ gateway_id: device.id, host: address.trim(), port: device.ssh_port ?? 22, username: user.trim(), password });
      setPassword("");
    } else finish();
  };

  return (
    <Dialog open={!!device} onOpenChange={(o) => !o && !working && onClose()}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>Remove {device.name}?</DialogTitle>
          <DialogDescription>
            It leaves the console and its key stops working: it can no longer send faces or live view here.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {mine.length > 0 && (
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1" checked={withCameras} onChange={(e) => setWithCameras(e.target.checked)} disabled={working} />
              <span>
                Also remove its {mine.length} camera{mine.length === 1 ? "" : "s"}
                <span className="block text-xs text-muted-foreground">
                  {mine.map((c) => c.name).join(", ")}.{" "}
                  {withCameras ? "Their past events stay." : "They stay without a device, to give to another one (Edit)."}
                </span>
              </span>
            </label>
          )}
          <label className={`flex items-start gap-3 text-sm ${installer.data?.available ? "" : "opacity-60"}`}>
            <input type="checkbox" className="mt-1" checked={uninstall} onChange={(e) => setUninstall(e.target.checked)}
              disabled={working || !installer.data?.available} />
            <span>
              Also remove the agent from the device
              <span className="block text-xs text-muted-foreground">
                {installer.data?.available
                  ? "Signs in to it and uninstalls the agent and its pairing first."
                  : "This server cannot sign in to devices by itself: on the device, run sudo /opt/ayonix-gateway/uninstall.sh --purge."}
              </span>
            </span>
          </label>
          {uninstall && (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block space-y-1.5">
                <span className="text-xs text-muted-foreground">IP address</span>
                <input value={address} onChange={(e) => setAddress(e.target.value)} disabled={working} spellCheck={false} className={`${field} font-mono`} />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs text-muted-foreground">Username</span>
                <input value={user} onChange={(e) => setUser(e.target.value)} disabled={working} spellCheck={false} className={field} />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs text-muted-foreground">Password</span>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={working}
                  autoComplete="new-password" className={field} />
              </label>
            </div>
          )}
          {job.attempt && (
            <InstallProgress action="uninstall" host={job.attempt.host} startError={job.startError} job={job.job}
              signedIn={job.attempt.signedIn} failedIn={job.failedIn} />
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <button type="button" onClick={onClose} disabled={working} className="rounded border border-border px-4 py-2 text-sm hover:bg-accent disabled:opacity-50">
            Cancel
          </button>
          {job.outcome === "failed" && (
            <button type="button" onClick={finish} disabled={remove.isPending}
              className="rounded border border-destructive/50 px-4 py-2 text-sm text-destructive hover:bg-destructive/10">
              Remove from the console anyway
            </button>
          )}
          <button type="button" onClick={go}
            disabled={working || (uninstall && (!address.trim() || !user.trim() || !password))}
            className="flex items-center gap-2 rounded bg-destructive px-4 py-2 text-sm text-destructive-foreground hover:opacity-90 disabled:opacity-50">
            {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            Remove
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
