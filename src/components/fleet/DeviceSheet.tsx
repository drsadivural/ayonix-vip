/** One device: what is wrong with it, how it has been doing, and what can be asked of it. */
import { useState } from "react";
import { Download, FileText, Loader2, Stethoscope } from "lucide-react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ModuleGate } from "@/components/ModuleGate";
import { useAuth } from "@/contexts/AuthContext";
import { downloadText } from "@/components/investigation/present";
import { KIND_LABEL, type EdgeKind } from "@/lib/edgeInstall";
import { useAskDevice, useDeviceCommands, usePlaceDevice, useSiteNames, type FleetDevice, type RemoteCommand, type RemoteRequest } from "./data";
import { HistoryCharts } from "./HistoryCharts";
import { ago, answerText, problemText, uptime, when } from "./present";
import { StateChip } from "./StateChip";
import { useFleetText } from "./strings";

const NONE = "none";

export function DeviceSheet({ device, onClose }: { device: FleetDevice | null; onClose: () => void }) {
  const { text, locale } = useFleetText();
  return (
    <Sheet open={!!device} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl" data-testid="device-sheet">
        {device && (
          <>
            <SheetHeader>
              <SheetTitle className="flex flex-wrap items-center gap-3 pe-8">{device.name} <StateChip state={device.state} /></SheetTitle>
              <SheetDescription>
                {[KIND_LABEL[device.kind as EdgeKind] ?? device.kind, device.site_name].filter(Boolean).join(" · ")} · {text("col.seen")}: {ago(device.last_seen_at, locale)}
              </SheetDescription>
            </SheetHeader>
            <Tabs defaultValue="overview" className="mt-5" key={device.id}>
              <TabsList className="h-auto flex-wrap justify-start">
                <TabsTrigger value="overview">{text("tab.overview")}</TabsTrigger>
                <TabsTrigger value="history">{text("tab.history")}</TabsTrigger>
                <TabsTrigger value="support">{text("tab.support")}</TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="mt-4"><Overview d={device} /></TabsContent>
              <TabsContent value="history" className="mt-4"><ModuleGate module="edge_fleet"><HistoryCharts deviceId={device.id} /></ModuleGate></TabsContent>
              <TabsContent value="support" className="mt-4"><ModuleGate module="edge_fleet"><Support d={device} /></ModuleGate></TabsContent>
            </Tabs>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Overview({ d }: { d: FleetDevice }) {
  const { text, locale } = useFleetText();
  const { hasPermission } = useAuth();
  const mayManage = hasPermission("manage_edge");
  const sites = useSiteNames(mayManage);
  const place = usePlaceDevice();
  const reporting = Object.keys(d.system).length > 0;
  const facts: [string, string][] = [
    [text("f.model"), d.model ?? "—"],
    [text("f.host"), d.hostname ?? "—"],
    [text("f.version"), d.version ?? "—"],
    [text("f.recognition"), [d.engine.name, d.engine.model_version].filter(Boolean).join(" · ") || "—"],
    [text("f.gallery"), d.engine.gallery_size != null ? d.engine.gallery_size.toLocaleString(locale) : "—"],
    [text("col.cameras"), text("camerasOnline", d.cameras)],
    [text("f.uptime"), uptime(d.system.uptime)],
    [text("f.temperature"), d.system.temperature != null ? `${Math.round(d.system.temperature)} °C` : "—"],
  ];
  return (
    <div className="space-y-5">
      {d.problems.length ? (
        <ul className="space-y-2" data-testid="device-problems">
          {d.problems.map((p) => (
            <li key={p.code} className="flex items-start gap-3 rounded-lg border border-border p-3 text-sm">
              <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${p.severity === "critical" ? "bg-destructive" : p.severity === "warning" ? "bg-warning" : "bg-muted-foreground"}`} />
              <span className="min-w-0 break-words">{problemText(p, text, locale)}</span>
            </li>
          ))}
        </ul>
      ) : d.state === "healthy" && <p className="text-sm text-success">{text("noProblems")}</p>}
      {!reporting && d.state === "offline" && <p className="text-xs text-muted-foreground">{text("notCurrent")}</p>}
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        {facts.map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="break-words text-foreground">{v}</dd></div>)}
        <div>
          <dt className="mb-1 text-xs text-muted-foreground">{text("f.site")}</dt>
          <dd>
            {mayManage && sites.data?.length ? (
              <Select value={d.site_id ?? NONE} disabled={place.isPending} onValueChange={(v) => place.mutate({ id: d.id, siteId: v === NONE ? null : v }, {
                onSuccess: () => toast.success(text("placed")), onError: (e) => toast.error((e as Error).message),
              })}>
                <SelectTrigger aria-label={text("f.site")} data-testid="device-site"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{text("noSite")}</SelectItem>
                  {sites.data.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : d.site_name ?? text("noSite")}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function Support({ d }: { d: FleetDevice }) {
  const { text } = useFleetText();
  const { hasPermission } = useAuth();
  const may = hasPermission("manage_edge");
  const commands = useDeviceCommands(may ? d.id : null);
  const ask = useAskDevice();
  if (!may) return <p className="text-sm text-muted-foreground">{text("ask.notAllowed")}</p>;
  const online = !["offline", "never", "disabled"].includes(d.state);
  const why = !online ? text("ask.offline") : d.remote.length === 0 ? text("ask.unsupported") : null;
  const waiting = (type: RemoteRequest) => (commands.data ?? []).some((c) => c.command_type === type && (c.status === "PENDING" || c.status === "IN_PROGRESS"));
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">{text("ask.hint")}</p>
      <div className="flex flex-wrap gap-2">
        {([["DIAGNOSTICS", Stethoscope], ["COLLECT_LOGS", FileText]] as const).map(([type, Icon]) => (
          <button key={type} type="button" data-testid={`ask-${type}`} disabled={!!why || !d.remote.includes(type) || ask.isPending || waiting(type)}
            onClick={() => ask.mutate({ id: d.id, type }, { onError: (e) => toast.error(text("ask.failed", { error: (e as Error).message })) })}
            className="inline-flex h-10 items-center gap-2 rounded border border-border bg-card px-4 text-sm hover:bg-accent disabled:opacity-50">
            {waiting(type) ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Icon className="h-4 w-4" strokeWidth={1.5} aria-hidden />}{text(`ask.${type}`)}
          </button>
        ))}
      </div>
      {why && <p className="text-xs text-warning" data-testid="ask-why">{why}</p>}
      {commands.error ? <p className="text-sm text-destructive" role="alert">{text("loadError", { error: (commands.error as Error).message })}</p>
        : commands.data?.length === 0 ? <p className="text-sm text-muted-foreground">{text("ask.none")}</p>
        : <ul className="space-y-2">{(commands.data ?? []).map((c) => <Answer key={c.id} c={c} device={d} />)}</ul>}
    </div>
  );
}

function Answer({ c, device }: { c: RemoteCommand; device: FleetDevice }) {
  const { text, locale } = useFleetText();
  const body = answerText(c.result);
  const name = `${device.name.replace(/[^\p{L}\p{N}_-]+/gu, "-")}-${c.command_type === "DIAGNOSTICS" ? "diagnostics.txt" : "log.txt"}`;
  return (
    <li className="rounded-lg border border-border p-3 text-sm" data-testid="device-answer">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">{text(`ask.${c.command_type}`)}</span>
        <span className="text-xs text-muted-foreground">{text(`cmd.${c.status}`)} · {when(c.created_at, locale)}{c.requested_by_name ? ` · ${c.requested_by_name}` : ""}</span>
      </div>
      {c.error && <p className="mt-2 break-words text-xs text-destructive">{c.error}</p>}
      {body && (
        <>
          <pre dir="ltr" className="mt-2 max-h-72 overflow-auto rounded bg-muted p-3 text-start font-mono text-xs">{body}</pre>
          <button type="button" onClick={() => downloadText(name, body, "text/plain;charset=utf-8")} className="mt-2 inline-flex items-center gap-1.5 text-xs text-primary hover:underline">
            <Download className="h-3.5 w-3.5" aria-hidden />{text("download")}
          </button>
        </>
      )}
    </li>
  );
}
