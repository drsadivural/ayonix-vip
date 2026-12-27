/**
 * Devices & Health: the checks the server can make of the system, and every
 * device with its state and the reasons for it. Pairing, installing and
 * removing devices stay on the Gateway page.
 */
import { useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Search, Server } from "lucide-react";
import { ModuleGate } from "@/components/ModuleGate";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/contexts/AuthContext";
import { useFleet, useSystemHealth, type FleetDevice } from "@/components/fleet/data";
import { DeviceSheet } from "@/components/fleet/DeviceSheet";
import { StateChip } from "@/components/fleet/StateChip";
import { FILTERS, ago, checkText, matches, problemText, type Filter } from "@/components/fleet/present";
import { useFleetText, type FleetKey } from "@/components/fleet/strings";

const ANY = "any";
const GRID = "lg:grid-cols-[minmax(0,1.3fr)_9rem_minmax(0,1.6fr)_11rem_7rem_7rem_7rem]";

export default function FleetPage() {
  return <ModuleGate permission="view_system_health"><FleetView /></ModuleGate>;
}

function FleetView() {
  const { text, locale } = useFleetText();
  const { hasPermission } = useAuth();
  const fleet = useFleet();
  const health = useSystemHealth();
  const [params, setParams] = useSearchParams();
  const asked = params.get("state");
  const filter: Filter = (FILTERS as readonly string[]).includes(asked ?? "") ? (asked as Filter) : "all";
  const site = params.get("site");
  const words = params.get("q") ?? "";
  const set = (key: string, value: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });

  const devices = useMemo(() => fleet.data?.devices ?? [], [fleet.data]);
  const shown = useMemo(() => devices.filter((d) => matches(d, filter, site, words)), [devices, filter, site, words]);
  const sites = useMemo(() => [...new Map(devices.filter((d) => d.site_id).map((d) => [d.site_id!, d.site_name ?? "—"])).entries()], [devices]);
  const open = devices.find((d) => d.id === params.get("device")) ?? null;
  const t = fleet.data?.totals;

  return (
    <div className="mx-auto max-w-[1400px] space-y-6 pb-4" data-testid="fleet-page">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-4xl font-display tracking-wide text-foreground">{text("title")}</h1>
          <p className="mt-2 max-w-2xl text-sm tracking-wide text-muted-foreground">
            {text("subtitle")}{health.data && ` ${text("checkedAt", { when: ago(health.data.checked_at, locale) })}`}
          </p>
        </div>
        {hasPermission("manage_settings") && (
          <Link to="/gateway" className="inline-flex h-10 items-center gap-2 rounded border border-border bg-card px-4 text-sm shadow-sm hover:bg-accent">
            <Server className="h-4 w-4" strokeWidth={1.5} aria-hidden />{text("manage")}
          </Link>
        )}
      </header>

      <section aria-label={text("checks")} data-testid="health-checks">
        <h2 className="mb-3 text-lg font-display text-foreground">{text("checks")}</h2>
        {health.isLoading ? <p className="text-sm text-muted-foreground" role="status">{text("loading")}</p>
          : health.error ? <p className="text-sm text-destructive" role="alert">{text("loadError", { error: (health.error as Error).message })}</p>
          : (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {health.data?.checks.map((c) => (
                <li key={c.key} className="rounded-lg border border-border bg-card p-4 shadow-sm" data-testid={`check-${c.key}`}>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-medium text-foreground">{text(`check.${c.key}` as FleetKey)}</h3>
                    <StateChip state={c.state} />
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">{checkText(c, text, locale)}</p>
                </li>
              ))}
            </ul>
          )}
      </section>

      <section aria-label={text("devices")}>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-lg font-display text-foreground">{text("devices")}</h2>
          {t && (
            <p className="text-xs text-muted-foreground" data-testid="fleet-totals">
              {(["critical", "offline", "warning", "healthy", "never", "disabled"] as const).filter((s) => t[s] > 0).map((s) => `${text(`state.${s}`)}: ${t[s]}`).join(" · ")}
            </p>
          )}
        </div>
        <div className="mb-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_13rem_13rem]">
          <div className="relative">
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.5} aria-hidden />
            <input value={words} onChange={(e) => set("q", e.target.value)} placeholder={text("search")} aria-label={text("search")}
              className="h-10 w-full rounded border border-border bg-card ps-9 pe-3 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
          </div>
          <Select value={filter} onValueChange={(v) => set("state", v === "all" ? null : v)}>
            <SelectTrigger aria-label={text("filter.state")} data-testid="fleet-state"><SelectValue /></SelectTrigger>
            <SelectContent>{FILTERS.map((f) => <SelectItem key={f} value={f}>{text(`filter.${f}`)}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={site ?? ANY} onValueChange={(v) => set("site", v === ANY ? null : v)}>
            <SelectTrigger aria-label={text("filter.site")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{text("filter.allSites")}</SelectItem>
              {sites.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-sm">
          <div className={`hidden gap-4 border-b border-border bg-muted/40 px-5 py-2.5 text-xs font-medium text-muted-foreground lg:grid ${GRID}`}>
            <span>{text("col.device")}</span><span>{text("col.state")}</span><span /><span>{text("col.load")}</span><span>{text("col.cameras")}</span><span>{text("col.version")}</span><span>{text("col.seen")}</span>
          </div>
          {fleet.isLoading ? <p className="p-8 text-center text-sm text-muted-foreground" role="status">{text("loading")}</p>
            : fleet.error ? <p className="p-8 text-center text-sm text-destructive" role="alert">{text("loadError", { error: (fleet.error as Error).message })}</p>
            : shown.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">{text(devices.length ? "noneMatch" : "none")}</p>
            : <ul className="divide-y divide-border">{shown.map((d) => <Row key={d.id} d={d} onOpen={() => set("device", d.id)} />)}</ul>}
        </div>
      </section>
      <DeviceSheet device={open} onClose={() => set("device", null)} />
    </div>
  );
}

function Row({ d, onOpen }: { d: FleetDevice; onOpen: () => void }) {
  const { text, locale } = useFleetText();
  const n = (v?: number) => (v == null ? "—" : `${Math.round(v)}%`);
  const reported = Object.keys(d.system).length > 0;
  return (
    <li>
      <button type="button" onClick={onOpen} aria-label={text("open", { name: d.name })} data-testid="fleet-device"
        className={`grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-5 py-3 text-start text-sm hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${GRID}`}>
        <span className="min-w-0"><span className="block truncate font-medium text-foreground">{d.name}</span><span className="block truncate text-xs text-muted-foreground">{[d.site_name, d.model].filter(Boolean).join(" · ") || "—"}</span></span>
        <span><StateChip state={d.state} /></span>
        <span className="col-span-2 min-w-0 text-xs text-muted-foreground lg:col-span-1">{d.problems.map((p) => problemText(p, text, locale)).join(" ")}</span>
        <span className="hidden tabular-nums text-muted-foreground lg:block">{reported ? `${n(d.system.cpu)} / ${n(d.system.memory)} / ${n(d.system.disk)}` : "—"}</span>
        <span className="hidden tabular-nums text-muted-foreground lg:block">{d.cameras.online}/{d.cameras.total}</span>
        <span className="hidden truncate text-muted-foreground lg:block">{d.version ?? "—"}</span>
        <span className="hidden text-muted-foreground lg:block">{ago(d.last_seen_at, locale)}</span>
      </button>
    </li>
  );
}
