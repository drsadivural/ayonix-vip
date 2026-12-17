import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/contexts/TenantContext";
import { useI18n } from "@/contexts/I18nContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { photoUrl } from "@/hooks/useCameraFaces";
import { MatchAlertToast } from "@/components/MatchAlertToast";
import {
  addSighting, chime, loadSettings, markAllRead as markRead, percent, saveSettings, toSighting, unlockSound, unreadCount,
  type AlertSettings, type LogRow, type MatchAlert,
} from "@/lib/matchAlerts";

const SELECT = "id, created_at, camera_id, person_id, matched, confidence, thumbnail_url, metadata, persons(display_name, tags)";
/** The matches of the last day are listed when the console opens (as read). */
const HISTORY_MS = 86_400_000;
const HISTORY_ROWS = 20;

export interface MatchAlertsValue {
  alerts: MatchAlert[];
  unread: number;
  /** Whether new matches are coming in (the realtime subscription is up). */
  live: boolean;
  settings: AlertSettings;
  updateSettings: (patch: Partial<AlertSettings>) => Promise<void>;
  markAllRead: () => void;
}

const NONE: MatchAlertsValue = {
  alerts: [],
  unread: 0,
  live: false,
  settings: loadSettings(null),
  updateSettings: async () => {},
  markAllRead: () => {},
};

const MatchAlertsContext = createContext<MatchAlertsValue>(NONE);

export const useMatchAlerts = () => useContext(MatchAlertsContext);

const toastId = (a: MatchAlert) => `match-${a.personId}-${a.cameraId ?? "webcam"}`;

/**
 * Listens for recognitions of the signed-in company (verification_logs, as
 * they are recorded) and turns each match into an alert: a pop-up, a chime,
 * a desktop notification while the console is in the background, and an
 * entry under the bell (MatchAlertsBell). Inside the app shell, so it runs
 * on every page, the surveillance console included.
 */
export function MatchAlertsProvider({ children }: { children: ReactNode }) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  const navigate = useNavigate();
  const { t } = useI18n();
  const [alerts, setAlerts] = useState<MatchAlert[]>([]);
  const [settings, setSettings] = useState<AlertSettings>(() => loadSettings());
  const [live, setLive] = useState(false);

  const alertsRef = useRef<MatchAlert[]>([]);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const announce = useCallback((alert: MatchAlert) => {
    const s = settingsRef.current;
    const view = () => navigateRef.current("/events");
    if (s.popups) {
      toast.custom(
        (id) => (
          <MatchAlertToast
            alert={alert}
            onView={() => {
              toast.dismiss(id);
              view();
            }}
            onClose={() => toast.dismiss(id)}
          />
        ),
        { id: toastId(alert), duration: alert.category === "Blacklist" ? 20_000 : 8_000 },
      );
    }
    if (s.sound) chime(alert.category);
    // A system notification only when the console is out of sight: in sight, the pop-up says it.
    if (s.desktop && typeof document !== "undefined" && document.hidden && typeof Notification !== "undefined"
      && Notification.permission === "granted") {
      try {
        const n = new Notification(alert.category === "Blacklist" ? `⚠ ${alert.name}` : alert.name, {
          body: `${alert.cameraName} · ${percent(alert.confidence)}`,
          icon: alert.photo ?? "/ayonix-logo.png",
          tag: toastId(alert),
        });
        n.onclick = () => {
          window.focus();
          view();
          n.close();
        };
      } catch {
        // some browsers allow notifications only from a service worker
      }
    }
  }, []);

  const take = useCallback((row: LogRow, seen: boolean) => {
    const sighting = toSighting(row, photoUrl);
    if (!sighting) return;
    const { alerts: next, alert, fresh } = addSighting(alertsRef.current, sighting, undefined, seen);
    alertsRef.current = next;
    setAlerts(next);
    if (fresh && !seen) announce(alert);
  }, [announce]);

  useEffect(() => {
    alertsRef.current = [];
    setAlerts([]);
    if (isOfflineMode || !tenantId) return;
    let cancelled = false;

    supabase
      .from("verification_logs")
      .select(SELECT)
      .eq("tenant_id", tenantId)
      .eq("matched", true)
      .gte("created_at", new Date(Date.now() - HISTORY_MS).toISOString())
      .order("created_at", { ascending: false })
      .limit(HISTORY_ROWS)
      .then(({ data }) => {
        if (cancelled || !data) return;
        for (const row of [...(data as unknown as LogRow[])].reverse()) take(row, true);
      });

    const channel = supabase
      .channel(`match-alerts-${tenantId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "verification_logs", filter: `tenant_id=eq.${tenantId}` },
        async (payload) => {
          const row = payload.new as Partial<LogRow>;
          // An unknown face is not an alert.
          if (!row?.id || !row.matched || !row.person_id) return;
          const { data } = await supabase.from("verification_logs").select(SELECT).eq("id", row.id).maybeSingle();
          if (cancelled) return;
          take(((data as unknown as LogRow | null) ?? (row as LogRow)), false);
        },
      )
      .subscribe((status) => {
        if (!cancelled) setLive(status === "SUBSCRIBED");
      });

    return () => {
      cancelled = true;
      setLive(false);
      supabase.removeChannel(channel);
    };
  }, [tenantId, take]);

  const updateSettings = useCallback(async (patch: Partial<AlertSettings>) => {
    let next = { ...settingsRef.current, ...patch };
    if (patch.sound) unlockSound(); // a click: the browser now lets the page make sound
    if (patch.desktop) {
      if (typeof Notification === "undefined") {
        next = { ...next, desktop: false };
        toast.error(t("alerts.desktopUnsupported"));
      } else if (Notification.permission !== "granted") {
        const answer = await Notification.requestPermission().catch(() => "denied" as NotificationPermission);
        if (answer !== "granted") {
          next = { ...next, desktop: false };
          toast.error(t("alerts.desktopBlocked"));
        }
      }
    }
    settingsRef.current = next;
    setSettings(next);
    saveSettings(next);
  }, [t]);

  const markAllRead = useCallback(() => {
    const next = markRead(alertsRef.current);
    if (next === alertsRef.current) return;
    alertsRef.current = next;
    setAlerts(next);
  }, []);

  const value = useMemo<MatchAlertsValue>(
    () => ({ alerts, unread: unreadCount(alerts), live, settings, updateSettings, markAllRead }),
    [alerts, live, settings, updateSettings, markAllRead],
  );

  return <MatchAlertsContext.Provider value={value}>{children}</MatchAlertsContext.Provider>;
}
