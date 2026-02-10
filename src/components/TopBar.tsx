import { useState } from "react";
import { useTenant } from "@/contexts/TenantContext";
import { useAuth } from "@/contexts/AuthContext";
import { ChevronDown, Building2, LogOut, User } from "lucide-react";

export function TopBar() {
  const { currentTenant, tenants, switchTenant } = useTenant();
  const { user, currentRole, logout } = useAuth();
  const [open, setOpen] = useState(false);

  const planColors: Record<string, string> = {
    starter: "text-muted-foreground",
    pro: "text-primary",
    business: "text-primary",
    enterprise: "text-primary",
  };

  return (
    <header className="h-14 border-b border-border/50 bg-surface flex items-center justify-between px-8 sticky top-0 z-40">
      {/* Left: Tenant Switcher */}
      <div className="relative">
        <button
          onClick={() => setOpen(!open)}
          className="flex items-center gap-3 hover:opacity-80 transition-opacity"
        >
          <Building2 className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
          <span className="text-sm text-foreground">{currentTenant?.name}</span>
          <span className={`text-[10px] uppercase tracking-widest ${planColors[currentTenant?.plan || "starter"]}`}>
            {currentTenant?.plan}
          </span>
          <ChevronDown className={`w-3 h-3 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} strokeWidth={1.5} />
        </button>

        {open && (
          <div className="absolute top-full left-0 mt-2 w-72 bg-card border border-border rounded shadow-2xl z-50 animate-fade-in">
            <div className="px-4 py-3 border-b border-border/50">
              <p className="text-[10px] text-muted-foreground tracking-widest uppercase">Switch Organization</p>
            </div>
            {tenants.map((t) => (
              <button
                key={t.id}
                onClick={() => { switchTenant(t.id); setOpen(false); }}
                className={`w-full flex items-center justify-between px-4 py-3 hover:bg-accent/30 transition-colors ${
                  currentTenant?.id === t.id ? "bg-accent/20" : ""
                }`}
              >
                <div className="text-left">
                  <p className="text-sm text-foreground">{t.name}</p>
                  <p className="text-[10px] text-muted-foreground">{t.region} · {t.industry}</p>
                </div>
                <span className={`text-[10px] uppercase tracking-widest ${planColors[t.plan]}`}>{t.plan}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Right: User */}
      <div className="flex items-center gap-6">
        <span className="text-[10px] text-muted-foreground tracking-widest uppercase">
          {currentRole.replace("_", " ")}
        </span>
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-full bg-accent flex items-center justify-center">
            <User className="w-3.5 h-3.5 text-muted-foreground" strokeWidth={1.5} />
          </div>
          <span className="text-xs text-foreground">{user?.name}</span>
        </div>
        <button onClick={logout} className="text-muted-foreground hover:text-foreground transition-colors">
          <LogOut className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>
    </header>
  );
}
