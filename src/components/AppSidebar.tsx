import { NavLink, useLocation } from "react-router-dom";
import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import {
  LayoutDashboard, Camera, UserPlus, ShieldCheck, Clock, Settings,
  ChevronLeft, ChevronRight, Scan, CreditCard, Key, Server,
  Building2, Activity, FileText, Sliders, Workflow, Box, FlaskConical,
  Database, ClipboardCheck,
} from "lucide-react";
import type { Permission } from "@/types/tenant";

interface NavItem {
  title: string;
  path: string;
  icon: React.ElementType;
  permission?: Permission;
}

const mainNav: NavItem[] = [
  { title: "Dashboard", path: "/", icon: LayoutDashboard, permission: "view_dashboard" },
  { title: "Cameras", path: "/cameras", icon: Camera, permission: "view_cameras" },
  { title: "Enrollment", path: "/enrollment", icon: UserPlus, permission: "view_enrollment" },
  { title: "Verification", path: "/verification", icon: ShieldCheck, permission: "run_verification" },
  { title: "Event History", path: "/events", icon: Clock, permission: "view_events" },
  { title: "Billing", path: "/billing", icon: CreditCard, permission: "manage_billing" },
  { title: "Integrations", path: "/integrations", icon: Key, permission: "manage_integrations" },
  { title: "Settings", path: "/settings", icon: Settings, permission: "manage_settings" },
];

const pipelineNav: NavItem[] = [
  { title: "Pipeline Config", path: "/pipeline", icon: Workflow, permission: "manage_settings" },
  { title: "Models", path: "/models", icon: Box, permission: "manage_settings" },
  { title: "Evaluation", path: "/evaluation", icon: FlaskConical, permission: "manage_settings" },
  { title: "Index", path: "/index", icon: Database, permission: "manage_settings" },
  { title: "Pipeline Audit", path: "/pipeline-audit", icon: ClipboardCheck, permission: "view_events" },
];

const adminNav: NavItem[] = [
  { title: "Tenants", path: "/admin/tenants", icon: Building2, permission: "admin_tenants" },
  { title: "Platform Health", path: "/admin/health", icon: Activity, permission: "admin_platform" },
  { title: "Audit Logs", path: "/admin/audit", icon: FileText, permission: "admin_platform" },
  { title: "System Design", path: "/admin/system", icon: Server, permission: "admin_platform" },
  { title: "Platform Settings", path: "/admin/settings", icon: Sliders, permission: "admin_platform" },
];

export function AppSidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const location = useLocation();
  const { hasPermission } = useAuth();

  const renderNav = (items: NavItem[], label?: string) => {
    const visible = items.filter((i) => !i.permission || hasPermission(i.permission));
    if (visible.length === 0) return null;

    return (
      <div className="space-y-1">
        {label && !collapsed && (
          <p className="px-4 py-2 text-[10px] text-muted-foreground tracking-[0.2em] uppercase">{label}</p>
        )}
        {label && collapsed && <div className="border-t border-sidebar-border mx-3 my-2" />}
        {visible.map((item) => {
          const isActive = item.path === "/" ? location.pathname === "/" : location.pathname.startsWith(item.path);
          return (
            <NavLink
              key={item.path}
              to={item.path}
              className={`nav-item ${isActive ? "nav-item-active" : ""}`}
              title={collapsed ? item.title : undefined}
            >
              <item.icon className="w-[18px] h-[18px] flex-shrink-0" strokeWidth={1.5} />
              {!collapsed && <span className="font-body text-[13px]">{item.title}</span>}
            </NavLink>
          );
        })}
      </div>
    );
  };

  return (
    <aside
      className={`fixed left-0 top-0 h-screen bg-sidebar border-r border-sidebar-border flex flex-col z-50 transition-all duration-500 ease-in-out ${
        collapsed ? "w-[68px]" : "w-[240px]"
      }`}
    >
      <div className="flex items-center gap-3 px-5 h-14 border-b border-sidebar-border">
        <Scan className="w-6 h-6 text-primary flex-shrink-0" />
        {!collapsed && (
          <span className="font-display text-lg tracking-widest text-foreground uppercase">Sentinel</span>
        )}
      </div>

      <nav className="flex-1 py-4 px-3 space-y-1 overflow-y-auto">
        {renderNav(mainNav)}
        {renderNav(pipelineNav, "Pipeline")}
        {renderNav(adminNav, "Platform")}
      </nav>

      <button
        onClick={() => setCollapsed(!collapsed)}
        className="flex items-center justify-center h-12 border-t border-sidebar-border text-muted-foreground hover:text-foreground transition-colors"
      >
        {collapsed ? <ChevronRight className="w-4 h-4" strokeWidth={1.5} /> : <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />}
      </button>
    </aside>
  );
}
