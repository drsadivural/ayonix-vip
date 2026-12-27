/**
 * The notification centre in the top bar: what the alert rules told the
 * signed-in person (user_notifications in
 * supabase/migrations/20270101100000_alert_rules.sql). How many are unread,
 * the recent ones with their urgency, each leading to its alert or incident,
 * and marking them read.
 *
 * It asks again every half minute. Where the server has no such table, or
 * the question fails, it shows nothing at all: the top bar must never break
 * over it.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Inbox } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, type Locale } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import { isOfflineMode } from "@/lib/offlineMode";

export interface UserNotification {
  id: string;
  title: string;
  body: string;
  severity: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

// The few words this needs, here rather than in src/locales (which every
// visitor downloads before signing in) or with the Alert rules page (which
// only its visitors load).
const WORDS: Record<Locale, { title: string; unread: string; markAll: string; empty: string }> = {
  en: { title: "Notifications", unread: "{n} unread", markAll: "Mark all as read", empty: "No notifications yet." },
  ja: { title: "通知", unread: "未読 {n} 件", markAll: "すべて既読にする", empty: "通知はまだありません。" },
  ar: { title: "الإشعارات", unread: "{n} غير مقروءة", markAll: "تحديد الكل كمقروء", empty: "لا توجد إشعارات بعد." },
  es: { title: "Notificaciones", unread: "{n} sin leer", markAll: "Marcar todo como leído", empty: "Aún no hay notificaciones." },
  ru: { title: "Уведомления", unread: "Непрочитанных: {n}", markAll: "Отметить все как прочитанные", empty: "Уведомлений пока нет." },
};

const SEVERITY_DOT: Record<string, string> = {
  critical: "bg-destructive",
  high: "bg-destructive",
  medium: "bg-warning",
  low: "bg-muted-foreground",
};
const severityDot = (severity: string): string => SEVERITY_DOT[severity] ?? "bg-muted-foreground";

/** "5 minutes ago", "2 hours ago", then the date, as the language writes them. */
function notificationTime(iso: string, locale: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const seconds = Math.max(0, Math.round((now - t) / 1000));
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  if (seconds < 60) return relative.format(0, "minute");
  if (seconds < 3600) return relative.format(-Math.floor(seconds / 60), "minute");
  if (seconds < 86_400) return relative.format(-Math.floor(seconds / 3600), "hour");
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(t);
}

/** Only a path inside the console is followed: a notification never leads elsewhere. */
const internalLink = (link: string | null): string | null => (link && /^\/(?!\/)/.test(link) ? link : null);

// Newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

const LISTED = 30;

async function readNotifications(userId: string): Promise<{ items: UserNotification[]; unread: number }> {
  const [list, count] = await Promise.all([
    db.from("user_notifications").select("id, title, body, severity, link, read_at, created_at")
      .eq("user_id", userId).order("created_at", { ascending: false }).limit(LISTED),
    db.from("user_notifications").select("id", { count: "exact", head: true }).eq("user_id", userId).is("read_at", null),
  ]);
  if (list.error) throw new Error(list.error.message);
  const items = (list.data ?? []) as UserNotification[];
  // Where the count could not be had, count what is listed.
  const unread = count.error || typeof count.count !== "number" ? items.filter((n) => !n.read_at).length : count.count;
  return { items, unread };
}

export function NotificationBell() {
  const { user } = useAuth();
  const { locale } = useI18n();
  const words = WORDS[locale] ?? WORDS.en;
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const userId = user?.id ?? "";
  const key = ["user-notifications", userId];

  const query = useQuery({
    queryKey: key,
    queryFn: () => readNotifications(userId),
    enabled: !!userId && !isOfflineMode,
    retry: false,
    // A server without the table is asked again only now and then.
    refetchInterval: (q) => (q.state.status === "error" ? 300_000 : 30_000),
  });

  const markRead = useMutation({
    mutationFn: async (ids: string[] | null) => {
      const { error } = await db.rpc("notifications_mark_read", { p_ids: ids });
      if (error) throw new Error(error.message);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  if (query.isError || !query.data) return null;
  const { items, unread } = query.data;
  const label = unread > 0 ? `${words.title} (${words.unread.replace("{n}", String(unread))})` : words.title;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={words.title}
          data-testid="notification-bell"
          className="relative grid h-10 w-10 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Inbox className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          {unread > 0 && (
            <span
              data-testid="notification-unread"
              className="absolute end-0.5 top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-destructive px-1 text-9 font-semibold text-destructive-foreground"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[380px] max-w-[calc(100vw-1rem)] p-0" data-testid="notification-list">
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2">
          <span className="text-sm font-medium text-foreground">{words.title}</span>
          {unread > 0 && (
            <button
              type="button"
              data-testid="notification-mark-all"
              disabled={markRead.isPending}
              onClick={() => markRead.mutate(null)}
              className="min-h-10 text-xs text-primary hover:underline disabled:opacity-60"
            >
              {words.markAll}
            </button>
          )}
        </div>
        {items.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-muted-foreground">{words.empty}</p>
        ) : (
          <ul className="max-h-[420px] divide-y divide-border/60 overflow-y-auto">
            {items.map((n) => {
              const to = internalLink(n.link);
              const content = (
                <>
                  <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${severityDot(n.severity)}`} />
                  <span className="min-w-0 flex-1">
                    <span className={`block text-sm text-foreground [overflow-wrap:anywhere] ${n.read_at ? "" : "font-semibold"}`}>{n.title}</span>
                    {n.body && <span className="mt-0.5 block text-xs text-muted-foreground [overflow-wrap:anywhere]">{n.body}</span>}
                    <span className="mt-0.5 block text-xs text-muted-foreground">{notificationTime(n.created_at, locale)}</span>
                  </span>
                  {!n.read_at && <span aria-hidden className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />}
                </>
              );
              const row = `flex min-h-10 w-full gap-3 px-4 py-2.5 text-start ${n.read_at ? "" : "bg-primary/5"}`;
              return (
                <li key={n.id} data-testid={`notification-${n.id}`}>
                  {to ? (
                    <Link
                      to={to}
                      className={`${row} hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-none`}
                      onClick={() => {
                        setOpen(false);
                        if (!n.read_at) markRead.mutate([n.id]);
                      }}
                    >
                      {content}
                    </Link>
                  ) : (
                    <div className={row}>{content}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
