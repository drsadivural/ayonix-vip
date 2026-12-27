import { useState, useRef, useEffect, lazy, Suspense } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useNavigate } from "react-router-dom";
import { useI18n } from "@/contexts/I18nContext";
import { LogOut, User, Settings, UserCircle, KeyRound, Menu, ShieldCheck } from "lucide-react";
import { useMobileNav } from "@/hooks/useMobileNav";
import { ChangePasswordDialog } from "@/components/ChangePasswordDialog";
import { ThemeToggle } from "@/components/ThemeToggle";
import { MatchAlertsBell } from "@/components/MatchAlertsBell";

// Loaded after the page: the bell's own text in five languages is not part
// of the first download.
const NotificationBell = lazy(() => import("@/components/NotificationBell").then((m) => ({ default: m.NotificationBell })));

export function TopBar() {
  const { user, currentRole, logout } = useAuth();
  const navigate = useNavigate();
  const { t } = useI18n();
  const mobileNav = useMobileNav();
  const [open, setOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <header className="h-14 border-b border-border/50 bg-surface flex items-center justify-between md:justify-end px-4 md:px-8 sticky top-0 z-40">
      <button onClick={mobileNav.show} aria-label={t("nav.openMenu")} className="md:hidden -ms-2 p-2 text-muted-foreground hover:text-foreground">
        <Menu className="w-5 h-5" strokeWidth={1.5} />
      </button>
      <div className="flex items-center gap-4 md:gap-6">
        <MatchAlertsBell />
        <Suspense fallback={null}><NotificationBell /></Suspense>
        <ThemeToggle />
        <span className="hidden sm:inline text-10 text-muted-foreground tracking-widest uppercase">{currentRole.replace("_", " ")}</span>

        <div className="relative" ref={ref}>
          <button
            onClick={() => setOpen(!open)}
            className="flex items-center gap-2 hover:opacity-80 transition-opacity"
          >
            <div className="w-7 h-7 rounded-full bg-accent flex items-center justify-center">
              <User className="w-3.5 h-3.5 text-muted-foreground" strokeWidth={1.5} />
            </div>
            <span className="hidden sm:inline text-xs text-foreground">{user?.fullName || user?.email || ""}</span>
          </button>

          {open && (
            <div className="absolute end-0 top-full mt-2 w-48 rounded-lg border border-border bg-card shadow-lg z-50">
              <div className="px-4 py-3 border-b border-border">
                <p className="text-xs font-medium text-foreground truncate">{user?.fullName || t("common.name")}</p>
                <p className="text-10 text-muted-foreground truncate">{user?.email}</p>
              </div>
              <ul className="py-1">
                <li>
                  <button
                    onClick={() => { setOpen(false); navigate("/settings"); }}
                    className="w-full flex items-center gap-2 px-4 py-2 text-xs text-foreground hover:bg-accent/50 transition-colors"
                  >
                    <UserCircle className="w-3.5 h-3.5" strokeWidth={1.5} />
                    {t("topbar.profile")}
                  </button>
                </li>
                <li>
                  <button
                    onClick={() => { setOpen(false); navigate("/settings"); }}
                    className="w-full flex items-center gap-2 px-4 py-2 text-xs text-foreground hover:bg-accent/50 transition-colors"
                  >
                    <Settings className="w-3.5 h-3.5" strokeWidth={1.5} />
                    {t("nav.settings")}
                  </button>
                </li>
                <li>
                  <button
                    onClick={() => { setOpen(false); setPasswordOpen(true); }}
                    className="w-full flex items-center gap-2 px-4 py-2 text-xs text-foreground hover:bg-accent/50 transition-colors"
                  >
                    <KeyRound className="w-3.5 h-3.5" strokeWidth={1.5} />
                    {t("topbar.changePassword")}
                  </button>
                </li>
                <li>
                  <button
                    onClick={() => { setOpen(false); navigate("/account/security"); }}
                    className="w-full flex items-center gap-2 px-4 py-2 text-xs text-foreground hover:bg-accent/50 transition-colors"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
                    {t("topbar.signInSecurity")}
                  </button>
                </li>
                <li className="border-t border-border">
                  <button
                    onClick={() => { setOpen(false); logout(); }}
                    className="w-full flex items-center gap-2 px-4 py-2 text-xs text-destructive hover:bg-accent/50 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" strokeWidth={1.5} />
                    {t("auth.logout")}
                  </button>
                </li>
              </ul>
            </div>
          )}
        </div>
      </div>
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
    </header>
  );
}
