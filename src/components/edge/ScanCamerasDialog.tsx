/**
 * Configure cameras: a device's cameras, found on its own network (ONVIF,
 * Hikvision SADP, Dahua) or given by their stream address, with the login it
 * uses for them and what it does with their faces. Before adding, Check has
 * the device open each camera and show a snapshot, to confirm it is the right
 * one, with its frame rate, bitrate and how fast it answers. The check lists
 * the camera's streams (main, sub...: agents from 1.0.100) to choose one; the
 * chosen one is checked again, and the camera is added with it.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, Ban, Camera, CheckCircle2, Cpu, Eye, EyeOff, Info, Link2, Lock, Network, Plus, RefreshCw, ScanFace, Search, UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  useAddEdgeCamera, useCreateCommand, useEdgeGallery, usePollCommand, useStartCheck,
  type CameraProbe, type CameraProbeParams, type CameraStream, type Gateway,
} from "@/hooks/useGateways";
import type { CameraRow } from "@/hooks/useCameras";
import { useLicense } from "@/contexts/LicenseContext";
import { agentAtLeast, EDGE_ROLES, modeStates, type EdgeRole, type ModeState } from "@/lib/edgeInstall";
import { cameraName, foundDevices, type CheckStatus, type FoundDevice } from "./helpers";
import { describeStream, distinctStreams, sameStream, STREAM_CHOICE_AGENT, streamLabel } from "./streamChoice";
import { CameraCheckResult } from "./CameraCheck";

interface Props {
  device: Gateway | null;
  existing: CameraRow[];
  onClose: () => void;
}

/** What each face mode does, as the mockup words it. */
const MODES: Record<EdgeRole, { title: string; detail: string; Icon: typeof ScanFace }> = {
  detection: {
    title: "Face detection",
    detail: "Detect and track faces on the edge. Send best face images to the server for matching.",
    Icon: ScanFace,
  },
  extraction: {
    title: "Face feature extraction",
    detail: "Extract the best face's template on the device; match on the server.",
    Icon: Cpu,
  },
  recognition: {
    title: "Face recognition",
    detail: "Copy the face database to the device and match there; send results to the server.",
    Icon: UserCheck,
  },
};

const MANUAL = "manual";

