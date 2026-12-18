import { createContext, useContext, useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import { isOfflineMode } from "@/lib/offlineMode";
import {
  activateLicense,
  deactivateLicense,
  fetchLicense,
  isRunnable,
  NO_LICENSE,
  type LicenseState,
} from "@/lib/license";

interface LicenseContextValue {
  license: LicenseState;
  /** A valid licence, or a free test. */
  isLicensed: boolean;
  loading: boolean;
  activate: (key: string) => Promise<LicenseState>;
  deactivate: () => Promise<void>;
  recheck: () => Promise<void>;
}

const LicenseContext = createContext<LicenseContextValue | null>(null);

const RECHECK_INTERVAL_MS = 5 * 60 * 1000;

/** The current company's licence, as the server checks it (license-api). */
export function LicenseProvider({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id ?? null;
  const { currentTenant, loading: tenantLoading } = useTenant();
  const tenantId = currentTenant?.id ?? null;
  const [license, setLicense] = useState<LicenseState>(NO_LICENSE);
  const [loading, setLoading] = useState(true);
  // Answers for a company switched away from are dropped.
  const asked = useRef<string | null>(null);

  const recheck = useCallback(async () => {
    if (!tenantId) return;
    asked.current = tenantId;
    const state = await fetchLicense(tenantId);
    if (asked.current === tenantId) setLicense(state);
  }, [tenantId]);

  useEffect(() => {
    if (isOfflineMode) {
      setLoading(false);
      return;
    }
    if (authLoading || (userId && tenantLoading)) {
      setLoading(true);
      return;
    }
    if (!userId || !tenantId) {
      setLicense(NO_LICENSE);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    asked.current = tenantId;
    fetchLicense(tenantId).then((state) => {
      if (!live || asked.current !== tenantId) return;
      setLicense(state);
      setLoading(false);
    });
    const id = setInterval(() => {
      fetchLicense(tenantId).then((state) => {
        if (live && asked.current === tenantId) setLicense(state);
      });
    }, RECHECK_INTERVAL_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [authLoading, tenantLoading, userId, tenantId]);

  const activate = useCallback(async (key: string) => {
    if (!tenantId) return { ...NO_LICENSE, status: "invalid" as const, errorMessage: "Your account has no company: sign in again." };
    const state = await activateLicense(tenantId, key);
    if (isRunnable(state)) setLicense(state);
    return state;
  }, [tenantId]);

  const deactivate = useCallback(async () => {
    if (!tenantId) return;
    setLicense(await deactivateLicense(tenantId));
  }, [tenantId]);

  return (
    <LicenseContext.Provider value={{ license, isLicensed: isRunnable(license), loading, activate, deactivate, recheck }}>
      {children}
    </LicenseContext.Provider>
  );
}

/** The licence. With `{ optional: true }`, null where there is no provider (a component's own tests, say). */
export function useLicense(): LicenseContextValue;
export function useLicense(opts: { optional: true }): LicenseContextValue | null;
export function useLicense(opts?: { optional?: boolean }): LicenseContextValue | null {
  const ctx = useContext(LicenseContext);
  if (!ctx && !opts?.optional) throw new Error("useLicense must be used within LicenseProvider");
  return ctx;
}
