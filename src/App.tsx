import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Suspense } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { startPreload } from "@/lib/preloader";

// Kick off model + provider preloading immediately at module load time
startPreload();
import { AuthProvider } from "@/contexts/AuthContext";
import { TenantProvider } from "@/contexts/TenantContext";
import { I18nProvider } from "@/contexts/I18nContext";
import { LicenseProvider } from "@/contexts/LicenseContext";
import { ProtectedRoute, LicensedShell } from "@/components/RouteGuards";
import { PageErrorBoundary } from "@/components/AppErrorBoundary";
import { lazyPage } from "@/lib/lazyPage";
import { ThemeProvider } from "next-themes";
import LoginPage from "./pages/LoginPage";
import NotFound from "./pages/NotFound";

// Route components are code-split: statically importing all of them put the
// MediaPipe integration, Recharts, the admin console and every locale into
// one chunk that had to download before the login form could paint.
// LoginPage and NotFound stay eager — the first is the cold entry point for
// an unauthenticated visitor, and a lazy chunk there is a wasted round trip.
// lazyPage() rather than lazy(): a tab left open across a deploy reloads
// itself for the new build instead of going blank (see lib/lazyPage).
const Dashboard        = lazyPage(() => import("./pages/Dashboard"));
const Cameras          = lazyPage(() => import("./pages/Cameras"));
const Enrollment       = lazyPage(() => import("./pages/Enrollment"));
const CalendarPage     = lazyPage(() => import("./pages/CalendarPage"));
const EventHistory     = lazyPage(() => import("./pages/EventHistory"));
const Integrations     = lazyPage(() => import("./pages/Integrations"));
const SettingsPage     = lazyPage(() => import("./pages/SettingsPage"));
const GatewaysSettings = lazyPage(() => import("./pages/GatewaysSettings"));
const AlertsPage       = lazyPage(() => import("./pages/AlertsPage"));
const Onboarding       = lazyPage(() => import("./pages/Onboarding"));
const ResetPassword    = lazyPage(() => import("./pages/ResetPasswordPage"));
const PipelineSettings = lazyPage(() => import("./pages/PipelineSettings"));
const ModelManagement  = lazyPage(() => import("./pages/ModelManagement"));
const Evaluation       = lazyPage(() => import("./pages/Evaluation"));
const IndexManagement  = lazyPage(() => import("./pages/IndexManagement"));
const PipelineAudit    = lazyPage(() => import("./pages/PipelineAudit"));
const AdminTenants     = lazyPage(() => import("./pages/admin/AdminTenants"));
const PlatformHealth   = lazyPage(() => import("./pages/admin/PlatformHealth"));
const AdminAuditLogs   = lazyPage(() => import("./pages/admin/AdminAuditLogs"));
const SystemDesign     = lazyPage(() => import("./pages/admin/SystemDesign"));
const MenuVisibility   = lazyPage(() => import("./pages/admin/MenuVisibility"));
const UserManagement   = lazyPage(() => import("./pages/UserManagement"));
const LicensePage      = lazyPage(() => import("./pages/LicensePage"));
const AccountSecurityPage = lazyPage(() => import("@/pages/AccountSecurityPage"));
const WatchlistPage    = lazyPage(() => import("./pages/Watchlist"));
const IncidentsPage    = lazyPage(() => import("./pages/IncidentsPage"));
const AlertRulesPage   = lazyPage(() => import("./pages/AlertRulesPage"));
const SitesPage        = lazyPage(() => import("./pages/SitesPage"));
const InvestigationPage = lazyPage(() => import("./pages/InvestigationPage"));
const AuditTrailPage   = lazyPage(() => import("./pages/AuditTrailPage"));
const FleetPage        = lazyPage(() => import("./pages/FleetPage"));
const ReportsPage      = lazyPage(() => import("./pages/ReportsPage"));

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
            <PageErrorBoundary>
            <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/license" element={<ProtectedRoute><LicensePage /></ProtectedRoute>} />
              <Route path="/account/security" element={<ProtectedRoute><AccountSecurityPage /></ProtectedRoute>} />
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
                <Route path="/calendar" element={<CalendarPage />} />
                <Route path="/integrations" element={<Integrations />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/alerts" element={<AlertsPage />} />
                <Route path="/settings/alerts" element={<Navigate to="/alerts" replace />} />
                <Route path="/settings/:section" element={<SettingsPage />} />
                <Route path="/gateway" element={<GatewaysSettings />} />
                <Route path="/settings/gateways" element={<Navigate to="/gateway" replace />} />
                <Route path="/pipeline" element={<PipelineSettings />} />
                <Route path="/models" element={<ModelManagement />} />
                <Route path="/evaluation" element={<Evaluation />} />
                <Route path="/index" element={<IndexManagement />} />
                <Route path="/pipeline-audit" element={<PipelineAudit />} />
                <Route path="/users" element={<UserManagement />} />
                <Route path="/watchlist" element={<WatchlistPage />} />
                <Route path="/incidents" element={<IncidentsPage />} />
                <Route path="/alert-rules" element={<AlertRulesPage />} />
                <Route path="/sites" element={<SitesPage />} />
                <Route path="/investigation" element={<InvestigationPage />} />
                <Route path="/audit" element={<AuditTrailPage />} />
                <Route path="/fleet" element={<FleetPage />} />
                <Route path="/reports" element={<ReportsPage />} />
                <Route path="/admin/tenants" element={<AdminTenants />} />
                <Route path="/admin/health" element={<PlatformHealth />} />
                <Route path="/admin/audit" element={<AdminAuditLogs />} />
                <Route path="/admin/system" element={<SystemDesign />} />
                <Route path="/admin/settings" element={<SettingsPage />} />
                <Route path="/admin/settings/:section" element={<SettingsPage />} />
                <Route path="/admin/menu" element={<MenuVisibility />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
            </Suspense>
            </PageErrorBoundary>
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
