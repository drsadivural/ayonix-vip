import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { startPreload } from "@/lib/preloader";

// Kick off model + provider preloading immediately at module load time
startPreload();
import { AuthProvider } from "@/contexts/AuthContext";
import { TenantProvider } from "@/contexts/TenantContext";
import { I18nProvider } from "@/contexts/I18nContext";
import { LicenseProvider } from "@/contexts/LicenseContext";
import { ProtectedRoute, LicensedRoute } from "@/components/RouteGuards";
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

const queryClient = new QueryClient();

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
              <Route path="/" element={<LicensedRoute><Dashboard /></LicensedRoute>} />
              <Route path="/cameras" element={<LicensedRoute><Cameras /></LicensedRoute>} />
              <Route path="/enrollment" element={<LicensedRoute><Enrollment /></LicensedRoute>} />
              <Route path="/verification" element={<LicensedRoute><Verification /></LicensedRoute>} />
              <Route path="/events" element={<LicensedRoute><EventHistory /></LicensedRoute>} />
              <Route path="/integrations" element={<LicensedRoute><Integrations /></LicensedRoute>} />
              <Route path="/settings" element={<LicensedRoute><SettingsPage /></LicensedRoute>} />
              <Route path="/settings/alerts" element={<LicensedRoute><AlertsSettings /></LicensedRoute>} />
              <Route path="/gateway" element={<LicensedRoute><GatewaysSettings /></LicensedRoute>} />
              <Route path="/settings/gateways" element={<Navigate to="/gateway" replace />} />
              <Route path="/pipeline" element={<LicensedRoute><PipelineSettings /></LicensedRoute>} />
              <Route path="/models" element={<LicensedRoute><ModelManagement /></LicensedRoute>} />
              <Route path="/evaluation" element={<LicensedRoute><Evaluation /></LicensedRoute>} />
              <Route path="/index" element={<LicensedRoute><IndexManagement /></LicensedRoute>} />
              <Route path="/pipeline-audit" element={<LicensedRoute><PipelineAudit /></LicensedRoute>} />
              <Route path="/users" element={<LicensedRoute><UserManagement /></LicensedRoute>} />
              <Route path="/watchlist" element={<LicensedRoute><WatchlistPage /></LicensedRoute>} />
              <Route path="/admin/tenants" element={<LicensedRoute><AdminTenants /></LicensedRoute>} />
              <Route path="/admin/health" element={<LicensedRoute><PlatformHealth /></LicensedRoute>} />
              <Route path="/admin/audit" element={<LicensedRoute><AdminAuditLogs /></LicensedRoute>} />
              <Route path="/admin/system" element={<LicensedRoute><SystemDesign /></LicensedRoute>} />
              <Route path="/admin/settings" element={<LicensedRoute><SettingsPage /></LicensedRoute>} />
              <Route path="/admin/menu" element={<LicensedRoute><MenuVisibility /></LicensedRoute>} />
              <Route path="*" element={<LicensedRoute><NotFound /></LicensedRoute>} />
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
