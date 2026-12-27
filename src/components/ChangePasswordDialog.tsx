/**
 * Changing one's own password, from the account menu: the current one first
 * (checked by signing in with it again), then the new one twice. For a server
 * that sends no mail, the only way besides an administrator setting it.
 */
import { useEffect, useState } from "react";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { checkPassword } from "@/lib/checkPassword";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";

export const MIN_PASSWORD = 8;

export function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setCurrent("");
      setNext("");
      setAgain("");
      setShow(false);
      setError(null);
    }
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next.length < MIN_PASSWORD) return setError(t("password.tooShort"));
    if (next !== again) return setError(t("password.mismatch"));
    if (next === current) return setError(t("password.same"));
    if (!user?.email) return setError(t("password.wrongCurrent"));
    setBusy(true);
    try {
      const signInError = await checkPassword(user.email, current);
      if (signInError) {
        setError(/invalid login credentials/i.test(signInError.message) ? t("password.wrongCurrent") : signInError.message);
        return;
      }
      const { error: updateError } = await supabase.auth.updateUser({ password: next });
      if (updateError) {
        const same = (updateError as { code?: string }).code === "same_password" || /different from the old/i.test(updateError.message);
        setError(same ? t("password.same") : updateError.message);
        return;
      }
      toast.success(t("password.done"));
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string, value: string, set: (v: string) => void, autoComplete: string) => (
    <label className="block space-y-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <input
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => { set(e.target.value); setError(null); }}
        autoComplete={autoComplete}
        required
        disabled={busy}
        className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:border-primary/50 focus:outline-none"
      />
    </label>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t("password.title")}</DialogTitle>
            <DialogDescription>{t("password.intro")}</DialogDescription>
          </DialogHeader>
          {field(t("password.current"), current, setCurrent, "current-password")}
          {field(t("password.new"), next, setNext, "new-password")}
          {field(t("password.confirm"), again, setAgain, "new-password")}
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">{t("password.rules")}</p>
            <button type="button" onClick={() => setShow(!show)} className="flex items-center gap-1 text-xs text-primary hover:underline">
              {show ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              {t("password.show")}
            </button>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="gap-2 sm:gap-2">
            <button type="button" onClick={() => onOpenChange(false)} disabled={busy}
              className="px-4 py-2 text-sm border border-border rounded hover:bg-accent disabled:opacity-50">
              {t("common.cancel")}
            </button>
            <button type="submit" disabled={busy || !current || !next || !again}
              className="flex items-center gap-2 px-4 py-2 text-sm rounded bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50">
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              {t("password.save")}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
