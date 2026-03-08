import { describe, it, expect } from "vitest";

/**
 * Engineering rule: Dialog stability contract
 *
 * No form dialog, modal, drawer, popup editor, or wizard may close due to
 * typing, field changes, validation, refetch, rerender, or focus movement
 * inside the component. Closure is allowed only through explicit user intent
 * (Cancel, Close, Escape, outside click) or successful completion flow.
 *
 * These tests verify the architectural patterns that enforce this rule.
 */

describe("Dialog stability patterns", () => {
  it("TenantForm must be defined outside AdminTenants render scope", async () => {
    const src = await import("../pages/admin/AdminTenants.tsx?raw");
    const code = (src as any).default as string;

    // TenantForm must NOT be defined inside the AdminTenants function body.
    // It should be defined before `const AdminTenants` or as a standalone function.
    const adminTenantsStart = code.indexOf("const AdminTenants");
    const tenantFormDef = code.indexOf("function TenantForm");

    expect(tenantFormDef).toBeGreaterThan(-1);
    expect(adminTenantsStart).toBeGreaterThan(-1);
    // TenantForm must be defined BEFORE AdminTenants
    expect(tenantFormDef).toBeLessThan(adminTenantsStart);
  });

  it("Dialog open state must not be derived from form field values", async () => {
    const src = await import("../pages/admin/AdminTenants.tsx?raw");
    const code = (src as any).default as string;

    // The dialog open prop should use dedicated boolean state, not form values
    const dialogOpenMatches = code.match(/Dialog\s+open=\{[^}]+\}/g) || [];
    for (const match of dialogOpenMatches) {
      // Should not reference form field state variables
      expect(match).not.toContain("formName");
      expect(match).not.toContain("formPlan");
      expect(match).not.toContain("formRegion");
      expect(match).not.toContain("formIndustry");
    }
  });

  it("No component definitions inside render functions in dialog-heavy files", async () => {
    const files = [
      "../pages/admin/AdminTenants.tsx?raw",
      "../pages/UserManagement.tsx?raw",
    ];

    for (const file of files) {
      const src = await import(file);
      const code = (src as any).default as string;

      // Find all top-level exported/default components
      // Check that there are no arrow function components or function components
      // defined inside the body of another component that return JSX with Dialog
      // This is a heuristic check: no `const SomeComponent = (` inside another function body
      // that also contains `<Dialog`

      // Simple check: count function/const component defs that contain <Dialog
      const lines = code.split("\n");
      let insideComponent = false;
      let braceDepth = 0;
      let componentStartDepth = 0;
      let nestedComponentFound = false;

      for (const line of lines) {
        if (line.match(/^(export\s+)?(default\s+)?function\s+\w+|^const\s+\w+\s*=\s*\(/)) {
          if (insideComponent && braceDepth > componentStartDepth) {
            // This would be a nested component definition
            if (line.includes("Form") || line.includes("Dialog")) {
              nestedComponentFound = true;
            }
          } else {
            insideComponent = true;
            componentStartDepth = braceDepth;
          }
        }
        braceDepth += (line.match(/\{/g) || []).length;
        braceDepth -= (line.match(/\}/g) || []).length;
      }

      expect(nestedComponentFound).toBe(false);
    }
  });
});
