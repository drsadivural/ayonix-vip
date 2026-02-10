import { AppSidebar } from "./AppSidebar";
import { TopBar } from "./TopBar";

export function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex w-full bg-background">
      <AppSidebar />
      <div className="flex-1 ml-[240px] transition-all duration-500 min-h-screen flex flex-col">
        <TopBar />
        <main className="flex-1 p-8 max-w-[1600px]">{children}</main>
      </div>
    </div>
  );
}
