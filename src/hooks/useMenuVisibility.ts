import { useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";

interface VisibilityRecord {
  menu_item: string;
  visibility_scope: string;
  scope_id: string;
  visible: boolean;
}

/**
 * Hook that resolves effective menu visibility by layering:
 * 1. Global defaults
 * 2. Tenant overrides
 * 
 * Returns isMenuItemVisible(menuKey) function.
 */
export function useMenuVisibility() {
  const { user, isPlatformAdmin } = useAuth();
  const { currentTenant } = useTenant();
  const [records, setRecords] = useState<VisibilityRecord[]>([]);
  const [loaded, setLoaded] = useState(false);

  const fetchVisibility = useCallback(async () => {
    if (!user) return;
    const { data } = await (supabase as any)
      .from("menu_visibility")
      .select("menu_item, visibility_scope, scope_id, visible");
    if (data) setRecords(data);
    setLoaded(true);
  }, [user]);

  useEffect(() => { fetchVisibility(); }, [fetchVisibility]);

  const visibilityMap = useMemo(() => {
    const map: Record<string, boolean> = {};

    // Layer 1: global defaults
    records
      .filter(r => r.visibility_scope === "global")
      .forEach(r => { map[r.menu_item] = r.visible; });

    // Layer 2: tenant overrides
    if (currentTenant?.id) {
      records
        .filter(r => r.visibility_scope === "tenant" && r.scope_id === currentTenant.id)
        .forEach(r => { map[r.menu_item] = r.visible; });
    }

    return map;
  }, [records, currentTenant?.id]);

  const isMenuItemVisible = useCallback((menuKey: string): boolean => {
    // Platform admins always see everything
    if (isPlatformAdmin) return true;
    // If no config exists, default to visible
    if (!(menuKey in visibilityMap)) return true;
    return visibilityMap[menuKey];
  }, [visibilityMap, isPlatformAdmin]);

  return { isMenuItemVisible, loaded, refetch: fetchVisibility };
}
