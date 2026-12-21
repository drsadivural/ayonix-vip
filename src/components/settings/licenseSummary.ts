/**
 * The company's licence in a few words, for its row in Settings (System &
 * preferences): its state ("Active", "Free test", "Expired"…), in the tone
 * that state is drawn in, and how long it has left ("3,650 days remaining").
 */
import { useI18n } from "@/contexts/I18nContext";
import type { LicenseState, LicenseStatus } from "@/lib/license";
import { useSettingsText, type SettingsTextKey } from "./strings";

const STATE: Record<LicenseStatus, { label: SettingsTextKey | null; tone: string }> = {
  active: { label: null, tone: "bg-success/15 text-success" },
  trial: { label: "trial", tone: "bg-primary/10 text-primary" },
  expired: { label: "expired", tone: "bg-warning/15 text-warning" },
  invalid: { label: "invalid", tone: "bg-destructive/10 text-destructive" },
  not_activated: { label: "notActivated", tone: "bg-muted text-muted-foreground" },
  unreachable: { label: "unreachable", tone: "bg-warning/15 text-warning" },
};

export interface LicenseSummary {
  /** "Active", "Free test", "Expired"… */
  status: string;
  /** The classes the status is drawn with. */
  tone: string;
  /** "3,650 days remaining", "No expiry date", "Expired on November 30, 2026"… */
  standing: string;
}

export function useLicenseSummary(license: LicenseState): LicenseSummary {
  const { t } = useI18n();
  const text = useSettingsText();
  const state = STATE[license.status] ?? STATE.not_activated;
  let standing: string;
  switch (license.status) {
    case "active":
    case "trial":
      standing = Number.isFinite(license.daysRemaining)
        ? `${text.number(license.daysRemaining)} ${text.daysRemaining(license.daysRemaining)}`
        : text("noExpiry");
      break;
    case "expired":
      standing = license.expiryDate ? text("expiredOn", { date: text.date(license.expiryDate) }) : text("expired");
      break;
    case "invalid":
      standing = text("notValid");
      break;
    case "unreachable":
      standing = text("checkingAgain");
      break;
    default:
      standing = text("noLicense");
  }
  return { status: state.label ? text(state.label) : t("settings.licenseActive"), tone: state.tone, standing };
}
