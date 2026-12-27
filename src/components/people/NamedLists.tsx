/**
 * Named watchlists: lists of people for the whole company or chosen sites,
 * with an end date. Seeing someone on an active list raises a watchlist
 * alert: a potential match for a person to check.
 */
import { useMemo, useState } from "react";
import { Pause, Pencil, Play, Plus, Trash2, UserMinus, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { usePersons } from "@/hooks/useEnrollment";
import { endDateInput, endMoment } from "@/lib/personState";
import { listState, useDeleteList, useListMembership, useNamedLists, useSaveList, useSites, type NamedList } from "./data";
import { usePeopleText, type PeopleKey } from "./strings";

const input = "w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:border-primary/50 focus:outline-none";
const STATE_STYLE = { active: "bg-success/20 text-success", paused: "bg-muted text-muted-foreground", expired: "bg-muted text-muted-foreground" } as const;

interface Draft { id?: string; name: string; description: string; status: "active" | "paused"; site_ids: string[]; until: string }

export default function NamedLists() {
  const text = usePeopleText();
  const { hasPermission } = useAuth();
  const may = hasPermission("manage_watchlists");
  const lists = useNamedLists();
  const sites = useSites();
  const save = useSaveList();
  const remove = useDeleteList();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [membersOf, setMembersOf] = useState<string | null>(null);

  const siteName = useMemo(() => new Map((sites.data ?? []).map((s) => [s.id, s.name])), [sites.data]);
  const failed = (e: unknown) => toast.error(text("common.failed", { reason: (e as Error).message }));

  const edit = (l?: NamedList) => {
    setProblem(null);
    setDraft(l
      ? { id: l.id, name: l.name, description: l.description, status: l.status, site_ids: l.site_ids, until: endDateInput(l.valid_until) }
      : { name: "", description: "", status: "active", site_ids: [], until: "" });
  };
  const submit = () => {
    if (!draft) return;
    if (!draft.name.trim()) { setProblem(text("lists.nameNeeded")); return; }
    save.mutate({ id: draft.id, name: draft.name, description: draft.description, status: draft.status, site_ids: draft.site_ids, valid_until: endMoment(draft.until) }, {
      onSuccess: () => { setDraft(null); toast.success(text("common.saved")); },
      onError: (e) => ((e as { code?: string }).code === "23505" ? setProblem(text("lists.nameTaken")) : failed(e)),
    });
  };
  const setStatus = (l: NamedList, status: "active" | "paused") =>
    save.mutate({ id: l.id, name: l.name, description: l.description, status, site_ids: l.site_ids, valid_until: l.valid_until }, { onError: failed });

  const open = lists.data?.lists.find((l) => l.id === membersOf) ?? null;
  return (
    <div className="space-y-4" data-testid="named-lists">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <p className="text-sm text-muted-foreground max-w-2xl">{text("lists.intro")}</p>
        {may && (
          <button type="button" onClick={() => edit()} className="inline-flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90">
            <Plus className="w-4 h-4" />{text("lists.new")}
          </button>
        )}
      </div>
      {lists.isLoading && <p className="text-sm text-muted-foreground">{text("common.loading")}</p>}
      {lists.isError && (
        <div role="alert" className="text-sm text-destructive space-y-2">
          <p>{text("common.loadError")}</p>
          <button type="button" onClick={() => lists.refetch()} className="px-3 py-1.5 border border-border rounded text-foreground">{text("common.retry")}</button>
        </div>
      )}
      {lists.data?.lists.length === 0 && <p className="glass-card rounded p-8 text-center text-sm text-muted-foreground">{text("lists.empty")}</p>}
      <ul className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {(lists.data?.lists ?? []).map((l) => {
          const state = listState(l);
          return (
            <li key={l.id} className="glass-card rounded p-4 space-y-2" data-testid="list-card">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm text-foreground truncate">{l.name}</p>
                  {l.description && <p className="text-xs text-muted-foreground">{l.description}</p>}
                </div>
                <span className={`text-xs px-2 py-0.5 rounded flex-shrink-0 ${STATE_STYLE[state]}`}>{text(`lists.${state}` as PeopleKey)}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {text("lists.sites")}: {l.site_ids.length ? l.site_ids.map((id) => siteName.get(id) ?? "?").join(", ") : text("lists.allSites")}
                {l.valid_until && ` · ${text("lists.validUntil")}: ${new Date(new Date(l.valid_until).getTime() - 1).toLocaleDateString()}`}
              </p>
              <div className="flex items-center gap-1 flex-wrap">
                <button type="button" onClick={() => setMembersOf(l.id)} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs border border-border rounded hover:bg-accent/20">
                  <Users className="w-3.5 h-3.5" />{text("lists.members", { n: l.members })}
                </button>
                {may && (
                  <>
                    <button type="button" onClick={() => edit(l)} aria-label={text("lists.edit", { name: l.name })} className="p-1.5 text-muted-foreground hover:text-foreground"><Pencil className="w-4 h-4" /></button>
                    <button type="button" onClick={() => setStatus(l, l.status === "active" ? "paused" : "active")}
                      className="inline-flex items-center gap-1 px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground">
                      {l.status === "active" ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}{text(l.status === "active" ? "lists.pause" : "lists.resume")}
                    </button>
                    <button type="button" aria-label={`${text("lists.delete")}: ${l.name}`}
                      onClick={() => { if (confirm(text("lists.deleteConfirm", { name: l.name }))) remove.mutate(l.id, { onError: failed }); }}
                      className="p-1.5 text-destructive hover:bg-destructive/10 rounded ml-auto"><Trash2 className="w-4 h-4" /></button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="max-w-md" data-testid="list-editor">
          <DialogHeader>
            <DialogTitle>{draft?.id ? text("lists.edit", { name: draft.name }) : text("lists.new")}</DialogTitle>
            <DialogDescription>{text("lists.validUntilHint")}</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="space-y-3">
              <div>
                <label htmlFor="list-name" className="text-xs text-muted-foreground">{text("lists.name")}</label>
                <input id="list-name" className={input} maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </div>
              <div>
                <label htmlFor="list-description" className="text-xs text-muted-foreground">{text("lists.description")}</label>
                <input id="list-description" className={input} maxLength={300} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
              </div>
              <fieldset>
                <legend className="text-xs text-muted-foreground">{text("lists.sites")}</legend>
                <label className="flex items-center gap-2 text-sm py-0.5">
                  <input type="checkbox" checked={draft.site_ids.length === 0} onChange={() => setDraft({ ...draft, site_ids: [] })} />{text("lists.allSites")}
                </label>
                {(sites.data ?? []).map((s) => (
                  <label key={s.id} className="flex items-center gap-2 text-sm py-0.5">
                    <input type="checkbox" checked={draft.site_ids.includes(s.id)}
                      onChange={(e) => setDraft({ ...draft, site_ids: e.target.checked ? [...draft.site_ids, s.id] : draft.site_ids.filter((x) => x !== s.id) })} />
                    {s.name}
                  </label>
                ))}
              </fieldset>
              <div>
                <label htmlFor="list-until" className="text-xs text-muted-foreground">{text("lists.validUntil")}</label>
                <input id="list-until" type="date" className={input} value={draft.until} onChange={(e) => setDraft({ ...draft, until: e.target.value })} />
              </div>
              {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
              <div className="flex gap-2">
                <button type="button" onClick={submit} disabled={save.isPending} className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
                  {save.isPending ? text("common.saving") : text("common.save")}
                </button>
                <button type="button" onClick={() => setDraft(null)} className="px-4 py-2 text-sm border border-border rounded">{text("common.cancel")}</button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!open} onOpenChange={(o) => !o && setMembersOf(null)}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto" data-testid="list-members">
          <DialogHeader>
            <DialogTitle>{open ? text("lists.people", { name: open.name }) : ""}</DialogTitle>
            <DialogDescription>{text("lists.intro")}</DialogDescription>
          </DialogHeader>
          {open && <Members list={open} memberIds={(lists.data?.members ?? []).filter((m) => m.watchlist_id === open.id).map((m) => m.person_id)} may={may} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Members({ list, memberIds, may }: { list: NamedList; memberIds: string[]; may: boolean }) {
  const text = usePeopleText();
  const persons = usePersons();
  const membership = useListMembership();
  const [find, setFind] = useState("");
  const on = useMemo(() => new Set(memberIds), [memberIds]);
  const label = (p: { display_name: string; surname?: string | null }) => [p.display_name, p.surname].filter(Boolean).join(" ");
  const members = (persons.data ?? []).filter((p) => on.has(p.id));
  const q = find.trim().toLowerCase();
  const found = q ? (persons.data ?? []).filter((p) => !on.has(p.id) && `${label(p)} ${p.external_id ?? ""}`.toLowerCase().includes(q)).slice(0, 8) : [];
  const toggle = (personId: string, add: boolean) => membership.mutate({ listId: list.id, personId, on: add }, {
    onError: (e) => toast.error(text("common.failed", { reason: (e as Error).message })),
  });
  return (
    <div className="space-y-3">
      {may && (
        <div className="space-y-1">
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={text("lists.find")} aria-label={text("lists.find")} className={input} />
          {q && found.length === 0 && <p className="text-xs text-muted-foreground">{text("lists.noMatch")}</p>}
          <ul className="divide-y divide-border/40">
            {found.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                <span className="truncate">{label(p)}{p.external_id && <span className="text-muted-foreground"> · {p.external_id}</span>}</span>
                <button type="button" aria-label={text("lists.add", { name: label(p) })} onClick={() => toggle(p.id, true)} className="p-1 text-primary hover:bg-primary/10 rounded">
                  <UserPlus className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {persons.isLoading && <p className="text-sm text-muted-foreground">{text("common.loading")}</p>}
      {!persons.isLoading && members.length === 0 && <p className="text-sm text-muted-foreground">{text("lists.noMembers")}</p>}
      <ul className="divide-y divide-border/40 border border-border rounded empty:hidden">
        {members.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm" data-testid="list-member">
            <span className="truncate">{label(p)}{p.external_id && <span className="text-muted-foreground"> · {p.external_id}</span>}</span>
            {may && (
              <button type="button" aria-label={text("lists.remove", { name: label(p) })} onClick={() => toggle(p.id, false)} className="p-1 text-destructive hover:bg-destructive/10 rounded">
                <UserMinus className="w-4 h-4" />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
