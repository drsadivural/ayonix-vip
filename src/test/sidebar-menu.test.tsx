/**
 * The side menu: the product's pages, without the Pipeline and Platform
 * groups (their pages still open by address), even for a platform
 * administrator who may see everything.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import en from "@/locales/en";

vi.mock("@/contexts/I18nContext", () => ({ useI18n: () => ({ t: (k: string) => en[k] ?? k, dir: "ltr" }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasPermission: () => true, isTrial: false }) }));
vi.mock("@/hooks/useMenuVisibility", () => ({ useMenuVisibility: () => ({ isMenuItemVisible: () => true }) }));
vi.mock("@/hooks/useSidebarCollapsed", () => ({ useSidebarCollapsed: () => ({ collapsed: false, toggle: () => {}, width: 240 }) }));
vi.mock("@/components/edge/DevicesTree", () => ({ DevicesTree: () => null }));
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

  it("keeps the product's pages", () => {
    render(<MemoryRouter><AppSidebar /></MemoryRouter>);
    for (const path of ["/", "/cameras", "/enrollment", "/verification", "/events", "/gateway", "/settings", "/users"]) {
      expect(document.querySelector(`a[href="${path}"]`)).not.toBeNull();
    }
  });
});
