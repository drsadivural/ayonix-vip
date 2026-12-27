/** Settings → Privacy: how long the company's records are kept. Off until an administrator chooses. */
import { useEffect, useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { SettingsPanel } from "@/components/settings/controls";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/contexts/AuthContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { KINDS, LEAST, MOST, message, useRetention, useRetentionPreview, useSaveRetention, type Days, type Kind, type RetentionStatus, stricter } from "./data";
import { LegalHolds } from "./LegalHolds";
import { useSecurityText, type SecurityKey } from "./strings";

const saved = (s: RetentionStatus): Days => ({
  events: s.policy?.events_days ?? null, alerts: s.policy?.alerts_days ?? null,
  incidents: s.policy?.incidents_days ?? null, messages: s.policy?.messages_days ?? null,
});
const valid = (d: Days) => KINDS.every((k) => d[k] === null || (Number.isInteger(d[k]) && d[k]! >= LEAST[k] && d[k]! <= MOST));
const same = (a: Days, b: Days) => KINDS.every((k) => a[k] === b[k]);
const any = (d: Days) => KINDS.some((k) => d[k] !== null);

export function RetentionPanel() {
  const { text, locale } = useSecurityText();
  const { hasPermission } = useAuth();
  const may = hasPermission("manage_security");
  const { data, error, isLoading } = useRetention(may);
  const [days, setDays] = useState<Days | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => { if (data) setDays(saved(data)); }, [data]);
  if (isOfflineMode) return null;
  if (!may) return <SettingsPanel title={text("ret.title")}><p className="px-6 py-4 text-sm text-muted-foreground">{text("ret.adminOnly")}</p></SettingsPanel>;
  if (error || isLoading || !data || !days) {
    return (
      <SettingsPanel title={text("ret.title")}>
        {error ? <p role="alert" className="px-6 py-4 text-sm text-destructive">{text("loadError", { error: message(error) })}</p>
          : <p role="status" className="px-6 py-4 text-sm text-muted-foreground">{text("loading")}</p>}
      </SettingsPanel>
    );
  }
  const when = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const before = saved(data);
  const waiting = data.policy && any(before) && Date.parse(data.policy.starts_at) > Date.now();
  return (
    <>
      <SettingsPanel title={text("ret.title")}>
        <p className="px-6 py-4 text-sm text-muted-foreground">{text("ret.hint")}</p>
        {KINDS.map((k) => <KindRow key={k} kind={k} value={days[k]} onChange={(v) => setDays({ ...days, [k]: v })} />)}
        <div className="space-y-3 px-6 py-4">
          {!data.scheduler && any(before) && <Warning>{text("ret.noJob")}</Warning>}
          {!data.file_worker && data.files_waiting > 0 && <Warning>{text("ret.noWorker", { n: data.files_waiting.toLocaleString(locale) })}</Warning>}
          {data.files_failed > 0 && <Warning>{text("ret.filesFailed", { n: data.files_failed.toLocaleString(locale) })}</Warning>}
          {waiting && <p className="text-sm font-medium text-foreground" data-testid="ret-starts">{text("ret.starts", { when: when(data.policy!.starts_at) })}</p>}
          {data.policy?.updated_by_name && <p className="text-sm text-muted-foreground">{text("ret.by", { name: data.policy.updated_by_name, when: when(data.policy.updated_at) })}</p>}
          <p className="text-sm text-muted-foreground">{text("ret.stays")}</p>
          {!valid(days) && <p role="alert" className="text-sm text-destructive">{text("ret.range")}</p>}
          <button type="button" disabled={!valid(days) || same(days, before)} onClick={() => setAsking(true)}
            className="h-10 rounded bg-primary px-4 text-sm text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50">{text("ret.review")}</button>
        </div>
      </SettingsPanel>
      {data.runs.length > 0 && (
        <SettingsPanel title={text("ret.runs")}>
          <ul className="max-h-64 divide-y divide-border/70 overflow-y-auto" data-testid="ret-runs">
            {data.runs.map((r) => (
              <li key={r.at} className="flex flex-wrap justify-between gap-x-6 px-6 py-3 text-sm">
                <span className="text-muted-foreground">{when(r.at)}</span>
                {r.error ? <span className="text-destructive">{text("ret.runFailed", { error: r.error })}</span>
                  : <span className="text-foreground">{Object.entries(r.deleted).map(([k, n]) => `${text(`done.${k}` as SecurityKey)}: ${n.toLocaleString(locale)}`).join(" · ")}</span>}
              </li>
            ))}
          </ul>
        </SettingsPanel>
      )}
      <LegalHolds holds={data.holds} />
      {asking && <Confirm days={days} before={before} onClose={() => setAsking(false)} />}
    </>
  );
}

