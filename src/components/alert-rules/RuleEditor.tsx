/**
 * One rule, being written: what sets it off, the conditions that trigger
 * honours, when it applies, what it does, how often, what follows when nobody
 * answers, and what it holds back until a person has looked. The rule as it
 * stands here can be replayed over the past before it is saved.
 */
import { useMemo, useState } from "react";
import { ArrowLeft, BellRing, CalendarClock, Filter, FlaskConical, Gauge, Loader2, Plus, ShieldCheck, Siren, Trash2, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { useModules } from "@/hooks/useModules";
import { cn } from "@/lib/utils";
import { usePeople, useRuleOptions, useSaveRule, useSimulate, type Channel, type SimRow } from "./data";
import { Badge, ErrorNote, Field, INPUT, PickMany, Section, SwitchRow, ToggleChips } from "./parts";
import {
  ACTOR_ROLES, CHANNEL_TONE, ENTITIES, INCIDENT_STATUSES, METRICS, OUTCOME_TONE, PRIORITIES, ROLES, TRIGGERS, TRIGGER_FIELDS,
  canEscalate, canSimulate, channelState, crossesMidnight, dayNames, isFaceTrigger, newWindow, ruleFromDraft,
  summariseSimulation, timezones, validateDraft, type ConditionField, type RuleDraft, type RulePriority, type RuleTrigger,
} from "./present";
import { useRulesText, type RulesTextKey } from "./strings";

const PERIODS = { day: 1, week: 7, month: 30 } as const;
type Period = keyof typeof PERIODS;
const SIM_SHOWN = 100;

export function RuleEditor({ initial, channels, onClose, onOpenChannels }: {
  initial: RuleDraft;
  channels: Channel[];
  onClose: () => void;
  onOpenChannels: () => void;
}) {
  const text = useRulesText();
  const [d, setD] = useState<RuleDraft>(initial);
  const set = <K extends keyof RuleDraft>(key: K, value: RuleDraft[K]) => setD((prev) => ({ ...prev, [key]: value }));
  const options = useRuleOptions();
  const [peopleQuery, setPeopleQuery] = useState("");
  const people = usePeople(peopleQuery, d.personIds);
  const { hasModule } = useModules();
  const save = useSaveRule();
  const simulate = useSimulate();
  const [period, setPeriod] = useState<Period>("week");
  const [tried, setTried] = useState(false);

  const fields = TRIGGER_FIELDS[d.trigger];
  const has = (f: ConditionField) => fields.includes(f);
  const problems = useMemo(() => validateDraft(d, channels.map((c) => c.id)), [d, channels]);
  const days = useMemo(() => dayNames(text.locale).map((label, i) => ({ value: i + 1, label })), [text.locale]);
  const zones = useMemo(() => timezones(d.timezone), [d.timezone]);
  const roleOptions = ROLES.map((r) => ({ value: r as string, label: text(`role.${r}`) }));
  const channelOptions = channels.map((c) => ({ id: c.id, name: `${c.name} · ${text(`kind.${c.kind}`)}` }));
  const memberOptions = options.members.map((m) => ({
    id: m.id,
    name: m.role && `role.${m.role}` in ROLE_KEYS ? `${m.name} · ${text(`role.${m.role}` as RulesTextKey)}` : m.name,
  }));

  const submit = () => {
    setTried(true);
    if (problems.length) return;
    save.mutate({ id: d.id, rule: ruleFromDraft(d) }, {
      onSuccess: () => {
        toast.success(text("ruleSaved"));
        onClose();
      },
    });
  };

  const runSimulation = () => {
    setTried(true);
    if (problems.length) return;
    simulate.mutate({ rule: ruleFromDraft(d), since: new Date(Date.now() - PERIODS[period] * 86_400_000).toISOString() });
  };

  const setWindow = (i: number, change: Partial<RuleDraft["windows"][number]>) =>
    set("windows", d.windows.map((w, j) => (j === i ? { ...w, ...change } : w)));

  return (
    <div className="space-y-5" data-testid="rule-editor">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-10 items-center gap-2 rounded px-2 text-sm text-muted-foreground hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
          {text("back")}
        </button>
        <h2 className="text-xl font-display text-foreground">{text(d.id ? "editTitle" : "newTitle")}</h2>
      </div>

      <Section title={text("sec.basics")} icon={<Zap className="h-5 w-5" strokeWidth={1.5} aria-hidden />} testId="rule-basics">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label={text("name")} htmlFor="rule-name">
            <input id="rule-name" className={INPUT} value={d.name} maxLength={120} placeholder={text("namePh")} onChange={(e) => set("name", e.target.value)} />
          </Field>
          <Field label={text("description")} htmlFor="rule-description">
            <input id="rule-description" className={INPUT} value={d.description} maxLength={300} placeholder={text("descriptionPh")} onChange={(e) => set("description", e.target.value)} />
          </Field>
          <Field label={text("trigger")} hint={text(`hint.${d.trigger}`)}>
            <Select value={d.trigger} onValueChange={(v) => { set("trigger", v as RuleTrigger); simulate.reset(); }}>
              <SelectTrigger aria-label={text("trigger")} data-testid="rule-trigger" className="h-10 rounded text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                {TRIGGERS.map((t) => <SelectItem key={t} value={t}>{text(`trigger.${t}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field label={text("priority")}>
            <Select value={d.priority} onValueChange={(v) => set("priority", v as RulePriority)}>
              <SelectTrigger aria-label={text("priority")} data-testid="rule-priority" className="h-10 rounded text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                {PRIORITIES.map((p) => <SelectItem key={p} value={p}>{text(`priority.${p}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <SwitchRow checked={d.enabled} onChange={(on) => set("enabled", on)} label={text("enabled")} hint={text("enabledHint")} testId="rule-enabled" />
      </Section>

      <Section title={text("sec.conditions")} icon={<Filter className="h-5 w-5" strokeWidth={1.5} aria-hidden />} testId="rule-conditions">
        {fields.length === 0 ? (
          <p className="text-sm text-muted-foreground">{text("cond.none")}</p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">{text("cond.hint")}</p>
            <div className="grid gap-4 md:grid-cols-2">
              {has("statuses") && (
                <Field label={text("cond.statuses")} className="md:col-span-2">
                  <ToggleChips label={text("cond.statuses")} value={d.statuses} onChange={(v) => set("statuses", v)}
                    options={INCIDENT_STATUSES.map((s) => ({ value: s as string, label: text(`status.${s}`) }))} />
                </Field>
              )}
              {has("cameras") && (
                <Field label={text("cond.cameras")}>
                  <PickMany testId="pick-cameras" label={text("cond.cameras")} options={options.cameras} value={d.cameraIds} onChange={(v) => set("cameraIds", v)} emptyLabel={text("pick.any")} />
                </Field>
              )}
              {has("groups") && (
                <Field label={text("cond.groups")}>
                  <PickMany testId="pick-groups" label={text("cond.groups")} options={options.groups} value={d.groupIds} onChange={(v) => set("groupIds", v)} emptyLabel={text("pick.any")} />
                </Field>
              )}
              {has("devices") && (
                <Field label={text("cond.devices")}>
                  <PickMany testId="pick-devices" label={text("cond.devices")} options={options.devices} value={d.deviceIds} onChange={(v) => set("deviceIds", v)} emptyLabel={text("pick.any")} />
                </Field>
              )}
              {has("sites") && (
                <Field label={text("cond.sites")}>
                  <PickMany testId="pick-sites" label={text("cond.sites")} options={options.sites} value={d.siteIds} onChange={(v) => set("siteIds", v)} emptyLabel={text("pick.any")} />
                </Field>
              )}
              {has("lists") && options.lists.length > 0 && (
                <Field label={text("cond.lists")}>
                  <PickMany testId="pick-lists" label={text("cond.lists")} options={options.lists} value={d.listIds} onChange={(v) => set("listIds", v)} emptyLabel={text("pick.any")} />
                </Field>
              )}
              {has("people") && (
                <Field label={text("cond.people")}>
                  <PickMany testId="pick-people" label={text("cond.people")} options={people.found} known={people.chosen} onSearch={setPeopleQuery}
                    value={d.personIds} onChange={(v) => set("personIds", v)} emptyLabel={text("pick.any")} />
                </Field>
              )}
              {has("min_similarity") && (
                <Field label={text("cond.minSimilarity")} hint={text("cond.minSimilarityHint")} htmlFor="rule-similarity">
                  <input id="rule-similarity" className={INPUT} inputMode="decimal" value={d.minSimilarity} placeholder="—" onChange={(e) => set("minSimilarity", e.target.value)} />
                </Field>
              )}
              {has("min_quality") && (
                <Field label={text("cond.minQuality")} hint={text("cond.minQualityHint")} htmlFor="rule-quality">
                  <input id="rule-quality" className={INPUT} inputMode="decimal" value={d.minQuality} placeholder="—" onChange={(e) => set("minQuality", e.target.value)} />
                </Field>
              )}
              {has("metric") && (
                <Field label={text("cond.metric")}>
                  <Select value={d.metric || "any"} onValueChange={(v) => set("metric", v === "any" ? "" : v)}>
                    <SelectTrigger aria-label={text("cond.metric")} className="h-10 rounded text-sm"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="any">{text("metric.any")}</SelectItem>
                      {METRICS.map((m) => <SelectItem key={m} value={m}>{text(`metric.${m}`)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {has("above") && (
                <Field label={text("cond.above")} hint={text("cond.aboveHint")} htmlFor="rule-above">
                  <input id="rule-above" className={INPUT} inputMode="decimal" value={d.above} placeholder="—" onChange={(e) => set("above", e.target.value)} />
                </Field>
              )}
              {has("days_before") && (
                <Field label={text("cond.daysBefore")} hint={text("cond.daysBeforeHint")} htmlFor="rule-days">
                  <input id="rule-days" className={INPUT} inputMode="numeric" value={d.daysBefore} onChange={(e) => set("daysBefore", e.target.value)} />
                </Field>
              )}
              {has("entities") && (
                <Field label={text("cond.entities")} className="md:col-span-2">
                  <ToggleChips label={text("cond.entities")} value={d.entities} onChange={(v) => set("entities", v)}
                    options={ENTITIES.map((e) => ({ value: e as string, label: text(`entity.${e}`) }))} />
                </Field>
              )}
              {has("actor_roles_except") && (
                <Field label={text("cond.actorRolesExcept")} hint={text("cond.actorRolesExceptHint")} className="md:col-span-2">
                  <ToggleChips label={text("cond.actorRolesExcept")} value={d.actorRolesExcept} onChange={(v) => set("actorRolesExcept", v)}
                    options={ACTOR_ROLES.map((r) => ({ value: r as string, label: text(`role.${r}`) }))} />
                </Field>
              )}
            </div>
          </>
        )}
      </Section>

      <Section title={text("sec.schedule")} icon={<CalendarClock className="h-5 w-5" strokeWidth={1.5} aria-hidden />} testId="rule-schedule">
        <div role="radiogroup" aria-label={text("sec.schedule")} className="flex flex-wrap gap-1.5">
          {([false, true] as const).map((on) => (
            <button
              key={String(on)}
              type="button"
              role="radio"
              aria-checked={d.scheduled === on}
              data-testid={on ? "schedule-windows" : "schedule-always"}
              onClick={() => set("scheduled", on)}
              className={cn(
                "min-h-10 rounded border px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                d.scheduled === on ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border text-foreground hover:bg-accent/50",
              )}
            >
              {text(on ? "sched.windows" : "sched.always")}
            </button>
          ))}
        </div>
        {d.scheduled && (
          <>
            <Field label={text("sched.timezone")} className="max-w-sm">
              <Select value={d.timezone} onValueChange={(v) => set("timezone", v)}>
                <SelectTrigger aria-label={text("sched.timezone")} data-testid="rule-timezone" className="h-10 rounded text-sm"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-72">
                  {zones.map((z) => <SelectItem key={z} value={z}>{z.replace(/_/g, " ")}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            <ul className="space-y-3">
              {d.windows.map((w, i) => (
                <li key={i} data-testid={`rule-window-${i}`} className="space-y-3 rounded-xl border border-border p-3 sm:p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">{text("sched.window", { n: i + 1 })}</span>
                    <button
                      type="button"
                      aria-label={text("sched.remove")}
                      onClick={() => set("windows", d.windows.filter((_, j) => j !== i))}
                      className="grid h-10 w-10 place-items-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                  <ToggleChips label={text("sched.days")} options={days} value={w.days} onChange={(v) => setWindow(i, { days: [...v].sort((a, b) => a - b) })} />
                  <div className="flex flex-wrap items-end gap-3">
                    <Field label={text("sched.from")} htmlFor={`rule-from-${i}`}>
                      <input id={`rule-from-${i}`} type="time" className={cn(INPUT, "w-36")} value={w.from} onChange={(e) => setWindow(i, { from: e.target.value })} />
                    </Field>
                    <Field label={text("sched.to")} htmlFor={`rule-to-${i}`}>
                      <input id={`rule-to-${i}`} type="time" className={cn(INPUT, "w-36")} value={w.to} onChange={(e) => setWindow(i, { to: e.target.value })} />
                    </Field>
                  </div>
                  {crossesMidnight(w) && <p data-testid={`rule-window-${i}-overnight`} className="text-xs text-primary">{text("sched.overnight")}</p>}
                </li>
              ))}
            </ul>
            <Button type="button" variant="outline" onClick={() => set("windows", [...d.windows, newWindow()])}>
              <Plus aria-hidden />
              {text("sched.add")}
            </Button>
          </>
        )}
      </Section>

      <Section title={text("sec.actions")} icon={<BellRing className="h-5 w-5" strokeWidth={1.5} aria-hidden />} testId="rule-actions">
        <div className="space-y-3">
          <SwitchRow checked={d.notify} onChange={(on) => set("notify", on)} label={text("act.notify")} hint={text("act.notifyHint")} testId="action-notify" />
          {d.notify && (
            <div className="space-y-4 border-s-2 border-border ps-4">
              <Field label={text("act.roles")}>
                <ToggleChips label={text("act.roles")} options={roleOptions} value={d.notifyRoles} onChange={(v) => set("notifyRoles", v)} />
              </Field>
              <Field label={text("act.people")}>
                <PickMany testId="pick-members" label={text("act.people")} options={memberOptions} value={d.notifyUsers} onChange={(v) => set("notifyUsers", v)} emptyLabel={text("none")} />
              </Field>
            </div>
          )}
        </div>

        <div className="space-y-2 border-t border-border/60 pt-4">
          <p className="text-sm text-foreground">{text("act.channels")}</p>
          <p className="text-xs text-muted-foreground">{text("act.channelsHint")}</p>
          <ChannelChoice channels={channels} value={d.channelIds} onChange={(v) => set("channelIds", v)} onOpenChannels={onOpenChannels} idPrefix="action-channel" />
        </div>

        <div className="space-y-3 border-t border-border/60 pt-4">
          <SwitchRow checked={d.incident} onChange={(on) => set("incident", on)} label={text("act.incident")} hint={text("act.incidentHint")} testId="action-incident" />
          {d.incident && !hasModule("incidents") && <p className="text-xs text-warning">{text("act.incidentNoModule")}</p>}
          {d.incident && (
            <Field label={text("act.incidentTitle")} htmlFor="rule-incident-title" className="max-w-md border-s-2 border-border ps-4">
              <input id="rule-incident-title" className={INPUT} maxLength={200} value={d.incidentTitle} onChange={(e) => set("incidentTitle", e.target.value)} />
            </Field>
          )}
        </div>
      </Section>

      <Section title={text("sec.limits")} icon={<Gauge className="h-5 w-5" strokeWidth={1.5} aria-hidden />} testId="rule-limits">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label={text("lim.cooldown")} hint={text("lim.cooldownHint")} htmlFor="rule-cooldown">
            <input id="rule-cooldown" className={INPUT} inputMode="numeric" value={d.cooldown} onChange={(e) => set("cooldown", e.target.value)} />
          </Field>
          <Field label={text("lim.maxPerHour")} hint={text("lim.maxPerHourHint")} htmlFor="rule-max">
            <input id="rule-max" className={INPUT} inputMode="numeric" value={d.maxPerHour} onChange={(e) => set("maxPerHour", e.target.value)} />
          </Field>
        </div>
      </Section>

      <Section title={text("sec.escalation")} icon={<Siren className="h-5 w-5" strokeWidth={1.5} aria-hidden />} testId="rule-escalation">
        {!canEscalate(d.trigger) ? (
          <p className="text-sm text-muted-foreground">{text("esc.unavailable")}</p>
        ) : (
          <>
            <SwitchRow checked={d.escalate} onChange={(on) => set("escalate", on)} label={text("esc.on")} testId="rule-escalate" />
            {d.escalate && (
              <div className="space-y-4 border-s-2 border-border ps-4">
                <Field label={text("esc.after")} htmlFor="rule-escalate-after" className="max-w-[12rem]">
                  <input id="rule-escalate-after" className={INPUT} inputMode="numeric" value={d.escalateAfter} onChange={(e) => set("escalateAfter", e.target.value)} />
                </Field>
                <Field label={text("esc.roles")}>
                  <ToggleChips label={text("esc.roles")} options={roleOptions} value={d.escalateRoles} onChange={(v) => set("escalateRoles", v)} />
                </Field>
                {channels.length > 0 && (
                  <Field label={text("esc.channels")}>
                    <PickMany label={text("esc.channels")} options={channelOptions} value={d.escalateChannels} onChange={(v) => set("escalateChannels", v)} emptyLabel={text("none")} />
                  </Field>
                )}
                <SwitchRow checked={d.escalateRaise} onChange={(on) => set("escalateRaise", on)} label={text("esc.raise")} testId="rule-escalate-raise" />
              </div>
            )}
          </>
        )}
      </Section>

      {isFaceTrigger(d.trigger) && (
        <Section title={text("sec.verification")} icon={<ShieldCheck className="h-5 w-5" strokeWidth={1.5} aria-hidden />} testId="rule-verification">
          <SwitchRow checked={d.requireVerification} onChange={(on) => set("requireVerification", on)} label={text("verify.on")} hint={text("verify.hint")} testId="rule-verify" />
          {!d.requireVerification && <p role="status" className="rounded-xl bg-warning/10 px-4 py-3 text-xs text-warning">{text("verify.offWarning")}</p>}
        </Section>
      )}

      <Section title={text("sec.simulate")} icon={<FlaskConical className="h-5 w-5" strokeWidth={1.5} aria-hidden />} testId="rule-simulate">
        <p className="text-sm text-muted-foreground">{text("sim.intro")}</p>
        <p data-testid="sim-nothing-sent" className="rounded-xl bg-primary/5 px-4 py-3 text-sm font-medium text-primary">{text("sim.nothingSent")}</p>
        {!canSimulate(d.trigger) ? (
          <p className="text-sm text-muted-foreground">{text("sim.unavailable")}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <Field label={text("sim.period")} className="w-full sm:w-56">
                <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
                  <SelectTrigger aria-label={text("sim.period")} className="h-10 rounded text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(PERIODS) as Period[]).map((p) => <SelectItem key={p} value={p}>{text(`sim.${p}`)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Button type="button" variant="outline" onClick={runSimulation} disabled={simulate.isPending} data-testid="sim-run">
                {simulate.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <FlaskConical aria-hidden />}
                {text(simulate.isPending ? "sim.running" : "sim.run")}
              </Button>
            </div>
            {tried && problems.length > 0 && <p className="text-xs text-destructive">{text("sim.fixFirst")}</p>}
            {simulate.error && <ErrorNote>{text("failed", { error: simulate.error.message })}</ErrorNote>}
            {simulate.data && <SimulationResult rows={simulate.data} />}
          </>
        )}
      </Section>

      <div className="sticky bottom-0 z-30 -mx-4 space-y-3 border-t border-border bg-background/95 px-4 py-3 backdrop-blur md:-mx-8 md:px-8">
        {tried && problems.length > 0 && (
          <div role="alert" data-testid="rule-problems" className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <p className="font-medium">{text("problems")}</p>
            <ul className="mt-1 list-disc space-y-0.5 ps-5 text-xs">
              {problems.map((p) => <li key={p}>{text(`problem.${p}`)}</li>)}
            </ul>
          </div>
        )}
        {save.error && <ErrorNote>{text("failed", { error: save.error.message })}</ErrorNote>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>{text("cancel")}</Button>
          <Button type="button" onClick={submit} disabled={save.isPending} data-testid="rule-save">
            {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
            {text(save.isPending ? "saving" : "saveRule")}
          </Button>
        </div>
      </div>
    </div>
  );
}

const ROLE_KEYS: Record<string, true> = Object.fromEntries(ROLES.map((r) => [`role.${r}`, true]));

/** The channels as a list of ticks, each with what is known about whether it works. */
function ChannelChoice({ channels, value, onChange, onOpenChannels, idPrefix }: {
  channels: Channel[];
  value: string[];
  onChange: (next: string[]) => void;
  onOpenChannels: () => void;
  idPrefix: string;
}) {
  const text = useRulesText();
  const gone = value.filter((id) => !channels.some((c) => c.id === id));
  return (
    <div className="space-y-2">
      {channels.length === 0 && <p className="text-xs text-muted-foreground">{text("act.noChannels")}</p>}
      <ul className="space-y-1">
        {channels.map((c) => {
          const on = value.includes(c.id);
          const state = channelState(c);
          return (
            <li key={c.id}>
              <label className="flex min-h-10 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded px-2 py-1.5 hover:bg-accent/40">
                <input
                  type="checkbox"
                  data-testid={`${idPrefix}-${c.id}`}
                  checked={on}
                  onChange={() => onChange(on ? value.filter((v) => v !== c.id) : [...value, c.id])}
                  className="h-4 w-4 accent-primary"
                />
                <span className="min-w-0 truncate text-sm text-foreground">{c.name}</span>
                <span className="text-xs text-muted-foreground">{text(`kind.${c.kind}`)}</span>
                {!c.enabled && <Badge tone={CHANNEL_TONE.disabled}>{text("act.channelOff")}</Badge>}
                <Badge tone={CHANNEL_TONE[state]}>{state === "verified" ? text("ch.verified", { when: text.when(c.verified_at!) }) : text(`ch.${state}`)}</Badge>
              </label>
            </li>
          );
        })}
        {gone.map((id) => (
          <li key={id} className="flex min-h-10 items-center gap-3 px-2 text-sm text-destructive">
            <input type="checkbox" checked onChange={() => onChange(value.filter((v) => v !== id))} className="h-4 w-4 accent-primary" aria-label={text("pick.gone")} />
            {text("pick.gone")}
          </li>
        ))}
      </ul>
      <button type="button" onClick={onOpenChannels} className="inline-flex min-h-10 items-center text-xs text-primary hover:underline">
        {text("act.openChannels")}
      </button>
    </div>
  );
}

function SimulationResult({ rows }: { rows: SimRow[] }) {
  const text = useRulesText();
  const s = summariseSimulation(rows);
  if (!rows.length) return <p data-testid="sim-empty" className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{text("sim.empty")}</p>;
  const outcomes = ["would_fire", "cooldown", "rate_limited", "outside_schedule"] as const;
  return (
    <div data-testid="sim-result" className="space-y-3">
      <p className="text-sm text-foreground">{text("sim.total", { n: text.count(s.total) })}</p>
      <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {outcomes.map((o) => (
          <div key={o} data-testid={`sim-count-${o}`} className="rounded-xl border border-border p-3">
            <dd className="text-2xl font-display text-foreground">{text.count(s[o])}</dd>
            <dt className="mt-0.5 text-xs text-muted-foreground">{text(`outcome.${o}`)}</dt>
          </div>
        ))}
      </dl>
      <ul className="max-h-96 divide-y divide-border/70 overflow-y-auto rounded-xl border border-border">
        {rows.slice(0, SIM_SHOWN).map((r, i) => (
          <li key={`${r.alert_id}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
            <Badge tone={OUTCOME_TONE[r.outcome] ?? "bg-muted text-muted-foreground"}>{text(`outcome.${r.outcome}` as RulesTextKey)}</Badge>
            <span className="min-w-0 flex-1 basis-48 text-sm text-foreground [overflow-wrap:anywhere]">{r.body || r.title}</span>
            <span className="text-xs text-muted-foreground">{text.when(r.at)}</span>
          </li>
        ))}
      </ul>
      {rows.length > SIM_SHOWN && <p className="text-xs text-muted-foreground">{text("sim.more", { n: SIM_SHOWN })}</p>}
    </div>
  );
}
