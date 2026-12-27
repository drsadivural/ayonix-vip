/** Who is limited to which sites. A person with no sites chosen sees them all. */
import { useState } from "react";
import { Loader2, UserRoundCog } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSaveSiteAccess, useSiteAccess, type PersonRow, type SiteRow } from "./data";
import { DIALOG_CLASS, Empty, Panel, Problem, TickList } from "./parts";
import { useSitesText } from "./strings";

function AccessDialog({ person, sites, before, onClose }: { person: PersonRow; sites: SiteRow[]; before: string[]; onClose: () => void }) {
  const text = useSitesText();
  const save = useSaveSiteAccess();
  const [chosen, setChosen] = useState<string[]>(before);
  const [error, setError] = useState<string | null>(null);
  const name = person.full_name || person.email || text("noName");
  const submit = () =>
    save.mutate(
      { userId: person.id, siteIds: chosen, before },
      {
        onSuccess: () => {
          toast.success(text("saved"));
          onClose();
        },
        onError: (e) => setError(text.problem(e)),
      },
    );
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className={DIALOG_CLASS}>
        <DialogHeader>
          <DialogTitle className="text-start">{text("accessFor", { name })}</DialogTitle>
          <DialogDescription className="text-start">{text("accessHint")}</DialogDescription>
        </DialogHeader>
        {sites.length ? (
          <TickList label={text("sites")} chosen={chosen} onChange={setChosen} items={sites.map((s) => ({ id: s.id, label: s.name, hint: s.address ?? undefined }))} />
        ) : (
          <p className="text-sm text-muted-foreground">{text("accessNoSites")}</p>
        )}
        <p className="text-sm text-foreground" data-testid="access-summary">
          {chosen.length ? text("selectedCount", { n: chosen.length }) : text("allSites")}
        </p>
        <Problem>{error}</Problem>
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>{text("cancel")}</Button>
          <Button type="button" onClick={submit} disabled={save.isPending}>
            {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {save.isPending ? text("saving") : text("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SiteAccess({ sites }: { sites: SiteRow[] }) {
  const text = useSitesText();
  const access = useSiteAccess(true);
  const [editing, setEditing] = useState<PersonRow | null>(null);
  const sitesOf = (userId: string) => (access.data?.access ?? []).filter((a) => a.user_id === userId).map((a) => a.site_id);

  return (
    <Panel title={text("accessTitle")} icon={UserRoundCog} testId="site-access">
      <p className="mb-4 text-sm text-muted-foreground">{text("accessHint")}</p>
      {access.isLoading ? (
        <p className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" aria-hidden />{text("loading")}</p>
      ) : access.error ? (
        <Problem>{text("loadError", { error: access.error.message })}</Problem>
      ) : !access.data?.people.length ? (
        <Empty>{text("noPeople")}</Empty>
      ) : (
        <ul className="divide-y divide-border/60 rounded-xl border border-border">
          {access.data.people.map((p) => {
            const ids = sitesOf(p.id);
            const names = ids.map((id) => sites.find((s) => s.id === id)?.name).filter(Boolean) as string[];
            return (
              <li key={p.id} data-testid={`access-${p.email ?? p.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="truncate text-sm text-foreground">{p.full_name || text("noName")}</p>
                  <p className="truncate text-xs text-muted-foreground" dir="ltr">{p.email}</p>
                </div>
                <div className="flex min-w-0 flex-1 basis-40 flex-wrap gap-1.5">
                  {names.length ? (
                    names.sort().map((n) => <span key={n} className="max-w-full truncate rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">{n}</span>)
                  ) : (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{text("allSites")}</span>
                  )}
                </div>
                <Button variant="outline" size="sm" className="h-10 shrink-0" onClick={() => setEditing(p)}>{text("editAccess")}</Button>
              </li>
            );
          })}
        </ul>
      )}
      {editing && <AccessDialog person={editing} sites={sites} before={sitesOf(editing.id)} onClose={() => setEditing(null)} />}
    </Panel>
  );
}