function Warning({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="flex items-start gap-2 text-sm text-destructive"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{children}</p>;
}

function KindRow({ kind, value, onChange }: { kind: Kind; value: number | null; onChange: (v: number | null) => void }) {
  const { text } = useSecurityText();
  const id = useId();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-6 py-4" data-testid={`ret-${kind}`}>
      <div className="min-w-0 flex-1 basis-64">
        <p id={id} className="text-base text-foreground">{text(`ret.${kind}`)}</p>
        <p className="text-sm text-muted-foreground">{text(`ret.${kind}.hint`)}</p>
      </div>
      <div className="flex items-center gap-3">
        {value === null ? <span className="text-sm text-muted-foreground">{text("ret.forever")}</span> : (
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input type="number" min={LEAST[kind]} max={MOST} step={1} value={Number.isNaN(value) ? "" : value} aria-label={`${text(`ret.${kind}`)}: ${text("ret.days")}`}
              onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))}
              className="h-10 w-24 rounded border border-border bg-card px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            {text("ret.days")}
          </label>
        )}
        <Switch checked={value !== null} aria-label={`${text(`ret.${kind}`)}: ${text("ret.delete")}`} onCheckedChange={(on) => onChange(on ? Math.max(90, LEAST[kind]) : null)} />
      </div>
    </div>
  );
}

/** What the rules would delete today, before they are saved. */
function Confirm({ days, before, onClose }: { days: Days; before: Days; onClose: () => void }) {
  const { text, locale } = useSecurityText();
  const { data, error, isLoading } = useRetentionPreview(any(days) ? days : null);
  const save = useSaveRetention();
  const n = (v: number) => v.toLocaleString(locale);
  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{text("ret.ask")}</DialogTitle>
          <DialogDescription>{text(!any(days) ? "ret.nothing" : stricter(days, before) ? "ret.start" : "ret.hint")}</DialogDescription>
        </DialogHeader>
        {isLoading && any(days) && <p role="status" className="text-sm text-muted-foreground">{text("loading")}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{text("loadError", { error: message(error) })}</p>}
        {data && (
          <ul className="divide-y divide-border rounded border border-border text-sm" data-testid="ret-preview">
            {KINDS.filter((k) => days[k] !== null).map((k) => (
              <li key={k} className="px-4 py-3">
                <p className="font-medium text-foreground">{text(`ret.${k}`)} · {n(days[k]!)} {text("ret.days")}</p>
                <p className="text-foreground">{text("ret.line", { due: n(data[k].due), total: n(data[k].total) })}</p>
                {data[k].kept > 0 && <p className="text-muted-foreground">{text("ret.kept", { n: n(data[k].kept) })}</p>}
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={save.isPending} className="h-10 rounded border border-border px-4 text-sm hover:bg-accent">{text("cancel")}</button>
          <button type="button" data-testid="ret-save" disabled={save.isPending || (any(days) && !data)}
            onClick={() => save.mutate(days, { onSuccess: () => { toast.success(text("ret.saved")); onClose(); }, onError: (e) => toast.error(text("failed", { error: message(e) })) })}
            className="h-10 rounded bg-primary px-4 text-sm text-primary-foreground hover:bg-primary/90 disabled:opacity-50">{text("ret.save")}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
