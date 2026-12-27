/** Reports made by themselves: what is scheduled, and the finished ones. */
import { useState } from "react";
import { CalendarClock, FileText, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { timeZone, useDeleteSchedule, useNames, useRuns, useSaveSchedule, useSchedules, type Cadence, type ScheduleInput } from "./data";
import { periodLabel } from "./present";
import { useReportText } from "./strings";

const field = "mt-1 h-10 w-full rounded border border-border bg-card px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const CADENCES: Cadence[] = ["daily", "weekly", "monthly"];
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function Schedules({ onOpenRun }: { onOpenRun: (id: string) => void }) {
  const { text, locale } = useReportText();
  const { hasPermission } = useAuth();
  const mayEdit = hasPermission("manage_alert_rules");
  const schedules = useSchedules(true);
  const runs = useRuns(true);
  const sites = useNames("sites");
  const remove = useDeleteSchedule();
  const [editing, setEditing] = useState<ScheduleInput | null>(null);
  const when = (iso: string, tz?: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", ...(tz ? { timeZone: tz } : {}) }).format(new Date(iso));
  const siteName = (id: string | null) => (id ? sites.data?.find((s) => s.id === id)?.name ?? "—" : text("allSites"));

  return (
    <div className="space-y-6" data-testid="schedules">
      <section>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <p className="max-w-2xl text-xs text-muted-foreground">{text("sched.hint")}</p>
          {mayEdit && (
            <button type="button" data-testid="schedule-new" onClick={() => setEditing({ id: null, name: "", cadence: "daily", hour: 7, timezone: timeZone(), site_id: null, channel_ids: [], enabled: true })}
              className="inline-flex h-10 items-center gap-2 rounded bg-primary px-4 text-sm text-primary-foreground hover:bg-primary/90"><Plus className="h-4 w-4" aria-hidden />{text("sched.new")}</button>
          )}
        </div>
        {schedules.isLoading ? <p className="text-sm text-muted-foreground" role="status">{text("loading")}</p>
          : schedules.error ? <p className="text-sm text-destructive" role="alert">{text("loadError", { error: message(schedules.error) })}</p>
          : !schedules.data?.length ? <p className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">{text("sched.none")}</p>
          : (
            <ul className="divide-y divide-border rounded-lg border border-border bg-card shadow-sm">
              {schedules.data.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-sm" data-testid="schedule-row">
                  <CalendarClock className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-foreground">{s.name}{!s.enabled && <span className="ms-2 rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">{text("sched.off")}</span>}</p>
                    <p className="text-xs text-muted-foreground">{text(`cadence.${s.cadence}`)} · {siteName(s.site_id)}{s.enabled ? ` · ${text("sched.next", { when: `${when(s.next_run_at, s.timezone)} (${s.timezone})` })}` : ""}</p>
                    {s.last_error && <p className="mt-1 text-xs text-destructive">{text("sched.failed", { error: s.last_error })}</p>}
                  </div>
                  {mayEdit && (
                    <div className="flex gap-1">
                      <button type="button" aria-label={`${text("change")}: ${s.name}`} title={text("change")} onClick={() => setEditing(s)} className="rounded p-2.5 text-muted-foreground hover:bg-accent hover:text-foreground"><Pencil className="h-4 w-4" aria-hidden /></button>
                      <button type="button" aria-label={`${text("remove")}: ${s.name}`} title={text("remove")} disabled={remove.isPending}
                        onClick={() => { if (window.confirm(text("removeAsk", { name: s.name }))) remove.mutate(s.id, { onSuccess: () => toast.success(text("sched.deleted")), onError: (e) => toast.error(text("sched.saveFailed", { error: message(e) })) }); }}
                        className="rounded p-2.5 text-muted-foreground hover:bg-accent hover:text-destructive"><Trash2 className="h-4 w-4" aria-hidden /></button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
      </section>
      <section>
        <h2 className="mb-3 text-lg font-display text-foreground">{text("runs")}</h2>
        {runs.error ? <p className="text-sm text-destructive" role="alert">{text("loadError", { error: message(runs.error) })}</p>
          : !runs.data?.length ? <p className="text-sm text-muted-foreground">{text(runs.isLoading ? "loading" : "runs.none")}</p>
          : (
            <ul className="divide-y divide-border rounded-lg border border-border bg-card shadow-sm">
              {runs.data.map((r) => (
                <li key={r.id}><button type="button" onClick={() => onOpenRun(r.id)} data-testid="run-row" className="flex w-full items-center gap-4 px-5 py-3 text-start text-sm hover:bg-accent/50">
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
                  <span className="min-w-0 flex-1"><span className="block truncate font-medium text-foreground">{r.name}</span><span className="block text-xs text-muted-foreground">{periodLabel(r, r.timezone, locale)} · {r.site_name ?? text("allSites")}</span></span>
                </button></li>
              ))}
            </ul>
          )}
      </section>
      {editing && <Editor initial={editing} sites={sites.data ?? []} onClose={() => setEditing(null)} />}
    </div>
  );
}

function Editor({ initial, sites, onClose }: { initial: ScheduleInput; sites: { id: string; name: string }[]; onClose: () => void }) {
  const { text } = useReportText();
  const [s, setS] = useState(initial);
  const channels = useNames("notification_channels");
  const save = useSaveSchedule();
  const set = (x: Partial<ScheduleInput>) => setS((o) => ({ ...o, ...x }));
  const zones = [...new Set([s.timezone, timeZone(), "UTC"])];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" data-testid="schedule-editor">
        <DialogHeader><DialogTitle>{text(s.id ? "sched.edit" : "sched.new")}</DialogTitle><DialogDescription>{text("sched.hint")}</DialogDescription></DialogHeader>
        <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); save.mutate(s, { onSuccess: () => { toast.success(text("sched.saved")); onClose(); }, onError: (x) => toast.error(text("sched.saveFailed", { error: message(x) })) }); }}>
          <label className="block">{text("sched.name")}<input required maxLength={120} value={s.name} onChange={(e) => set({ name: e.target.value })} className={field} data-testid="schedule-name" /></label>
          <label className="block">{text("sched.cadence")}<select value={s.cadence} onChange={(e) => set({ cadence: e.target.value as Cadence })} className={field}>{CADENCES.map((c) => <option key={c} value={c}>{text(`cadence.${c}`)}</option>)}</select></label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">{text("sched.hour")}<select value={s.hour} onChange={(e) => set({ hour: Number(e.target.value) })} className={field}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select></label>
            <label className="block">{text("sched.tz")}<select value={s.timezone} onChange={(e) => set({ timezone: e.target.value })} className={field}>{zones.map((z) => <option key={z}>{z}</option>)}</select></label>
          </div>
          <label className="block">{text("site")}<select value={s.site_id ?? ""} onChange={(e) => set({ site_id: e.target.value || null })} className={field}><option value="">{text("allSites")}</option>{sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <fieldset><legend>{text("sched.channels")}</legend>
            {channels.data?.length ? channels.data.map((c) => (
              <label key={c.id} className="mt-1 flex min-h-9 items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-primary" checked={s.channel_ids.includes(c.id)} onChange={(e) => set({ channel_ids: e.target.checked ? [...s.channel_ids, c.id] : s.channel_ids.filter((i) => i !== c.id) })} />{c.name}</label>
            )) : <p className="mt-1 text-xs text-muted-foreground">{text(channels.isLoading ? "loading" : "sched.noChannels")}</p>}
          </fieldset>
          <label className="flex min-h-9 items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-primary" checked={s.enabled} onChange={(e) => set({ enabled: e.target.checked })} />{text("sched.enabled")}</label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="h-10 rounded border border-border px-4 hover:bg-accent">{text("cancel")}</button>
            <button type="submit" disabled={save.isPending || !s.name.trim()} className="h-10 rounded bg-primary px-4 text-primary-foreground hover:bg-primary/90 disabled:opacity-50" data-testid="schedule-save">{text("save")}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
