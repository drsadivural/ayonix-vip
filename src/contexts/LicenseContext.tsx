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
/** After a check that could not reach the server (a restart, a blip): ask again soon. */
const RETRY_MS = [2_000, 5_000, 10_000, 20_000, 30_000];
/** How long the last answer stands while the server cannot be asked. */
export const UNREACHABLE_GRACE_MS = 90_000;
/** First checks that may fail (the server starting) before the console says it could not check. */
const FIRST_TRIES = 3;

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
    // A blip does not replace an answer: the regular checks deal with it.
    if (asked.current === tenantId && state.status !== "unreachable") setLicense(state);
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
    // The server answers for the licence; it is asked every few minutes, and
    // again when the page comes back into view. A check that cannot reach it
    // (the server restarting, a blip) keeps the last answer and asks again
    // within seconds; only a failure that lasts is shown.
    let live = true;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let failingSince: number | null = null;
    let answered = false;
    setLoading(true);
    asked.current = tenantId;

    const schedule = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(check, ms);
    };
    async function check() {
      if (busy || !tenantId) return;
      busy = true;
      const state = await fetchLicense(tenantId);
      busy = false;
      if (!live || asked.current !== tenantId) return;
      if (state.status !== "unreachable") {
        failures = 0;
        failingSince = null;
        answered = true;
        setLicense(state);
        setLoading(false);
        schedule(RECHECK_INTERVAL_MS);
        return;
      }
      failures += 1;
      failingSince ??= Date.now();
      const lasting = Date.now() - failingSince >= UNREACHABLE_GRACE_MS;
      const keepWaiting = answered ? !lasting : failures < FIRST_TRIES;
      if (!keepWaiting) {
        setLicense(state);
        setLoading(false);
      }
      schedule(RETRY_MS[Math.min(failures - 1, RETRY_MS.length - 1)]);
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        clearTimeout(timer);
        void check();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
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
