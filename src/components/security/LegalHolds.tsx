/** Legal holds: what nobody may delete until it is released. */
import { useState, type FormEvent } from "react";
import { Lock, LockOpen, Plus } from "lucide-react";
import { toast } from "sonner";
import { SettingsPanel } from "@/components/settings/controls";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { message, useNames, usePeople, usePlaceHold, useReleaseHold, type Hold, type Named, type NewHold } from "./data";
import { useSecurityText } from "./strings";

const field = "mt-1 h-10 w-full rounded border border-border bg-card px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const label = "block text-sm text-foreground";
const primary = "h-10 rounded bg-primary px-4 text-sm text-primary-foreground hover:bg-primary/90 disabled:opacity-50";

export function LegalHolds({ holds }: { holds: Hold[] }) {
  const { text, locale } = useSecurityText();
  const [placing, setPlacing] = useState(false);
  const [releasing, setReleasing] = useState<Hold | null>(null);
  const when = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso));
  // Stored as the moment after the last day.
  const last = (iso: string) => when(new Date(Date.parse(iso) - 1).toISOString());
  const covers = (h: Hold) =>
    [h.covers, h.since && `${text("hold.since")} ${when(h.since)}`, h.until && `${text("hold.until")} ${last(h.until)}`].filter(Boolean).join(" · ") || text("hold.everything");
  return (
    <SettingsPanel title={text("hold.title")}>
      <div className="flex flex-wrap items-start justify-between gap-4 px-6 py-4">
        <p className="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">{text("hold.hint")}</p>
        <button type="button" onClick={() => setPlacing(true)} className={`${primary} inline-flex items-center gap-2`}><Plus className="h-4 w-4" aria-hidden />{text("hold.new")}</button>
      </div>
      {!holds.length && <p className="px-6 py-4 text-sm text-muted-foreground">{text("hold.none")}</p>}
      {holds.map((h) => (
        <div key={h.id} data-testid="hold" className={cn("flex items-start gap-4 px-6 py-4", h.released_at && "opacity-70")}>
          {h.released_at ? <LockOpen className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden /> : <Lock className="mt-0.5 h-5 w-5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden />}
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-medium text-foreground">{h.name}</p>
            <p className="text-foreground">{covers(h)}</p>
            <p className="text-muted-foreground">{h.reason}</p>
            <p className="text-xs text-muted-foreground">
              {text("hold.by", { name: h.created_by_name ?? "—", when: when(h.created_at) })}
              {h.released_at && ` · ${text("hold.releasedBy", { name: h.released_by_name ?? "—", when: when(h.released_at), reason: h.release_reason ?? "" })}`}
            </p>
          </div>
          {!h.released_at && <button type="button" onClick={() => setReleasing(h)} aria-label={`${text("hold.release")}: ${h.name}`} className="h-9 rounded border border-border px-3 text-sm hover:bg-accent">{text("hold.release")}</button>}
        </div>
      ))}
      {placing && <Place onClose={() => setPlacing(false)} />}
      {releasing && <Release hold={releasing} onClose={() => setReleasing(null)} />}
    </SettingsPanel>
  );
}

function Place({ onClose }: { onClose: () => void }) {
  const { text } = useSecurityText();
  const [h, setH] = useState<NewHold>({ name: "", reason: "", person: null, site: null, camera: null, since: "", until: "" });
  const [person, setPerson] = useState<Named | null>(null);
  const [search, setSearch] = useState("");
  const sites = useNames("sites", true), cameras = useNames("cameras", true), people = usePeople(person ? "" : search);
  const place = usePlaceHold();
  const set = (patch: Partial<NewHold>) => setH((x) => ({ ...x, ...patch }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    place.mutate({ ...h, person: person?.id ?? null }, { onSuccess: () => { toast.success(text("hold.placed")); onClose(); } });
  };
  // A name typed but not chosen must not quietly hold everything instead.
  const unfinished = !person && search.trim() !== "";
  return (
    <Dialog open onOpenChange={(o) => !o && !place.isPending && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-lg overflow-y-auto">
        <DialogHeader><DialogTitle>{text("hold.new")}</DialogTitle><DialogDescription>{text("hold.all")}</DialogDescription></DialogHeader>
        <form onSubmit={submit} className="space-y-4" data-testid="hold-form">
          <label className={label}>{text("hold.name")}<input required maxLength={120} value={h.name} onChange={(e) => set({ name: e.target.value })} className={field} /></label>
          <label className={label}>{text("hold.reason")}<textarea required maxLength={1000} rows={2} value={h.reason} onChange={(e) => set({ reason: e.target.value })} className={`${field} h-auto py-2`} /></label>
          <div>
            <label className={label}>{text("hold.person")}
              <input value={person?.name ?? search} placeholder={`${text("hold.anyone")} (${text("hold.find")})`} onChange={(e) => { setPerson(null); setSearch(e.target.value); }} className={field} /></label>
            {unfinished && !!people.data?.length && (
              <ul className="mt-1 rounded border border-border bg-card text-sm">
                {people.data.map((p) => <li key={p.id}><button type="button" onClick={() => setPerson(p)} className="w-full px-3 py-2 text-start hover:bg-accent">{p.name}</button></li>)}
              </ul>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={label}>{text("hold.site")}<select value={h.site ?? ""} onChange={(e) => set({ site: e.target.value || null })} className={field}>
              <option value="">{text("hold.anySite")}</option>{sites.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <label className={label}>{text("hold.camera")}<select value={h.camera ?? ""} onChange={(e) => set({ camera: e.target.value || null })} className={field}>
              <option value="">{text("hold.anyCamera")}</option>{cameras.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <label className={label}>{text("hold.since")}<input type="date" value={h.since} max={h.until || undefined} onChange={(e) => set({ since: e.target.value })} className={field} /></label>
            <label className={label}>{text("hold.until")}<input type="date" value={h.until} min={h.since || undefined} onChange={(e) => set({ until: e.target.value })} className={field} /></label>
          </div>
          {place.error && <p role="alert" className="text-sm text-destructive">{text("failed", { error: message(place.error) })}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={place.isPending} className="h-10 rounded border border-border px-4 text-sm hover:bg-accent">{text("cancel")}</button>
            <button type="submit" disabled={place.isPending || unfinished || !h.name.trim() || !h.reason.trim()} className={primary}>{text("hold.new")}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Release({ hold, onClose }: { hold: Hold; onClose: () => void }) {
  const { text } = useSecurityText();
  const [reason, setReason] = useState("");
  const release = useReleaseHold();
  return (
    <Dialog open onOpenChange={(o) => !o && !release.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{text("hold.releaseTitle", { name: hold.name })}</DialogTitle><DialogDescription>{text("hold.releaseHint")}</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); release.mutate({ id: hold.id, reason }, { onSuccess: () => { toast.success(text("hold.released")); onClose(); } }); }}>
          <label className={label}>{text("hold.reason")}<textarea required maxLength={1000} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className={`${field} h-auto py-2`} /></label>
          {release.error && <p role="alert" className="text-sm text-destructive">{text("failed", { error: message(release.error) })}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={release.isPending} className="h-10 rounded border border-border px-4 text-sm hover:bg-accent">{text("cancel")}</button>
            <button type="submit" disabled={release.isPending || !reason.trim()} className={primary}>{text("hold.release")}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
