/**
 * Adding an NVR (Hikvision, Dahua or any ONVIF recorder) to a device: the
 * device checks the connection, signing in to the NVR over ONVIF and listing
 * its channels with their main and sub streams (NVR_PROBE,
 * gateway/service/nvr/probe.py); the channels chosen are added as cameras the
 * device reads, under the NVR (gateway-api POST /nvrs).
 */
import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, HardDrive, Loader2, PlugZap } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { ChoiceRow } from "@/components/ChoiceRow";
import { useAddNvr, usePollCommand, useStartNvrProbe, type AddNvrResult, type Gateway, type NvrProbe } from "@/hooks/useGateways";
import { EDGE_ROLES, ROLE_INFO, deviceRoles, type EdgeRole } from "@/lib/edgeInstall";
import { VENDOR_HINT, VENDOR_LABEL, chosenChannels, nvrCheckError, streamFacts, type NvrVendor } from "./nvrHelpers";

interface Form {
  vendor: NvrVendor;
  name: string;
  ip: string;
  port: string;
  username: string;
  password: string;
}

const EMPTY: Form = { vendor: "hikvision", name: "", ip: "", port: "80", username: "admin", password: "" };

const INPUT = "w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:border-primary/50 focus:outline-none";

export function AddNvrDialog({ device, onClose }: { device: Gateway | null; onClose: () => void }) {
  const [form, setForm] = useState<Form>(EMPTY);
  const [commandId, setCommandId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [stream, setStream] = useState<"main" | "sub">("main");
  const roles = useMemo(() => {
    const can = deviceRoles(device?.capabilities);
    return can.length ? EDGE_ROLES.filter((r) => can.includes(r)) : EDGE_ROLES;
  }, [device?.capabilities]);
  const [role, setRole] = useState<EdgeRole>("detection");
  const [outcome, setOutcome] = useState<AddNvrResult | null>(null);
  const startProbe = useStartNvrProbe();
  const addNvr = useAddNvr();
  const { data: cmd } = usePollCommand(commandId);

  // A fresh form for each device.
  useEffect(() => {
    setForm(EMPTY);
    setCommandId(null);
    setChosen(new Set());
    setStream("main");
    setOutcome(null);
  }, [device?.id]);
  useEffect(() => {
    if (!roles.includes(role)) setRole(roles[0]);
  }, [roles, role]);

  const probe = cmd?.status === "DONE" ? (cmd.result as NvrProbe | null) : null;
  const checking = !!commandId && !(cmd?.status === "DONE" || cmd?.status === "ERROR");
  const error = nvrCheckError(cmd);
  const channels = probe?.channels ?? [];
  // Every channel chosen once the check is in.
  useEffect(() => {
    if (probe) setChosen(new Set(probe.channels.map((c) => c.channel_number)));
  }, [probe]);

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    // A change of address or login asks for a new check.
    if (k !== "name") setCommandId(null);
  };
  const port = Number(form.port);
  const ready = !!form.ip.trim() && Number.isInteger(port) && port > 0 && port < 65536 && !!form.username.trim();
  const nvrName = form.name.trim() || `${VENDOR_LABEL[form.vendor].replace(" (ONVIF)", "")} NVR ${form.ip.trim()}`.trim();

  const check = async () => {
    if (!device || !ready || starting) return;
    setStarting(true);
    setOutcome(null);
    try {
      setCommandId(await startProbe(device.id, {
        vendor: form.vendor, ip: form.ip.trim(), port, username: form.username.trim(), password: form.password,
      }));
    } catch {
      // The mutation said why.
    } finally {
      setStarting(false);
    }
  };

  const add = () => {
    if (!device || !probe || chosen.size === 0) return;
    addNvr.mutate({
      gateway_id: device.id,
      name: nvrName,
      vendor: form.vendor,
      model: probe.device?.model ?? null,
      serial: probe.device?.serial ?? null,
      firmware: probe.device?.firmware ?? null,
      ip: form.ip.trim(),
      port,
      username: form.username.trim(),
      password: form.password,
      channels: chosenChannels(channels, chosen, stream, role, nvrName),
    }, {
      onSuccess: (r) => {
        if (r.refused.length === 0) {
          toast.success(`${r.nvr.name} added with ${r.channels.length} channel${r.channels.length === 1 ? "" : "s"}`);
          onClose();
        } else {
          setOutcome(r);
        }
      },
      onError: (e) => toast.error(e.message),
    });
  };

  const toggle = (n: number) => setChosen((prev) => {
    const next = new Set(prev);
    if (next.has(n)) next.delete(n); else next.add(n);
    return next;
  });
  const offline = device?.status !== "ONLINE";

  return (
    <Dialog open={!!device} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] grid-cols-1 overflow-y-auto" data-testid="add-nvr-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-body text-lg font-semibold">
            <HardDrive className="h-4 w-4 text-brand" strokeWidth={1.5} />Add an NVR to {device?.name}
          </DialogTitle>
          <DialogDescription>
            The device signs in to the NVR over ONVIF and lists its channels; the channels you choose become cameras it reads.
          </DialogDescription>
        </DialogHeader>

        {outcome ? (
          <div className="space-y-3" role="status">
            <p className="text-sm text-foreground">
              {outcome.nvr.name} added with {outcome.channels.length} channel{outcome.channels.length === 1 ? "" : "s"}.
            </p>
            <div className="rounded border border-warning/30 bg-warning/5 p-3 space-y-1">
              <p className="text-xs text-foreground">
                {outcome.refused.length} channel{outcome.refused.length === 1 ? " was" : "s were"} not added:
              </p>
              {outcome.refused.map((r) => (
                <p key={r.channel_number} className="text-xs text-muted-foreground">Channel {r.channel_number}: {r.error}</p>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <ChoiceRow label="Maker" value={form.vendor} disabled={checking}
              onChange={(v) => { setForm((f) => ({ ...f, vendor: v })); setCommandId(null); }}
              options={(Object.keys(VENDOR_LABEL) as NvrVendor[]).map((v) => ({ value: v, label: VENDOR_LABEL[v] }))} />
            <p className="text-xs text-muted-foreground">{VENDOR_HINT[form.vendor]}</p>

            <div className="grid gap-3 sm:grid-cols-[1fr_120px]">
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">IP address</span>
                <input className={INPUT} value={form.ip} onChange={set("ip")} placeholder="192.168.1.50" autoComplete="off" />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">ONVIF port</span>
                <input className={INPUT} value={form.port} onChange={set("port")} inputMode="numeric" />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Username</span>
                <input className={INPUT} value={form.username} onChange={set("username")} autoComplete="off" />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Password</span>
                <input className={INPUT} type="password" value={form.password} onChange={set("password")} autoComplete="new-password" />
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-xs text-muted-foreground">Name</span>
              <input className={INPUT} value={form.name} onChange={set("name")} placeholder={nvrName} />
            </label>

            {checking && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {offline ? "The device is offline: the check runs when it reconnects." : "Checking: the device is signing in to the NVR…"}
              </p>
            )}
            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

            {probe && (
              <div className="space-y-3 rounded border border-border/50 p-3">
                <p className="flex items-center gap-2 text-sm text-foreground">
                  <CheckCircle2 className="h-4 w-4 text-success" />
                  Connected{probe.device?.manufacturer || probe.device?.model
                    ? `: ${[probe.device?.manufacturer, probe.device?.model].filter(Boolean).join(" ")}` : ""}
                  {probe.device?.firmware ? <span className="text-xs text-muted-foreground">· firmware {probe.device.firmware}</span> : null}
                  <span className="text-xs text-muted-foreground">· {channels.length} channel{channels.length === 1 ? "" : "s"}</span>
                </p>
                {probe.warning && <p className="text-xs text-warning">{probe.warning}</p>}
                {channels.length > 0 && (
                  <>
                    <div className="max-h-64 overflow-y-auto divide-y divide-border/30 rounded border border-border/30">
                      {channels.map((c) => (
                        <label key={c.channel_number} className="flex items-center gap-3 px-3 py-2 text-xs hover:bg-accent/30 cursor-pointer">
                          <Checkbox checked={chosen.has(c.channel_number)} onCheckedChange={() => toggle(c.channel_number)}
                            aria-label={`Channel ${c.channel_number}`} />
                          <span className="w-20 shrink-0 text-foreground">Channel {c.channel_number}</span>
                          <span className="min-w-0 flex-1 truncate text-muted-foreground" title={`Main: ${streamFacts(c.main)}${c.sub ? `; sub: ${streamFacts(c.sub)}` : ""}`}>
                            Main {streamFacts(c.main)}{c.sub ? ` · Sub ${streamFacts(c.sub)}` : ""}
                          </span>
                        </label>
                      ))}
                    </div>
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>{chosen.size} of {channels.length} chosen</span>
                      <button type="button" className="text-brand hover:underline"
                        onClick={() => setChosen(chosen.size === channels.length ? new Set() : new Set(channels.map((c) => c.channel_number)))}>
                        {chosen.size === channels.length ? "Choose none" : "Choose all"}
                      </button>
                    </div>
                    <ChoiceRow label="Stream" value={stream} onChange={setStream}
                      options={[{ value: "main", label: "Main stream (best for faces)" }, { value: "sub", label: "Sub stream (lighter)" }]} />
                    <ChoiceRow label="What the device does with the faces" value={role} onChange={setRole}
                      options={roles.map((r) => ({ value: r, label: ROLE_INFO[r].label }))} />
                  </>
                )}
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <button type="button" onClick={onClose}
            className="rounded border border-border px-4 py-2 text-sm text-foreground hover:bg-accent">
            {outcome ? "Close" : "Cancel"}
          </button>
          {!outcome && (
            <button type="button" onClick={() => { void check(); }} disabled={!ready || checking || starting}
              className="flex items-center gap-2 rounded border border-border px-4 py-2 text-sm text-foreground hover:bg-accent disabled:opacity-50">
              {checking || starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" strokeWidth={1.5} />}
              {probe || error ? "Check again" : "Check connection"}
            </button>
          )}
          {!outcome && probe && channels.length > 0 && (
            <button type="button" onClick={add} disabled={chosen.size === 0 || addNvr.isPending}
              className="flex items-center gap-2 rounded bg-primary px-4 py-2 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50">
              {addNvr.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <HardDrive className="h-4 w-4" strokeWidth={1.5} />}
              Add {chosen.size} channel{chosen.size === 1 ? "" : "s"}
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
