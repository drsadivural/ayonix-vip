import { AppSidebar } from "./AppSidebar";
import { TopBar } from "./TopBar";
import { useSidebarCollapsed } from "@/hooks/useSidebarCollapsed";
import { useI18n } from "@/contexts/I18nContext";
import { MatchAlertsProvider } from "@/contexts/MatchAlertsContext";
import { useIsMobile } from "@/hooks/use-mobile";

export function AppLayout({ children }: { children: React.ReactNode }) {
  const { width: sidebarWidth } = useSidebarCollapsed();
  // On a small screen the menu is a drawer over the page and takes no room.
  const width = useIsMobile() ? 0 : sidebarWidth;
  const { dir } = useI18n();

  return (
    // Match alerts run wherever the app shell does: every signed-in page.
    <MatchAlertsProvider>
      <div className="min-h-screen flex w-full bg-background">
        <AppSidebar />
        <div
          className="flex-1 min-w-0 transition-all duration-300 min-h-screen flex flex-col"
          style={dir === "rtl" ? { marginRight: `${width}px` } : { marginLeft: `${width}px` }}
        >
          <TopBar />
          <main className="flex-1 p-4 md:p-8 max-w-[1600px] w-full">{children}</main>
        </div>
      </div>
    </MatchAlertsProvider>
  );
}
