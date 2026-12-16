import { NavLink, useLocation } from "react-router-dom";
import { useEffect } from "react";
import { useI18n } from "@/contexts/I18nContext";
import { BrandLogo } from "@/components/BrandLogo";
import { useAuth } from "@/contexts/AuthContext";
import { useSidebarCollapsed } from "@/hooks/useSidebarCollapsed";
import { useMenuVisibility } from "@/hooks/useMenuVisibility";
import { supabase } from "@/integrations/supabase/client";
import {
  LayoutDashboard, Camera, UserPlus, ShieldCheck, Clock, Settings,
  ChevronLeft, ChevronRight, Key, Server,
  Building2, Activity, FileText, Sliders, Workflow, Box, FlaskConical,
  Database, ClipboardCheck, Users, Menu, Bell, Eye,
} from "lucide-react";
import type { Permission } from "@/contexts/AuthContext";
import { SUPABASE_ANON_KEY, functionUrl } from "@/lib/backend";
import { isOfflineMode } from "@/lib/offlineMode";
import { DevicesTree } from "@/components/edge/DevicesTree";

interface NavItem {
  titleKey: string;
  path: string;
  icon: React.ElementType;
  permission?: Permission;
  menuKey: string;
}

const coreNav: NavItem[] = [
  { titleKey: "nav.dashboard", path: "/", icon: LayoutDashboard, permission: "view_dashboard", menuKey: "dashboard" },
  { titleKey: "nav.cameras", path: "/cameras", icon: Camera, permission: "view_cameras", menuKey: "cameras" },
  { titleKey: "nav.enrollment", path: "/enrollment", icon: UserPlus, permission: "view_enrollment", menuKey: "enrollment" },
  { titleKey: "nav.verification", path: "/verification", icon: ShieldCheck, menuKey: "verification" },
  { titleKey: "nav.eventHistory", path: "/events", icon: Clock, permission: "view_events", menuKey: "events" },
  { titleKey: "nav.watchlist", path: "/watchlist", icon: Eye, permission: "view_events", menuKey: "watchlist" },
  { titleKey: "nav.gateway", path: "/gateway", icon: Server, permission: "manage_settings", menuKey: "gateway" },
  { titleKey: "nav.integrations", path: "/integrations", icon: Key, permission: "manage_integrations", menuKey: "integrations" },
  { titleKey: "nav.alerts", path: "/settings/alerts", icon: Bell, permission: "manage_settings", menuKey: "alerts" },
  { titleKey: "nav.settings", path: "/settings", icon: Settings, permission: "manage_settings", menuKey: "settings" },
];

const newNav: NavItem[] = [
  { titleKey: "nav.userManagement", path: "/users", icon: Users, permission: "manage_users", menuKey: "users" },
];

const pipelineNav: NavItem[] = [
  { titleKey: "nav.pipelineConfig", path: "/pipeline", icon: Workflow, permission: "manage_settings", menuKey: "pipeline" },
  { titleKey: "nav.models", path: "/models", icon: Box, permission: "manage_settings", menuKey: "models" },
  { titleKey: "nav.evaluation", path: "/evaluation", icon: FlaskConical, permission: "manage_settings", menuKey: "evaluation" },
  { titleKey: "nav.index", path: "/index", icon: Database, permission: "manage_settings", menuKey: "index" },
  { titleKey: "nav.pipelineAudit", path: "/pipeline-audit", icon: ClipboardCheck, permission: "view_events", menuKey: "pipeline-audit" },
];

const adminNav: NavItem[] = [
  { titleKey: "nav.tenants", path: "/admin/tenants", icon: Building2, permission: "admin_tenants", menuKey: "admin-tenants" },
  { titleKey: "nav.platformHealth", path: "/admin/health", icon: Activity, permission: "admin_platform", menuKey: "admin-health" },
  { titleKey: "nav.auditLogs", path: "/admin/audit", icon: FileText, permission: "admin_platform", menuKey: "admin-audit" },
  { titleKey: "nav.systemDesign", path: "/admin/system", icon: Server, permission: "admin_platform", menuKey: "admin-system" },
  { titleKey: "nav.platformSettings", path: "/admin/settings", icon: Sliders, permission: "admin_platform", menuKey: "admin-settings" },
  { titleKey: "nav.menuConfig", path: "/admin/menu", icon: Menu, permission: "admin_platform", menuKey: "admin-menu" },
];

