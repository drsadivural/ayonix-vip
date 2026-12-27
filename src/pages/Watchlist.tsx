import { useState } from "react";
import { Eye, Mail, Globe, MessageSquare, Pencil, Trash2, Clock, Loader2, FileText, PauseCircle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useWatchlist, useRemoveWatchlistItem, type WatchlistItem } from "@/hooks/useWatchlist";
import WatchlistDialog from "@/components/watchlist/WatchlistDialog";
import AlertLogsDrawer from "@/components/watchlist/AlertLogsDrawer";
import { DateRangeFilter } from "@/components/dates/DateRangeFilter";
import { useDateRangeParam } from "@/hooks/useDateRangeParam";
import { isWithin } from "@/lib/dateRange";
import { useI18n } from "@/contexts/I18nContext";
import { toast } from "sonner";
import NamedLists from "@/components/people/NamedLists";
import { usePeopleText } from "@/components/people/strings";

const channelIcon: Record<string, any> = { email: Mail, http: Globe, whatsapp: MessageSquare };

export default function WatchlistPage() {
  const { t } = useI18n();
  const people = usePeopleText();
  const [view, setView] = useState<"people" | "lists">("people");
  const { data: items = [], isLoading } = useWatchlist();
  const { range, bounds, setRange } = useDateRangeParam();
  // Added in the chosen days, or alerted in them.
  const shown = bounds ? items.filter((i) => isWithin(i.created_at, bounds) || isWithin(i.last_alert_sent_at, bounds)) : items;
  const remove = useRemoveWatchlistItem();
  const [editing, setEditing] = useState<WatchlistItem | null>(null);
  const [logsFor, setLogsFor] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  async function confirmRemove() {
    if (!removingId) return;
    try { await remove.mutateAsync(removingId); toast.success("Removed from watchlist"); }
    catch (e: any) { toast.error(e?.message || "Failed"); }
    finally { setRemovingId(null); }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl tracking-tight">Watchlist</h1>
          <p className="text-sm text-muted-foreground mt-1">Per-person alert rules with independent channels and cooldowns.</p>
        </div>
        {view === "people" && items.length > 0 && <DateRangeFilter value={range} onChange={setRange} label={t("dates.addedOrAlerted")} />}
      </div>

      <div role="tablist" className="flex gap-1 border-b border-border">
        {(["people", "lists"] as const).map((k) => (
          <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}
            className={`px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${view === k ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {people(k === "people" ? "lists.tabPeople" : "lists.tabLists")}
          </button>
        ))}
      </div>

      {view === "lists" ? (
        <NamedLists />
      ) : isLoading ? (
        <div className="flex items-center gap-2 text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
      ) : items.length === 0 ? (
        <div className="border border-dashed border-border rounded-lg p-12 text-center">
          <Eye className="w-10 h-10 mx-auto mb-3 text-muted-foreground" />
          <p className="text-muted-foreground">No watched persons yet. Go to <span className="text-foreground">Enrollment</span> and click "Watch" on a person to start.</p>
        </div>
      ) : shown.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("dates.none")}</p>
      ) : (
        <div className="border border-border rounded-lg overflow-hidden bg-card/30">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/30 text-xs uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 text-left">Person</th>
                  <th className="px-4 py-3 text-left">Person ID</th>
                  <th className="px-4 py-3 text-left">Enrollment</th>
                  <th className="px-4 py-3 text-left">Status</th>
                  <th className="px-4 py-3 text-left">Channels</th>
                  <th className="px-4 py-3 text-left">Cooldown</th>
                  <th className="px-4 py-3 text-left">Last alert</th>
                  <th className="px-4 py-3 text-left">Created</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((item) => (
                  <tr key={item.id} className="border-t border-border/40 hover:bg-muted/20">
                    <td className="px-4 py-3 font-medium">{item.person?.display_name || "—"} {item.person?.surname}</td>
                    <td className="px-4 py-3 text-xs text-muted-foreground font-mono">{item.person_id.slice(0, 8)}…</td>
                    <td className="px-4 py-3 text-xs text-muted-foreground font-mono">{item.enrollment_id ? `${item.enrollment_id.slice(0, 8)}…` : "—"}</td>
                    <td className="px-4 py-3">
                      {item.status === "active"
                        ? <Badge variant="default" className="gap-1"><CheckCircle2 className="w-3 h-3" />Active</Badge>
                        : <Badge variant="secondary" className="gap-1"><PauseCircle className="w-3 h-3" />Paused</Badge>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        {item.channels.filter((c) => c.enabled).map((c) => {
                          const Icon = channelIcon[c.type];
                          return <Icon key={c.type} className="w-4 h-4 text-primary" />;
                        })}
                        {!item.channels.some((c) => c.enabled) && <span className="text-xs text-muted-foreground">none</span>}
                      </div>
                    </td>
                    <td className="px-4 py-3"><Clock className="w-3 h-3 inline mr-1 text-muted-foreground" />{item.cooldown_seconds}s</td>
                    <td className="px-4 py-3 text-xs">{item.last_alert_sent_at ? new Date(item.last_alert_sent_at).toLocaleString() : "—"}</td>
                    <td className="px-4 py-3 text-xs">{new Date(item.created_at).toLocaleDateString()}</td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setLogsFor(item.id)} title="View logs"><FileText className="w-4 h-4" /></Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(item)} title="Edit"><Pencil className="w-4 h-4" /></Button>
                        <Button size="sm" variant="ghost" onClick={() => setRemovingId(item.id)} title="Remove"><Trash2 className="w-4 h-4 text-destructive" /></Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {editing && (
        <WatchlistDialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}
          existing={editing} personId={editing.person_id} personName={editing.person?.display_name} enrollmentId={editing.enrollment_id} />
      )}

      <AlertLogsDrawer open={!!logsFor} onOpenChange={(o) => !o && setLogsFor(null)} itemId={logsFor} />

      <AlertDialog open={!!removingId} onOpenChange={(o) => !o && setRemovingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove from watchlist?</AlertDialogTitle>
            <AlertDialogDescription>Alert channels and logs for this item will also be deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmRemove}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
