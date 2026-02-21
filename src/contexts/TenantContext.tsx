import React, { createContext, useContext, useState, useCallback, useEffect } from "react";
import type { Tenant, TenantUsage } from "@/types/tenant";
import { preloadTenantData } from "@/lib/preloader";

interface TenantContextValue {
  currentTenant: Tenant | null;
  tenants: Tenant[];
  switchTenant: (id: string) => void;
  isLimitReached: (resource: keyof TenantUsage) => boolean;
  usagePercent: (used: number, max: number) => number;
}

const mockTenants: Tenant[] = [
  {
    id: "t1", name: "Noir Industries", plan: "business", region: "EU-West", industry: "Finance",
    status: "active", createdAt: "2024-06-15",
    usage: { camerasUsed: 42, camerasMax: 128, enrollmentsUsed: 12840, enrollmentsMax: 50000, eventsToday: 184720, eventsMaxDaily: 500000, retentionDays: 365, storageMB: 48200, storageMaxMB: 102400 },
  },
  {
    id: "t2", name: "Apex Security", plan: "pro", region: "US-East", industry: "Government",
    status: "active", createdAt: "2024-09-22",
    usage: { camerasUsed: 28, camerasMax: 32, enrollmentsUsed: 4120, enrollmentsMax: 5000, eventsToday: 41200, eventsMaxDaily: 50000, retentionDays: 90, storageMB: 18400, storageMaxMB: 25600 },
  },
  {
    id: "t3", name: "Meridian Corp", plan: "starter", region: "APAC", industry: "Retail",
    status: "trial", createdAt: "2025-01-10",
    usage: { camerasUsed: 6, camerasMax: 8, enrollmentsUsed: 320, enrollmentsMax: 500, eventsToday: 3200, eventsMaxDaily: 5000, retentionDays: 30, storageMB: 1800, storageMaxMB: 5120 },
  },
];

const TenantContext = createContext<TenantContextValue | null>(null);

export function TenantProvider({ children }: { children: React.ReactNode }) {
  const [currentTenant, setCurrentTenant] = useState<Tenant>(mockTenants[0]);

  // Preload enrolled persons for the active tenant
  useEffect(() => {
    if (currentTenant?.id) {
      preloadTenantData(currentTenant.id);
    }
  }, [currentTenant?.id]);

  const switchTenant = useCallback((id: string) => {
    const t = mockTenants.find((t) => t.id === id);
    if (t) setCurrentTenant(t);
  }, []);

  const isLimitReached = useCallback(
    (resource: keyof TenantUsage) => {
      if (!currentTenant) return false;
      const u = currentTenant.usage;
      if (resource === "camerasUsed") return u.camerasUsed >= u.camerasMax;
      if (resource === "enrollmentsUsed") return u.enrollmentsUsed >= u.enrollmentsMax;
      if (resource === "eventsToday") return u.eventsToday >= u.eventsMaxDaily;
      if (resource === "storageMB") return u.storageMB >= u.storageMaxMB;
      return false;
    },
    [currentTenant]
  );

  const usagePercent = useCallback((used: number, max: number) => {
    if (max <= 0) return 0;
    return Math.min(100, Math.round((used / max) * 100));
  }, []);

  return (
    <TenantContext.Provider value={{ currentTenant, tenants: mockTenants, switchTenant, isLimitReached, usagePercent }}>
      {children}
    </TenantContext.Provider>
  );
}

export const useTenant = () => {
  const ctx = useContext(TenantContext);
  if (!ctx) throw new Error("useTenant must be inside TenantProvider");
  return ctx;
};
