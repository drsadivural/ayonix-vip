/**
 * The Calendar: a month with what each day recorded (events, enrolments,
 * videos and photos processed, alerts); a day opens its records, newest
 * first. The month and the day are in the address.
 */
import { useMemo, useState, type ElementType, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowRight, Bell, ChevronLeft, ChevronRight, Film, FolderOpen, ImageIcon, Loader2, ScanFace, ScanSearch, User, UserPlus } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { addDays, dayKey, dayStart, monthDays } from "@/lib/dateRange";
import { useStoredPhoto } from "@/lib/eventPhotos";
import { DAY_LIMIT, useActivityDays, useDayRecords, type DayCounts, type EnrolledRow, type RunRow } from "@/hooks/useCalendar";
import { usePersonThumbnails, type PersonPhoto } from "@/hooks/usePersonThumbnails";
import { useTenant } from "@/contexts/TenantContext";
import { EventThumb } from "@/components/events/EventThumb";
import { EventFaceDialog } from "@/components/events/EventFaceDialog";
import { alertTitle } from "@/components/alerts/present";
import { useAlertsText } from "@/components/alerts/strings";

type Kind = keyof DayCounts;
const NOBODY: EnrolledRow[] = [];
const KINDS: { kind: Kind; label: string; icon: ElementType; tint: string }[] = [
  { kind: "events", label: "calendar.events", icon: ScanFace, tint: "text-brand" },
  { kind: "enrolled", label: "calendar.enrolments", icon: UserPlus, tint: "text-success" },
  { kind: "processing", label: "calendar.processing", icon: Film, tint: "text-violet-600 dark:text-violet-400" },
  { kind: "alerts", label: "calendar.alerts", icon: Bell, tint: "text-destructive" },
];
const RUN_ICON: Record<RunRow["kind"], ElementType> = { video: Film, image: ImageIcon, photo_search: ScanSearch, batch_enrol: FolderOpen };

/** A length: 1:05, 1:02:03. */
const lengthOf = (seconds: number) => {
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), String(Math.round(seconds % 60)).padStart(2, "0")];
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
};

/** A run's counts in words. */
export function runFacts(r: RunRow): string {
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  const some = (v: number, one: string, many = `${one}s`) => `${v.toLocaleString()} ${v === 1 ? one : many}`;
  const d = r.details ?? {};
  if (r.kind === "batch_enrol") {
    return [some(n(d.photos), "photo"), `${n(d.enrolled)} enrolled`, n(d.merged) ? `${n(d.merged)} added to people known` : "",
      n(d.skipped) + n(d.failed) ? `${n(d.skipped) + n(d.failed)} not enrolled` : "", d.stopped ? "stopped" : ""].filter(Boolean).join(" · ");
  }
  if (r.kind === "photo_search") {
    return `${d.of === "people" ? some(n(r.matched), "person", "people") : some(n(r.matched), "event")} found`;
  }
  return [n(d.seconds) ? lengthOf(n(d.seconds)) : "", `${some(n(r.faces), "face")} found`, `${n(r.matched)} recognised`, d.whole === false ? "not played to the end" : ""].filter(Boolean).join(" · ");
}

function EnrolledPicture({ photo, name }: { photo: PersonPhoto | undefined; name: string }) {
  const shown = useStoredPhoto(photo?.link, photo?.path);
  return shown.src
    ? <img src={shown.src} alt={name} loading="lazy" onError={shown.onError} className="h-10 w-10 rounded object-cover" />
    : <Badge icon={User} tint="text-success" />;
}

