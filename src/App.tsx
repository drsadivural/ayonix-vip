import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { startPreload } from "@/lib/preloader";
import { isOfflineMode } from "@/lib/offlineMode";

// Kick off model + provider preloading immediately at module load time
startPreload();
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { TenantProvider } from "@/contexts/TenantContext";
import { I18nProvider } from "@/contexts/I18nContext";
import { LicenseProvider, useLicense } from "@/contexts/LicenseContext";
import { AppLayout } from "@/components/AppLayout";
import { ThemeProvider } from "next-themes";
import LoginPage from "./pages/LoginPage";
import Dashboard from "./pages/Dashboard";
import Cameras from "./pages/Cameras";
import Enrollment from "./pages/Enrollment";
import Verification from "./pages/Verification";
import EventHistory from "./pages/EventHistory";
import Integrations from "./pages/Integrations";
import SettingsPage from "./pages/SettingsPage";
import GatewaysSettings from "./pages/GatewaysSettings";
import AlertsSettings from "./pages/AlertsSettings";
import Onboarding from "./pages/Onboarding";
import PipelineSettings from "./pages/PipelineSettings";
import ModelManagement from "./pages/ModelManagement";
import Evaluation from "./pages/Evaluation";
import IndexManagement from "./pages/IndexManagement";
import PipelineAudit from "./pages/PipelineAudit";
import AdminTenants from "./pages/admin/AdminTenants";
import PlatformHealth from "./pages/admin/PlatformHealth";
import AdminAuditLogs from "./pages/admin/AdminAuditLogs";
import SystemDesign from "./pages/admin/SystemDesign";
import MenuVisibility from "./pages/admin/MenuVisibility";
import UserManagement from "./pages/UserManagement";
import LicensePage from "./pages/LicensePage";
import WatchlistPage from "./pages/Watchlist";
import NotFound from "./pages/NotFound";
import { Skeleton } from "@/components/ui/skeleton";

const queryClient = new QueryClient();

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { session, loading } = useAuth();

  // In offline mode, skip auth entirely
  if (isOfflineMode) return <>{children}</>;

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="space-y-4 w-64">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      </div>
    );
  }
  if (!session) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

/** License guard — blocks all protected pages when unlicensed (skipped for trial users) */
function RequireLicense({ children }: { children: React.ReactNode }) {
  const { isLicensed, loading } = useLicense();
  const { isTrial } = useAuth();

  // Trial users bypass the license gate entirely
  if (isTrial) return <>{children}</>;

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="space-y-4 w-64">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      </div>
    );
  }
  if (!isLicensed) return <Navigate to="/license" replace />;
  return <>{children}</>;
}

const MainLayout = ({ children }: { children: React.ReactNode }) => (
  <AppLayout>{children}</AppLayout>
);

const ProtectedRoute = ({ children }: { children: React.ReactNode }) => (
  <RequireAuth>
    <MainLayout>{children}</MainLayout>
  </RequireAuth>
);

const App = () => (
  <ThemeProvider attribute="class" defaultTheme="dark" enableSystem storageKey="ayonix-theme" disableTransitionOnChange>
  <I18nProvider>
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <AuthProvider>
        <TenantProvider>
          <LicenseProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/license" element={<ProtectedRoute><LicensePage /></ProtectedRoute>} />
              <Route path="/onboarding" element={<Onboarding />} />
              <Route path="/" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
              <Route path="/cameras" element={<ProtectedRoute><Cameras /></ProtectedRoute>} />
              <Route path="/enrollment" element={<ProtectedRoute><Enrollment /></ProtectedRoute>} />
              <Route path="/verification" element={<ProtectedRoute><Verification /></ProtectedRoute>} />
              <Route path="/events" element={<ProtectedRoute><EventHistory /></ProtectedRoute>} />
              <Route path="/integrations" element={<ProtectedRoute><Integrations /></ProtectedRoute>} />
              <Route path="/settings" element={<ProtectedRoute><SettingsPage /></ProtectedRoute>} />
              <Route path="/settings/alerts" element={<ProtectedRoute><AlertsSettings /></ProtectedRoute>} />
              <Route path="/gateway" element={<ProtectedRoute><GatewaysSettings /></ProtectedRoute>} />
              <Route path="/settings/gateways" element={<Navigate to="/gateway" replace />} />
              <Route path="/pipeline" element={<ProtectedRoute><PipelineSettings /></ProtectedRoute>} />
              <Route path="/models" element={<ProtectedRoute><ModelManagement /></ProtectedRoute>} />
              <Route path="/evaluation" element={<ProtectedRoute><Evaluation /></ProtectedRoute>} />
              <Route path="/index" element={<ProtectedRoute><IndexManagement /></ProtectedRoute>} />
              <Route path="/pipeline-audit" element={<ProtectedRoute><PipelineAudit /></ProtectedRoute>} />
              <Route path="/users" element={<ProtectedRoute><UserManagement /></ProtectedRoute>} />
              <Route path="/watchlist" element={<ProtectedRoute><WatchlistPage /></ProtectedRoute>} />
              <Route path="/admin/tenants" element={<ProtectedRoute><AdminTenants /></ProtectedRoute>} />
              <Route path="/admin/health" element={<ProtectedRoute><PlatformHealth /></ProtectedRoute>} />
              <Route path="/admin/audit" element={<ProtectedRoute><AdminAuditLogs /></ProtectedRoute>} />
              <Route path="/admin/system" element={<ProtectedRoute><SystemDesign /></ProtectedRoute>} />
              <Route path="/admin/settings" element={<ProtectedRoute><SettingsPage /></ProtectedRoute>} />
              <Route path="/admin/menu" element={<ProtectedRoute><MenuVisibility /></ProtectedRoute>} />
              <Route path="*" element={<ProtectedRoute><NotFound /></ProtectedRoute>} />
            </Routes>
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
