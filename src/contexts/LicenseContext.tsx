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
/**
 * The most one gap between two failed checks counts towards that: a longer
 * gap is the computer asleep or the page's timers slowed in the background,
 * not the server failing all that time.
 */
export const MAX_FAILING_STEP_MS = 35_000;
/** First checks that may fail (the server starting) before the console says it could not check. */
const FIRST_TRIES = 3;

const pageHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
const browserOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/** The current company's licence, as the server checks it (license-api). */
export function LicenseProvider({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id ?? null;
  const { currentTenant, loading: tenantLoading } = useTenant();
  const tenantId = currentTenant?.id ?? null;
  const [license, setLicense] = useState<LicenseState>(NO_LICENSE);
  const [loading, setLoading] = useState(true);
  // The company the current answer is for. Until the server has answered for
  // the signed-in person's company the licence is unknown, not absent: the
  // profile, the company and the licence each arrive in their own render,
  // and a guard that read "no licence" in between sent a licensed person to
  // the License page on every reload.
  const [settledFor, setSettledFor] = useState<string | null>(null);
  const expectedTenant = tenantId ?? user?.tenantId ?? null;
  const pending = !isOfflineMode && !!userId && expectedTenant !== null && settledFor !== expectedTenant;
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
    // again when the page comes back into view or the network comes back. A
    // check that cannot reach it (the server restarting, a blip) keeps the
    // last answer and asks again within seconds; only a failure that lasts
    // while the page is in view and the computer online is shown. The time a
    // computer sleeps, or a page waits in the background with its timers
    // slowed, does not count as the server failing.
    let live = true;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let failingFor = 0;
    let lastFailure: number | null = null;
    let answered = false;
    setLoading(true);
    asked.current = tenantId;

    const schedule = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(check, ms);
    };
    const startOver = () => {
      failures = 0;
      failingFor = 0;
      lastFailure = null;
    };
    async function check() {
      if (busy || !tenantId) return;
      if (browserOffline()) {
        // No network here: nothing to ask. Asked again as soon as it is back.
        startOver();
        schedule(RETRY_MS[RETRY_MS.length - 1]);
        return;
      }
      busy = true;
      const state = await fetchLicense(tenantId);
      busy = false;
      if (!live || asked.current !== tenantId) return;
      if (state.status !== "unreachable") {
        startOver();
        answered = true;
        setLicense(state);
        setSettledFor(tenantId);
        setLoading(false);
        schedule(RECHECK_INTERVAL_MS);
        return;
      }
      if (pageHidden() || browserOffline()) {
        // Out of sight, or the network went while asking: not counted. The
        // page asks again as soon as it is in view or online.
        startOver();
        schedule(RETRY_MS[RETRY_MS.length - 1]);
        return;
      }
      failures += 1;
      const at = Date.now();
      if (lastFailure !== null) failingFor += Math.min(Math.max(at - lastFailure, 0), MAX_FAILING_STEP_MS);
      lastFailure = at;
      const lasting = failingFor >= UNREACHABLE_GRACE_MS;
      const keepWaiting = answered ? !lasting : failures < FIRST_TRIES;
      if (!keepWaiting) {
        setLicense(state);
        setSettledFor(tenantId);
        setLoading(false);
      }
      schedule(RETRY_MS[Math.min(failures - 1, RETRY_MS.length - 1)]);
    }
    const askNow = () => {
      startOver();
      clearTimeout(timer);
      void check();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") askNow();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", askNow);
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", askNow);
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
    <LicenseContext.Provider value={{ license, isLicensed: isRunnable(license), loading: loading || pending, activate, deactivate, recheck }}>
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
