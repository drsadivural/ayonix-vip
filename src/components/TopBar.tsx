import { useAuth } from "@/contexts/AuthContext";
import { LogOut, User } from "lucide-react";

export function TopBar() {
  const { user, currentRole, logout } = useAuth();

  return (
    <header className="h-14 border-b border-border/50 bg-surface flex items-center justify-end px-8 sticky top-0 z-40">
      <div className="flex items-center gap-6">
        <span className="text-[10px] text-muted-foreground tracking-widest uppercase">{currentRole}</span>
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-full bg-accent flex items-center justify-center">
            <User className="w-3.5 h-3.5 text-muted-foreground" strokeWidth={1.5} />
          </div>
          <span className="text-xs text-foreground">{user?.fullName || user?.email || ""}</span>
        </div>
        <button onClick={logout} className="text-muted-foreground hover:text-foreground transition-colors">
          <LogOut className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>
    </header>
  );
}
