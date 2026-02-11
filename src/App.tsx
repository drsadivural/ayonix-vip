import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { AuthProvider } from "@/contexts/AuthContext";
import { TenantProvider } from "@/contexts/TenantContext";
import { I18nProvider } from "@/contexts/I18nContext";
import { AppLayout } from "@/components/AppLayout";
import Dashboard from "./pages/Dashboard";
import Cameras from "./pages/Cameras";
import Enrollment from "./pages/Enrollment";
import Verification from "./pages/Verification";
import EventHistory from "./pages/EventHistory";
import Billing from "./pages/Billing";
import Integrations from "./pages/Integrations";
import SettingsPage from "./pages/SettingsPage";
import GatewaysSettings from "./pages/GatewaysSettings";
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
import NotFound from "./pages/NotFound";

const queryClient = new QueryClient();

const MainLayout = ({ children }: { children: React.ReactNode }) => (
  <AppLayout>{children}</AppLayout>
);

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <AuthProvider>
        <TenantProvider>
          <I18nProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/onboarding" element={<Onboarding />} />
              <Route path="/" element={<MainLayout><Dashboard /></MainLayout>} />
              <Route path="/cameras" element={<MainLayout><Cameras /></MainLayout>} />
              <Route path="/enrollment" element={<MainLayout><Enrollment /></MainLayout>} />
              <Route path="/verification" element={<MainLayout><Verification /></MainLayout>} />
              <Route path="/events" element={<MainLayout><EventHistory /></MainLayout>} />
              <Route path="/billing" element={<MainLayout><Billing /></MainLayout>} />
              <Route path="/integrations" element={<MainLayout><Integrations /></MainLayout>} />
              <Route path="/settings" element={<MainLayout><SettingsPage /></MainLayout>} />
              <Route path="/settings/gateways" element={<MainLayout><GatewaysSettings /></MainLayout>} />
              <Route path="/pipeline" element={<MainLayout><PipelineSettings /></MainLayout>} />
              <Route path="/models" element={<MainLayout><ModelManagement /></MainLayout>} />
              <Route path="/evaluation" element={<MainLayout><Evaluation /></MainLayout>} />
              <Route path="/index" element={<MainLayout><IndexManagement /></MainLayout>} />
              <Route path="/pipeline-audit" element={<MainLayout><PipelineAudit /></MainLayout>} />
              <Route path="/admin/tenants" element={<MainLayout><AdminTenants /></MainLayout>} />
              <Route path="/admin/health" element={<MainLayout><PlatformHealth /></MainLayout>} />
              <Route path="/admin/audit" element={<MainLayout><AdminAuditLogs /></MainLayout>} />
              <Route path="/admin/system" element={<MainLayout><SystemDesign /></MainLayout>} />
              <Route path="*" element={<MainLayout><NotFound /></MainLayout>} />
            </Routes>
          </BrowserRouter>
          </I18nProvider>
        </TenantProvider>
      </AuthProvider>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
