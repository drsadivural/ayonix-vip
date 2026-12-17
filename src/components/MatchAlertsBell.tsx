import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/contexts/I18nContext";
import { useMatchAlerts } from "@/contexts/MatchAlertsContext";
import { CategoryBadge, FacePhoto } from "@/components/MatchAlertToast";
import { ago, percent, type AlertSettings } from "@/lib/matchAlerts";

/**
 * The bell in the top bar: how many matches came since it was last opened,
 * the recent ones (newest first, the same person on the same camera within
 * a minute as one, with how many times), and how this browser announces a
 * new one. Opening it and closing it again marks them read.
 */
export function MatchAlertsBell() {
  const { alerts, unread, live, settings, updateSettings, markAllRead } = useMatchAlerts();
  const { t } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  const toggle = (key: keyof AlertSettings) => (on: boolean) => void updateSettings({ [key]: on });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) markAllRead();
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={unread > 0 ? `${t("alerts.title")} (${unread})` : t("alerts.title")}
          className="relative p-1.5 rounded text-muted-foreground hover:text-foreground hover:bg-accent/50 transition-colors"
        >
          <Bell className="w-4 h-4" strokeWidth={1.5} />
          {unread > 0 && (
            <span
              data-testid="alerts-unread"
              className="absolute -top-0.5 -end-0.5 min-w-[16px] h-4 px-1 rounded-full bg-destructive text-destructive-foreground text-9 font-semibold flex items-center justify-center"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[380px] max-w-[calc(100vw-1rem)] p-0">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-foreground">{t("alerts.title")}</span>
            <span
              className={`w-1.5 h-1.5 rounded-full ${live ? "bg-success" : "bg-muted-foreground/40"}`}
              title={live ? t("alerts.live") : undefined}
            />
          </div>
          {unread > 0 && (
            <button type="button" onClick={markAllRead} className="text-xs text-primary hover:underline">
              {t("alerts.markAllRead")}
            </button>
          )}
        </div>

        {alerts.length === 0 ? (
          <p className="px-4 py-8 text-xs text-muted-foreground text-center">{t("alerts.empty")}</p>
        ) : (
          <ul className="max-h-[360px] overflow-y-auto divide-y divide-border/60">
            {alerts.map((a) => (
              <li key={`${a.personId}-${a.cameraId}-${a.eventId}`} className={`flex gap-3 px-4 py-2.5 ${a.read ? "" : "bg-primary/5"}`}>
                <FacePhoto src={a.photo} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm text-foreground truncate">{a.name}</span>
                    <CategoryBadge category={a.category} />
                    {!a.read && <span className="ms-auto w-1.5 h-1.5 rounded-full bg-primary flex-shrink-0" />}
                  </div>
                  <p className="text-xs text-muted-foreground truncate">
                    {a.cameraName} · {percent(a.confidence)} · {ago(a.at)}
                    {a.count > 1 ? ` · ×${a.count}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="border-t border-border px-4 py-3 space-y-2.5">
          <Setting label={t("alerts.popups")} checked={settings.popups} onChange={toggle("popups")} />
          <Setting label={t("alerts.sound")} checked={settings.sound} onChange={toggle("sound")} />
          <Setting label={t("alerts.desktop")} checked={settings.desktop} onChange={toggle("desktop")} />
        </div>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            markAllRead();
            navigate("/events");
          }}
          className="w-full flex items-center justify-center gap-1 border-t border-border px-4 py-2.5 text-xs text-primary hover:bg-accent/50"
        >
          {t("alerts.viewEvents")}
          <ChevronRight className="w-3.5 h-3.5 rtl:rotate-180" strokeWidth={1.5} />
        </button>
      </PopoverContent>
    </Popover>
  );
}

function Setting({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3 text-xs text-foreground cursor-pointer">
      {label}
      <Switch checked={checked} onCheckedChange={onChange} className="scale-75 origin-right" aria-label={label} />
    </label>
  );
}
