import { Suspense } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useLicense } from "@/contexts/LicenseContext";
import { AppLayout } from "@/components/AppLayout";
import { Skeleton } from "@/components/ui/skeleton";
import { isOfflineMode } from "@/lib/offlineMode";

export const GuardFallback = () => (
  <div className="min-h-screen bg-background flex items-center justify-center">
    <div className="space-y-4 w-64">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  </div>
);

/** Session guard — sends signed-out visitors to /login. */
export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { session, loading } = useAuth();

  // In offline mode, skip auth entirely
  if (isOfflineMode) return <>{children}</>;

  if (loading) return <GuardFallback />;
  if (!session) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

/** License guard — blocks product pages when unlicensed (skipped for trial users). */
export function RequireLicense({ children }: { children: React.ReactNode }) {
  const { isLicensed, loading } = useLicense();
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

  if (!isLicensed) return <Navigate to="/license" replace />;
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
    <Suspense fallback={<PageFallback />}>{children}</Suspense>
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
