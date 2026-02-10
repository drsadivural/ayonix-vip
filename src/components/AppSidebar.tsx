import { useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import {
  LayoutDashboard,
  Camera,
  UserPlus,
  ShieldCheck,
  Clock,
  Settings,
  ChevronLeft,
  ChevronRight,
  Scan,
} from "lucide-react";

const navItems = [
  { title: "Dashboard", path: "/", icon: LayoutDashboard },
  { title: "Cameras", path: "/cameras", icon: Camera },
  { title: "Enrollment", path: "/enrollment", icon: UserPlus },
  { title: "Verification", path: "/verification", icon: ShieldCheck },
  { title: "Event History", path: "/events", icon: Clock },
  { title: "Settings", path: "/settings", icon: Settings },
];

export function AppSidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const location = useLocation();

  return (
    <aside
      className={`fixed left-0 top-0 h-screen bg-sidebar border-r border-sidebar-border flex flex-col z-50 transition-all duration-500 ease-in-out ${
        collapsed ? "w-[68px]" : "w-[240px]"
      }`}
    >
      {/* Logo */}
      <div className="flex items-center gap-3 px-5 h-16 border-b border-sidebar-border">
        <Scan className="w-6 h-6 text-primary flex-shrink-0" />
        {!collapsed && (
          <span className="font-display text-lg tracking-widest text-foreground uppercase">
            Sentinel
          </span>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 py-6 px-3 space-y-1">
        {navItems.map((item) => {
          const isActive =
            item.path === "/"
              ? location.pathname === "/"
              : location.pathname.startsWith(item.path);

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
      </nav>

      {/* Collapse Toggle */}
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="flex items-center justify-center h-12 border-t border-sidebar-border text-muted-foreground hover:text-foreground transition-colors"
      >
        {collapsed ? (
          <ChevronRight className="w-4 h-4" strokeWidth={1.5} />
        ) : (
          <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />
        )}
      </button>
    </aside>
  );
}
