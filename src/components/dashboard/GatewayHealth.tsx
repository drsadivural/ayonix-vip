/**
 * The dashboard's gateways: each AI box, NVR or gateway with its processor,
 * memory, graphics or AI accelerator, disk and temperature, as its last
 * heartbeat reported them (gateway/service/edge/sysinfo.py, every few
 * seconds while it is online).
 */
import { Cpu, HardDrive, MemoryStick, Router, Server, Thermometer, Zap } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useGateways, type Gateway } from "@/hooks/useGateways";
import { BUILTIN_ENGINE_AGENT, KIND_LABEL, agentAtLeast, type EdgeKind, type SystemState } from "@/lib/edgeInstall";
import { AgentUpdateButton } from "@/components/edge/AgentUpdateButton";
import { hardwareSummary } from "@/components/edge/helpers";

/** Older than this, a reading is shown as the last one, not as now. */
const STALE_MS = 3 * 60_000;

const gb = (bytes?: number | null) => (bytes == null ? "—" : `${(bytes / 2 ** 30).toFixed(bytes >= 10 * 2 ** 30 ? 0 : 1)} GB`);

function tone(percent: number, warn = 75, bad = 90): string {
  if (percent >= bad) return "bg-destructive";
  if (percent >= warn) return "bg-warning";
  return "bg-primary";
}

function Meter({ icon: Icon, label, value, sub, percent, warn, bad }: {
  icon: typeof Cpu;
  label: string;
  value: string;
  sub?: string | null;
  percent?: number | null;
  warn?: number;
  bad?: number;
}) {
  const p = percent == null || !Number.isFinite(percent) ? null : Math.max(0, Math.min(100, percent));
  return (
    <div className="min-w-0" data-testid={`meter-${label.toLowerCase()}`}>
      <p className="flex items-center gap-1.5 text-10 uppercase tracking-wider text-muted-foreground">
        <Icon className="h-3.5 w-3.5" strokeWidth={1.5} /> {label}
      </p>
      <p className="mt-1 text-lg font-display text-foreground leading-tight">{value}</p>
      <div className="mt-1.5 h-1.5 rounded-full bg-muted overflow-hidden" role="meter" aria-label={label}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={p ?? undefined}>
        {p != null && <div className={`h-full rounded-full ${tone(p, warn, bad)}`} style={{ width: `${p}%` }} />}
      </div>
      {sub && <p className="mt-1 text-xs text-muted-foreground truncate" title={sub}>{sub}</p>}
    </div>
  );
}

