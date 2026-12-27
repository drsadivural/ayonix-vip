/**
 * Where rules send messages outside the console: email addresses, a webhook,
 * a Microsoft Teams channel. A channel's secret is written and never read
 * back; a channel is "not tested yet" until a test message has been delivered.
 */
import { useState } from "react";
import { Loader2, Mail, MessagesSquare, Pencil, Plus, Send, Trash2, Webhook, type LucideIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import {
  useChannels, useDeleteChannel, useDeliveryStatus, useOutboxMessage, useRules, useSaveChannel, useTestChannel,
  type AlertRule, type Channel, type ChannelInput, type ChannelKind,
} from "./data";
import { Badge, Empty, ErrorNote, Field, INPUT, SwitchRow } from "./parts";
import { CHANNEL_TONE, channelState, channelTarget, isEmail, isHttps, parseEmails } from "./present";
import { useRulesText } from "./strings";

const KINDS: ChannelKind[] = ["email", "webhook", "teams"];
const KIND_ICON: Record<ChannelKind, LucideIcon> = { email: Mail, webhook: Webhook, teams: MessagesSquare };

/** The rules that send to a channel, as actions or on escalation. */
function usedBy(channelId: string, rules: AlertRule[]): string[] {
  return rules
    .filter((r) =>
      (Array.isArray(r.actions) && r.actions.some((a) => a.type === "channel" && a.channel_id === channelId))
      || (r.escalation?.channel_ids ?? []).includes(channelId))
    .map((r) => r.name);
}

export function ChannelsTab() {
  const text = useRulesText();
  const channels = useChannels();
  const rules = useRules();
  const test = useTestChannel();
  const remove = useDeleteChannel();
  const [editing, setEditing] = useState<Channel | "new" | null>(null);
  const [deleting, setDeleting] = useState<Channel | null>(null);
  /** The test message last sent to each channel from this page. */
  const [tests, setTests] = useState<Record<string, string>>({});

  const list = channels.data ?? [];
  const icon = "grid h-10 w-10 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div className="space-y-4" data-testid="channels-tab">
      <div className="flex justify-end">
        <Button type="button" onClick={() => setEditing("new")} data-testid="channel-new">
          <Plus aria-hidden />
          {text("ch.new")}
        </Button>
      </div>

      {channels.isLoading ? (
        <p className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          {text("loading")}
        </p>
      ) : channels.error ? (
        <ErrorNote>{text("loadError", { error: channels.error.message })}</ErrorNote>
      ) : list.length === 0 ? (
        <Empty title={text("ch.emptyTitle")} body={text("ch.emptyText")} />
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2" aria-label={text("tab.channels")}>
          {list.map((c) => {
            const Icon = KIND_ICON[c.kind] ?? Webhook;
            const state = channelState(c);
            const users = usedBy(c.id, rules.data ?? []);
            const testing = test.isPending && test.variables === c.id;
            return (
              <li key={c.id} data-testid={`channel-${c.id}`} className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
                <div className="flex items-start gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                    <Icon className="h-5 w-5" strokeWidth={1.5} aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <h3 className="text-base font-medium text-foreground [overflow-wrap:anywhere]">{c.name}</h3>
                    <p className="text-xs text-muted-foreground">{text(`kind.${c.kind}`)}</p>
                    <p className="text-sm text-foreground [overflow-wrap:anywhere]" dir="ltr">{channelTarget(c) || "—"}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Badge tone={CHANNEL_TONE[state]} className="whitespace-normal">
                    <span data-testid={`channel-state-${c.id}`}>
                      {state === "verified" ? text("ch.verified", { when: text.when(c.verified_at!) }) : text(`ch.${state}`)}
                    </span>
                  </Badge>
                  {!c.enabled && <Badge tone={CHANNEL_TONE.disabled}>{text("ch.disabled")}</Badge>}
                  <Badge tone="bg-muted text-muted-foreground">{text(c.config?.include_identity ? "ch.namesPerson" : "ch.withholdsName")}</Badge>
                </div>
                {state === "untested" && <p className="text-xs text-muted-foreground">{text("ch.untestedHint")}</p>}
                {c.last_error && (
                  <p data-testid={`channel-error-${c.id}`} className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive [overflow-wrap:anywhere]">
                    {text("ch.reason", { error: c.last_error })}
                  </p>
                )}
                {users.length > 0 && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{text("ch.usedBy", { rules: users.join(", ") })}</p>}
                {tests[c.id] && <TestOutcome id={tests[c.id]} />}
                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={testing}
                    data-testid={`channel-test-${c.id}`}
                    onClick={() =>
                      test.mutate(c.id, {
                        onSuccess: (id) => setTests((t) => ({ ...t, [c.id]: id })),
                        onError: (e) => toast.error(text("failed", { error: e.message })),
                      })}
                  >
                    {testing ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
                    {text("ch.sendTest")}
                  </Button>
                  <div className="flex items-center gap-1">
                    <button type="button" className={icon} aria-label={`${text("edit")}: ${c.name}`} title={text("edit")} data-testid={`channel-edit-${c.id}`} onClick={() => setEditing(c)}>
                      <Pencil className="h-4 w-4" aria-hidden />
                    </button>
                    <button type="button" className={cn(icon, "hover:bg-destructive/10 hover:text-destructive")} aria-label={`${text("delete")}: ${c.name}`} title={text("delete")}
                      data-testid={`channel-delete-${c.id}`} onClick={() => setDeleting(c)}>
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {editing && <ChannelDialog key={editing === "new" ? "new" : editing.id} channel={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}

      <AlertDialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>{text("ch.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{text("ch.deleteText", { name: deleting?.name ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{text("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              data-testid="channel-delete-confirm"
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (!deleting) return;
                remove.mutate(deleting.id, {
                  onSuccess: () => toast.success(text("ch.deleted")),
                  onError: (e) => toast.error(text("failed", { error: e.message })),
                });
                setDeleting(null);
              }}
            >
              {text("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** What became of a test message: waiting, delivered, or given up and why. */
function TestOutcome({ id }: { id: string }) {
  const text = useRulesText();
  const message = useOutboxMessage(id);
  const delivery = useDeliveryStatus();
  const m = message.data;
  const base = "rounded-lg px-3 py-2 text-xs [overflow-wrap:anywhere]";
  if (m?.status === "sent") return <p role="status" data-testid="channel-test-outcome" className={cn(base, "bg-success/15 text-success")}>{text("ch.testSent")}</p>;
  if (m?.status === "dead" || m?.status === "skipped") {
    return <p role="status" data-testid="channel-test-outcome" className={cn(base, "bg-destructive/10 text-destructive")}>{text("ch.testDead", { error: m.last_error ?? "—" })}</p>;
  }
  if (m?.status === "failed") {
    return <p role="status" data-testid="channel-test-outcome" className={cn(base, "bg-warning/15 text-warning")}>{text("ch.testRetry", { error: m.last_error ?? "" })}</p>;
  }
  return (
    <p role="status" data-testid="channel-test-outcome" className={cn(base, "flex items-start gap-2 bg-primary/5 text-primary")}>
      <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
      {text(delivery.data && !delivery.data.sender_configured ? "ch.testNoSender" : "ch.testQueued")}
    </p>
  );
}

function ChannelDialog({ channel, onClose }: { channel: Channel | null; onClose: () => void }) {
  const text = useRulesText();
  const save = useSaveChannel();
  const [name, setName] = useState(channel?.name ?? "");
  const [kind, setKind] = useState<ChannelKind>(channel?.kind ?? "webhook");
  const [emails, setEmails] = useState((channel?.config?.to ?? []).join("\n"));
  const [url, setUrl] = useState(channel?.config?.url ?? "");
  // Never filled from the server: a secret is written, not read.
  const [secret, setSecret] = useState("");
  const [identity, setIdentity] = useState(!!channel?.config?.include_identity);
  const [enabled, setEnabled] = useState(channel?.enabled ?? true);
  const [tried, setTried] = useState(false);

  const to = parseEmails(emails);
  const problems = [
    !name.trim() ? text("ch.problem.name") : null,
    kind === "email" && (!to.length || !to.every(isEmail)) ? text("ch.problem.emails") : null,
    kind === "webhook" && !isHttps(url) ? text("ch.problem.url") : null,
    kind === "teams" && (secret.trim() ? !isHttps(secret) : !channel) ? text("ch.problem.url") : null,
  ].filter((p): p is string => !!p);

  const submit = () => {
    setTried(true);
    if (problems.length) return;
    // Only what the kind uses, and the identity setting only where it was
    // stated: a setting that reads the same must not look like a change (a
    // changed channel is "not tested yet" again).
    const said = identity || (channel?.config && "include_identity" in channel.config);
    const config: ChannelInput["config"] = {
      ...(kind === "email" ? { to } : {}),
      ...(kind === "webhook" ? { url: url.trim() } : {}),
      ...(kind === "teams" && channel?.config?.host ? { host: channel.config.host } : {}),
      ...(said ? { include_identity: identity } : {}),
    };
    save.mutate(
      { id: channel?.id ?? null, name: name.trim(), kind, config, secret: kind !== "email" && secret.trim() ? secret.trim() : null, enabled },
      {
        onSuccess: () => {
          toast.success(text("ch.saved"));
          onClose();
        },
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg overflow-y-auto rounded-lg p-4 sm:p-6" data-testid="channel-dialog">
        <DialogHeader>
          <DialogTitle>{text(channel ? "ch.editTitle" : "ch.addTitle")}</DialogTitle>
          <DialogDescription>{text("ch.retestNote")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Field label={text("ch.name")} htmlFor="channel-name">
            <input id="channel-name" className={INPUT} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={text("ch.kind")}>
            <Select value={kind} disabled={!!channel} onValueChange={(v) => { setKind(v as ChannelKind); setSecret(""); }}>
              <SelectTrigger aria-label={text("ch.kind")} data-testid="channel-kind" className="h-10 rounded text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                {KINDS.map((k) => <SelectItem key={k} value={k}>{text(`kind.${k}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          {kind === "email" && (
            <Field label={text("ch.emails")} hint={text("ch.emailsHint")} htmlFor="channel-emails">
              <textarea id="channel-emails" dir="ltr" rows={3} className={cn(INPUT, "h-auto py-2")} value={emails} onChange={(e) => setEmails(e.target.value)} />
            </Field>
          )}
          {kind === "webhook" && (
            <>
              <Field label={text("ch.url")} htmlFor="channel-url">
                <input id="channel-url" dir="ltr" type="url" className={INPUT} value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
              </Field>
              <Field label={channel ? `${text("ch.secret")} (${text("ch.replace")})` : text("ch.secret")} hint={text(channel ? "ch.secretEdit" : "ch.secretNew")} htmlFor="channel-secret">
                <input id="channel-secret" dir="ltr" type="password" autoComplete="new-password" className={INPUT} value={secret} onChange={(e) => setSecret(e.target.value)} />
              </Field>
            </>
          )}
          {kind === "teams" && (
            <Field
              label={channel ? `${text("ch.teamsUrl")} (${text("ch.replace")})` : text("ch.teamsUrl")}
              hint={channel ? text("ch.teamsEdit", { host: channel.config?.host ?? "—" }) : text("ch.teamsNew")}
              htmlFor="channel-teams"
            >
              <input id="channel-teams" dir="ltr" type="password" autoComplete="new-password" className={INPUT} value={secret} placeholder="https://" onChange={(e) => setSecret(e.target.value)} />
            </Field>
          )}
          <SwitchRow checked={identity} onChange={setIdentity} label={text("ch.includeIdentity")} hint={text("ch.includeIdentityHint")} testId="channel-identity" />
          <SwitchRow checked={enabled} onChange={setEnabled} label={text("ch.enabled")} testId="channel-enabled" />
          {tried && problems.length > 0 && (
            <ul role="alert" className="list-disc space-y-0.5 rounded-xl bg-destructive/10 py-3 pe-4 ps-8 text-xs text-destructive">
              {problems.map((p) => <li key={p}>{p}</li>)}
            </ul>
          )}
          {save.error && <ErrorNote>{text("failed", { error: save.error.message })}</ErrorNote>}
        </div>
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button type="button" variant="outline" onClick={onClose}>{text("cancel")}</Button>
          <Button type="button" onClick={submit} disabled={save.isPending} data-testid="channel-save">
            {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
            {text("ch.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
