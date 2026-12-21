/**
 * Checking a camera through the device that runs (or will run) it: the device
 * opens the stream and answers with a snapshot, to see it is the right camera,
 * and how well it streams — how fast it answers, its frame rate and bitrate,
 * and its picture size (CAMERA_PROBE, gateway/service/edge/probe.py).
 */
import { useEffect, useRef, useState } from "react";
import { Camera, Loader2, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePollCommand, useStartCheck, type CameraProbe, type Gateway } from "@/hooks/useGateways";
import { checkError, describeProbe, type CheckStatus } from "./helpers";
import type { CameraRow } from "@/hooks/useCameras";

interface ResultProps {
  commandId: string | null;
  /** The device is offline: the check waits for it. */
  offline?: boolean;
  onStatus?: (s: CheckStatus) => void;
  /** The device's answer, once it is in (a new camera's streams come with it). */
  onProbe?: (p: CameraProbe) => void;
  compact?: boolean;
}

/** One check's outcome, polled until the device answers. */
export function CameraCheckResult({ commandId, offline, onStatus, onProbe, compact }: ResultProps) {
  const { data: cmd } = usePollCommand(commandId);
  const started = useRef(Date.now());
  const [slow, setSlow] = useState(false);
  const done = cmd?.status === "DONE" || cmd?.status === "ERROR";
  const probe = cmd?.status === "DONE" ? (cmd.result as CameraProbe | null) : null;
  const error = checkError(cmd);
  const status: CheckStatus = !done ? "checking" : probe?.snapshot ? "ok" : "failed";

  useEffect(() => {
    started.current = Date.now();
    setSlow(false);
    const t = setTimeout(() => setSlow(true), 30_000);
    return () => clearTimeout(t);
  }, [commandId]);
  const report = useRef(onStatus);
  report.current = onStatus;
  useEffect(() => {
    if (commandId) report.current?.(status);
  }, [status, commandId]);
  // A failed check still says which streams the camera offers (agents from 1.0.100).
  const answer = probe ?? (cmd?.status === "ERROR" ? (cmd.result as CameraProbe | null) : null);
  const reportProbe = useRef(onProbe);
  reportProbe.current = onProbe;
  useEffect(() => {
    if (answer) reportProbe.current?.(answer);
  }, [answer]);

  if (!commandId) return null;
  if (!done) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {offline
          ? "The device is offline: the check runs when it reconnects."
          : slow
            ? "Still waiting for the device…"
            : "Checking: the device opens the stream (about 10 seconds)…"}
      </p>
    );
  }
  if (!probe?.snapshot) {
    return (
      <p role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
        <X className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" /> {error || "The device could not get a picture from the camera"}
      </p>
    );
  }
  const facts = describeProbe(probe);
  return (
    <div className={compact ? "flex items-start gap-3" : "space-y-3"} data-testid="camera-check">
      <img
        src={probe.snapshot}
        alt="What the camera sees now"
        className={`${compact ? "w-40" : "w-full"} flex-shrink-0 rounded border border-border/40 bg-black/20 object-contain`}
      />
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        {facts.map((f) => (
          <div key={f.label} className="contents">
            <dt className="text-muted-foreground">{f.label}</dt>
            <dd className="text-foreground">{f.value}</dd>
          </div>
        ))}
        {probe.stream && (
          <div className="contents">
            <dt className="text-muted-foreground">Stream</dt>
            <dd className="break-all font-mono text-muted-foreground">{probe.stream}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

/** A camera the console has: check it through its device, from the device list. */
export function CameraCheckDialog({ camera, device, onClose }: { camera: CameraRow | null; device: Gateway | null; onClose: () => void }) {
  const start = useStartCheck();
  const [commandId, setCommandId] = useState<string | null>(null);

  useEffect(() => {
    setCommandId(null);
    if (camera && device) start(device.id, { camera_id: camera.id }).then(setCommandId, () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera?.id, device?.id]);

  if (!camera) return null;
  return (
    <Dialog open={!!camera} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Camera className="h-4 w-4" strokeWidth={1.5} /> {camera.name}
          </DialogTitle>
          <DialogDescription>
            {device ? `What ${device.name} gets from it now.` : "This camera has no device to check it through: give it one first (Edit)."}
          </DialogDescription>
        </DialogHeader>
        {device && <CameraCheckResult commandId={commandId} offline={device.status !== "ONLINE"} />}
        {device && commandId && (
          <button
            type="button"
            onClick={() => start(device.id, { camera_id: camera.id }).then(setCommandId, () => undefined)}
            className="self-start rounded border border-border px-3 py-1.5 text-xs hover:bg-accent"
          >
            Check again
          </button>
        )}
      </DialogContent>
    </Dialog>
  );
}
