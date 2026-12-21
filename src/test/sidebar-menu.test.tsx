/**
 * The side menu: the product's pages, without the Pipeline and Platform
 * groups (their pages still open by address), even for a platform
 * administrator who may see everything. Devices and their cameras are not
 * listed in it: Cameras and Gateways show them.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import en from "@/locales/en";

vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (k: string) => en[k] ?? k, dir: "ltr" }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasPermission: () => true, isTrial: false }) }));
vi.mock("@/hooks/useMenuVisibility", () => ({ useMenuVisibility: () => ({ isMenuItemVisible: () => true }) }));
vi.mock("@/hooks/useSidebarCollapsed", () => ({ useSidebarCollapsed: () => ({ collapsed: false, toggle: () => {}, width: 240 }) }));
vi.mock("@/hooks/useGateways", () => ({ useGateways: () => ({ data: [{ id: "g1", name: "Lobby AI box", status: "ONLINE" }] }) }));
vi.mock("@/hooks/useCameras", () => ({ useCameras: () => ({ data: [{ id: "c1", name: "Front door", gateway_id: "g1" }] }) }));
vi.mock("@/components/BrandLogo", () => ({ BrandLogo: () => null }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { AppSidebar } from "@/components/AppSidebar";

describe("the side menu", () => {
  it("has no Pipeline or Platform group", () => {
    render(<MemoryRouter><AppSidebar /></MemoryRouter>);
    for (const gone of ["Pipeline", "Platform", "Pipeline Config", "Pipeline Audit", "Platform Health", "Platform Settings", "Menu Config"]) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
    }
    for (const path of ["/pipeline", "/models", "/evaluation", "/index", "/pipeline-audit", "/admin/tenants", "/admin/health", "/admin/menu"]) {
      expect(document.querySelector(`a[href="${path}"]`)).toBeNull();
    }
  });

  it("lists no devices or their cameras", () => {
    render(<MemoryRouter><AppSidebar /></MemoryRouter>);
    for (const gone of ["Lobby AI box", "Front door", "Server"]) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
    }
    expect(screen.queryByPlaceholderText(/search/i)).not.toBeInTheDocument();
  });

  it("keeps the product's pages", () => {
    render(<MemoryRouter><AppSidebar /></MemoryRouter>);
    for (const path of ["/", "/cameras", "/enrollment", "/verification", "/events", "/gateway", "/settings", "/users"]) {
      expect(document.querySelector(`a[href="${path}"]`)).not.toBeNull();
    }
  });
});