const TRIAL_ALLOWED_KEYS = new Set([
  "dashboard", "enrollment", "verification", "events", "settings",
]);

export function AppSidebar() {
  const { collapsed, toggle, width } = useSidebarCollapsed();
  const location = useLocation();
  const { hasPermission, isTrial } = useAuth();
  const { t } = useI18n();
  const { isMenuItemVisible } = useMenuVisibility();

  // Cleanup trial data on page unload
  useEffect(() => {
    if (!isTrial) return;

    const handleUnload = () => {
      // Use sendBeacon for reliable delivery on page close
      const token = sessionStorage.getItem("ayonix_trial_token");
      if (token) {
        const url = functionUrl("trial-cleanup");
        const body = JSON.stringify({ action: "mark_expired" });
        const blob = new Blob([body], { type: "application/json" });
        // sendBeacon doesn't support custom headers well, so use fetch with keepalive
        fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${token}`,
            "apikey": SUPABASE_ANON_KEY,
          },
          body,
          keepalive: true,
        }).catch(() => {});
      }
    };

    window.addEventListener("beforeunload", handleUnload);
    return () => window.removeEventListener("beforeunload", handleUnload);
  }, [isTrial]);

  const renderNav = (items: NavItem[], labelKey?: string) => {
    const visible = items.filter((i) => {
      if (isTrial && !TRIAL_ALLOWED_KEYS.has(i.menuKey)) return false;
      if (i.permission && !hasPermission(i.permission)) return false;
      if (!isMenuItemVisible(i.menuKey)) return false;
      return true;
    });
    if (visible.length === 0) return null;

    return (
      <div className="space-y-1">
        {labelKey && !collapsed && (
          <p className="px-4 py-2 text-10 text-muted-foreground tracking-[0.2em] uppercase">{t(labelKey)}</p>
        )}
        {labelKey && collapsed && <div className="border-t border-sidebar-border mx-3 my-2" />}
        {visible.map((item) => {
          const isActive = item.path === "/" ? location.pathname === "/" : location.pathname.startsWith(item.path);
          const title = t(item.titleKey);
          return (
            <NavLink
              key={item.path}
              to={item.path}
              className={`nav-item ${isActive ? "nav-item-active" : ""} ${collapsed ? "justify-center px-2" : ""}`}
              title={collapsed ? title : undefined}
            >
              <item.icon className="w-[18px] h-[18px] flex-shrink-0" strokeWidth={1.5} />
              {!collapsed && <span className="font-body text-13">{title}</span>}
            </NavLink>
          );
        })}
      </div>
    );
  };

  const { dir } = useI18n();

  return (
    <aside
      style={{ width: `${width}px`, [dir === "rtl" ? "right" : "left"]: 0 }}
      className="fixed top-0 h-screen bg-sidebar border-e border-sidebar-border flex flex-col z-50 transition-all duration-300 ease-in-out"
    >
      <div className={`flex items-center gap-3 h-14 border-b border-sidebar-border ${collapsed ? "justify-center px-2" : "px-5"}`}>
        <BrandLogo size={28} />
        {!collapsed && <span className="font-display text-lg tracking-widest text-foreground uppercase">Ayonix</span>}
      </div>
      <nav className="flex-1 py-4 px-2 space-y-1 overflow-y-auto">
        {renderNav(coreNav, "nav.core")}
        {/* The server, its edge devices and their cameras, as in a VMS. */}
        {!collapsed && !isTrial && !isOfflineMode && hasPermission("view_cameras") && isMenuItemVisible("devices") && (
          <DevicesTree canManage={hasPermission("manage_settings")} />
        )}
        {renderNav(newNav, "nav.new")}
        {renderNav(pipelineNav, "nav.pipeline")}
        {renderNav(adminNav, "nav.platform")}
      </nav>
      <button onClick={toggle} className="flex items-center justify-center h-12 border-t border-sidebar-border text-muted-foreground hover:text-foreground transition-colors">
        {collapsed ? <ChevronRight className="w-4 h-4" strokeWidth={1.5} /> : <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />}
      </button>
    </aside>
  );
}
