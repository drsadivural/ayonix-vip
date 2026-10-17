import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { startPreload } from "@/lib/preloader";

// Kick off model + provider preloading immediately at module load time
startPreload();
import { AuthProvider } from "@/contexts/AuthContext";
import { TenantProvider } from "@/contexts/TenantContext";
import { I18nProvider } from "@/contexts/I18nContext";
import { LicenseProvider } from "@/contexts/LicenseContext";
import { ProtectedRoute, LicensedShell } from "@/components/RouteGuards";
import { ThemeProvider } from "next-themes";
import LoginPage from "./pages/LoginPage";
import NotFound from "./pages/NotFound";

// Route components are code-split: statically importing all of them put the
// MediaPipe integration, Recharts, the admin console and every locale into
// one chunk that had to download before the login form could paint.
// LoginPage and NotFound stay eager — the first is the cold entry point for
// an unauthenticated visitor, and a lazy chunk there is a wasted round trip.
const Dashboard        = lazy(() => import("./pages/Dashboard"));
const Cameras          = lazy(() => import("./pages/Cameras"));
const Enrollment       = lazy(() => import("./pages/Enrollment"));
const EventHistory     = lazy(() => import("./pages/EventHistory"));
const Integrations     = lazy(() => import("./pages/Integrations"));
const SettingsPage     = lazy(() => import("./pages/SettingsPage"));
const GatewaysSettings = lazy(() => import("./pages/GatewaysSettings"));
const AlertsSettings   = lazy(() => import("./pages/AlertsSettings"));
const Onboarding       = lazy(() => import("./pages/Onboarding"));
const PipelineSettings = lazy(() => import("./pages/PipelineSettings"));
const ModelManagement  = lazy(() => import("./pages/ModelManagement"));
const Evaluation       = lazy(() => import("./pages/Evaluation"));
const IndexManagement  = lazy(() => import("./pages/IndexManagement"));
const PipelineAudit    = lazy(() => import("./pages/PipelineAudit"));
const AdminTenants     = lazy(() => import("./pages/admin/AdminTenants"));
const PlatformHealth   = lazy(() => import("./pages/admin/PlatformHealth"));
const AdminAuditLogs   = lazy(() => import("./pages/admin/AdminAuditLogs"));
const SystemDesign     = lazy(() => import("./pages/admin/SystemDesign"));
const MenuVisibility   = lazy(() => import("./pages/admin/MenuVisibility"));
const UserManagement   = lazy(() => import("./pages/UserManagement"));
const LicensePage      = lazy(() => import("./pages/LicensePage"));
const WatchlistPage    = lazy(() => import("./pages/Watchlist"));

const RouteFallback = () => (
  <div className="min-h-screen bg-background" aria-label="Loading" role="status" />
);

const queryClient = new QueryClient();

const App = () => (
  // defaultTheme="system": follow the operating system unless the user has
  // explicitly picked Light or Dark in the theme switcher. It was "dark",
  // which meant a user on a light desktop still landed in dark and had to
  // find the switcher to discover the light theme existed at all.
  <ThemeProvider attribute="class" defaultTheme="system" enableSystem storageKey="ayonix-theme" disableTransitionOnChange>
  <I18nProvider>
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <AuthProvider>
        <TenantProvider>
          <LicenseProvider>
          <BrowserRouter>
            {/* Outer boundary for routes that render outside AppLayout
                (e.g. /onboarding); guarded routes suspend inside the layout. */}
            <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/license" element={<ProtectedRoute><LicensePage /></ProtectedRoute>} />
              <Route path="/onboarding" element={<Onboarding />} />
              {/* Licensed pages share one mounted shell. Verification is rendered
                  by the shell itself and kept alive across navigation — see
                  LicensedShell — so its route renders nothing here. */}
              <Route element={<LicensedShell />}>
                <Route path="/" element={<Dashboard />} />
                <Route path="/cameras" element={<Cameras />} />
                <Route path="/enrollment" element={<Enrollment />} />
                <Route path="/verification" element={null} />
                <Route path="/events" element={<EventHistory />} />
                <Route path="/integrations" element={<Integrations />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/settings/alerts" element={<AlertsSettings />} />
                <Route path="/gateway" element={<GatewaysSettings />} />
                <Route path="/settings/gateways" element={<Navigate to="/gateway" replace />} />
                <Route path="/pipeline" element={<PipelineSettings />} />
                <Route path="/models" element={<ModelManagement />} />
                <Route path="/evaluation" element={<Evaluation />} />
                <Route path="/index" element={<IndexManagement />} />
                <Route path="/pipeline-audit" element={<PipelineAudit />} />
                <Route path="/users" element={<UserManagement />} />
                <Route path="/watchlist" element={<WatchlistPage />} />
                <Route path="/admin/tenants" element={<AdminTenants />} />
                <Route path="/admin/health" element={<PlatformHealth />} />
                <Route path="/admin/audit" element={<AdminAuditLogs />} />
                <Route path="/admin/system" element={<SystemDesign />} />
                <Route path="/admin/settings" element={<SettingsPage />} />
                <Route path="/admin/menu" element={<MenuVisibility />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
            </Suspense>
          </BrowserRouter>
          </LicenseProvider>
        </TenantProvider>
      </AuthProvider>
    </TooltipProvider>
  </QueryClientProvider>
  </I18nProvider>
  </ThemeProvider>
);

export default App;