export function ScanCamerasDialog({ device, existing, onClose }: Props) {
  const createCommand = useCreateCommand();
  const addCamera = useAddEdgeCamera();
  const licence = useLicense({ optional: true });
  const { data: gallery } = useEdgeGallery();
  const [commandId, setCommandId] = useState<string | null>(null);
  const { data: command } = usePollCommand(commandId);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [names, setNames] = useState<Record<string, string>>({});
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<EdgeRole>("detection");
  const [manual, setManual] = useState(false);
  const [manualName, setManualName] = useState("");
  const [manualUrl, setManualUrl] = useState("");
  const [adding, setAdding] = useState(false);
  // Checks: the command following each camera's, and how each ended.
  const startCheck = useStartCheck();
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [statuses, setStatuses] = useState<Record<string, CheckStatus>>({});
  // Each camera's streams (from its first check), and the one chosen, by its address.
  const [streamLists, setStreamLists] = useState<Record<string, CameraStream[]>>({});
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const forgetChecks = () => {
    setChecks({});
    setStatuses({});
    setStreamLists({});
    setChosen({});
  };
  const onStatus = useCallback(
    (k: string) => (st: CheckStatus) => setStatuses((prev) => (prev[k] === st ? prev : { ...prev, [k]: st })),
    [],
  );
  // A check's answer: a new camera's streams, or what the device read of a chosen one.
  const onProbe = useCallback(
    (k: string) => (p: CameraProbe) => {
      if (p.streams?.length) {
        const list = distinctStreams(p.streams);
        setStreamLists((prev) => (JSON.stringify(prev[k]) === JSON.stringify(list) ? prev : { ...prev, [k]: list }));
        return;
      }
      if (!p.stream || !p.width || !p.height) return;
      setStreamLists((prev) => {
        const list = prev[k];
        const at = list?.findIndex((s) => sameStream(s.stream, p.stream) && !(s.width && s.codec)) ?? -1;
        if (!list || at < 0) return prev;
        const next = [...list];
        next[at] = { ...list[at], width: list[at].width ?? p.width, height: list[at].height ?? p.height, codec: list[at].codec ?? p.codec ?? null };
        return { ...prev, [k]: next };
      });
    },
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
      setUsername("");
      setPassword("");
      setShowPassword(false);
      setRole("detection");
      scan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id]);

  // A mode the device cannot run (any longer) is not left chosen.
  useEffect(() => {
    if (device && role !== "detection" && !modeStates(device, gallery)[role].available) setRole("detection");
  }, [device, gallery, role]);

  if (!device) return null;
  const states = modeStates(device, gallery);
  const online = device.status === "ONLINE";
  const key = (d: FoundDevice) => d.id || `${d.ip}:${d.port ?? 80}`;
  // The stream the device checks by default, and the one to add the camera with: null for the default.
  const defaultStream = (k: string) => streamLists[k]?.find((s) => s.default)?.stream ?? null;
  const pickedStream = (k: string) => (chosen[k] && !sameStream(chosen[k], defaultStream(k)) ? chosen[k] : null);
  const probeParams = (d: FoundDevice): CameraProbeParams => {
    const picked = pickedStream(key(d));
    return {
      ip: d.ip, port: d.port, vendor: d.vendor ?? null, model: d.model ?? null, xaddr: d.onvif_xaddr ?? null,
      username: username.trim() || null, password: password || null,
      ...(picked ? { rtsp_url: picked } : {}),
    };
  };

  const toggle = (d: FoundDevice) =>
    setSelected((prev) => {
      const next = new Set(prev);
      const k = key(d);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  // The licence's cameras: how many more fit.
  const lic = licence?.license;
  const free = lic && lic.cameras.max !== null ? Math.max(0, lic.cameras.max - lic.cameras.used) : null;
  const count = manual ? (manualUrl.trim() ? 1 : 0) : selected.size;
  const overLicence = free !== null && count > free;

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
              // The stream chosen: kept as the camera's address. Else the device's default.
              ...(pickedStream(key(d)) ? { rtsp_url: pickedStream(key(d)) } : {}),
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
    if (done.length) {
      toast.success(`Added ${done.length} camera${done.length === 1 ? "" : "s"} to ${device.name}`);
      void licence?.recheck();
    }
    if (failed.length) toast.error(failed.join("\n"));
    if (!failed.length && done.length) onClose();
  };

  const toCheck = manual ? (manualUrl.trim() ? [MANUAL] : []) : found.filter((x) => selected.has(key(x))).map(key);
  const checked = toCheck.length > 0 && toCheck.every((k) => statuses[k] === "ok" || statuses[k] === "failed");
  const checkingNow = toCheck.some((k) => checks[k] && statuses[k] !== "ok" && statuses[k] !== "failed");
  const failedChecks = toCheck.filter((k) => statuses[k] === "failed").length;

  const check = async () => {
    const started: Record<string, string> = {};
    const jobs = manual
      ? [startCheck(device.id, { rtsp_url: manualUrl.trim() }).then((id) => { started[MANUAL] = id; })]
      : found
          .filter((x) => selected.has(key(x)))
          .map((d) => startCheck(device.id, probeParams(d)).then((id) => { started[key(d)] = id; }));
    await Promise.allSettled(jobs);
    setStatuses((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(started)) delete next[k];
      return next;
    });
    setChecks((prev) => ({ ...prev, ...started }));
  };

  // Another stream: the device checks it, and the camera is added with it.
  const chooseStream = (d: FoundDevice, s: CameraStream) => {
    const k = key(d);
    if (sameStream(chosen[k] ?? defaultStream(k), s.stream)) return;
    setChosen((prev) => ({ ...prev, [k]: s.stream }));
    const params: CameraProbeParams = { ...probeParams(d) };
    if (sameStream(s.stream, defaultStream(k))) delete params.rtsp_url;
    else params.rtsp_url = s.stream;
    startCheck(device.id, params).then(
      (id) => {
        setStatuses((prev) => {
          const next = { ...prev };
          delete next[k];
          return next;
        });
        setChecks((prev) => ({ ...prev, [k]: id }));
      },
      () => undefined,
    );
  };
  // Agents before 1.0.100 check one stream and list none.
  const oldAgent = !agentAtLeast(device.version, STREAM_CHOICE_AGENT);
  const checkedWithoutStreams = !manual && oldAgent && toCheck.some((k) => statuses[k] === "ok" && !streamLists[k]);

  const scanState = !online
    ? { title: "Device offline", detail: "The scan runs when it reconnects." }
    : scanning
      ? { title: "Scanning network…", detail: "Usually takes 10 seconds" }
      : command?.status === "ERROR"
        ? { title: "The scan failed", detail: command.error || "Try again." }
        : command?.status === "DONE"
          ? {
              title: found.length ? `${found.length} camera${found.length === 1 ? "" : "s"} found` : "No cameras found",
              detail: found.length ? "Pick the ones to add." : "Check the device's network, or add a stream address.",
            }
          : { title: "Starting the scan…", detail: "Usually takes 10 seconds" };

  return (
    <Dialog open={!!device} onOpenChange={(o) => !o && !adding && onClose()}>
      <DialogContent className="flex max-h-[94vh] max-w-[min(1240px,calc(100vw-2rem))] flex-col gap-0 p-0" data-testid="configure-cameras">
        {/* Header */}
        <div className="px-8 pt-7 pb-5 space-y-2">
          <div className="flex flex-wrap items-center gap-3 pr-8">
            <DialogTitle className="font-body text-3xl font-bold tracking-tight">Configure cameras</DialogTitle>
            <span className="inline-flex items-center gap-2 rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground">
              <Network className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
              {device.name}
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm ${
                online ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${online ? "bg-success" : "bg-muted-foreground/60"}`} />
              {online ? "Online" : "Offline"}
            </span>
          </div>
          <DialogDescription className="text-base text-muted-foreground">
            Discover network cameras or connect a stream manually.
          </DialogDescription>

          <div className="flex flex-wrap gap-2 pt-3" role="tablist" aria-label="How to add cameras">
            <ModeTab active={!manual} onClick={() => setManual(false)} icon={<Search className="h-4 w-4" />}>
              Discover cameras
            </ModeTab>
            <ModeTab active={manual} onClick={() => setManual(true)} icon={<Link2 className="h-4 w-4" />}>
              Add stream address
            </ModeTab>
          </div>
        </div>

        <div className="mx-8 border-t border-border/60" />

        {/* Body: the part that scrolls; the header and the footer stay */}
        <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid gap-8 px-8 py-6 md:grid-cols-2 md:gap-0">
          <div className="space-y-6 md:pr-8 md:border-r md:border-border/60">
            {!manual ? (
              <>
                <section className="space-y-4">
                  <h3 className="font-body text-xl font-bold text-foreground">Network discovery</h3>
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-4" aria-live="polite">
                      {scanning ? (
                        <span className="h-10 w-10 flex-shrink-0 animate-spin rounded-full border-[3px] border-primary/20 border-t-primary" aria-hidden />
                      ) : command?.status === "ERROR" ? (
                        <AlertTriangle className="h-10 w-10 flex-shrink-0 p-2 text-warning" />
                      ) : (
                        <CheckCircle2 className={`h-10 w-10 flex-shrink-0 p-2 ${found.length ? "text-success" : "text-muted-foreground"}`} />
                      )}
                      <div>
                        <p className="font-medium text-foreground">{scanState.title}</p>
                        <p className="text-sm text-muted-foreground">{scanState.detail}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={scan}
                      disabled={scanning || createCommand.isPending || !online}
                      className="flex items-center gap-2 rounded-md border border-border px-4 py-2 text-sm text-foreground hover:bg-accent disabled:opacity-50"
                    >
                      <RefreshCw className={`h-4 w-4 ${scanning ? "animate-spin" : ""}`} />
                      Scan again
                    </button>
                  </div>

                  {found.length > 0 && (
                    <div className="max-h-[30rem] divide-y divide-border/40 overflow-y-auto rounded-md border border-border/60">
                      {found.map((d) => {
                        const k = key(d);
                        const already = onDevice.has(d.ip);
                        return (
                          <div key={k} className={`flex items-start gap-3 px-3 py-2.5 ${selected.has(k) ? "bg-primary/5" : ""}`}>
                            <input
                              type="checkbox"
                              checked={selected.has(k)}
                              disabled={already}
                              onChange={() => toggle(d)}
                              aria-label={`Add ${d.ip}`}
                              className="mt-1 h-4 w-4 accent-primary"
                            />
                            <div className="min-w-0 flex-1">
                              <input
                                value={names[k] ?? cameraName(d)}
                                onChange={(e) => setNames((n) => ({ ...n, [k]: e.target.value }))}
                                disabled={already}
                                className="w-full border-b border-transparent bg-transparent text-sm text-foreground outline-none focus:border-border"
                                aria-label={`Name for ${d.ip}`}
                              />
                              <p className="truncate text-xs text-muted-foreground">
                                {d.ip} · {[d.vendor, d.model].filter(Boolean).join(" ")}{d.kind === "NVR" ? " · NVR" : ""}
                                {already ? " · already on this device" : ""}
                              </p>
                              {selected.has(k) && checks[k] && (
                                <div className="mt-2 space-y-2">
                                  <CameraCheckResult
                                    commandId={checks[k]}
                                    compact
                                    offline={!online}
                                    onStatus={onStatus(k)}
                                    onProbe={onProbe(k)}
                                  />
                                  {(streamLists[k]?.length ?? 0) > 1 && (
                                    <StreamPicker
                                      name={`stream-${k}`}
                                      label={`Stream for ${d.ip}`}
                                      streams={streamLists[k]}
                                      selected={chosen[k] ?? defaultStream(k)}
                                      onChoose={(s) => chooseStream(d, s)}
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className="space-y-4">
                  <div>
                    <h3 className="font-body text-xl font-bold text-foreground">Camera credentials</h3>
                    <p className="mt-1 text-sm text-muted-foreground">The credentials are used to access cameras on the network.</p>
                  </div>
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium text-foreground">Camera username</span>
                    <input
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      autoComplete="off"
                      placeholder="Enter username"
                      aria-label="Camera username"
                      className="w-full rounded-md border border-border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium text-foreground">Camera password</span>
                    <span className="relative block">
                      <input
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoComplete="new-password"
                        placeholder="Enter password"
                        aria-label="Camera password"
                        className="w-full rounded-md border border-border bg-background px-4 py-2.5 pr-11 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label={showPassword ? "Hide the password" : "Show the password"}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </span>
                  </label>
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Lock className="h-4 w-4" strokeWidth={1.75} />
                    Credentials are stored securely for this device only.
                  </p>
                </section>
              </>
            ) : (
              <section className="space-y-4">
                <div>
                  <h3 className="font-body text-xl font-bold text-foreground">Stream address</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    For a camera the scan does not find: its RTSP (or HTTP) address, with its login if it needs one.
                  </p>
                </div>
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium text-foreground">Name</span>
                  <input
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    maxLength={100}
                    placeholder="e.g. Lobby entrance"
                    className="w-full rounded-md border border-border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium text-foreground">Stream address</span>
                  <input
                    value={manualUrl}
                    onChange={(e) => setManualUrl(e.target.value)}
                    placeholder="rtsp://user:password@192.168.1.64:554/Streaming/Channels/101"
                    className="w-full rounded-md border border-border bg-background px-4 py-2.5 font-mono text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                  />
                </label>
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Lock className="h-4 w-4" strokeWidth={1.75} />
                  The address is stored securely for this device only.
                </p>
                {checks[MANUAL] && (
                  <CameraCheckResult commandId={checks[MANUAL]} offline={!online} onStatus={onStatus(MANUAL)} />
                )}
              </section>
            )}
          </div>

          <section className="space-y-4 md:pl-8">
            <div>
              <h3 className="font-body text-xl font-bold text-foreground">Face processing mode</h3>
              <p className="mt-1 text-sm text-muted-foreground">Choose what {device.name} does with faces.</p>
            </div>
            <div className="space-y-3" role="radiogroup" aria-label="Face processing mode">
              {EDGE_ROLES.map((r) => (
                <ModeCard key={r} role={r} selected={role === r} state={states[r]} onSelect={() => setRole(r)} />
              ))}
            </div>
          </section>
        </div>

        {/* What a check is for, and the licence's room */}
        {(count > 0 || overLicence) && (
          <div className="mx-8 space-y-1 pb-3 text-sm">
            {count > 0 && (
              <p className="text-muted-foreground">
                {checked
                  ? failedChecks
                    ? `${failedChecks} camera${failedChecks === 1 ? "" : "s"} gave no picture: fix the login or the address and check again, or leave ${failedChecks === 1 ? "it" : "them"} out.`
                    : "Check that each snapshot is the camera you mean, then add."
                  : "Check first: the device opens each camera and shows what it sees, with its frame rate, bitrate and how fast it answers."}
              </p>
            )}
            {checkedWithoutStreams && (
              <p className="text-muted-foreground">
                To choose a camera&apos;s stream (main or sub, and so its resolution), update {device.name}&apos;s agent: Modify → Update the agent.
              </p>
            )}
            {overLicence && (
              <p role="alert" className="text-destructive">
                {free === 0
                  ? `The licence allows ${lic?.cameras.max} cameras and all are in use: remove one, or activate a licence for more.`
                  : `The licence has room for ${free} more camera${free === 1 ? "" : "s"}: pick fewer, or activate a licence for more.`}
              </p>
            )}
          </div>
        )}

        </div>

        {/* Footer */}
        <div className="mx-8 border-t border-border/60" />
        <div className="flex flex-wrap items-center justify-between gap-3 px-8 py-5">
          <p className="text-sm text-muted-foreground" data-testid="selected-count">
            {manual ? (count ? "1 stream address" : "No stream address yet") : `${count} camera${count === 1 ? "" : "s"} selected`}
            {free !== null && ` · ${free} more allowed by the licence`}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={adding}
              className="rounded-md border border-border px-6 py-2.5 text-sm font-medium text-foreground hover:bg-accent disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={check}
              disabled={!count || checkingNow || adding}
              className="flex items-center gap-2 rounded-md border border-primary/50 px-5 py-2.5 text-sm font-medium text-primary hover:bg-primary/10 disabled:opacity-50"
            >
              <Camera className={`h-4 w-4 ${checkingNow ? "animate-pulse" : ""}`} />
              {checked ? "Check again" : manual ? "Check camera" : `Check ${count || ""} camera${count === 1 ? "" : "s"}`.replace("  ", " ")}
            </button>
            <button
              type="button"
              onClick={add}
              disabled={!count || adding || overLicence}
              className="flex items-center gap-2 rounded-md bg-primary px-6 py-2.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              {adding ? "Adding…" : manual ? "Add camera" : "Add cameras"}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ModeTab({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: React.ReactNode; children: string }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`flex items-center gap-2.5 rounded-md border px-5 py-2.5 text-sm font-medium transition-colors ${
        active ? "border-primary bg-primary/10 text-foreground" : "border-border text-foreground hover:bg-accent"
      }`}
    >
      {icon}
      {children}
    </button>
  );
}

function ModeCard({ role, selected, state, onSelect }: { role: EdgeRole; selected: boolean; state: ModeState; onSelect: () => void }) {
  const { title, detail, Icon } = MODES[role];
  const off = !state.available;
  return (
    <label
      className={`flex items-center gap-4 rounded-lg border p-4 transition-colors ${
        off ? "cursor-not-allowed border-border/60 opacity-75" : selected ? "cursor-pointer border-primary bg-primary/[0.07]" : "cursor-pointer border-border hover:bg-accent/40"
      }`}
      data-testid={`mode-${role}`}
    >
      <input
        type="radio"
        name="face-mode"
        checked={selected}
        disabled={off}
        onChange={onSelect}
        className="h-5 w-5 flex-shrink-0 accent-primary"
        aria-label={title}
      />
      <Icon className="h-10 w-10 flex-shrink-0 text-foreground/80" strokeWidth={1.25} />
      <span className="min-w-0 border-l border-border/70 pl-4">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-foreground">{title}</span>
          {off ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              <Ban className="h-3.5 w-3.5" /> Off
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-md bg-success/15 px-2 py-0.5 text-xs text-success">
              <CheckCircle2 className="h-3.5 w-3.5" /> Available
            </span>
          )}
        </span>
        <span className="mt-1 block text-sm text-muted-foreground">{detail}</span>
        {off && state.reason && <span className="mt-1.5 block text-sm text-warning">{state.reason}</span>}
        {!off && state.note && (
          <span className="mt-1.5 flex items-start gap-1.5 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
            {state.note}
          </span>
        )}
      </span>
    </label>
  );
}

/** A camera's streams, to choose the one it runs: the camera's own names and what each gives. */
function StreamPicker({ name, label, streams, selected, onChoose }: {
  name: string;
  label: string;
  streams: CameraStream[];
  selected: string | null;
  onChoose: (s: CameraStream) => void;
}) {
  return (
    <fieldset className="space-y-1" aria-label={label}>
      <legend className="text-xs font-medium text-foreground">Stream</legend>
      {streams.map((s) => {
        const facts = describeStream(s);
        return (
          <label key={s.stream} className="flex cursor-pointer items-baseline gap-2 text-xs">
            <input
              type="radio"
              name={name}
              checked={sameStream(s.stream, selected)}
              onChange={() => onChoose(s)}
              className="h-3.5 w-3.5 flex-shrink-0 translate-y-0.5 accent-primary"
            />
            <span className="text-foreground">{streamLabel(s)}</span>
            {facts && <span className="text-muted-foreground">{facts}</span>}
          </label>
        );
      })}
      <p className="text-xs text-muted-foreground">A larger picture finds smaller faces; a smaller one asks less of the device.</p>
    </fieldset>
  );
}
