/** Camera groups: named sets of cameras from any site, for alert rules and filters. */
import { useState } from "react";
import { Boxes, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useDeleteGroup, useGroups, useSaveGroup, type GroupRow, type MapCamera, type Structure } from "./data";
import { DIALOG_CLASS, Empty, Field, Panel, Problem, StatusDot, TickList } from "./parts";
import { placeLabel } from "./present";
import { ConfirmDelete } from "./StructureDialogs";
import { useSitesText } from "./strings";

function GroupDialog({ group, cameras, structure, onClose }: { group: GroupRow | null; cameras: MapCamera[]; structure: Structure; onClose: () => void }) {
  const text = useSitesText();
  const save = useSaveGroup();
  const [name, setName] = useState(group?.name ?? "");
  const [description, setDescription] = useState(group?.description ?? "");
  const [chosen, setChosen] = useState<string[]>(group?.camera_ids ?? []);
  const [error, setError] = useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError(text("nameRequired"));
    setError(null);
    save.mutate(
      { id: group?.id, name: name.trim(), description: description.trim() || null, cameraIds: chosen, before: group?.camera_ids ?? [] },
      {
        onSuccess: () => {
          toast.success(text("saved"));
          onClose();
        },
        onError: (err) => setError(text.problem(err)),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className={DIALOG_CLASS}>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle className="text-start">{text(group ? "editGroup" : "newGroup")}</DialogTitle>
            <DialogDescription className="text-start">{text("groupsHint")}</DialogDescription>
          </DialogHeader>
          <Field label={text("name")} htmlFor="group-name">
            <Input id="group-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={120} />
          </Field>
          <Field label={text("description")} htmlFor="group-description">
            <Input id="group-description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={240} />
          </Field>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-foreground">{text("cameras")}</span>
              <span className="text-xs text-muted-foreground">{text("selectedCount", { n: chosen.length })}</span>
            </div>
            {cameras.length ? (
              <TickList
                label={text("cameras")}
                chosen={chosen}
                onChange={setChosen}
                items={cameras.map((c) => ({
                  id: c.id,
                  label: c.name,
                  hint: placeLabel(c, structure.sites, structure.buildings, structure.floors) || text("unassigned"),
                  lead: <StatusDot status={c.status} />,
                }))}
              />
            ) : (
              <p className="text-sm text-muted-foreground">{text("noCameras")}</p>
            )}
          </div>
          <Problem>{error}</Problem>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>{text("cancel")}</Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {save.isPending ? text("saving") : text("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CameraGroups({ cameras, structure, canManage }: { cameras: MapCamera[]; structure: Structure; canManage: boolean }) {
  const text = useSitesText();
  const groups = useGroups();
  const remove = useDeleteGroup();
  const [editing, setEditing] = useState<GroupRow | "new" | null>(null);
  const [deleting, setDeleting] = useState<GroupRow | null>(null);
  const nameOf = (id: string) => cameras.find((c) => c.id === id)?.name;

  return (
    <Panel
      title={text("groups")}
      icon={Boxes}
      testId="camera-groups"
      actions={
        canManage ? (
          <Button size="sm" className="h-10" onClick={() => setEditing("new")}>
            <Plus aria-hidden />
            {text("newGroup")}
          </Button>
        ) : null
      }
    >
      <p className="mb-4 text-xs text-muted-foreground">{text("groupsHint")}</p>
      {groups.isLoading ? (
        <p className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" aria-hidden />{text("loading")}</p>
      ) : groups.error ? (
        <Problem>{text("loadError", { error: groups.error.message })}</Problem>
      ) : !groups.data?.length ? (
        <Empty title={text("noGroupsTitle")}>{text("noGroupsText")}</Empty>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {groups.data.map((g) => {
            const names = g.camera_ids.map(nameOf).filter(Boolean) as string[];
            return (
              <li key={g.id} data-testid={`group-${g.name}`} className="flex items-start gap-2 rounded-xl border border-border p-3 ps-4">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{g.name}</p>
                  {g.description ? <p className="truncate text-xs text-muted-foreground">{g.description}</p> : null}
                  <p className="mt-1 text-xs text-muted-foreground">{text("camerasCount", { n: g.camera_ids.length })}</p>
                  {names.length > 0 && (
                    <ul className="mt-2 flex flex-wrap gap-1.5">
                      {names.sort().map((n) => (
                        <li key={n} className="max-w-full truncate rounded-full bg-muted px-2 py-0.5 text-xs text-foreground">{n}</li>
                      ))}
                    </ul>
                  )}
                </div>
                {canManage && (
                  <div className="flex shrink-0">
                    <Button variant="ghost" size="icon" className="text-muted-foreground" onClick={() => setEditing(g)} aria-label={`${text("editGroup")}: ${g.name}`} title={text("editGroup")}>
                      <Pencil aria-hidden />
                    </Button>
                    <Button variant="ghost" size="icon" className="text-muted-foreground hover:text-destructive" onClick={() => setDeleting(g)} aria-label={`${text("delete")}: ${g.name}`} title={text("delete")}>
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editing && <GroupDialog group={editing === "new" ? null : editing} cameras={cameras} structure={structure} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmDelete
          title={text("deleteTitle", { name: deleting.name })}
          body={text("deleteGroupText")}
          onConfirm={() => remove.mutateAsync(deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}
    </Panel>
  );
}
