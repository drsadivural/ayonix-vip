/** The rules: what each is set off by, how urgent, whether it is on, when it last fired; and writing, copying and deleting them. */
import { useState } from "react";
import { Copy, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { useChannels, useDeleteRule, useRules, useToggleRule, type AlertRule } from "./data";
import { Empty, ErrorNote, PriorityBadge, SwitchRow } from "./parts";
import { draftFromRule, duplicateDraft, emptyDraft, formatDuration, localTimezone, type RuleDraft } from "./present";
import { RuleEditor } from "./RuleEditor";
import { useRulesText, type RulesText } from "./strings";

/** What a rule does, in a few words. */
function does(rule: AlertRule, text: RulesText): string {
  const actions = Array.isArray(rule.actions) ? rule.actions : [];
  const channels = actions.filter((a) => a.type === "channel").length;
  const parts = [
    actions.some((a) => a.type === "notify") ? text("does.notify") : null,
    actions.some((a) => a.type === "create_incident") ? text("does.incident") : null,
    channels ? text("does.channels", { n: channels }) : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : text("does.nothing");
}

export function RulesTab({ onOpenChannels }: { onOpenChannels: () => void }) {
  const text = useRulesText();
  const rules = useRules();
  const channels = useChannels();
  const toggle = useToggleRule();
  const remove = useDeleteRule();
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const [deleting, setDeleting] = useState<AlertRule | null>(null);
  /** Switches just moved, until the server has answered: the switch follows the hand at once. */
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});

  if (draft) {
    return <RuleEditor key={draft.id ?? "new"} initial={draft} channels={channels.data ?? []} onClose={() => setDraft(null)} onOpenChannels={onOpenChannels} />;
  }

  const list = rules.data ?? [];
  const icon = "grid h-10 w-10 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div className="space-y-4" data-testid="rules-tab">
      <div className="flex justify-end">
        <Button type="button" onClick={() => setDraft(emptyDraft(localTimezone()))} data-testid="rule-new">
          <Plus aria-hidden />
          {text("newRule")}
        </Button>
      </div>

      {rules.isLoading ? (
        <p className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          {text("loading")}
        </p>
      ) : rules.error ? (
        <ErrorNote>{text("loadError", { error: rules.error.message })}</ErrorNote>
      ) : list.length === 0 ? (
        <Empty title={text("rulesEmptyTitle")} body={text("rulesEmptyText")} />
      ) : (
        <ul className="space-y-3" aria-label={text("tab.rules")}>
          {list.map((r) => (
            <li key={r.id} data-testid={`rule-${r.id}`} className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
              <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
                <div className="min-w-0 flex-1 basis-64 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-medium text-foreground [overflow-wrap:anywhere]">{r.name}</h3>
                    <PriorityBadge priority={r.priority} />
                  </div>
                  {r.description && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{r.description}</p>}
                  <p className="text-sm text-foreground">{text(`trigger.${r.trigger}`)}</p>
                  <p className="text-xs text-muted-foreground">{does(r, text)}</p>
                </div>
                <dl className="grid shrink-0 grid-cols-2 gap-x-6 gap-y-1 text-xs sm:text-end">
                  <div>
                    <dt className="text-muted-foreground">{text("col.lastFired")}</dt>
                    <dd className="text-foreground" data-testid={`rule-last-${r.id}`}>{r.last_fired_at ? text.when(r.last_fired_at) : text("never")}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{text("col.cooldown")}</dt>
                    <dd className="text-foreground">{r.cooldown_seconds > 0 ? formatDuration(r.cooldown_seconds, text.locale) : text("none")}</dd>
                  </div>
                </dl>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
                <SwitchRow
                  checked={flipped[r.id] ?? r.enabled}
                  label={text((flipped[r.id] ?? r.enabled) ? "on" : "off")}
                  ariaLabel={text("switchRule", { name: r.name })}
                  testId={`rule-toggle-${r.id}`}
                  onChange={(enabled) => {
                    setFlipped((f) => ({ ...f, [r.id]: enabled }));
                    toggle(r.id, enabled, (e) => toast.error(text("failed", { error: e.message })), () =>
                      setFlipped(({ [r.id]: _done, ...rest }) => rest));
                  }}
                />
                <div className="flex items-center gap-1">
                  <button type="button" className={icon} aria-label={`${text("edit")}: ${r.name}`} title={text("edit")} data-testid={`rule-edit-${r.id}`}
                    onClick={() => setDraft(draftFromRule(r, localTimezone()))}>
                    <Pencil className="h-4 w-4" aria-hidden />
                  </button>
                  <button type="button" className={icon} aria-label={`${text("duplicate")}: ${r.name}`} title={text("duplicate")} data-testid={`rule-duplicate-${r.id}`}
                    onClick={() => setDraft(duplicateDraft(r, text("copyName", { name: r.name }), localTimezone()))}>
                    <Copy className="h-4 w-4" aria-hidden />
                  </button>
                  <button type="button" className={`${icon} hover:bg-destructive/10 hover:text-destructive`} aria-label={`${text("delete")}: ${r.name}`} title={text("delete")}
                    data-testid={`rule-delete-${r.id}`} onClick={() => setDeleting(r)}>
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>{text("deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{text("deleteText", { name: deleting?.name ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{text("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              data-testid="rule-delete-confirm"
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (!deleting) return;
                remove.mutate(deleting.id, {
                  onSuccess: () => toast.success(text("ruleDeleted")),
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
