/**
 * What the rules did: each firing (what set it off, how many more were
 * suppressed, whether it was escalated) and each message queued for a channel
 * (held, waiting, sent, failed, given up, skipped), with whether this server
 * can send at all.
 */
import { Link } from "react-router-dom";
import { Loader2, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { useChannels, useDeliveryStatus, useFirings, useOutbox, useRules, type DeliveryStatus } from "./data";
import { Badge, Empty, ErrorNote, Section } from "./parts";
import { OUTBOX_TONE, TRIGGERS, firingAbout, firingSimilarity, type RuleTrigger } from "./present";
import { useRulesText, type RulesTextKey } from "./strings";

function Loading() {
  const text = useRulesText();
  return (
    <p className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
      <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
      {text("loading")}
    </p>
  );
}

export function DeliveryBanner({ status }: { status: DeliveryStatus | undefined }) {
  const text = useRulesText();
  if (!status) return null;
  const figures: { key: RulesTextKey; n: number; tone: string; id: string }[] = [
    { key: "dl.waiting", n: status.waiting, tone: status.waiting ? "text-primary" : "text-foreground", id: "waiting" },
    { key: "dl.held", n: status.held, tone: status.held ? "text-warning" : "text-foreground", id: "held" },
    { key: "dl.dead", n: status.dead_24h, tone: status.dead_24h ? "text-destructive" : "text-foreground", id: "dead" },
    { key: "dl.sent", n: status.sent_24h, tone: status.sent_24h ? "text-success" : "text-foreground", id: "sent" },
  ];
  return (
    <div className="space-y-3" data-testid="delivery-banner">
      {!status.sender_configured && (
        <p role="status" data-testid="delivery-no-sender" className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-foreground">
          <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" strokeWidth={1.75} aria-hidden />
          {text("dl.noSender")}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {figures.map((f) => (
          <div key={f.id} data-testid={`delivery-${f.id}`} className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <dd className={cn("text-3xl font-display", f.tone)}>{text.count(Number(f.n ?? 0))}</dd>
            <dt className="mt-1 text-xs text-muted-foreground">{text(f.key)}</dt>
          </div>
        ))}
      </dl>
      {status.waiting > 0 && status.oldest_waiting && (
        <p className="text-xs text-muted-foreground">{text("dl.oldest", { when: text.when(status.oldest_waiting) })}</p>
      )}
    </div>
  );
}

export function DeliveryTab() {
  const text = useRulesText();
  const status = useDeliveryStatus();
  const firings = useFirings();
  const outbox = useOutbox();
  const rules = useRules();
  const channels = useChannels();
  const ruleName = (id: string | null) => (id && rules.data?.find((r) => r.id === id)?.name) || text("dl.ruleGone");
  const channelName = (id: string | null) => (id && channels.data?.find((c) => c.id === id)?.name) || text("dl.channelGone");
  const triggerLabel = (t: string) => ((TRIGGERS as readonly string[]).includes(t) ? text(`trigger.${t as RuleTrigger}`) : t);

  return (
    <div className="space-y-6" data-testid="delivery-tab">
      {status.error ? <ErrorNote>{text("loadError", { error: status.error.message })}</ErrorNote> : <DeliveryBanner status={status.data} />}

      <Section title={text("dl.firings")} testId="delivery-firings">
        {firings.isLoading ? <Loading /> : firings.error ? (
          <ErrorNote>{text("loadError", { error: firings.error.message })}</ErrorNote>
        ) : !firings.data?.length ? (
          <Empty title={text("dl.firingsEmpty")} />
        ) : (
          <ul className="-my-2 divide-y divide-border/70">
            {firings.data.map((f) => {
              const about = firingAbout(f);
              const similarity = firingSimilarity(f);
              return (
                <li key={f.id} data-testid={`firing-${f.id}`} className="flex flex-wrap items-start gap-x-4 gap-y-1.5 py-3">
                  <div className="min-w-0 flex-1 basis-64 space-y-1">
                    <p className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{ruleName(f.rule_id)}</p>
                    <p className="text-sm text-foreground [overflow-wrap:anywhere]">
                      {triggerLabel(f.trigger)}
                    </p>
                    {(about || similarity !== null) && (
                      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {[about, similarity !== null ? text("similarity", { value: text.percent(similarity) }) : null].filter(Boolean).join(" · ")}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {f.suppressed > 0 && <Badge tone="bg-warning/15 text-warning">{text("dl.suppressed", { n: text.count(f.suppressed) })}</Badge>}
                      {f.escalated_at && <Badge tone="bg-destructive/15 text-destructive">{text("dl.escalated", { when: text.when(f.escalated_at) })}</Badge>}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col gap-1 text-xs sm:items-end">
                    <span className="text-muted-foreground">{text.when(f.created_at)}</span>
                    {f.incident_id && <Link className="inline-flex min-h-8 items-center text-primary hover:underline" to={`/incidents?incident=${f.incident_id}`}>{text("dl.openIncident")}</Link>}
                    {f.alert_id && <Link className="inline-flex min-h-8 items-center text-primary hover:underline" to={`/alerts?alert=${f.alert_id}`}>{text("dl.openAlert")}</Link>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title={text("dl.outbox")} testId="delivery-outbox">
        {outbox.isLoading ? <Loading /> : outbox.error ? (
          <ErrorNote>{text("loadError", { error: outbox.error.message })}</ErrorNote>
        ) : !outbox.data?.length ? (
          <Empty title={text("dl.outboxEmpty")} />
        ) : (
          <ul className="-my-2 divide-y divide-border/70">
            {outbox.data.map((o) => {
              const kind = `kind.${o.kind}` as RulesTextKey;
              return (
                <li key={o.id} data-testid={`outbox-${o.id}`} className="flex flex-wrap items-start gap-x-4 gap-y-1.5 py-3">
                  <div className="min-w-0 flex-1 basis-64 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={OUTBOX_TONE[o.status] ?? "bg-muted text-muted-foreground"}>
                        <span data-testid={`outbox-status-${o.id}`}>{text(`obx.${o.status}` as RulesTextKey)}</span>
                      </Badge>
                      <span className="text-sm font-medium text-foreground">{text(kind) === kind ? o.kind : text(kind)}</span>
                      {o.is_test && <Badge tone="bg-muted text-muted-foreground">{text("dl.test")}</Badge>}
                    </div>
                    <p className="text-sm text-foreground [overflow-wrap:anywhere]">
                      {channelName(o.channel_id)}
                      {o.rule_id && <span className="text-muted-foreground"> · {ruleName(o.rule_id)}</span>}
                    </p>
                    {o.status === "held" && <p className="text-xs text-warning">{text("dl.heldHint")}</p>}
                    {o.last_error && (
                      <p data-testid={`outbox-error-${o.id}`} className={cn("text-xs [overflow-wrap:anywhere]", o.status === "skipped" ? "text-muted-foreground" : "text-destructive")}>
                        {text("ch.reason", { error: o.last_error })}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col gap-0.5 text-xs text-muted-foreground sm:items-end">
                    <span>{text.when(o.created_at)}</span>
                    <span>{text("dl.attempts", { n: text.count(o.attempts) })}</span>
                    {o.response_status !== null && <span>{text("dl.response", { code: o.response_status })}</span>}
                    {o.status === "failed" && <span>{text("dl.nextAttempt", { when: text.when(o.next_attempt_at) })}</span>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}
