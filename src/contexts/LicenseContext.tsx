import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from "react";
import {
  checkLicense,
  activateLicense,
  deactivateLicense,
  type LicenseState,
  type LicenseStatus,
} from "@/lib/license";

interface LicenseContextValue {
  license: LicenseState;
  isLicensed: boolean;
  loading: boolean;
  activate: (key: string) => Promise<LicenseState>;
  deactivate: () => void;
  recheck: () => Promise<void>;
}

const LicenseContext = createContext<LicenseContextValue | null>(null);

const RECHECK_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

export function LicenseProvider({ children }: { children: ReactNode }) {
  const [license, setLicense] = useState<LicenseState>({
    status: "not_activated",
    payload: null,
    daysRemaining: 0,
    expiryDate: null,
    machineId: "",
  });
  const [loading, setLoading] = useState(true);

  const recheck = useCallback(async () => {
    const state = await checkLicense();
    setLicense(state);
    return;
  }, []);

  useEffect(() => {
    checkLicense().then((s) => {
      setLicense(s);
      setLoading(false);
    });

    // Periodic recheck for expiry & anti-rollback
    const id = setInterval(() => {
      checkLicense().then(setLicense);
    }, RECHECK_INTERVAL_MS);

    return () => clearInterval(id);
  }, []);

  const activate = useCallback(async (key: string) => {
    const state = await activateLicense(key);
    setLicense(state);
    return state;
  }, []);

  const deactivate = useCallback(() => {
    deactivateLicense();
    setLicense({
      status: "not_activated",
      payload: null,
      daysRemaining: 0,
      expiryDate: null,
      machineId: license.machineId,
    });
  }, [license.machineId]);

  const isLicensed = license.status === "active";

  return (
    <LicenseContext.Provider value={{ license, isLicensed, loading, activate, deactivate, recheck }}>
      {children}
    </LicenseContext.Provider>
  );
}

export function useLicense() {
  const ctx = useContext(LicenseContext);
  if (!ctx) throw new Error("useLicense must be used within LicenseProvider");
  return ctx;
}
