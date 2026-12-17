import { ScanFace, ShieldAlert, User, X } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { percent, type MatchAlert } from "@/lib/matchAlerts";
import type { PersonCategory } from "@/types/verification";

/** A watchlist category as a small badge, in the colours the verification
 *  panels use for it (a VIP's gold, a Blacklist red). */
const CATEGORY_BADGE: Record<PersonCategory, string> = {
  VIP: "bg-[rgba(201,168,76,0.15)] text-[#8A6D1F] dark:text-[#C9A84C]",
  Employee: "bg-primary/10 text-primary",
  Guest: "bg-muted text-muted-foreground",
  Blacklist: "bg-destructive/15 text-destructive",
};

export function CategoryBadge({ category }: { category: PersonCategory }) {
  return (
    <span className={`px-1.5 py-px rounded text-9 font-semibold uppercase tracking-wider whitespace-nowrap flex-shrink-0 ${CATEGORY_BADGE[category]}`}>
      {category}
    </span>
  );
}

export function FacePhoto({ src, size = 56 }: { src: string | null; size?: number }) {
  return (
    <div
      className="rounded-md overflow-hidden bg-muted flex-shrink-0 flex items-center justify-center"
      style={{ width: size, height: size }}
    >
      {src ? (
        <img src={src} alt="" className="w-full h-full object-cover" loading="lazy" />
      ) : (
        <User className="w-1/2 h-1/2 text-muted-foreground" strokeWidth={1.2} />
      )}
    </div>
  );
}

/** The pop-up for a new match (MatchAlertsProvider shows it with sonner). */
export function MatchAlertToast({ alert, onView, onClose }: {
  alert: MatchAlert;
  onView: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const watchlist = alert.category === "Blacklist";
  const time = new Date(alert.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return (
    <div
      role="alert"
      className={`w-[356px] max-w-[calc(100vw-2rem)] rounded-lg border bg-card text-card-foreground shadow-lg p-3 flex gap-3 ${
        watchlist ? "border-destructive/60" : "border-primary/30"
      }`}
    >
      <FacePhoto src={alert.photo} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 min-w-0">
          {watchlist ? (
            <ShieldAlert className="w-3.5 h-3.5 text-destructive flex-shrink-0" strokeWidth={1.8} />
          ) : (
            <ScanFace className="w-3.5 h-3.5 text-primary flex-shrink-0" strokeWidth={1.8} />
          )}
          <span className={`text-10 font-semibold uppercase tracking-wider truncate ${watchlist ? "text-destructive" : "text-primary"}`}>
            {watchlist ? t("alerts.watchlistMatch") : t("alerts.match")}
          </span>
          {/* "Watchlist match" already says it for a Blacklist person. */}
          {!watchlist && <CategoryBadge category={alert.category} />}
        </div>
        <p className="text-sm font-medium text-foreground truncate mt-0.5">{alert.name}</p>
        <p className="text-xs text-muted-foreground truncate">
          {alert.cameraName} · {percent(alert.confidence)} · {time}
        </p>
        <button type="button" onClick={onView} className="mt-1 text-xs text-primary hover:underline">
          {t("alerts.view")}
        </button>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label={t("alerts.dismiss")}
        className="self-start p-0.5 rounded text-muted-foreground hover:text-foreground"
      >
        <X className="w-3.5 h-3.5" strokeWidth={1.5} />
      </button>
    </div>
  );
}
