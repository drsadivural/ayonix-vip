import { AppSidebar } from "./AppSidebar";
import { TopBar } from "./TopBar";
import { useSidebarCollapsed } from "@/hooks/useSidebarCollapsed";
import { useI18n } from "@/contexts/I18nContext";

export function AppLayout({ children }: { children: React.ReactNode }) {
  const { width } = useSidebarCollapsed();
  const { dir } = useI18n();

  return (
    <div className="min-h-screen flex w-full bg-background">
      <AppSidebar />
      <div
        className="flex-1 transition-all duration-300 min-h-screen flex flex-col"
        style={dir === "rtl" ? { marginRight: `${width}px` } : { marginLeft: `${width}px` }}
      >
        <TopBar />
        <main className="flex-1 p-8 max-w-[1600px]">{children}</main>
      </div>
    </div>
  );
}
