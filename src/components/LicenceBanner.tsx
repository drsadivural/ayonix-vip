/**
 * Across the top of every page: the licence, when it needs attention. Who
 * reaches the console without a valid one (a platform administrator, or
 * anyone while the licence service cannot be asked) is told that the server
 * detects and recognises no faces until one is activated.
 */
import { Link } from "react-router-dom";
import { AlertTriangle, ShieldX } from "lucide-react";
import { useLicense } from "@/contexts/LicenseContext";
import { useAuth } from "@/contexts/AuthContext";
import { isOfflineMode } from "@/lib/offlineMode";

/** Days before the end at which the console starts saying so. */
export const EXPIRY_NOTICE_DAYS = 14;

export function LicenceBanner() {
  const { license, isLicensed, loading } = useLicense();
  const { isTrial } = useAuth();
  if (loading || isOfflineMode || isTrial || license.status === "trial") return null;

  if (license.status === "unreachable") {
    return (
      <Banner tone="warn">
        The licence could not be checked just now. The server keeps checking it, and without a valid one it detects and recognises no faces.
      </Banner>
    );
  }
  if (!isLicensed) {
    return (
      <Banner tone="stop" link>
        {license.errorMessage || "This company has no licence."} Face detection and recognition are stopped until one is activated.
      </Banner>
    );
  }
  const over = license.cameras.max !== null ? license.cameras.used - license.cameras.max : 0;
  if (over > 0) {
    return (
      <Banner tone="warn" link>
        {`${license.cameras.used} cameras, and the licence allows ${license.cameras.max}: the ${over} added last are not processed. Remove some, or activate a licence for more.`}
      </Banner>
    );
  }
  if (license.daysRemaining <= EXPIRY_NOTICE_DAYS) {
    return (
      <Banner tone="warn" link>
        {`The licence ends in ${license.daysRemaining} day${license.daysRemaining === 1 ? "" : "s"}. After that, faces are neither detected nor recognised.`}
      </Banner>
    );
  }
  return null;
}

function Banner({ tone, link, children }: { tone: "stop" | "warn"; link?: boolean; children: React.ReactNode }) {
  const Icon = tone === "stop" ? ShieldX : AlertTriangle;
  return (
    <div
      role={tone === "stop" ? "alert" : "status"}
      data-testid="licence-banner"
      className={`mb-6 flex items-start gap-3 rounded border px-4 py-3 text-sm ${
        tone === "stop" ? "border-destructive/30 bg-destructive/10 text-destructive" : "border-warning/30 bg-warning/10 text-foreground"
      }`}
    >
      <Icon className={`mt-0.5 h-4 w-4 flex-shrink-0 ${tone === "stop" ? "text-destructive" : "text-warning"}`} strokeWidth={1.5} />
      <p className="flex-1">{children}</p>
      {link && (
        <Link to="/license" className="whitespace-nowrap text-xs font-medium text-primary hover:underline">
          License
        </Link>
      )}
    </div>
  );
}
