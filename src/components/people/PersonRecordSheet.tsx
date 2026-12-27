/**
 * A person's record beyond name and photos: until when they are valid, the
 * company's own fields, the watchlists they are on, what the photos are
 * worth, and everything that happened to the enrolment.
 */
import { useEffect, useMemo, useState } from "react";
import { Loader2, ScanFace, Star, X } from "lucide-react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useAuth } from "@/contexts/AuthContext";
import { endDateInput, endMoment, personState } from "@/lib/personState";
import { gradeOf, photoAdvice, readReport, type QualityReport } from "@/lib/faceQuality";
import {
  listState, useListMembership, useNamedLists, usePersonFields, usePersonHistory, usePersonPhotos,
  useSavePersonRecord, useSaveQuality, type PersonField, type PersonPhoto,
} from "./data";
import { changeLines, day } from "./present";
import { usePeopleText, type PeopleKey, type PeopleText } from "./strings";

export interface RecordPerson {
  id: string;
  display_name: string;
  surname?: string | null;
  status?: string | null;
  approval?: string | null;
  valid_until?: string | null;
  metadata?: Record<string, unknown> | null;
}

type Tab = "details" | "photos" | "history";

const input = "w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:border-primary/50 focus:outline-none";

export default function PersonRecordSheet({ person, open, onOpenChange }: {
  person: RecordPerson | null; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const text = usePeopleText();
  const [tab, setTab] = useState<Tab>("details");
  useEffect(() => { if (open) setTab("details"); }, [open, person?.id]);
  const name = person ? [person.display_name, person.surname].filter(Boolean).join(" ") : "";
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-xl overflow-y-auto" data-testid="person-record">
        <SheetHeader>
          <SheetTitle>{text("record.title", { name })}</SheetTitle>
          <SheetDescription>{person ? standing(person, text) : ""}</SheetDescription>
        </SheetHeader>
        <div role="tablist" className="flex gap-1 border-b border-border mt-4">
          {(["details", "photos", "history"] as Tab[]).map((k) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${tab === k ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
              {text(`tab.${k}` as PeopleKey)}
            </button>
          ))}
        </div>
        {person && (
          <div className="pt-4">
            {tab === "details" && <Details person={person} />}
            {tab === "photos" && <Photos personId={person.id} />}
            {tab === "history" && <History personId={person.id} />}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function standing(person: RecordPerson, text: PeopleText): string {
  const state = personState(person);
  return text(`standing.${state}` as PeopleKey, { date: day(person.valid_until) });
}

function Details({ person }: { person: RecordPerson }) {
  const text = usePeopleText();
  const { hasPermission } = useAuth();
  const mayEdit = hasPermission("manage_enrollment");
  const mayList = hasPermission("manage_watchlists");
  const fields = usePersonFields();
  const lists = useNamedLists();
  const save = useSavePersonRecord();
  const membership = useListMembership();
  const [until, setUntil] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [missing, setMissing] = useState<string | null>(null);

  useEffect(() => {
    setUntil(endDateInput(person.valid_until));
    const m: Record<string, string> = {};
    for (const [k, v] of Object.entries(person.metadata ?? {})) if (v !== null && v !== undefined) m[k] = String(v);
    setValues(m);
    setMissing(null);
  }, [person.id, person.valid_until, person.metadata]);

  const mine = useMemo(
    () => new Set((lists.data?.members ?? []).filter((m) => m.person_id === person.id).map((m) => m.watchlist_id)),
    [lists.data, person.id],
  );
  const onLists = (lists.data?.lists ?? []).filter((l) => mine.has(l.id));
  const offLists = (lists.data?.lists ?? []).filter((l) => !mine.has(l.id));

  const submit = () => {
    const lacking = (fields.data ?? []).find((f) => f.required && !(values[f.key] ?? "").trim());
    if (lacking) { setMissing(text("details.needed", { label: lacking.label })); return; }
    setMissing(null);
    const metadata: Record<string, string> = {};
    for (const [k, v] of Object.entries(values)) if (v.trim() !== "") metadata[k] = v.trim();
    save.mutate({ id: person.id, valid_until: endMoment(until), metadata }, {
      onSuccess: () => toast.success(text("common.saved")),
      onError: (e) => toast.error(text("common.failed", { reason: (e as Error).message })),
    });
  };
  const toggle = (listId: string, on: boolean) => membership.mutate({ listId, personId: person.id, on }, {
    onError: (e) => toast.error(text("common.failed", { reason: (e as Error).message })),
  });

  return (
    <div className="space-y-6">
      <section className="space-y-1.5">
        <label htmlFor="person-valid-until" className="text-sm text-foreground">{text("details.validUntil")}</label>
        <div className="flex gap-2">
          <input id="person-valid-until" type="date" value={until} disabled={!mayEdit} onChange={(e) => setUntil(e.target.value)} className={input} />
          {until && mayEdit && (
            <button type="button" onClick={() => setUntil("")} aria-label={text("common.cancel")} className="px-2 text-muted-foreground hover:text-foreground">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{text("details.validUntilHint")}</p>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm text-foreground">{text("details.fields")}</h3>
        {fields.isLoading && <p className="text-xs text-muted-foreground">{text("common.loading")}</p>}
        {fields.data?.length === 0 && <p className="text-xs text-muted-foreground">{text("details.noFields")}</p>}
        {(fields.data ?? []).map((f) => (
          <FieldInput key={f.id} field={f} value={values[f.key] ?? ""} disabled={!mayEdit}
            choose={text("details.choose")} onChange={(v) => setValues((old) => ({ ...old, [f.key]: v }))} />
        ))}
      </section>

      {missing && <p role="alert" className="text-sm text-destructive">{missing}</p>}
      {mayEdit && (
        <button type="button" onClick={submit} disabled={save.isPending}
          className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
          {save.isPending ? text("common.saving") : text("common.save")}
        </button>
      )}

      <section className="space-y-2 border-t border-border pt-4">
        <h3 className="text-sm text-foreground">{text("details.lists")}</h3>
        {lists.isLoading && <p className="text-xs text-muted-foreground">{text("common.loading")}</p>}
        {lists.data && onLists.length === 0 && <p className="text-xs text-muted-foreground">{text("details.noLists")}</p>}
        <div className="flex flex-wrap gap-2">
          {onLists.map((l) => {
            const s = listState(l);
            return (
              <span key={l.id} className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded ${s === "active" ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
                {l.name}{s !== "active" && <span>· {text(`lists.${s}` as PeopleKey)}</span>}
                {mayList && (
                  <button type="button" aria-label={text("details.removeFromList", { name: l.name })} onClick={() => toggle(l.id, false)} className="hover:text-foreground">
                    <X className="w-3 h-3" />
                  </button>
                )}
              </span>
            );
          })}
        </div>
        {mayList && offLists.length > 0 && (
          <select aria-label={text("details.addToList")} value="" onChange={(e) => e.target.value && toggle(e.target.value, true)} className={input}>
            <option value="">{text("details.addToList")}</option>
            {offLists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        )}
      </section>
    </div>
  );
}

function FieldInput({ field, value, onChange, disabled, choose }: {
  field: PersonField; value: string; onChange: (v: string) => void; disabled?: boolean; choose: string;
}) {
  const id = `person-field-${field.key}`;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">{field.label}{field.required && " *"}</label>
      {field.kind === "choice" ? (
        <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={input}>
          <option value="">{choose}</option>
          {/* A value from before the choices changed is kept. */}
          {[...new Set([...field.options, ...(value ? [value] : [])])].map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : (
        <input id={id} type={field.kind === "number" ? "number" : field.kind === "date" ? "date" : "text"} value={value} disabled={disabled}
          maxLength={500} onChange={(e) => onChange(e.target.value)} className={input} />
      )}
    </div>
  );
}

const GRADE_STYLE = { good: "bg-success/20 text-success", usable: "bg-warning/20 text-warning", replace: "bg-destructive/20 text-destructive" } as const;

function Photos({ personId }: { personId: string }) {
  const text = usePeopleText();
  const { hasPermission } = useAuth();
  const mayEdit = hasPermission("manage_enrollment");
  const photos = usePersonPhotos(personId);
  const saveQuality = useSaveQuality(personId);
  const [progress, setProgress] = useState<{ n: number; total: number } | null>(null);
  const [failed, setFailed] = useState<Set<string>>(new Set());

  const rows = useMemo(() => (photos.data ?? []).map((p) => ({ ...p, report: readReport(p.quality) })), [photos.data]);
  const advice = useMemo(() => photoAdvice(rows.map((r) => ({ id: r.id, report: r.report }))), [rows]);

  const check = async () => {
    const todo = rows.filter((r) => r.url);
    setFailed(new Set());
    setProgress({ n: 0, total: todo.length });
    try {
      // Loaded here, so the detector is fetched only when photos are checked.
      const { measureStoredPhoto } = await import("./measure");
      const bad = new Set<string>();
      for (let i = 0; i < todo.length; i++) {
        setProgress({ n: i + 1, total: todo.length });
        try {
          const report = await measureStoredPhoto(todo[i].url!, todo[i].template);
          await saveQuality.mutateAsync({ imageId: todo[i].id, report });
        } catch (e) {
          if (/detector|wasm|model/i.test(String((e as Error)?.message))) throw e;
          bad.add(todo[i].id);
        }
      }
      setFailed(bad);
    } catch {
      toast.error(text("photos.detectorError"));
    } finally {
      setProgress(null);
    }
  };

  if (photos.isLoading) return <p className="text-sm text-muted-foreground">{text("common.loading")}</p>;
  if (photos.isError) return <LoadError onRetry={() => photos.refetch()} />;
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{text("photos.none")}</p>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-xs text-muted-foreground flex-1 min-w-[12rem]">{text("photos.scoreNote")}</p>
        {mayEdit && (
          <button type="button" onClick={check} disabled={!!progress}
            className="flex items-center gap-2 px-3 py-2 text-sm border border-border rounded hover:bg-accent/20 disabled:opacity-50">
            {progress ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanFace className="w-4 h-4" strokeWidth={1.5} />}
            {progress ? text("photos.checking", progress) : text("photos.check")}
          </button>
        )}
      </div>
      {advice.needsBetter && <p role="status" className="text-sm text-warning">{text("photos.needsBetter")}</p>}
      {!advice.needsBetter && advice.replace.length > 0 && <p role="status" className="text-sm text-warning">{text("photos.replace", { n: advice.replace.length })}</p>}
      <ul className="space-y-3">
        {rows.map((p) => (
          <PhotoRow key={p.id} photo={p} report={p.report} best={advice.best === p.id && rows.length > 1} unreadable={failed.has(p.id)} />
        ))}
      </ul>
    </div>
  );
}

function PhotoRow({ photo, report, best, unreadable }: { photo: PersonPhoto; report: QualityReport | null; best: boolean; unreadable: boolean }) {
  const text = usePeopleText();
  const grade = report ? gradeOf(report) : null;
  const n = (v: number | null) => (v === null ? text("m.notMeasured") : String(v));
  return (
    <li className="flex gap-3 border border-border rounded p-3" data-testid="photo-row">
      <div className="w-20 h-20 rounded bg-background border border-border overflow-hidden flex-shrink-0">
        {photo.url && <img src={photo.url} alt="" className="w-full h-full object-cover" />}
      </div>
      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          {grade ? (
            <span className={`text-xs px-2 py-0.5 rounded ${GRADE_STYLE[grade]}`}>{text(`grade.${grade}` as PeopleKey)}</span>
          ) : (
            <span className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground">{text("photos.notChecked")}</span>
          )}
          {report && <span className="text-xs text-muted-foreground">{text("m.score", { n: report.score })}</span>}
          {best && report && <span className="inline-flex items-center gap-1 text-xs text-primary"><Star className="w-3 h-3" />{text("photos.best")}</span>}
        </div>
        {unreadable && <p className="text-xs text-destructive">{text("photos.photoError")}</p>}
        {report && (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
              <dt className="text-muted-foreground">{text("m.photo")}</dt><dd>{text("m.size", { w: report.width, h: report.height })}</dd>
              <dt className="text-muted-foreground">{text("m.face")}</dt><dd>{report.face_px === null ? text("lm.none") : text("m.px", { n: report.face_px })}</dd>
              <dt className="text-muted-foreground">{text("m.pose")}</dt>
              <dd>{report.yaw === null ? text("m.notMeasured") : text("m.poseValue", { yaw: Math.round(report.yaw), pitch: Math.round(report.pitch ?? 0), roll: Math.round(report.roll ?? 0) })}</dd>
              <dt className="text-muted-foreground">{text("m.sharpness")}</dt><dd>{n(report.sharpness)}</dd>
              <dt className="text-muted-foreground">{text("m.brightness")}</dt><dd>{n(report.brightness)}</dd>
              <dt className="text-muted-foreground">{text("m.contrast")}</dt><dd>{n(report.contrast)}</dd>
              <dt className="text-muted-foreground">{text("m.cover")}</dt><dd>{n(report.lower_face_detail)}</dd>
              <dt className="text-muted-foreground">{text("m.landmarks")}</dt><dd>{text(`lm.${report.landmarks}` as PeopleKey)}</dd>
              <dt className="text-muted-foreground">{text("m.template")}</dt>
              <dd>{text(report.template === null ? "tpl.unknown" : report.template ? "tpl.yes" : "tpl.no")}</dd>
            </dl>
            {report.issues.length > 0 && (
              <ul className="text-xs text-warning list-disc pl-4 space-y-0.5">
                {report.issues.map((i) => <li key={i}>{text(`issue.${i}` as PeopleKey)}</li>)}
              </ul>
            )}
          </>
        )}
      </div>
    </li>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  const text = usePeopleText();
  return (
    <div role="alert" className="text-sm text-destructive space-y-2">
      <p>{text("common.loadError")}</p>
      <button type="button" onClick={onRetry} className="px-3 py-1.5 border border-border rounded text-foreground">{text("common.retry")}</button>
    </div>
  );
}

const ACTION_KEY: Record<string, PeopleKey> = {
  "enrollment.created": "act.created", "enrollment.changed": "act.changed", "enrollment.deleted": "act.deleted",
  "enrollment.approved": "act.approved", "enrollment.rejected": "act.rejected",
  "enrollment.photo_added": "act.photo_added", "enrollment.photo_removed": "act.photo_removed",
  "enrollment.list_added": "act.list_added", "enrollment.list_removed": "act.list_removed",
  "enrollment.template_update_approved": "act.template_update_approved", "enrollment.template_update_rejected": "act.template_update_rejected",
};

function History({ personId }: { personId: string }) {
  const text = usePeopleText();
  const history = usePersonHistory(personId);
  if (history.isLoading) return <p className="text-sm text-muted-foreground">{text("common.loading")}</p>;
  if (history.isError) return <LoadError onRetry={() => history.refetch()} />;
  if (!history.data?.length) return <p className="text-sm text-muted-foreground">{text("history.empty")}</p>;
  return (
    <ol className="space-y-3">
      {history.data.map((h) => {
        const key = ACTION_KEY[h.action];
        const note = typeof h.details.note === "string" && h.details.note ? h.details.note : null;
        return (
          <li key={h.seq} className="border-l-2 border-border pl-3" data-testid="history-entry">
            <p className="text-sm text-foreground">{key ? text(key, { list: String(h.details.watchlist ?? "") }) : h.action}</p>
            {changeLines(h, text).map((line) => <p key={line} className="text-xs text-muted-foreground break-words">{line}</p>)}
            {note && <p className="text-xs text-muted-foreground">{text("history.note", { note })}</p>}
            <p className="text-xs text-muted-foreground">
              {new Date(h.at).toLocaleString()}
              {h.actor_name && ` · ${text("history.by", { name: h.actor_name, role: h.actor_role ?? "" })}`}
            </p>
          </li>
        );
      })}
    </ol>
  );
}
