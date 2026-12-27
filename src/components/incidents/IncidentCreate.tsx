import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { useIncidentCreate, type Incident, type IncidentPriority } from "./data";
import { PRIORITIES, FIELD, errorMessage } from "./present";
import { OutlineButton, PrimaryButton } from "./parts";
import { useIncidentsText } from "./strings";

export interface CameraChoice {
  id: string;
  name: string;
  site_id: string | null;
}

/** Opens an incident: what happened, how urgent, and where. */
export function IncidentCreate({ open, onOpenChange, sites, cameras, onCreated }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sites: { id: string; name: string }[];
  cameras: CameraChoice[];
  onCreated: (incident: Incident) => void;
}) {
  const text = useIncidentsText();
  const create = useIncidentCreate();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<IncidentPriority>("medium");
  const [siteId, setSiteId] = useState<string | null>(null);
  const [cameraId, setCameraId] = useState<string | null>(null);

  // A site's own cameras when one is chosen (a camera at another site would move the incident there).
  const offered = useMemo(() => (siteId ? cameras.filter((c) => c.site_id === siteId) : cameras), [cameras, siteId]);
  const reset = () => {
    setTitle("");
    setDescription("");
    setPriority("medium");
    setSiteId(null);
    setCameraId(null);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || create.isPending) return;
    create.mutate(
      { title: title.trim(), description: description.trim(), priority, siteId, cameraId },
      {
        onSuccess: (incident) => {
          toast.success(text("created", { number: incident.number }));
          reset();
          onOpenChange(false);
          onCreated(incident);
        },
        onError: (err) => toast.error(text("actionFailed", { error: errorMessage(err) })),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="incident-create" className="max-h-[100dvh] w-[calc(100vw-1.5rem)] max-w-lg overflow-y-auto rounded-lg p-5 sm:p-6">
        <DialogHeader className="text-start sm:text-start">
          <DialogTitle className="font-display text-xl">{text("create.title")}</DialogTitle>
          <DialogDescription>{text("create.text")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <label className="block space-y-1.5 text-sm">
            <span className="text-foreground">{text("create.titleLabel")}</span>
            <input
              autoFocus
              required
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={text("create.titlePlaceholder")}
              className={`${FIELD} h-10`}
            />
          </label>
          <label className="block space-y-1.5 text-sm">
            <span className="text-foreground">{text("create.descriptionLabel")}</span>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={4} className={`${FIELD} py-2`} />
          </label>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5 text-sm">
              <span className="text-foreground">{text("create.priorityLabel")}</span>
              <Select value={priority} onValueChange={(v) => setPriority(v as IncidentPriority)}>
                <SelectTrigger aria-label={text("create.priorityLabel")} className="h-10 w-full rounded"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PRIORITIES.map((p) => <SelectItem key={p} value={p}>{text(`priority.${p}`)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 text-sm">
              <span className="text-foreground">{text("create.siteLabel")}</span>
              <Select
                value={siteId ?? "none"}
                onValueChange={(v) => {
                  const next = v === "none" ? null : v;
                  setSiteId(next);
                  if (next && cameraId && cameras.find((c) => c.id === cameraId)?.site_id !== next) setCameraId(null);
                }}
              >
                <SelectTrigger aria-label={text("create.siteLabel")} className="h-10 w-full rounded"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{text("create.noSite")}</SelectItem>
                  {sites.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 text-sm">
              <span className="text-foreground">{text("create.cameraLabel")}</span>
              <Select value={cameraId ?? "none"} onValueChange={(v) => setCameraId(v === "none" ? null : v)}>
                <SelectTrigger aria-label={text("create.cameraLabel")} className="h-10 w-full rounded"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{text("create.noCamera")}</SelectItem>
                  {offered.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
            <OutlineButton onClick={() => onOpenChange(false)}>{text("cancel")}</OutlineButton>
            <PrimaryButton type="submit" disabled={!title.trim() || create.isPending} busy={create.isPending}>{text("create.submit")}</PrimaryButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
