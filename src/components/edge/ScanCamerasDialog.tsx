/**
 * Scan a device's network for cameras (ONVIF, Hikvision SADP, Dahua), pick
 * the ones to add, and give them their credentials and role. Or add one by
 * its stream address. Before adding, Check has the device open each one and
 * show a snapshot, to confirm it is the right camera, with its frame rate,
 * bitrate and how fast it answers.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Camera, Loader2, Radar, Plus } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAddEdgeCamera, useCreateCommand, usePollCommand, useStartCheck, type Gateway } from "@/hooks/useGateways";
import type { CameraRow } from "@/hooks/useCameras";
import { deviceRoles, type EdgeRole } from "@/lib/edgeInstall";
import { RolePicker } from "./CameraEditorDialog";
import { cameraName, foundDevices, type FoundDevice } from "./helpers";
import { CameraCheckResult } from "./CameraCheck";
import type { CheckStatus } from "./helpers";

interface Props {
  device: Gateway | null;
  existing: CameraRow[];
  onClose: () => void;
}

export function ScanCamerasDialog({ device, existing, onClose }: Props) {
  const createCommand = useCreateCommand();
  const addCamera = useAddEdgeCamera();
  const [commandId, setCommandId] = useState<string | null>(null);
  const { data: command } = usePollCommand(commandId);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [names, setNames] = useState<Record<string, string>>({});
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<EdgeRole>("detection");
  const [manual, setManual] = useState(false);
  const [manualName, setManualName] = useState("");
  const [manualUrl, setManualUrl] = useState("");
  const [adding, setAdding] = useState(false);
  // Checks: the command following each camera's, and how each ended.
  const startCheck = useStartCheck();
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [statuses, setStatuses] = useState<Record<string, CheckStatus>>({});
  const forgetChecks = () => {
    setChecks({});
    setStatuses({});
  };
  const onStatus = useCallback(
    (k: string) => (st: CheckStatus) => setStatuses((prev) => (prev[k] === st ? prev : { ...prev, [k]: st })),
    [],
  );

  const scanning = !!commandId && command?.status !== "DONE" && command?.status !== "ERROR";
  const found = useMemo(() => (command?.status === "DONE" ? foundDevices(command.result) : []), [command]);
  const onDevice = useMemo(
    () => new Set(existing.filter((c) => c.gateway_id === device?.id).map((c) => c.ip)),
    [existing, device?.id],
  );

  const scan = () => {
    if (!device) return;
    setSelected(new Set());
    forgetChecks();
    createCommand.mutate(
      { gateway_id: device.id, command_type: "HYBRID_SCAN", params: { timeoutSec: 8 } },
      { onSuccess: (c) => setCommandId(c.id) },
    );
  };

  // Other credentials, another check.
  useEffect(() => {
    forgetChecks();
  }, [username, password, manualUrl, manual]);

  useEffect(() => {
    if (device) {
      setCommandId(null);
      forgetChecks();
      setManual(false);
      setManualName("");
      setManualUrl("");
      setRole("detection");
      scan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id]);

  if (!device) return null;
  const allowed = deviceRoles(device.capabilities);
  const key = (d: FoundDevice) => d.id || `${d.ip}:${d.port ?? 80}`;

  const toggle = (d: FoundDevice) =>
    setSelected((prev) => {
      const next = new Set(prev);
      const k = key(d);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const add = async () => {
    setAdding(true);
    const done: string[] = [];
    const failed: string[] = [];
    try {
      if (manual) {
        const name = manualName.trim() || "Camera";
        try {
          await addCamera.mutateAsync({ name, gateway_id: device.id, edge_role: role, rtsp_url: manualUrl.trim() || null });
          done.push(name);
        } catch (e) {
          failed.push(`${name}: ${(e as Error).message}`);
        }
      } else {
        for (const d of found.filter((x) => selected.has(key(x)))) {
          const name = (names[key(d)] ?? cameraName(d)).trim() || cameraName(d);
          try {
            await addCamera.mutateAsync({
              name,
              gateway_id: device.id,
              edge_role: role,
              ip: d.ip,
              port: d.port,
              vendor: d.vendor ?? null,
              model: d.model ?? null,
              mac: d.mac ?? null,
              serial: d.serial ?? null,
              xaddr: d.onvif_xaddr ?? null,
              username: username.trim() || null,
              password: password || null,
            });
            done.push(name);
          } catch (e) {
            failed.push(`${name}: ${(e as Error).message}`);
          }
        }
      }
    } finally {
      setAdding(false);
    }
    if (done.length) toast.success(`Added ${done.length} camera${done.length === 1 ? "" : "s"} to ${device.name}`);
    if (failed.length) toast.error(failed.join("\n"));
    if (!failed.length && done.length) onClose();
  };

  const canAdd = manual ? !!manualUrl.trim() : selected.size > 0;
  const MANUAL = "manual";
  const toCheck = manual ? [MANUAL] : found.filter((x) => selected.has(key(x))).map(key);
  const checked = toCheck.length > 0 && toCheck.every((k) => statuses[k] === "ok" || statuses[k] === "failed");
  const checkingNow = toCheck.some((k) => checks[k] && statuses[k] !== "ok" && statuses[k] !== "failed");
  const failedChecks = toCheck.filter((k) => statuses[k] === "failed").length;

  const check = async () => {
    const started: Record<string, string> = {};
    const jobs = manual
      ? [startCheck(device.id, { rtsp_url: manualUrl.trim() }).then((id) => { started[MANUAL] = id; })]
      : found
          .filter((x) => selected.has(key(x)))
          .map((d) =>
            startCheck(device.id, {
              ip: d.ip, port: d.port, vendor: d.vendor ?? null, model: d.model ?? null, xaddr: d.onvif_xaddr ?? null,
              username: username.trim() || null, password: password || null,
            }).then((id) => { started[key(d)] = id; }),
          );
    await Promise.allSettled(jobs);
    setStatuses((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(started)) delete next[k];
      return next;
    });
    setChecks((prev) => ({ ...prev, ...started }));
  };

  return (
    <Dialog open={!!device} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Cameras for {device.name}</DialogTitle>
          <DialogDescription>
            The device looks for cameras on its own network (ONVIF, Hikvision, Dahua). Pick the ones it should run.
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-2">
          <button type="button" onClick={() => setManual(false)}
            className={`px-3 py-1.5 text-xs rounded border ${!manual ? "border-primary bg-primary/10" : "border-border/40 text-muted-foreground"}`}>
            Scan
          </button>
          <button type="button" onClick={() => setManual(true)}
            className={`px-3 py-1.5 text-xs rounded border ${manual ? "border-primary bg-primary/10" : "border-border/40 text-muted-foreground"}`}>
            Add by stream address
          </button>
        </div>

        {!manual ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs text-muted-foreground">
                {device.status !== "ONLINE"
                  ? "This device is offline: the scan runs when it reconnects."
                  : scanning
                    ? "Scanning… (about 10 seconds)"
                    : command?.status === "ERROR"
                      ? `The scan failed: ${command.error}`
                      : `${found.length} found`}
              </p>
              <button type="button" onClick={scan} disabled={scanning || createCommand.isPending}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded hover:bg-accent disabled:opacity-50">
                {scanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radar className="w-3.5 h-3.5" />}
                Scan again
              </button>
            </div>
            {found.length > 0 && (
              <div className="border border-border/30 rounded divide-y divide-border/20 max-h-72 overflow-y-auto">
                {found.map((d) => {
                  const k = key(d);
                  const already = onDevice.has(d.ip);
                  return (
                    <div key={k} className="flex items-center gap-3 px-3 py-2">
                      <input type="checkbox" checked={selected.has(k)} disabled={already} onChange={() => toggle(d)}
                        aria-label={`Add ${d.ip}`} />
                      <div className="flex-1 min-w-0">
                        <input
                          value={names[k] ?? cameraName(d)}
                          onChange={(e) => setNames((n) => ({ ...n, [k]: e.target.value }))}
                          disabled={already}
                          className="w-full bg-transparent text-sm text-foreground border-b border-transparent focus:border-border outline-none"
                          aria-label={`Name for ${d.ip}`}
                        />
                        <p className="text-xs text-muted-foreground truncate">
                          {d.ip} · {[d.vendor, d.model].filter(Boolean).join(" ")}{d.kind === "NVR" ? " · NVR" : ""}
                          {already ? " · already on this device" : ""}
                        </p>
                        {selected.has(k) && checks[k] && (
                          <div className="mt-2">
                            <CameraCheckResult commandId={checks[k]} compact offline={device.status !== "ONLINE"} onStatus={onStatus(k)} />
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1.5">
                <span className="text-xs text-muted-foreground">Camera username</span>
                <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off"
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground" />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs text-muted-foreground">Camera password</span>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password"
                  className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground" />
              </label>
            </div>
            <p className="text-xs text-muted-foreground">
              The credentials are kept on the server for this device only; the console does not show them again.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <label className="block space-y-1.5">
              <span className="text-xs text-muted-foreground">Name</span>
              <input value={manualName} onChange={(e) => setManualName(e.target.value)} maxLength={100} placeholder="e.g. Lobby entrance"
                className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground" />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs text-muted-foreground">Stream address</span>
              <input value={manualUrl} onChange={(e) => setManualUrl(e.target.value)}
                placeholder="rtsp://user:password@192.168.1.64:554/Streaming/Channels/101"
                className="w-full bg-background border border-border rounded px-3 py-2 text-sm font-mono text-foreground" />
            </label>
            {checks[MANUAL] && (
              <CameraCheckResult commandId={checks[MANUAL]} offline={device.status !== "ONLINE"} onStatus={onStatus(MANUAL)} />
            )}
          </div>
        )}

        <div className="space-y-1.5">
          <span className="text-xs text-muted-foreground">What {device.name} does with their faces</span>
          <RolePicker value={role} onChange={setRole} allowed={allowed} />
        </div>

        {canAdd && (
          <p className="text-xs text-muted-foreground">
            {checked
              ? failedChecks
                ? `${failedChecks} camera${failedChecks === 1 ? "" : "s"} gave no picture: fix the login or the address and check again, or leave ${failedChecks === 1 ? "it" : "them"} out.`
                : "Check that each snapshot is the camera you mean, then add."
              : "Check first: the device opens each camera and shows what it sees, with its frame rate, bitrate and how fast it answers."}
          </p>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm border border-border rounded hover:bg-accent">Close</button>
          <button type="button" onClick={check} disabled={!canAdd || checkingNow || adding}
            className={`flex items-center gap-2 px-4 py-2 text-sm rounded disabled:opacity-50 ${
              checked ? "border border-border hover:bg-accent" : "bg-primary text-primary-foreground hover:opacity-90"
            }`}>
            {checkingNow ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
            {checked ? "Check again" : manual ? "Check camera" : `Check ${selected.size || ""} camera${selected.size === 1 ? "" : "s"}`}
          </button>
          <button type="button" onClick={add} disabled={!canAdd || adding}
            className={`flex items-center gap-2 px-4 py-2 text-sm rounded disabled:opacity-50 ${
              checked ? "bg-primary text-primary-foreground hover:opacity-90" : "border border-border hover:bg-accent"
            }`}>
            {adding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            {!checked ? "Add without checking" : manual ? "Add camera" : `Add ${selected.size || ""} camera${selected.size === 1 ? "" : "s"}`}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
