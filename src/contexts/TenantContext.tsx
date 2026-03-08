import React, { createContext, useContext, useState, useCallback, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { preloadTenantData } from "@/lib/preloader";
import type { PlanConfig, PLANS } from "@/types/tenant";

export interface Tenant {
  id: string;
  company_name: string;
  plan: string;
  region: string;
  industry: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface TenantUsage {
  camerasUsed: number;
  camerasMax: number;
  enrollmentsUsed: number;
  enrollmentsMax: number;
  eventsToday: number;
  eventsMaxDaily: number;
  retentionDays: number;
  storageMB: number;
  storageMaxMB: number;
}

interface TenantContextValue {
  currentTenant: Tenant | null;
  tenants: Tenant[];
  switchTenant: (id: string) => void;
  isLimitReached: (resource: keyof TenantUsage) => boolean;
  usagePercent: (used: number, max: number) => number;
  loading: boolean;
  refetchTenants: () => Promise<void>;
}

const TenantContext = createContext<TenantContextValue | null>(null);

export function TenantProvider({ children }: { children: React.ReactNode }) {
  const { user, isPlatformAdmin } = useAuth();
  const [currentTenant, setCurrentTenant] = useState<Tenant | null>(null);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchTenants = useCallback(async () => {
    if (!user) {
      setCurrentTenant(null);
      setTenants([]);
      setLoading(false);
      return;
    }

    try {
      if (isPlatformAdmin) {
        // Platform admins can see all tenants
        const { data } = await (supabase as any).from("tenants").select("*").order("created_at", { ascending: false });
        const list = (data || []) as Tenant[];
        setTenants(list);
        // Set current tenant to user's own tenant, or first tenant
        const own = user.tenantId ? list.find((t) => t.id === user.tenantId) : list[0];
        setCurrentTenant(own || list[0] || null);
      } else if (user.tenantId) {
        // Regular users see only their own tenant
        const { data } = await (supabase as any).from("tenants").select("*").eq("id", user.tenantId).single();
        if (data) {
          setCurrentTenant(data as Tenant);
          setTenants([data as Tenant]);
        }
      }
    } catch (err) {
      console.error("Failed to fetch tenants:", err);
    }
    setLoading(false);
  }, [user, isPlatformAdmin]);

  useEffect(() => {
    fetchTenants();
  }, [fetchTenants]);

  // Preload enrolled persons for the active tenant
  useEffect(() => {
    if (currentTenant?.id) {
      preloadTenantData(currentTenant.id);
    }
  }, [currentTenant?.id]);

  const switchTenant = useCallback((id: string) => {
    const t = tenants.find((t) => t.id === id);
    if (t) setCurrentTenant(t);
  }, [tenants]);

  const isLimitReached = useCallback(
    (_resource: keyof TenantUsage) => {
      // Usage limits are computed dynamically based on plan
      // For now, return false (limits not enforced client-side)
      return false;
    },
    []
  );

  const usagePercent = useCallback((used: number, max: number) => {
    if (max <= 0) return 0;
    return Math.min(100, Math.round((used / max) * 100));
  }, []);

  return (
    <TenantContext.Provider value={{
      currentTenant,
      tenants,
      switchTenant,
      isLimitReached,
      usagePercent,
      loading,
      refetchTenants: fetchTenants,
    }}>
      {children}
    </TenantContext.Provider>
  );
}

export const useTenant = () => {
  const ctx = useContext(TenantContext);
  if (!ctx) throw new Error("useTenant must be inside TenantProvider");
  return ctx;
};
