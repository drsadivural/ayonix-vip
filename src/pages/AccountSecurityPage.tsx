/** One's own second step at sign-in: see, add and remove authenticators. Open to everyone who signs in. */
import { useState } from "react";
import { ShieldAlert, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EnrolForm } from "@/components/security/SecondStep";
import { message, useAuthenticators } from "@/components/security/data";
import { useSecurityText } from "@/components/security/strings";
import { supabase } from "@/integrations/supabase/client";
import { isOfflineMode } from "@/lib/offlineMode";

export default function AccountSecurityPage() {
  const { text, locale } = useSecurityText();
  const qc = useQueryClient();
  const { data: list, error, isLoading } = useAuthenticators();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const on = !!list?.length;

  const remove = async (id: string, name: string) => {
    if (!window.confirm(text("account.removeAsk", { name }))) return;
    setBusy(true);
    const { error: failed } = await supabase.auth.mfa.unenroll({ factorId: id });
    if (failed) {
      setBusy(false);
      toast.error(text("failed", { error: failed.message }));
      return;
    }
    toast.success(text("account.removed"));
    // The last one gone: the session steps down, and the company may ask for a new one.
    if (list!.length === 1) {
      await supabase.auth.refreshSession();
      window.location.reload();
      return;
    }
    setBusy(false);
    void qc.invalidateQueries({ queryKey: ["authenticators"] });
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header>
        <h1 className="text-3xl font-display text-foreground">{text("account.title")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{text("account.subtitle")}</p>
      </header>
      {isOfflineMode ? <p className="text-sm text-muted-foreground">{text("account.offline")}</p>
        : isLoading ? <p role="status" className="text-sm text-muted-foreground">{text("loading")}</p>
        : error ? <p role="alert" className="text-sm text-destructive">{text("loadError", { error: message(error) })}</p>
        : (
          <section className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm" data-testid="authenticators">
            <div className="flex items-center gap-3 border-b border-border/70 px-6 py-4">
              {on ? <ShieldCheck className="h-6 w-6 shrink-0 text-success" strokeWidth={1.75} aria-hidden /> : <ShieldAlert className="h-6 w-6 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />}
              <p className="text-base text-foreground">{text(on ? "account.on" : "account.none")}</p>
            </div>
            <ul className="divide-y divide-border/70">
              {list!.map((f) => (
                <li key={f.id} className="flex items-center gap-4 px-6 py-3">
                  <Smartphone className="h-5 w-5 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{f.name}</span>
                    <span className="block text-xs text-muted-foreground">{text("account.added", { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(f.created_at)) })}</span>
                  </span>
                  <button type="button" disabled={busy} onClick={() => void remove(f.id, f.name)} aria-label={`${text("account.remove")}: ${f.name}`} title={text("account.remove")}
                    className="rounded p-2.5 text-muted-foreground hover:bg-accent hover:text-destructive disabled:opacity-50"><Trash2 className="h-4 w-4" aria-hidden /></button>
                </li>
              ))}
            </ul>
            <div className="space-y-3 border-t border-border/70 px-6 py-4">
              {list!.length === 1 && <p className="text-sm text-muted-foreground">{text("account.two")}</p>}
              <button type="button" onClick={() => setAdding(true)} className="h-10 rounded bg-primary px-4 text-sm text-primary-foreground hover:bg-primary/90">{text("account.add")}</button>
            </div>
          </section>
        )}
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="max-h-[92vh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{text("account.add")}</DialogTitle>
            <DialogDescription>{text("account.subtitle")}</DialogDescription>
          </DialogHeader>
          <EnrolForm onDone={() => { setAdding(false); toast.success(text("enrol.done")); void qc.invalidateQueries({ queryKey: ["authenticators"] }); }} />
        </DialogContent>
      </Dialog>
    </div>
  );
}
