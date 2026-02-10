import { useState } from "react";
import { AppSidebar } from "./AppSidebar";

export function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex w-full bg-background">
      <AppSidebar />
      {/* Main content - offset by sidebar width handled via CSS */}
      <main className="flex-1 ml-[240px] transition-all duration-500 min-h-screen">
        <div className="p-8 max-w-[1600px]">
          {children}
        </div>
      </main>
    </div>
  );
}
