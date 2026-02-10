import React, { createContext, useContext, useState, useCallback } from "react";
import type { AppUser, AppRole, Permission, TenantRole } from "@/types/tenant";
import { ROLE_PERMISSIONS } from "@/types/tenant";

interface AuthContextValue {
  user: AppUser | null;
  currentRole: AppRole;
  login: (email: string, password: string) => void;
  logout: () => void;
  hasPermission: (p: Permission) => boolean;
  switchRole: (role: AppRole) => void;
}

const mockUser: AppUser = {
  id: "u1",
  email: "admin@sentinel.io",
  name: "Alexandra Noir",
  platformRole: "super_admin",
  tenants: [
    { tenantId: "t1", tenantName: "Noir Industries", role: "tenant_admin", plan: "business" },
    { tenantId: "t2", tenantName: "Apex Security", role: "operator", plan: "pro" },
    { tenantId: "t3", tenantName: "Meridian Corp", role: "viewer", plan: "starter" },
  ],
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(mockUser);
  const [currentRole, setCurrentRole] = useState<AppRole>("super_admin");

  const hasPermission = useCallback(
    (p: Permission) => ROLE_PERMISSIONS[currentRole]?.includes(p) ?? false,
    [currentRole]
  );

  const login = useCallback((_email: string, _password: string) => {
    setUser(mockUser);
    setCurrentRole("super_admin");
  }, []);

  const logout = useCallback(() => {
    setUser(null);
  }, []);

  const switchRole = useCallback((role: AppRole) => {
    setCurrentRole(role);
  }, []);

  return (
    <AuthContext.Provider value={{ user, currentRole, login, logout, hasPermission, switchRole }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be inside AuthProvider");
  return ctx;
};