function ago(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 90) return `${s} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172_800) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

function Readings({ sys }: { sys: SystemState }) {
  const accel = sys.accelerators ?? [];
  const busiest = accel.reduce<(typeof accel)[number] | null>(
    (best, a) => (a.percent != null && (best?.percent == null || a.percent > best.percent) ? a : best), null) ?? accel[0] ?? null;
  const cpu = sys.cpu?.percent;
  const mem = sys.memory;
  const disk = sys.disk;
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
      <Meter icon={Cpu} label="CPU" value={cpu == null ? "—" : `${Math.round(cpu)}%`}
        sub={sys.cpu?.cores ? `${sys.cpu.cores} cores${sys.cpu.load1 != null ? ` · load ${sys.cpu.load1}` : ""}` : null} percent={cpu} />
      <Meter icon={MemoryStick} label="Memory" value={mem?.percent == null ? "—" : `${Math.round(mem.percent)}%`}
        sub={mem ? `${gb(mem.used)} of ${gb(mem.total)}` : null} percent={mem?.percent} />
      <Meter icon={Zap} label="GPU" value={busiest ? (busiest.percent == null ? "—" : `${Math.round(busiest.percent)}%`) : "None"}
        sub={busiest
          ? `${busiest.kind === "npu" ? "AI accelerator" : "Graphics"} · ${busiest.name}${accel.length > 1 ? ` · +${accel.length - 1} more` : ""}`
          : "No graphics or AI accelerator reported"}
        percent={busiest?.percent ?? null} />
      <Meter icon={HardDrive} label="Disk" value={disk?.percent == null ? "—" : `${Math.round(disk.percent)}%`}
        sub={disk ? `${gb(disk.free)} free of ${gb(disk.total)}` : null} percent={disk?.percent} />
      <Meter icon={Thermometer} label="Temperature" value={sys.temperature == null ? "—" : `${Math.round(sys.temperature)} °C`}
        sub={sys.model ?? sys.machine ?? null} percent={sys.temperature} warn={70} bad={80} />
    </div>
  );
}

/** The board, its video decoders and accelerators (agents from 1.0.102), and what needs doing about them. */
function Hardware({ device }: { device: Gateway }) {
  const hw = hardwareSummary(device.capabilities?.hardware);
  if (!hw) return null;
  return (
    <div className="mt-3 space-y-1" data-testid="gateway-hardware">
      <p className="text-xs text-muted-foreground">{hw.line}</p>
      {hw.notes.map((n) => (
        <p key={n} className="text-xs text-warning">{n}</p>
      ))}
    </div>
  );
}

function GatewayRow({ device }: { device: Gateway }) {
  const sys = device.stats?.system;
  const online = device.status === "ONLINE";
  const at = sys?.at ?? device.last_seen_at;
  const stale = !online || !at || Date.now() - new Date(at).getTime() > STALE_MS;
  const kind = (device.kind ?? "gateway") as EdgeKind;
  const Icon = kind === "nvr" ? Server : Router;
  return (
    <div className="border border-border/40 rounded p-4 space-y-3" data-testid="gateway-health-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm text-foreground min-w-0">
          <Icon className="h-4 w-4 text-muted-foreground flex-shrink-0" strokeWidth={1.5} />
          <span className="truncate">{device.name}</span>
          <span className="text-10 px-1.5 py-0.5 rounded border border-border/50 text-muted-foreground uppercase tracking-wider">
            {KIND_LABEL[kind] ?? kind}
          </span>
        </p>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={`h-2 w-2 rounded-full ${online ? "bg-success" : "bg-muted-foreground/50"}`} />
          {online ? "Online" : device.status === "REVOKED" ? "Revoked" : "Offline"}
          {stale && ` · last report ${ago(at)}`}
          {device.version && ` · agent ${device.version}`}
          <AgentUpdateButton device={device} />
        </p>
      </div>
      {sys && !sys.error ? (
        <div className={stale ? "opacity-60" : undefined}>
          <Readings sys={sys} />
          <Hardware device={device} />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {!agentAtLeast(device.version, BUILTIN_ENGINE_AGENT)
            ? `This device's agent${device.version ? ` (${device.version})` : ""} does not report its processor, memory, GPU and disk yet: update it (Cameras → Devices → Modify → Update the agent).`
            : sys?.error
              ? `Its readings could not be taken: ${sys.error}`
              : "No readings yet: they come with its next report."}
        </p>
      )}
    </div>
  );
}

export function GatewayHealth() {
  const { data: devices = [], isLoading } = useGateways();
  const shown = devices.filter((d) => d.status !== "REVOKED");
  const online = shown.filter((d) => d.status === "ONLINE").length;
  return (
    <div className="glass-card rounded p-6" data-testid="gateway-health">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
        <h2 className="text-lg font-display text-foreground">Gateways</h2>
        {!isLoading && shown.length > 0 && (
          <span className="text-xs text-muted-foreground">{online} of {shown.length} online</span>
        )}
      </div>
      {isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No gateways yet: add an AI box or NVR under Cameras → Devices.</p>
      ) : (
        <div className="space-y-3">
          {shown.map((d) => <GatewayRow key={d.id} device={d} />)}
        </div>
      )}
    </div>
  );
}
