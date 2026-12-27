/**
 * Enrolment settings of the company: whether new people need approval, and
 * the company's own fields kept with each person.
 */
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/contexts/AuthContext";
import { usePersonFields, useRemoveField, useReviews, useSaveField, useSetRequireApproval, type FieldKind, type PersonField } from "./data";
import { keyFromLabel } from "./present";
import { usePeopleText, type PeopleKey } from "./strings";

const KINDS: FieldKind[] = ["text", "number", "date", "choice"];
const input = "w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:border-primary/50 focus:outline-none";

export default function EnrolmentSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const text = usePeopleText();
  const { hasPermission } = useAuth();
  const may = hasPermission("manage_settings");
  const reviews = useReviews(open);
  const setApproval = useSetRequireApproval();
  const fields = usePersonFields(open);
  const save = useSaveField();
  const remove = useRemoveField();
  const [draft, setDraft] = useState<{ label: string; key: string; kind: FieldKind; options: string; required: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const failed = (e: unknown) => toast.error(text("common.failed", { reason: (e as Error).message }));
  const add = () => {
    if (!draft) return;
    const key = draft.key || keyFromLabel(draft.label);
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(key) || !draft.label.trim()) { setProblem(text("settings.keyBad")); return; }
    if ((fields.data ?? []).some((f) => f.key === key)) { setProblem(text("settings.keyTaken")); return; }
    setProblem(null);
    save.mutate({
      key, label: draft.label, kind: draft.kind, required: draft.required, position: (fields.data?.length ?? 0) + 1,
      options: draft.options.split("\n").map((s) => s.trim()).filter(Boolean),
    }, {
      onSuccess: () => { setDraft(null); toast.success(text("common.saved")); },
      onError: (e) => ((e as { code?: string }).code === "23505" ? setProblem(text("settings.keyTaken")) : failed(e)),
    });
  };
  const toggleRequired = (f: PersonField) => save.mutate({ ...f, required: !f.required }, { onError: failed });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[85vh] overflow-y-auto" data-testid="enrolment-settings">
        <DialogHeader>
          <DialogTitle>{text("page.settings")}</DialogTitle>
          <DialogDescription>{text("settings.learning")}</DialogDescription>
        </DialogHeader>
        {!may && <p className="text-sm text-muted-foreground">{text("common.notAllowed")}</p>}

        <section className="flex items-start justify-between gap-4 border border-border rounded p-3">
          <div>
            <label htmlFor="require-approval" className="text-sm text-foreground">{text("settings.approval")}</label>
            <p className="text-xs text-muted-foreground mt-1">{text("settings.approvalHint")}</p>
          </div>
          <Switch id="require-approval" checked={reviews.data?.require_approval ?? false} disabled={!may || !reviews.data || setApproval.isPending}
            onCheckedChange={(on) => setApproval.mutate(on, { onSuccess: () => toast.success(text("common.saved")), onError: failed })} />
        </section>

        <section className="space-y-2">
          <h3 className="text-sm text-foreground">{text("settings.fields")}</h3>
          <p className="text-xs text-muted-foreground">{text("settings.fieldsHint")}</p>
          {fields.isLoading && <p className="text-xs text-muted-foreground">{text("common.loading")}</p>}
          {fields.data?.length === 0 && <p className="text-xs text-muted-foreground">{text("settings.noFields")}</p>}
          <ul className="divide-y divide-border/40 border border-border rounded empty:hidden">
            {(fields.data ?? []).map((f) => (
              <li key={f.id} className="flex items-center gap-3 px-3 py-2" data-testid="field-row">
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-foreground truncate">{f.label}</p>
                  <p className="text-xs text-muted-foreground truncate">
                    {f.key} · {text(`kind.${f.kind}` as PeopleKey)}{f.kind === "choice" && f.options.length > 0 && `: ${f.options.join(", ")}`}
                  </p>
                </div>
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <input type="checkbox" checked={f.required} disabled={!may} onChange={() => toggleRequired(f)} />{text("settings.required")}
                </label>
                {may && (
                  <button type="button" aria-label={text("settings.remove", { label: f.label })} onClick={() => remove.mutate(f.id, { onError: failed })}
                    className="p-1 text-destructive hover:bg-destructive/10 rounded"><Trash2 className="w-4 h-4" /></button>
                )}
              </li>
            ))}
          </ul>
          {may && !draft && (
            <button type="button" onClick={() => { setDraft({ label: "", key: "", kind: "text", options: "", required: false }); setProblem(null); }}
              className="inline-flex items-center gap-2 px-3 py-2 text-sm border border-border rounded hover:bg-accent/20">
              <Plus className="w-4 h-4" />{text("settings.addField")}
            </button>
          )}
          {draft && (
            <div className="border border-border rounded p-3 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label htmlFor="field-label" className="text-xs text-muted-foreground">{text("settings.label")}</label>
                  <input id="field-label" className={input} maxLength={60} value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
                </div>
                <div>
                  <label htmlFor="field-key" className="text-xs text-muted-foreground">{text("settings.key")}</label>
                  <input id="field-key" className={input} maxLength={40} value={draft.key} placeholder={keyFromLabel(draft.label)}
                    onChange={(e) => setDraft({ ...draft, key: e.target.value })} />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">{text("settings.keyHint")}</p>
              <div>
                <label htmlFor="field-kind" className="text-xs text-muted-foreground">{text("settings.kind")}</label>
                <select id="field-kind" className={input} value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as FieldKind })}>
                  {KINDS.map((k) => <option key={k} value={k}>{text(`kind.${k}` as PeopleKey)}</option>)}
                </select>
              </div>
              {draft.kind === "choice" && (
                <div>
                  <label htmlFor="field-options" className="text-xs text-muted-foreground">{text("settings.options")}</label>
                  <textarea id="field-options" rows={3} className={input} value={draft.options} onChange={(e) => setDraft({ ...draft, options: e.target.value })} />
                </div>
              )}
              <label className="flex items-center gap-2 text-sm text-foreground">
                <input type="checkbox" checked={draft.required} onChange={(e) => setDraft({ ...draft, required: e.target.checked })} />{text("settings.required")}
              </label>
              {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
              <div className="flex gap-2">
                <button type="button" onClick={add} disabled={save.isPending} className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
                  {save.isPending ? text("common.saving") : text("common.save")}
                </button>
                <button type="button" onClick={() => setDraft(null)} className="px-4 py-2 text-sm border border-border rounded">{text("common.cancel")}</button>
              </div>
            </div>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}
