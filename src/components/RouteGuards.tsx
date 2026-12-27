import { Suspense, useEffect, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useLicense } from "@/contexts/LicenseContext";
import { MfaGate } from "@/components/security/MfaGate";
import { LicenceBanner } from "@/components/LicenceBanner";
import { AppLayout } from "@/components/AppLayout";
import { Skeleton } from "@/components/ui/skeleton";
import { isOfflineMode } from "@/lib/offlineMode";
import { lazyPage } from "@/lib/lazyPage";
import { PageErrorBoundary } from "@/components/AppErrorBoundary";

export const GuardFallback = () => (
  <div className="min-h-screen bg-background flex items-center justify-center">
    <div className="space-y-4 w-64">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  </div>
);

/** Session guard — sends signed-out visitors to /login, and asks for the second step where one is due. */
export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { session, loading } = useAuth();

  // In offline mode, skip auth entirely
  if (isOfflineMode) return <>{children}</>;

  if (loading) return <GuardFallback />;
  if (!session) return <Navigate to="/login" replace />;
  return <MfaGate fallback={<GuardFallback />}>{children}</MfaGate>;
}

/** License guard — blocks product pages when unlicensed (skipped for trial users). */
export function RequireLicense({ children }: { children: React.ReactNode }) {
  const { isLicensed, loading, license } = useLicense();
  const { isTrial, isPlatformAdmin, profileLoaded } = useAuth();

  // On-premise builds have no cloud tenant to hold a license, and RequireAuth
  // already waves offline mode through — stay consistent with it.
  if (isOfflineMode) return <>{children}</>;

  // `isTrial` and `isPlatformAdmin` both default to false until the profile
  // lands, and AuthContext clears `loading` before that happens. Deciding early
  // would bounce a trial user to /license, which does not send them back.
  if (!profileLoaded || loading) return <GuardFallback />;

  // Trial users bypass the license gate entirely; platform admins run the
  // platform rather than license it, so a missing license must not lock them
  // out of the tenant console.
  if (isTrial || isPlatformAdmin) return <>{children}</>;

  // A licence service that could not be asked locks no one out: the server
  // refuses faces by itself without a licence (LicenceBanner says so).
  if (!isLicensed && license?.status !== "unreachable") return <Navigate to="/license" replace />;
  return <>{children}</>;
}

/** Shown while a lazily-loaded route chunk is in flight. */
export const PageFallback = () => (
  <div className="p-8 space-y-4" role="status" aria-label="Loading page">
    <Skeleton className="h-8 w-64" />
    <Skeleton className="h-4 w-96" />
    <Skeleton className="h-64 w-full" />
  </div>
);

// The Suspense boundary sits inside AppLayout so the sidebar and top bar stay
// put while a route chunk downloads — only the content area swaps.
const MainLayout = ({ children }: { children: React.ReactNode }) => (
  <AppLayout>
    <PageErrorBoundary>
      <Suspense fallback={<PageFallback />}>{children}</Suspense>
    </PageErrorBoundary>
  </AppLayout>
);

/**
 * Authenticated, but not license-gated. For /license itself, which an
 * unlicensed user has to be able to reach in order to enter a key.
 */
export const ProtectedRoute = ({ children }: { children: React.ReactNode }) => (
  <RequireAuth>
    <MainLayout>{children}</MainLayout>
  </RequireAuth>
);

/** Authenticated and licensed. The default for every product route. */
export const LicensedRoute = ({ children }: { children: React.ReactNode }) => (
  <RequireAuth>
    <RequireLicense>
      <MainLayout>{children}</MainLayout>
    </RequireLicense>
  </RequireAuth>
);

const Verification = lazyPage(() => import("@/pages/Verification"));

/** The one route whose page survives navigating away from it. */
export const KEPT_ALIVE_PATH = "/verification";

/**
 * Layout route for every licensed page: the guards and the app shell are
 * mounted once, and pages swap underneath them through <Outlet />.
 *
 * Verification is the exception. Once opened it stays mounted for the rest of
 * the session and is only hidden while another page is showing, so coming
 * back finds it exactly as it was left — camera still running, matches and
 * selections intact — instead of a fresh page that has to ask for the camera
 * and start over. Unmounting it was what stopped the camera: its stream hook
 * releases the device on unmount.
 *
 * Hidden is still in the document, so the video keeps decoding and
 * recognition keeps running while you are elsewhere, as it would at a desk
 * with the camera left on. Signing out unmounts this shell — /login is
 * outside it — and with it the camera.
 */
export function LicensedShell() {
  const { pathname } = useLocation();
  const onVerification = pathname === KEPT_ALIVE_PATH;
  const [opened, setOpened] = useState(onVerification);

  useEffect(() => {
    if (onVerification) setOpened(true);
  }, [onVerification]);

  return (
    <RequireAuth>
      <RequireLicense>
        <AppLayout>
          <LicenceBanner />
          {(opened || onVerification) && (
            <div hidden={!onVerification} data-keep-alive="verification">
              <PageErrorBoundary>
                <Suspense fallback={<PageFallback />}>
                  <Verification visible={onVerification} />
                </Suspense>
              </PageErrorBoundary>
            </div>
          )}
          {!onVerification && (
            <PageErrorBoundary>
              <Suspense fallback={<PageFallback />}>
                <Outlet />
              </Suspense>
            </PageErrorBoundary>
          )}
        </AppLayout>
      </RequireLicense>
    </RequireAuth>
  );
}
