import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowRight, CalendarDays, FileDigit, History, Link2, Loader2, MapPin, MessageSquare, Pencil, Send, UserRound, Video,
} from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import {
  useIncident, useIncidentAct, useIncidentActivity, useIncidentAssignees, useNextStatuses,
  type Incident, type IncidentActInput, type IncidentPriority, type IncidentStatus,
} from "./data";
import { IncidentEvidence } from "./IncidentEvidence";
import { IncidentExport } from "./IncidentExport";
import { IncidentLinks } from "./IncidentLinks";
import { PRIORITIES, STATUS_TONE, activityLine, FIELD, errorMessage } from "./present";
import { OutlineButton, PrimaryButton, PriorityBadge, StatusBadge } from "./parts";
import { useIncidentsText } from "./strings";

export interface IncidentPlaces {
  siteName: (id: string | null) => string | null;
  cameraName: (id: string | null) => string | null;
}

/** One incident, in a panel beside the list (the whole screen on a phone). */
export function IncidentDetailSheet({ id, onClose, places }: { id: string | null; onClose: () => void; places: IncidentPlaces }) {
  const text = useIncidentsText();
  const incident = useIncident(id);
  return (
    <Sheet open={!!id} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        data-testid="incident-detail"
        aria-describedby={undefined}
        // The panel itself takes the focus, not its close button: reading starts at the top.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.focus();
        }}
        className="flex h-[100dvh] w-full max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl focus:outline-none [&>button]:right-3 [&>button]:top-3 [&>button]:grid [&>button]:h-10 [&>button]:w-10 [&>button]:place-items-center"
      >
        {incident.data ? (
          <Detail key={incident.data.id} incident={incident.data} places={places} />
        ) : (
          <div className="grid flex-1 place-items-center p-8 text-center text-sm text-muted-foreground">
            <SheetTitle className="sr-only">{text("details")}</SheetTitle>
            <SheetDescription className="sr-only">{text("details")}</SheetDescription>
            {incident.isLoading ? (
              <span className="inline-flex items-center gap-2"><Loader2 className="h-5 w-5 animate-spin" aria-hidden />{text("loading")}</span>
            ) : incident.error ? (
              <p role="alert" className="text-destructive">{text("loadError", { error: errorMessage(incident.error) })}</p>
            ) : (
              <p data-testid="incident-not-found">{text("notFound")}</p>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Section({ icon: Icon, title, children, testId }: { icon: typeof History; title: string; children: ReactNode; testId?: string }) {
  return (
    <section data-testid={testId} className="border-t border-border pt-4">
      <h3 className="mb-3 flex items-center gap-2 text-lg font-display text-foreground">
        <Icon className="h-5 w-5" strokeWidth={1.75} aria-hidden />
        {title}
      </h3>
      {children}
    </section>
  );
}

function Fact({ icon: Icon, label, children }: { icon: typeof MapPin; label: string; children: ReactNode }) {
  return (
    <>
      <dt className="flex items-center gap-2 text-muted-foreground">
        <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden />
        {label}
      </dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </>
  );
}

function Detail({ incident, places }: { incident: Incident; places: IncidentPlaces }) {
  const text = useIncidentsText();
  const { user, hasPermission } = useAuth();
  const canManage = hasPermission("manage_incidents");
  const canReview = hasPermission("review_matches");
  const canExport = hasPermission("export_evidence");
  const act = useIncidentAct(incident.id);
  const activity = useIncidentActivity(incident.id);
  const assignees = useIncidentAssignees();
  const next = useNextStatuses(incident.status);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(incident.title);
  const [description, setDescription] = useState(incident.description);
  const [statusNote, setStatusNote] = useState("");
  const [comment, setComment] = useState("");
  const busy = act.isPending;
  const me = user?.id ?? null;

  useEffect(() => {
    if (editing) return;
    setTitle(incident.title);
    setDescription(incident.description);
  }, [editing, incident.title, incident.description]);

  const run = (input: IncidentActInput, done?: () => void) =>
    act.mutate(input, {
      onSuccess: done,
      onError: (e) => toast.error(text("actionFailed", { error: errorMessage(e) })),
    });

  const site = places.siteName(incident.site_id);
  const camera = places.cameraName(incident.camera_id);
  const opener = incident.created_by_name === "system" ? text("system") : incident.created_by_name || text("someone");
  const canAssignMe = canManage && !!me && incident.assigned_to !== me && (assignees.data ?? []).some((a) => a.user_id === me);

  return (
    <>
      <header className="shrink-0 border-b border-border bg-card pb-4 pl-4 pr-16 pt-4 sm:pl-6">
        <div className="flex flex-wrap items-center gap-2">
          <span data-testid="incident-number" dir="ltr" className="font-mono text-sm tabular-nums text-muted-foreground">{incident.number}</span>
          <PriorityBadge priority={incident.priority} />
          <StatusBadge status={incident.status} />
        </div>
        <SheetTitle className="mt-2 break-words text-start font-display text-2xl font-normal leading-tight text-foreground">{incident.title}</SheetTitle>
        <SheetDescription className="sr-only">{text("details")}</SheetDescription>
      </header>

      <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
        {!canManage && <p className="rounded border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">{text("viewerHint")}</p>}

        {/* Title and description */}
        {editing ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (title.trim()) run({ action: "edit", title: title.trim(), description }, () => setEditing(false));
            }}
          >
            <label className="block space-y-1.5 text-sm">
              <span>{text("create.titleLabel")}</span>
              <input autoFocus required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} className={`${FIELD} h-10`} />
            </label>
            <label className="block space-y-1.5 text-sm">
              <span>{text("create.descriptionLabel")}</span>
              <textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} className={`${FIELD} py-2`} />
            </label>
            <div className="flex justify-end gap-2">
              <OutlineButton onClick={() => setEditing(false)}>{text("cancel")}</OutlineButton>
              <PrimaryButton type="submit" disabled={!title.trim() || busy} busy={busy}>{text("save")}</PrimaryButton>
            </div>
          </form>
        ) : (
          <div className="flex items-start gap-3">
            <p data-testid="incident-description" className={cn("min-w-0 flex-1 whitespace-pre-wrap break-words text-sm", incident.description ? "text-foreground" : "text-muted-foreground")}>
              {incident.description || text("noDescription")}
            </p>
            {canManage && (
              <OutlineButton icon={Pencil} aria-label={text("edit")} title={text("edit")} onClick={() => setEditing(true)} className="w-10 shrink-0 px-0" />
            )}
          </div>
        )}

        {/* Status: only where the database lets it go next */}
        <section aria-labelledby="incident-status-title" className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="incident-status-title" className="text-sm font-medium text-foreground">{text("status")}</h3>
            <StatusBadge status={incident.status} />
          </div>
          {canManage && (
            <>
              {next.data && next.data.length === 0 ? (
                <p className="text-xs text-muted-foreground">{text("noNextStatus")}</p>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">{text("moveTo")}</p>
                  <div data-testid="incident-next" className="flex flex-wrap gap-2">
                    {(next.data ?? []).map((s: IncidentStatus) => {
                      const blocked = (s === "confirmed" || s === "rejected") && !canReview;
                      return (
                        <button
                          key={s}
                          type="button"
                          data-testid={`incident-move-${s}`}
                          disabled={busy || blocked}
                          title={blocked ? text("needsReviewer") : undefined}
                          onClick={() => run({ action: "status", status: s, note: statusNote }, () => setStatusNote(""))}
                          className="inline-flex h-10 items-center gap-2 rounded border border-border bg-card px-3 text-sm text-foreground transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <ArrowRight className="h-4 w-4 text-muted-foreground rtl:rotate-180" strokeWidth={1.75} aria-hidden />
                          <span className={cn("rounded px-1.5 py-0.5 text-xs", STATUS_TONE[s])}>{text(`status.${s}`)}</span>
                        </button>
                      );
                    })}
                  </div>
                  <input
                    value={statusNote}
                    onChange={(e) => setStatusNote(e.target.value)}
                    aria-label={text("statusNote")}
                    placeholder={text("statusNote")}
                    className={`${FIELD} h-10`}
                  />
                </>
              )}
            </>
          )}
        </section>

        {/* What is known */}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-2.5 text-sm">
          <Fact icon={UserRound} label={text("assignee")}>
            {canManage ? (
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={incident.assigned_to ?? "none"}
                  onValueChange={(v) => run({ action: "assign", assignee: v === "none" ? null : v })}
                  disabled={busy}
                >
                  <SelectTrigger aria-label={text("assignee")} data-testid="incident-assignee" className="h-10 w-full max-w-[16rem] rounded text-sm [&>span]:truncate [&>span]:text-start">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{text("unassigned")}</SelectItem>
                    {incident.assigned_to && !assignees.data?.some((a) => a.user_id === incident.assigned_to) && (
                      <SelectItem value={incident.assigned_to}>{incident.assigned_name ?? text("someone")}</SelectItem>
                    )}
                    {(assignees.data ?? []).map((a) => <SelectItem key={a.user_id} value={a.user_id}>{a.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                {canAssignMe && (
                  <button type="button" disabled={busy} onClick={() => run({ action: "assign", assignee: me })} className="inline-flex h-10 items-center rounded px-2 text-xs text-primary hover:bg-primary/5 disabled:opacity-50">
                    {text("assignToMe")}
                  </button>
                )}
              </div>
            ) : (
              <span data-testid="incident-assignee">{incident.assigned_name ?? text("unassigned")}</span>
            )}
          </Fact>
          <Fact icon={FileDigit} label={text("priority")}>
            {canManage ? (
              <Select value={incident.priority} onValueChange={(v) => v !== incident.priority && run({ action: "priority", priority: v as IncidentPriority })} disabled={busy}>
                <SelectTrigger aria-label={text("priority")} data-testid="incident-priority" className="h-10 w-full max-w-[16rem] rounded text-sm [&>span]:truncate [&>span]:text-start"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PRIORITIES.map((p) => <SelectItem key={p} value={p}>{text(`priority.${p}`)}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : (
              <PriorityBadge priority={incident.priority} />
            )}
          </Fact>
          {site && <Fact icon={MapPin} label={text("site")}>{site}</Fact>}
          {camera && <Fact icon={Video} label={text("camera")}>{camera}</Fact>}
          <Fact icon={UserRound} label={text("openedBy")}>{opener} · {text(`source.${incident.source}`)}</Fact>
          <Fact icon={CalendarDays} label={text("opened")}>{text.when(incident.created_at)}</Fact>
          <Fact icon={CalendarDays} label={text("updated")}>{text.when(incident.updated_at)}</Fact>
          {incident.closed_at && <Fact icon={CalendarDays} label={text("closedAt")}>{text.when(incident.closed_at)}</Fact>}
        </dl>

        {canExport && (
          <div className="flex justify-end">
            <IncidentExport incidentId={incident.id} />
          </div>
        )}

        <Section icon={Link2} title={text("links")}>
          <IncidentLinks incidentId={incident.id} canManage={canManage} canReview={canReview} />
        </Section>

        <Section icon={FileDigit} title={text("evidence")}>
          <IncidentEvidence incident={incident} canManage={canManage} />
        </Section>

        {canManage && (
          <Section icon={MessageSquare} title={text("comments")}>
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (comment.trim()) run({ action: "comment", note: comment.trim() }, () => setComment(""));
              }}
            >
              <textarea
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                rows={3}
                aria-label={text("comments")}
                placeholder={text("commentPlaceholder")}
                className={`${FIELD} py-2`}
              />
              <div className="flex justify-end">
                <PrimaryButton type="submit" icon={Send} disabled={!comment.trim() || busy} busy={busy}>{text("addComment")}</PrimaryButton>
              </div>
            </form>
          </Section>
        )}

        <Section icon={History} title={text("timeline")}>
          <ol data-testid="incident-activity" className="space-y-3">
            {(activity.data ?? []).map((a, i, all) => (
              <li key={a.id} className="flex items-start gap-3">
                <span aria-hidden className={cn("mt-2 h-2.5 w-2.5 shrink-0 rounded-full", i === all.length - 1 ? "bg-primary" : "bg-muted-foreground/40")} />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm text-foreground">{activityLine(a, text)}</p>
                  {a.note && <p className="mt-0.5 whitespace-pre-wrap break-words rounded bg-muted/50 px-2 py-1 text-sm text-foreground">{a.note}</p>}
                  <time dateTime={a.created_at} className="mt-0.5 block text-xs tabular-nums text-muted-foreground">{text.when(a.created_at)}</time>
                </div>
              </li>
            ))}
          </ol>
        </Section>
      </div>
    </>
  );
}
