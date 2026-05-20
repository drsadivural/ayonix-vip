import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useWatchlistLogs } from "@/hooks/useWatchlist";
import { Badge } from "@/components/ui/badge";
import { Loader2 } from "lucide-react";

interface Props { open: boolean; onOpenChange: (o: boolean) => void; itemId: string | null; }

export default function AlertLogsDrawer({ open, onOpenChange, itemId }: Props) {
  const { data: logs, isLoading } = useWatchlistLogs(open ? itemId : null);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-[500px] sm:max-w-[500px] overflow-y-auto">
        <SheetHeader><SheetTitle>Alert logs</SheetTitle></SheetHeader>
        <div className="mt-4 space-y-2">
          {isLoading && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>}
          {!isLoading && (!logs || !logs.length) && <p className="text-sm text-muted-foreground">No alerts dispatched yet.</p>}
          {(logs || []).map((l) => (
            <div key={l.id} className="border border-border rounded p-3 text-xs space-y-1">
              <div className="flex items-center justify-between">
                <Badge variant={l.status === "success" ? "default" : "destructive"}>{l.channel_type} · {l.status}</Badge>
                <span className="text-muted-foreground">{new Date(l.created_at).toLocaleString()}</span>
              </div>
              {l.error_message && <p className="text-destructive">{l.error_message}</p>}
              {l.response_payload?.status && <p>HTTP {l.response_payload.status}</p>}
              {l.response_payload?.body && <pre className="bg-muted p-2 rounded overflow-x-auto whitespace-pre-wrap break-all max-h-32">{String(l.response_payload.body).slice(0, 500)}</pre>}
            </div>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}