const Badge = ({ icon: Icon, tint }: { icon: ElementType; tint: string }) => (
  <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded bg-muted ${tint}`}><Icon className="h-5 w-5" strokeWidth={1.5} /></span>
);

interface Entry {
  key: string;
  at: string;
  kind: Kind;
  picture: ReactNode;
  title: string;
  detail: string;
  onOpen?: () => void;
  to?: string;
}

export default function CalendarPage() {
  const { t } = useI18n();
  return (
    <div className="space-y-6" data-testid="calendar-page">
      <header>
        <h1 className="text-4xl font-display tracking-wide text-foreground">{t("calendar.title")}</h1>
        <p className="mt-2 text-sm tracking-wide text-muted-foreground">{t("calendar.subtitle")}</p>
      </header>
      {isOfflineMode ? <p className="glass-card rounded p-8 text-sm text-muted-foreground">{t("calendar.offline")}</p> : <CalendarView />}
    </div>
  );
}

function CalendarView() {
  const { t } = useI18n();
  const alertsText = useAlertsText();
  const { currentTenant } = useTenant();
  const [params, setParams] = useSearchParams();
  const today = dayKey(new Date());
  const day = dayStart(params.get("day")) && params.get("day")! <= today ? params.get("day")! : today;
  const chosen = dayStart(day)!;
  // The month shown: the day's, until another is turned to.
  const [turned, setTurned] = useState<{ year: number; month: number } | null>(null);
  const year = turned?.year ?? chosen.getFullYear();
  const month = turned?.month ?? chosen.getMonth();
  const [kind, setKind] = useState<Kind | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);

  const days = useMemo(() => monthDays(year, month), [year, month]);
  const bounds = useMemo(() => ({ from: days[0].toISOString(), to: addDays(days[41], 1).toISOString() }), [days]);
  const counts = useActivityDays(bounds);
  const records = useDayRecords(day);
  const thumbs = usePersonThumbnails(records.data?.enrolled ?? NOBODY, currentTenant?.id ?? "");

  const pickDay = (d: Date) => {
    setParams((prev) => { const next = new URLSearchParams(prev); next.set("day", dayKey(d)); return next; }, { replace: true });
    setTurned(null);
    setViewing(null);
  };
  const turn = (n: number) => {
    const d = new Date(year, month + n, 1);
    setTurned({ year: d.getFullYear(), month: d.getMonth() });
  };
  const now = new Date();
  const isThisMonth = year === now.getFullYear() && month === now.getMonth();

  const entries = useMemo<Entry[]>(() => {
    const r = records.data;
    if (!r) return [];
    const dates = `from=${day}&to=${day}`;
    return [
      ...r.events.map((e, i): Entry => ({
        key: `e${e.id}`, at: e.timestamp, kind: "events",
        picture: <span className="h-10 w-10 shrink-0 overflow-hidden rounded"><EventThumb event={e} /></span>,
        title: e.personName ?? t("calendar.unknown"),
        detail: [e.cameraName, e.confidence > 0 && e.personName ? `${(e.confidence * 100).toFixed(1)}%` : ""].filter(Boolean).join(" · "),
        onOpen: () => setViewing(i),
      })),
      ...r.enrolled.map((p): Entry => ({
        key: `p${p.id}`, at: p.created_at, kind: "enrolled",
        picture: <EnrolledPicture photo={thumbs.photos[p.id]} name={p.display_name} />,
        title: p.display_name || t("calendar.noName"),
        detail: [t("calendar.enrolledPerson"), ...(p.tags ?? [])].join(" · "),
        to: `/enrollment?${dates}`,
      })),
      ...r.runs.map((run): Entry => ({
        key: `r${run.id}`, at: run.created_at, kind: "processing",
        picture: <Badge icon={RUN_ICON[run.kind] ?? Film} tint={KINDS[2].tint} />,
        title: run.file_name || t(`calendar.${run.kind}`),
        detail: [run.file_name ? t(`calendar.${run.kind}`) : "", runFacts(run)].filter(Boolean).join(" · "),
      })),
      ...r.alerts.map((a): Entry => ({
        key: `a${a.id}`, at: a.created_at, kind: "alerts",
        picture: <Badge icon={AlertTriangle} tint={KINDS[3].tint} />,
        title: alertTitle(a, alertsText),
        detail: a.details?.camera_name ?? a.details?.gateway_name ?? "",
        to: `/alerts?${dates}&alert=${a.id}`,
      })),
    ].sort((a, b) => b.at.localeCompare(a.at));
  }, [records.data, thumbs.photos, day, t, alertsText]);
  const listed = kind ? entries.filter((e) => e.kind === kind) : entries;
  const dayCounts = counts.data?.[day];
  const countOf = (k: Kind) => dayCounts?.[k] ?? entries.filter((e) => e.kind === k).length;
  const total = KINDS.reduce((n, k) => n + countOf(k.kind), 0);
  const cut = KINDS.filter((k) => (!kind || k.kind === kind) && countOf(k.kind) > DAY_LIMIT);
  const pages: { kind: Kind; to: string; label: string }[] = [
    { kind: "events", to: "/events", label: "calendar.openEvents" },
    { kind: "enrolled", to: "/enrollment", label: "calendar.openEnrolment" },
    { kind: "alerts", to: "/alerts", label: "calendar.openAlerts" },
  ];
  const navButton = "rounded border border-border p-2 text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground disabled:opacity-40";

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <section className="glass-card rounded p-4" aria-label={t("calendar.title")}>
        <div className="mb-3 flex items-center gap-2">
          <h2 className="mr-auto text-xl font-display text-foreground" data-testid="calendar-month">
            {new Date(year, month, 1).toLocaleDateString([], { month: "long", year: "numeric" })}
          </h2>
          {counts.isFetching && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          <button type="button" onClick={() => pickDay(now)} className="rounded border border-border px-3 py-1.5 text-sm text-foreground hover:bg-accent/50">{t("dates.today")}</button>
          <button type="button" onClick={() => turn(-1)} aria-label={t("calendar.previous")} className={navButton}><ChevronLeft className="h-4 w-4" /></button>
          <button type="button" onClick={() => turn(1)} disabled={isThisMonth} aria-label={t("calendar.next")} className={navButton}><ChevronRight className="h-4 w-4" /></button>
        </div>
        {counts.isError && <p role="alert" className="mb-3 rounded bg-destructive/10 px-3 py-2 text-sm text-destructive">{t("calendar.failed")}</p>}
        <div className="grid grid-cols-7 gap-1 pb-1 text-center text-xs text-muted-foreground" aria-hidden>
          {days.slice(0, 7).map((d) => <span key={d.getDay()}>{d.toLocaleDateString([], { weekday: "short" })}</span>)}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {days.map((d) => {
            const key = dayKey(d);
            const c = counts.data?.[key];
            const has = KINDS.filter((k) => (c?.[k.kind] ?? 0) > 0);
            const said = has.map((k) => `${c![k.kind].toLocaleString()} ${t(k.label)}`).join(", ");
            return (
              <button key={key} type="button" disabled={key > today} onClick={() => pickDay(d)} aria-pressed={key === day}
                aria-label={`${d.toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })}${said ? `: ${said}` : ""}`}
                title={said || undefined} data-testid={`day-${key}`}
                className={`flex min-h-[5.75rem] flex-col items-start gap-1 rounded border p-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30 ${
                  key === day ? "border-primary bg-primary/10" : "border-border/60 hover:bg-accent/40"} ${d.getMonth() !== month ? "opacity-50" : ""}`}>
                <span className={`text-sm tabular-nums ${key === today ? "rounded bg-primary px-1.5 text-primary-foreground" : "text-foreground"}`}>{d.getDate()}</span>
                {has.map(({ kind: k, icon: Icon, tint }) => (
                  <span key={k} className={`flex max-w-full items-center gap-1 text-xs leading-none tabular-nums ${tint}`}>
                    <Icon className="h-3 w-3 shrink-0" strokeWidth={1.75} /><span className="truncate">{c![k].toLocaleString()}</span>
                  </span>
                ))}
              </button>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
          {KINDS.map(({ kind: k, icon: Icon, tint, label }) => (
            <span key={k} className="inline-flex items-center gap-1.5"><Icon className={`h-3.5 w-3.5 ${tint}`} strokeWidth={1.75} />{t(label)}</span>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{t("calendar.since")}</p>
      </section>

      <section className="glass-card rounded" aria-labelledby="calendar-day" data-testid="calendar-day-records">
        <div className="space-y-3 border-b border-border p-4">
          <h2 id="calendar-day" className="text-lg font-display text-foreground">
            {chosen.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
          </h2>
          <div className="flex flex-wrap gap-1.5">
            {[{ kind: null, label: "calendar.all", n: total }, ...KINDS.map((k) => ({ kind: k.kind, label: k.label, n: countOf(k.kind) }))].map((f) => (
              <button key={f.label} type="button" aria-pressed={kind === f.kind} onClick={() => setKind(f.kind)}
                className={`rounded border px-2.5 py-1 text-xs transition-colors ${kind === f.kind ? "border-primary/50 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}>
                {t(f.label)} <span className="tabular-nums">{f.n.toLocaleString()}</span>
              </button>
            ))}
          </div>
        </div>
        {records.isLoading ? (
          <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : records.isError ? (
          <p role="alert" className="p-6 text-sm text-destructive">{t("calendar.failed")}</p>
        ) : listed.length === 0 ? (
          <p className="px-6 py-12 text-center text-sm text-muted-foreground">{entries.length ? t("calendar.nothingOfKind") : t("calendar.nothing")}</p>
        ) : (
          <ul className="max-h-[36rem] divide-y divide-border/50 overflow-y-auto">
            {listed.map((e) => {
              const inside = (
                <>
                  {e.picture}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-foreground">{e.title}</span>
                    <span className="block text-xs text-muted-foreground" title={e.detail}>{e.detail}</span>
                  </span>
                  <time dateTime={e.at} className="shrink-0 text-xs tabular-nums text-muted-foreground">{new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
                </>
              );
              const row = "flex w-full items-center gap-3 px-4 py-2.5 text-left";
              const link = `${row} transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:bg-accent/40`;
              return (
                <li key={e.key} data-testid="calendar-entry">
                  {e.onOpen ? <button type="button" onClick={e.onOpen} className={link}>{inside}</button>
                    : e.to ? <Link to={e.to} className={link}>{inside}</Link>
                    : <div className={row}>{inside}</div>}
                </li>
              );
            })}
          </ul>
        )}
        {(cut.length > 0 || entries.length > 0) && (
          <div className="space-y-2 border-t border-border p-4 text-xs text-muted-foreground">
            {cut.map((k) => <p key={k.kind}>{t(k.label)}: {t("calendar.latest").replace("{n}", String(DAY_LIMIT))}</p>)}
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {pages.filter((p) => countOf(p.kind) > 0 && (!kind || kind === p.kind)).map((p) => (
                <Link key={p.kind} to={`${p.to}?from=${day}&to=${day}`} className="inline-flex items-center gap-1 text-primary hover:underline">
                  {t(p.label)}<ArrowRight className="h-3 w-3" />
                </Link>
              ))}
            </div>
          </div>
        )}
      </section>
      <EventFaceDialog events={records.data?.events ?? []} index={viewing} onIndexChange={setViewing} />
    </div>
  );
}
