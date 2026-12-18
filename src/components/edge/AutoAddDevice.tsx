/**
 * Gateways → Add NVR / AI box → Add automatically: the device's address and
 * login. This server signs in to it over SSH, installs the agent with a
 * connection key of its own, and the device appears below, online.
 */
import { useState, type FormEvent } from "react";
import { Check, Loader2, Plus } from "lucide-react";
import { ApiError } from "@/hooks/useGateways";
import { useDeviceInstall, useStartDeviceInstall } from "@/hooks/useDeviceInstall";
import type { EdgeKind } from "@/lib/edgeInstall";
import { InstallProgress } from "./InstallProgress";
import { installOutcome } from "./helpers";

const field = "w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground";

interface Props {
  kind: EdgeKind;
  /** Opens the new device's cameras (its scan). */
  onAddCameras?: (gatewayId: string) => void;
  /** Shows the install command instead. */
  onUseCommand: () => void;
}

export function AutoAddDevice({ kind, onAddCameras, onUseCommand }: Props) {
  const start = useStartDeviceInstall();
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [attempt, setAttempt] = useState<{ host: string; jobId: string | null; pairingId: string | null } | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const { data: job } = useDeviceInstall(attempt?.jobId ?? null, attempt?.pairingId ?? null);
  const outcome = attempt ? installOutcome("install", job, startError) : null;
  const busy = start.isPending || outcome === "running";

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const target = host.trim();
    setStartError(null);
    setUnavailable(false);
    setAttempt({ host: target, jobId: null, pairingId: null });
    start.mutate(
      { action: "install", host: target, port: Number(port) || 22, username: username.trim(), password, name: name.trim() || undefined, kind },
      {
        onSuccess: (r) => {
          setAttempt({ host: target, jobId: r.id, pairingId: r.pairing_id });
          // Used: the server signed in with it and keeps none of it.
          setPassword("");
        },
        onError: (err) => {
          setStartError(err.message);
          setUnavailable(err instanceof ApiError && !!err.data?.unavailable);
        },
      },
    );
  };

  const reset = () => {
    setAttempt(null);
    setStartError(null);
    setName("");
    setHost("");
    setPassword("");
  };

  return (
    <form onSubmit={submit} className="space-y-4" data-testid="auto-add">
      <p className="text-xs text-muted-foreground">
        This server signs in to the device over SSH with the login below, installs the Ayonix agent, and connects it here.
        The password is used for that only and is not kept. The device needs Linux (Ubuntu, Debian, Raspberry Pi OS…) or
        macOS, SSH turned on, and a login that may use sudo; it must be on a network this server reaches.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5">
          <span className="text-xs text-muted-foreground">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} disabled={busy}
            placeholder={kind === "nvr" ? "e.g. Warehouse NVR" : "e.g. Entrance AI box"} className={field} />
        </label>
        <div className="grid grid-cols-[1fr_6rem] gap-3">
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">IP address</span>
            <input value={host} onChange={(e) => setHost(e.target.value)} required disabled={busy} inputMode="url"
              placeholder="192.168.1.50" autoComplete="off" spellCheck={false} className={`${field} font-mono`} />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">SSH port</span>
            <input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))} disabled={busy}
              inputMode="numeric" className={`${field} font-mono`} />
          </label>
        </div>
        <label className="block space-y-1.5">
          <span className="text-xs text-muted-foreground">Username</span>
          <input value={username} onChange={(e) => setUsername(e.target.value)} required disabled={busy}
            placeholder="e.g. pi, ubuntu, admin" autoComplete="off" spellCheck={false} className={field} />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs text-muted-foreground">Password</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required disabled={busy}
            autoComplete="new-password" className={field} />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy || !host.trim() || !username.trim() || !password}
          className="flex items-center gap-2 rounded-full bg-primary px-5 py-2 text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          {busy ? "Adding…" : "Add device"}
        </button>
        {busy && <span className="text-xs text-muted-foreground">Installing takes a few minutes on a small device; this page follows it.</span>}
      </div>

      {attempt && (
        <InstallProgress action="install" host={attempt.host} startError={startError} job={job} />
      )}

      {outcome === "done" && job?.gateway && (
        <div className="flex flex-wrap items-center gap-3 rounded border border-success/40 bg-success/5 px-4 py-3">
          <p className="flex items-center gap-2 text-sm text-foreground">
            <Check className="h-4 w-4 text-success" /> {job.gateway.name} is online.
          </p>
          {onAddCameras && (
            <button type="button" onClick={() => onAddCameras(job.gateway!.id)}
              className="rounded-full bg-primary px-4 py-1.5 text-sm text-primary-foreground hover:opacity-90">
              Add its cameras
            </button>
          )}
          <button type="button" onClick={reset} className="rounded-full border border-border px-4 py-1.5 text-sm hover:bg-accent">
            Add another device
          </button>
        </div>
      )}

      {outcome === "failed" && unavailable && (
        <button type="button" onClick={onUseCommand} className="text-sm text-primary hover:underline">
          Use the install command instead
        </button>
      )}
    </form>
  );
}
