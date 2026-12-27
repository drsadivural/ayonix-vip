import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import {
  CalendarDays, Check, CheckCheck, CircleCheck, EllipsisVertical, FolderPlus, History, Info, Link2, Loader2, MapPin, RotateCcw, ScanFace,
  Server, StickyNote, TriangleAlert, UserRound, Video, X,
} from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { useAuth } from "@/contexts/AuthContext";
import { usePersonThumbnail } from "@/hooks/usePersonThumbnail";
import { storagePathOf, useStoredPhoto } from "@/lib/eventPhotos";
import { cn } from "@/lib/utils";
import { useCreateIncidentFromAlert } from "@/components/incidents/fromAlert";
import { useAlertAction, useAlertActivity, useAlertAssignees, type AlertActivity, type AlertAction, type AlertRow } from "./data";
import { alertPlace, alertTitle, isMatch } from "./present";
import { AlertPicture, SeverityBadge, StatusBadge } from "./parts";
import { useAlertsText, type AlertsText, type AlertsTextKey } from "./strings";

/** One line of the history, in words. */
function activityLine(a: AlertActivity, text: AlertsText): string {
  const name = a.actor_name || text("someone");
  switch (a.action) {
    case "seen_again":
      return a.details?.camera_name ? text("act.seen_again_at", { camera: a.details.camera_name }) : text("act.seen_again");
    case "assigned":
      return text("act.assigned", { name, assignee: a.details?.assignee_name || text("someone") });
    case "auto_resolved": {
      const key = `act.auto_resolved.${a.note}` as AlertsTextKey;
      return a.note && text(key) !== key ? text(key) : text("act.auto_resolved");
    }
    default: {
      const key = `act.${a.action}` as AlertsTextKey;
      return text(key, { name }) === key ? a.action : text(key, { name });
    }
  }
}

function Fact({ icon: Icon, label, children }: { icon: typeof MapPin; label: string; children: ReactNode }) {
  return (
    <>
      <dt className="flex items-center gap-2.5 text-muted-foreground">
        <Icon className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden />
        {label}
      </dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </>
  );
}

function FaceTile({ url, path, caption, fallback }: {
  url: string | null | undefined;
  /** The photo's storage path, when it is an event's: a new link is signed from it. */
  path?: string | null;
  caption: string;
  fallback: string;
}) {
  const photo = useStoredPhoto(url, path);
  return (
    <figure className="flex flex-col items-center">
      <div className="h-24 w-24 overflow-hidden rounded-xl bg-muted">
        {photo.src ? (
          <img src={photo.src} alt={caption} onError={photo.onError} className="h-full w-full object-cover" />
        ) : (
          <div className="grid h-full w-full place-items-center text-muted-foreground" title={fallback}>
            <ScanFace className="h-9 w-9" strokeWidth={1.5} aria-hidden />
          </div>
        )}
      </div>
      <figcaption className="mt-2 whitespace-nowrap text-xs text-muted-foreground">{caption}</figcaption>
    </figure>
  );
}

