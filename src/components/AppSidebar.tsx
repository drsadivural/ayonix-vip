import { NavLink, useLocation } from "react-router-dom";
import { useEffect } from "react";
import { useI18n } from "@/contexts/I18nContext";
import { BrandLogo } from "@/components/BrandLogo";
import { useAuth } from "@/contexts/AuthContext";
import { useSidebarCollapsed } from "@/hooks/useSidebarCollapsed";
import { useMenuVisibility } from "@/hooks/useMenuVisibility";
import { useIsMobile } from "@/hooks/use-mobile";
import { useMobileNav } from "@/hooks/useMobileNav";
import { supabase } from "@/integrations/supabase/client";
import {
  LayoutDashboard, Camera, UserPlus, ShieldCheck, Clock, Settings,
  ChevronLeft, ChevronRight, Key, Server, Users, Bell, Eye, CalendarDays,
  Siren, Workflow, MapPinned, ScanSearch, ScrollText, X, Activity, ChartColumn,
} from "lucide-react";
import type { Permission } from "@/contexts/AuthContext";
import { SUPABASE_ANON_KEY, functionUrl } from "@/lib/backend";

interface NavItem {
  titleKey: string;
  path: string;
  icon: React.ElementType;
  permission?: Permission;
  menuKey: string;
}

// Grouped by what a person is doing: watching, following up, setting up,
// administering. Every page that existed keeps its address and its entry.
const monitorNav: NavItem[] = [
  { titleKey: "nav.dashboard", path: "/", icon: LayoutDashboard, permission: "view_dashboard", menuKey: "dashboard" },
  { titleKey: "nav.verification", path: "/verification", icon: ShieldCheck, menuKey: "verification" },
  { titleKey: "nav.alerts", path: "/alerts", icon: Bell, permission: "view_events", menuKey: "alerts" },
  { titleKey: "nav.eventHistory", path: "/events", icon: Clock, permission: "view_events", menuKey: "events" },
  { titleKey: "nav.calendar", path: "/calendar", icon: CalendarDays, permission: "view_events", menuKey: "calendar" },
];

const respondNav: NavItem[] = [
  { titleKey: "nav.incidents", path: "/incidents", icon: Siren, permission: "view_incidents", menuKey: "incidents" },
  { titleKey: "nav.investigation", path: "/investigation", icon: ScanSearch, permission: "biometric_search", menuKey: "investigation" },
  { titleKey: "nav.reports", path: "/reports", icon: ChartColumn, permission: "view_reports", menuKey: "reports" },
];

const manageNav: NavItem[] = [
  { titleKey: "nav.cameras", path: "/cameras", icon: Camera, permission: "view_cameras", menuKey: "cameras" },
  { titleKey: "nav.sites", path: "/sites", icon: MapPinned, permission: "view_cameras", menuKey: "sites" },
  { titleKey: "nav.enrollment", path: "/enrollment", icon: UserPlus, permission: "view_enrollment", menuKey: "enrollment" },
  { titleKey: "nav.watchlist", path: "/watchlist", icon: Eye, permission: "view_events", menuKey: "watchlist" },
  { titleKey: "nav.alertRules", path: "/alert-rules", icon: Workflow, permission: "manage_alert_rules", menuKey: "alert-rules" },
  { titleKey: "nav.fleet", path: "/fleet", icon: Activity, permission: "view_system_health", menuKey: "fleet" },
  { titleKey: "nav.gateway", path: "/gateway", icon: Server, permission: "manage_settings", menuKey: "gateway" },
  { titleKey: "nav.integrations", path: "/integrations", icon: Key, permission: "manage_integrations", menuKey: "integrations" },
];

const adminNav: NavItem[] = [
  { titleKey: "nav.userManagement", path: "/users", icon: Users, permission: "manage_users", menuKey: "users" },
  { titleKey: "nav.auditTrail", path: "/audit", icon: ScrollText, permission: "view_audit", menuKey: "audit" },
  { titleKey: "nav.settings", path: "/settings", icon: Settings, permission: "manage_settings", menuKey: "settings" },
];

// The Pipeline group (pipeline config, models, evaluation, index, pipeline
// audit) and the Platform group (companies, health, audit logs, system
// design, platform settings, menu config) are not in the menu: their pages
// still open by address (/pipeline, /models, /admin/…).

const TRIAL_ALLOWED_KEYS = new Set([
  "dashboard", "enrollment", "verification", "events", "settings",
]);

export function AppSidebar() {
  const { collapsed: collapsedPref, toggle, width: widthPref } = useSidebarCollapsed();
  const location = useLocation();
  // On a small screen the menu is a drawer over the page: full labels, and
  // gone until it is asked for.
  const isMobile = useIsMobile();
  const mobileNav = useMobileNav();
  const collapsed = isMobile ? false : collapsedPref;
  const width = isMobile ? 264 : widthPref;
  const { hide: hideMobileNav } = mobileNav;
  useEffect(() => { hideMobileNav(); }, [location.pathname, hideMobileNav]);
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

  if (isMobile && !mobileNav.open) return null;

  return (
    <>
    {isMobile && (
      <button aria-label={t("nav.closeMenu")} onClick={mobileNav.hide} className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px]" />
    )}
    <aside
      style={{ width: `${width}px`, [dir === "rtl" ? "right" : "left"]: 0 }}
      className="fixed top-0 h-screen bg-sidebar border-e border-sidebar-border flex flex-col z-50 transition-all duration-300 ease-in-out"
    >
      <div className={`flex items-center gap-3 h-14 border-b border-sidebar-border ${collapsed ? "justify-center px-2" : "px-5"}`}>
        <BrandLogo size={28} />
        {!collapsed && <span className="font-display text-lg tracking-widest text-foreground uppercase">Ayonix</span>}
        {isMobile && (
          <button onClick={mobileNav.hide} aria-label={t("nav.closeMenu")} className="ms-auto p-2 text-muted-foreground hover:text-foreground">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        )}
      </div>
      <nav className="flex-1 py-4 px-2 space-y-1 overflow-y-auto">
        {renderNav(monitorNav, "nav.groupMonitor")}
        {renderNav(respondNav, "nav.groupRespond")}
        {renderNav(manageNav, "nav.groupManage")}
        {renderNav(adminNav, "nav.groupAdmin")}
      </nav>
      {!isMobile && (
        <button onClick={toggle} className="flex items-center justify-center h-12 border-t border-sidebar-border text-muted-foreground hover:text-foreground transition-colors">
          {collapsed ? <ChevronRight className="w-4 h-4" strokeWidth={1.5} /> : <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />}
        </button>
      )}
    </aside>
    </>
  );
}
