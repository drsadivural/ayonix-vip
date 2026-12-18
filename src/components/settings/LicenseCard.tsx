import { ChevronRight, KeyRound } from "lucide-react";
import { Link } from "react-router-dom";
import { useI18n } from "@/contexts/I18nContext";
import type { LicenseState, LicenseStatus } from "@/lib/license";
import { cn } from "@/lib/utils";
import { useSettingsText, type SettingsTextKey } from "./strings";

const BADGE: Record<LicenseStatus, { label: SettingsTextKey | null; tone: string }> = {
  active: { label: null, tone: "bg-success/15 text-success" },
  trial: { label: "trial", tone: "bg-primary/10 text-primary" },
  expired: { label: "expired", tone: "bg-warning/15 text-warning" },
  invalid: { label: "invalid", tone: "bg-destructive/10 text-destructive" },
  not_activated: { label: "notActivated", tone: "bg-muted text-muted-foreground" },
  unreachable: { label: "unreachable", tone: "bg-warning/15 text-warning" },
};

/** The figure in large type and what it counts, or a sentence where there is no figure. */
function useStanding(license: LicenseState): { figure: string | null; caption: string } {
  const text = useSettingsText();
  switch (license.status) {
    case "active":
    case "trial":
      return Number.isFinite(license.daysRemaining)
        ? { figure: text.number(license.daysRemaining), caption: text.daysRemaining(license.daysRemaining) }
        : { figure: null, caption: text("noExpiry") };
    case "expired":
      return { figure: null, caption: license.expiryDate ? text("expiredOn", { date: text.date(license.expiryDate) }) : text("expired") };
    case "invalid":
      return { figure: null, caption: text("notValid") };
    case "unreachable":
      return { figure: null, caption: text("checkingAgain") };
    default:
      return { figure: null, caption: text("noLicense") };
  }
}

/** The company's licence at a glance, at the top of Settings: its state, the days it has left, and the way to it. */
export function LicenseCard({ license }: { license: LicenseState }) {
  const { t } = useI18n();
  const text = useSettingsText();
  const badge = BADGE[license.status] ?? BADGE.not_activated;
  const { figure, caption } = useStanding(license);
  const runnable = license.status === "active" || license.status === "trial";

  return (
    <section
      data-testid="settings-license"
      aria-labelledby="settings-license-title"
      className="flex flex-wrap items-center gap-x-6 gap-y-4 rounded-2xl border-[1.5px] border-primary/70 bg-card px-6 py-5 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 sm:gap-x-6">
        <div className="grid h-16 w-16 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <KeyRound className="h-7 w-7" strokeWidth={1.75} aria-hidden />
        </div>
        <div aria-hidden className="hidden h-10 w-px bg-border sm:block" />
        <h2 id="settings-license-title" className="font-body text-2xl font-semibold tracking-normal text-foreground">
          {t("settings.license")}
        </h2>
        <span data-testid="settings-license-status" className={cn("rounded-full px-4 py-1 text-base font-semibold", badge.tone)}>
          {badge.label ? text(badge.label) : t("settings.licenseActive")}
        </span>
      </div>
      <div aria-hidden className="hidden h-10 w-px bg-border md:block" />
      <p data-testid="settings-license-days" className="flex min-w-0 flex-wrap items-baseline gap-x-3">
        {figure && <span className="font-body text-4xl font-bold tabular-nums tracking-tight text-primary">{figure}</span>}
        <span className="text-lg text-muted-foreground">{caption}</span>
      </p>
      <Link
        to="/license"
        className="ms-auto inline-flex items-center gap-2 rounded-xl border-[1.5px] border-primary px-6 py-3 text-base font-semibold text-primary transition-colors hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {runnable || license.status === "unreachable" ? text("viewLicense") : text("activateLicense")}
        <ChevronRight className="h-5 w-5 rtl:rotate-180" strokeWidth={2} aria-hidden />
      </Link>
    </section>
  );
}
