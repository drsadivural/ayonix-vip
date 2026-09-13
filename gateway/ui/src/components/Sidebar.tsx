import { NavLink } from "react-router-dom";
import {
  LayoutDashboard,
  Search,
  PlusCircle,
  MonitorPlay,
  Camera,
  Settings,
  FileText,
} from "lucide-react";
import ThemeToggle from "./ThemeToggle";

const links = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard },
  { to: "/discover", label: "Camera Discovery", icon: Search },
  { to: "/add", label: "Add Camera", icon: PlusCircle },
  { to: "/test", label: "Test Camera", icon: MonitorPlay },
  { to: "/cameras", label: "Cameras", icon: Camera },
  { to: "/settings", label: "Settings", icon: Settings },
  { to: "/logs", label: "Logs", icon: FileText },
];

export default function Sidebar() {
  return (
    <aside className="w-56 h-screen flex flex-col border-r border-border/50 bg-[hsl(var(--sidebar-background))] fixed left-0 top-0">
      {/* Brand */}
      <div className="px-5 py-6 border-b border-border/30 flex items-center gap-3">
        <img
          src="/ayonix-logo.png"
          width={32}
          height={32}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="flex-shrink-0 select-none object-contain"
        />
        <div className="min-w-0">
          <h2 className="font-display text-xl tracking-wider text-foreground">
            Ayonix
          </h2>
          <p className="text-[10px] tracking-[0.25em] uppercase text-muted-foreground mt-0.5">
            Camera Gateway
          </p>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        {links.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === "/"}
            className={({ isActive }) =>
              `nav-item ${isActive ? "nav-item-active" : ""}`
            }
          >
            <Icon className="w-4 h-4" strokeWidth={1.5} />
            {label}
          </NavLink>
        ))}
      </nav>

      {/* Footer */}
      <div className="px-3 py-3 border-t border-border/30 space-y-2">
        <ThemeToggle />
        <p className="text-[10px] text-muted-foreground px-2">v1.0.82</p>
      </div>
    </aside>
  );
}