/** The design's right-hand panel: what happened, the faces, what is known, what to do, and what was done. */
export function AlertDetail({ alert, canAct }: { alert: AlertRow; canAct: boolean }) {
  const text = useAlertsText();
  const { user } = useAuth();
  const act = useAlertAction();
  const activity = useAlertActivity(alert.id);
  const assignees = useAlertAssignees();
  const incident = useCreateIncidentFromAlert();
  const watchlist = alert.kind === "watchlist_match";
  // Someone recognised: on the watchlist (to verify) or anyone else (their visit).
  const match = isMatch(alert.kind);
  const reference = usePersonThumbnail(match ? alert.person_id : null);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const d = alert.details ?? {};
  const place = alertPlace(alert);
  const open = alert.status !== "resolved";
  const me = user?.id ?? null;

  const run = (action: AlertAction, extra: { note?: string; assignee?: string | null } = {}, done?: () => void) =>
    act.mutate(
      { id: alert.id, action, ...extra },
      {
        onSuccess: done,
        onError: (e) => toast.error(text("actionFailed", { error: e instanceof Error ? e.message : String(e) })),
      },
    );

  const closer = [...(activity.data ?? [])].reverse().find((a) => a.action === "resolved" || a.action === "dismissed");
  const banner = !open
    ? {
        tone: alert.resolution === "dismissed" ? "border-border bg-muted/50 text-foreground" : "border-success/30 bg-success/10 text-foreground",
        icon: CircleCheck,
        iconTone: alert.resolution === "dismissed" ? "text-muted-foreground" : "text-success",
        message:
          alert.resolution === "auto"
            ? text(alert.kind === "person_match" ? "closed.visit" : "closed.auto")
            : text(alert.resolution === "dismissed" ? "closed.dismissed" : "closed.resolved", { name: closer?.actor_name || text("someone") }),
      }
    : alert.kind === "person_match"
    ? {
        // Nothing to verify: it says who is here, until they leave (or, taken up, until it is closed).
        tone: "border-primary/30 bg-primary/5 text-foreground",
        icon: Info,
        iconTone: "text-primary",
        message: text(alert.status === "under_review" ? "matchReview" : "matchInfo"),
      }
    : {
        tone: "border-warning/40 bg-warning/10 text-foreground",
        icon: TriangleAlert,
        iconTone: "text-warning",
        message: text(
          watchlist ? "verifyWarning" : alert.kind === "camera_offline" ? "cameraWarning" : alert.kind === "gateway_offline" ? "gatewayWarning" : "engineWarning",
        ),
      };

  const assignedName = alert.assigned_to
    ? assignees.data?.find((a) => a.user_id === alert.assigned_to)?.name ?? text("someone")
    : null;
  const busy = act.isPending;

  return (
    <section data-testid="alert-detail" aria-labelledby="alert-detail-title" className="rounded-2xl border border-border bg-card shadow-sm">
      <div className="space-y-5 p-5 sm:p-6">
        <header className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 id="alert-detail-title" className="text-2xl font-display text-foreground">{alertTitle(alert, text)}</h2>
              <SeverityBadge severity={alert.severity} />
              <StatusBadge alert={alert} />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-2">
                <CalendarDays className="h-5 w-5" strokeWidth={1.75} aria-hidden />
                {text.when(alert.created_at)}
              </span>
              {place && (
                <>
                  <span aria-hidden className="hidden h-4 w-px bg-border sm:block" />
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <Video className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden />
                    <span className="truncate">{place}</span>
                  </span>
                </>
              )}
            </div>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={text("more")}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-border text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <EllipsisVertical className="h-5 w-5" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[12rem]">
              {canAct && me && alert.assigned_to !== me && (
                <DropdownMenuItem onClick={() => run("assign", { assignee: me })}>
                  <UserRound className="me-2 h-4 w-4" aria-hidden />
                  {text("assignToMe")}
                </DropdownMenuItem>
              )}
              {canAct && alert.assigned_to && (
                <DropdownMenuItem onClick={() => run("assign", { assignee: null })}>
                  <X className="me-2 h-4 w-4" aria-hidden />
                  {text("unassign")}
                </DropdownMenuItem>
              )}
              {canAct && (
                <DropdownMenuItem onClick={() => setNoting(true)}>
                  <StickyNote className="me-2 h-4 w-4" aria-hidden />
                  {text("addNote")}
                </DropdownMenuItem>
              )}
              {canAct && !open && (
                <DropdownMenuItem onClick={() => run("reopen")}>
                  <RotateCcw className="me-2 h-4 w-4" aria-hidden />
                  {text("reopen")}
                </DropdownMenuItem>
              )}
              {incident.allowed && (
                <DropdownMenuItem
                  data-testid="alert-create-incident"
                  disabled={incident.pending}
                  onClick={() => incident.run(alert, [alertTitle(alert, text), place].filter(Boolean).join(" · "))}
                >
                  <FolderPlus className="me-2 h-4 w-4" aria-hidden />
                  {incident.label}
                </DropdownMenuItem>
              )}
              {(canAct || incident.allowed) && <DropdownMenuSeparator />}
              <DropdownMenuItem
                onClick={() => {
                  const link = `${window.location.origin}/alerts?alert=${alert.id}`;
                  navigator.clipboard?.writeText(link).then(() => toast.success(text("linkCopied")), () => {});
                }}
              >
                <Link2 className="me-2 h-4 w-4" aria-hidden />
                {text("copyLink")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        <AlertPicture
          alert={alert}
          whole
          labelled={false}
          className={cn("w-full rounded-xl", match ? "aspect-[2.35/1]" : "aspect-[4/1]")}
          iconClass="h-12 w-12"
        />

        {match && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-4">
            <FaceTile
              url={d.thumbnail_url}
              path={storagePathOf(d.thumbnail_url, { thumbnail_path: d.thumbnail_path })}
              caption={text("detected")}
              fallback={text("noPhoto")}
            />
            <FaceTile url={reference.data} caption={text("reference")} fallback={text("noPhoto")} />
            <div aria-hidden className="mx-1 hidden h-24 w-px bg-border sm:block" />
            <div>
              <p className="text-xs text-muted-foreground">{text("similarity")}</p>
              <p data-testid="alert-similarity" className="text-3xl font-display tabular-nums text-primary">
                {typeof alert.similarity === "number" ? text.percent(alert.similarity) : "–"}
              </p>
            </div>
          </div>
        )}

        <p role="status" className={cn("flex items-start gap-3 rounded border px-4 py-3 text-sm", banner.tone)}>
          <banner.icon className={cn("mt-0.5 h-5 w-5 shrink-0", banner.iconTone)} strokeWidth={1.75} aria-hidden />
          <span>{banner.message}</span>
        </p>

        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-8 gap-y-2 text-sm">
          {match && d.person_name && <Fact icon={UserRound} label={text("person")}>{d.person_name}</Fact>}
          {(match || alert.kind === "camera_offline") && place && (
            <Fact icon={MapPin} label={text("location")}>{place}</Fact>
          )}
          {alert.kind === "camera_offline" && d.camera_status && (
            <Fact icon={Video} label={text("cameraStatus")}>
              {text(`cameraStatus.${d.camera_status}` as AlertsTextKey)}
            </Fact>
          )}
          {alert.kind === "gateway_offline" && (
            <>
              {d.gateway_name && <Fact icon={Server} label={text("device")}>{d.gateway_name}</Fact>}
              {typeof d.cameras === "number" && <Fact icon={Video} label={text("cameras")}>{d.cameras}</Fact>}
              {d.last_seen_at && <Fact icon={History} label={text("lastReport")}>{text.when(d.last_seen_at)}</Fact>}
            </>
          )}
          {alert.kind === "engine_offline" && d.detail && <Fact icon={TriangleAlert} label={text("detail")}>{d.detail}</Fact>}
          <Fact icon={CalendarDays} label={match ? text("eventTime") : text("since")}>{text.when(alert.created_at)}</Fact>
          {match && alert.occurrences > 1 && (
            <Fact icon={ScanFace} label={text("sightings")}>
              {text("seenTimes", { n: alert.occurrences, time: text.when(alert.last_seen_at) })}
            </Fact>
          )}
          <dt className="flex items-center gap-2.5 text-muted-foreground">
            <UserRound className="h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden />
            {text("assigned")}
          </dt>
          <dd className="min-w-0">
            {canAct ? (
              <Select
                value={alert.assigned_to ?? "none"}
                onValueChange={(v) => run("assign", { assignee: v === "none" ? null : v })}
                disabled={busy}
              >
                <SelectTrigger aria-label={text("assigned")} className="h-8 w-full max-w-xs border-transparent px-2 text-sm shadow-none hover:border-border">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{text("unassigned")}</SelectItem>
                  {alert.assigned_to && !assignees.data?.some((a) => a.user_id === alert.assigned_to) && (
                    <SelectItem value={alert.assigned_to}>{assignedName}</SelectItem>
                  )}
                  {(assignees.data ?? []).map((a) => (
                    <SelectItem key={a.user_id} value={a.user_id}>{a.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="text-foreground">{assignedName ?? text("unassigned")}</span>
            )}
          </dd>
        </dl>

        <div className="space-y-2">
          <div className="grid gap-3 sm:grid-cols-2">
            {alert.status === "open" && (
              <PrimaryButton onClick={() => run("acknowledge")} disabled={!canAct || busy} icon={Check} busy={busy}>
                {text("acknowledge")}
              </PrimaryButton>
            )}
            {alert.status === "under_review" && (
              <PrimaryButton onClick={() => run("resolve")} disabled={!canAct || busy} icon={CheckCheck} busy={busy}>
                {text("resolve")}
              </PrimaryButton>
            )}
            {open ? (
              <OutlineButton onClick={() => run("dismiss")} disabled={!canAct || busy} icon={X}>{text("dismiss")}</OutlineButton>
            ) : (
              <OutlineButton onClick={() => run("reopen")} disabled={!canAct || busy} icon={RotateCcw}>{text("reopen")}</OutlineButton>
            )}
          </div>
          {!canAct && <p className="text-xs text-muted-foreground">{text("viewerHint")}</p>}
        </div>

        {noting && canAct && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (note.trim()) run("note", { note: note.trim() }, () => { setNote(""); setNoting(false); });
            }}
          >
            <textarea
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={text("notePlaceholder")}
              aria-label={text("addNote")}
              rows={3}
              className="w-full rounded border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { setNoting(false); setNote(""); }} className="rounded px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent">
                {text("cancel")}
              </button>
              <button type="submit" disabled={!note.trim() || busy} className="rounded bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:opacity-90 disabled:opacity-50">
                {text("saveNote")}
              </button>
            </div>
          </form>
        )}

        <section aria-labelledby="alert-activity-title" className="border-t border-border pt-4">
          <h3 id="alert-activity-title" className="flex items-center gap-2 text-lg font-display text-foreground">
            <History className="h-5 w-5" strokeWidth={1.75} aria-hidden />
            {text("activity")}
          </h3>
          <ol data-testid="alert-activity" className="mt-3 space-y-3">
            {(activity.data ?? []).map((a, i, all) => (
              <li key={a.id} className="flex items-start gap-3">
                <span aria-hidden className={cn("mt-2 h-2.5 w-2.5 shrink-0 rounded-full", i === all.length - 1 ? "bg-primary" : "bg-muted-foreground/40")} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-foreground">{activityLine(a, text)}</p>
                  {a.note && a.action !== "auto_resolved" && (
                    <p className="mt-0.5 whitespace-pre-wrap break-words text-xs text-muted-foreground">{a.note}</p>
                  )}
                </div>
                <time dateTime={a.created_at} className="shrink-0 text-xs tabular-nums text-muted-foreground">{text.when(a.created_at)}</time>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </section>
  );
}

function PrimaryButton({ children, icon: Icon, busy, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: typeof Check; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      className="inline-flex h-10 items-center justify-center gap-2 rounded bg-primary px-4 text-sm text-primary-foreground shadow-sm transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <Icon className="h-5 w-5" strokeWidth={2} aria-hidden />}
      {children}
    </button>
  );
}

function OutlineButton({ children, icon: Icon, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: typeof Check }) {
  return (
    <button
      type="button"
      {...rest}
      className="inline-flex h-10 items-center justify-center gap-2 rounded border border-border bg-card px-4 text-sm text-foreground transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Icon className="h-5 w-5" strokeWidth={2} aria-hidden />
      {children}
    </button>
  );
}
