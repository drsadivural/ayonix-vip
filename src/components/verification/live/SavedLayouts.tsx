/**
 * Saved layouts: open one, save the current view under a name, replace or
 * delete one of your own, and (for people who manage cameras) share one with
 * the company or remove a shared one.
 */
import { useState } from "react";
import { LayoutTemplate, Trash2, RefreshCw, Users, Loader2, Check } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { GridPreset } from "@/types/verification";
import { openIds, SAVABLE_LAYOUTS, type Tiles } from "@/lib/liveLayout";
import { useDeleteLayout, useSaveLayout, useSavedLayouts, type SavedLayout } from "./data";
import { useLiveText, type LiveTextKey } from "./strings";

interface Props {
  preset: GridPreset;
  tiles: Tiles;
  /** May share with the company and remove shared layouts. */
  canShare: boolean;
  onOpen: (layout: SavedLayout) => void;
  buttonClassName?: string;
}

/** The message for what the server refused. */
export function saveErrorKey(error: unknown): LiveTextKey {
  const e = error as { code?: string; message?: string } | null;
  if (e?.code === "23505") return "saved.nameTaken";
  if (e?.code === "42501") return "saved.notAllowed";
  if (e?.code === "22023" && /50 saved layouts/.test(e.message ?? "")) return "saved.tooMany";
  return "saved.saveError";
}

export const layoutLabel = (preset: GridPreset) => preset.replace("x", "×");

export function SavedLayouts({ preset, tiles, canShare, onOpen, buttonClassName = "" }: Props) {
  const text = useLiveText();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [share, setShare] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const layouts = useSavedLayouts(open);
  const save = useSaveLayout();
  const remove = useDeleteLayout();
  const savable = SAVABLE_LAYOUTS.includes(preset);
  const busy = save.isPending || remove.isPending;

  const store = (input: { id?: string; name: string; shared: boolean }) => {
    save.mutate({ ...input, layout: preset, tiles }, {
      onSuccess: () => { toast.success(text("saved.saved")); if (!input.id) { setName(""); setShare(false); } },
      onError: (e) => toast.error(text(saveErrorKey(e))),
    });
  };
  const del = (l: SavedLayout) => {
    if (confirming !== l.id) { setConfirming(l.id); return; }
    setConfirming(null);
    remove.mutate(l.id, {
      onSuccess: () => toast.success(text("saved.deleted")),
      onError: (e) => toast.error(text((e as { code?: string }).code === "42501" ? "saved.notAllowed" : "saved.deleteError")),
    });
  };

  const icon = "p-1.5 rounded text-muted-foreground hover:text-foreground hover:bg-accent/40 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); setConfirming(null); }}>
      <PopoverTrigger asChild>
        <button type="button" className={buttonClassName} data-testid="saved-layouts-button">
          <LayoutTemplate className="w-4 h-4" /> {text("saved.button")}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] p-0" data-testid="saved-layouts">
        <h3 className="px-3 pt-3 pb-2 text-sm font-semibold text-foreground">{text("saved.title")}</h3>
        <div className="max-h-64 overflow-y-auto border-y border-border/40">
          {layouts.isLoading ? (
            <p className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" />{text("saved.loading")}</p>
          ) : layouts.isError ? (
            <div className="px-3 py-4 text-sm" role="alert">
              <p className="text-destructive">{text("saved.loadError")}</p>
              <button type="button" onClick={() => layouts.refetch()} className="mt-2 inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-xs hover:bg-accent/40">
                <RefreshCw className="w-3 h-3" />{text("saved.retry")}
              </button>
            </div>
          ) : (layouts.data ?? []).length === 0 ? (
            <p className="px-3 py-4 text-sm text-muted-foreground">{text("saved.empty")}</p>
          ) : (
            <ul>
              {(layouts.data ?? []).map((l) => (
                <li key={l.id} className="flex items-center gap-1 px-1.5 py-1 hover:bg-accent/20" data-testid="saved-layout">
                  <button
                    type="button"
                    onClick={() => { onOpen(l); setOpen(false); toast.success(text("saved.opened", { name: l.name })); }}
                    className="min-w-0 flex-1 rounded px-1.5 py-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={text("saved.open", { name: l.name })}
                  >
                    <span className="block truncate text-sm text-foreground">{l.name}</span>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span>{text("saved.summary", { layout: layoutLabel(l.layout), n: openIds(l.tiles).length })}</span>
                      {l.shared && (
                        <span className="inline-flex min-w-0 items-center gap-1 text-primary">
                          <Users className="w-3 h-3 flex-shrink-0" />
                          <span className="truncate">{l.mine || !l.owner ? text("saved.shared") : text("saved.sharedBy", { name: l.owner })}</span>
                        </span>
                      )}
                    </span>
                  </button>
                  {l.mine && (
                    <button type="button" disabled={busy || !savable} onClick={() => store({ id: l.id, name: l.name, shared: l.shared })} className={icon}
                      aria-label={text("saved.update", { name: l.name })} title={text("saved.update", { name: l.name })}>
                      <RefreshCw className="w-4 h-4" />
                    </button>
                  )}
                  {(l.mine || canShare) && (
                    <button type="button" disabled={busy} onClick={() => del(l)}
                      className={confirming === l.id ? "rounded bg-destructive px-2 py-1 text-xs text-destructive-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" : icon}
                      aria-label={text("saved.delete", { name: l.name })} title={text("saved.delete", { name: l.name })}>
                      {confirming === l.id ? text("saved.deleteConfirm") : <Trash2 className="w-4 h-4" />}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <form
          className="space-y-2 p-3"
          onSubmit={(e) => { e.preventDefault(); if (name.trim() && savable) store({ name: name.trim(), shared: canShare && share }); }}
        >
          <label className="block text-xs font-medium text-foreground" htmlFor="saved-layout-name">{text("saved.saveAs")}</label>
          <div className="flex gap-2">
            <input
              id="saved-layout-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              placeholder={text("saved.name")}
              className="h-9 min-w-0 flex-1 rounded border border-border/60 bg-background px-2 text-sm outline-none focus:border-primary/60"
            />
            <button type="submit" disabled={!name.trim() || !savable || busy}
              className="inline-flex h-9 items-center gap-1.5 rounded bg-primary px-3 text-sm text-primary-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {save.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}{text("saved.save")}
            </button>
          </div>
          {canShare && (
            <label className="flex items-center gap-2 text-xs text-foreground">
              <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} className="h-4 w-4 accent-[hsl(var(--primary))]" />
              {text("saved.share")}
            </label>
          )}
          {!savable && <p className="text-xs text-muted-foreground">{text("saved.cannotSave")}</p>}
        </form>
      </PopoverContent>
    </Popover>
  );
}
