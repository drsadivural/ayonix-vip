/** Small pieces of the Sites page: a panel, a status dot, a camera's badges, a list to tick, a field. */
import type { ReactNode } from "react";
import { BellRing, ShieldAlert, type LucideIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { STATUS_TONE, statusOf } from "./present";
import { useSitesText } from "./strings";

export const DIALOG_CLASS = "max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg grid-cols-[minmax(0,1fr)] overflow-y-auto overflow-x-hidden rounded-xl";

export function Panel({ title, icon: Icon, actions, children, className, testId }: {
  title: string;
  icon?: LucideIcon;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <section data-testid={testId} className={cn("overflow-hidden rounded-2xl border border-border bg-card shadow-sm", className)}>
      <div className="flex min-h-[3.5rem] flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 bg-muted/40 px-4 py-2 sm:px-5">
        {Icon ? <Icon className="h-5 w-5 shrink-0 text-foreground" strokeWidth={1.5} aria-hidden /> : null}
        <h2 className="min-w-0 flex-1 truncate text-base font-display text-foreground">{title}</h2>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}

export function StatusDot({ status, className }: { status: string | null | undefined; className?: string }) {
  return <span aria-hidden className={cn("inline-block h-2.5 w-2.5 shrink-0 rounded-full", STATUS_TONE[statusOf(status)].dot, className)} />;
}

export function StatusLabel({ status }: { status: string | null | undefined }) {
  const text = useSitesText();
  const s = statusOf(status);
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-xs", STATUS_TONE[s].text)}>
      <StatusDot status={s} />
      {text(`status.${s}`)}
    </span>
  );
}

/** The marks on a camera that has something open: an alert (red bell), an incident (amber shield). */
export function OpenBadges({ alerts, incidents, className }: { alerts: number; incidents: number; className?: string }) {
  const text = useSitesText();
  if (!alerts && !incidents) return null;
  return (
    <span className={cn("inline-flex items-center gap-0.5", className)}>
      {alerts > 0 && (
        <span data-testid="alert-badge" title={text("openAlerts", { n: alerts })} className="grid h-4 w-4 place-items-center rounded-full bg-destructive text-white ring-2 ring-card">
          <BellRing className="h-2.5 w-2.5" strokeWidth={2.5} aria-hidden />
          <span className="sr-only">{text("alertBadge")}</span>
        </span>
      )}
      {incidents > 0 && (
        <span data-testid="incident-badge" title={text("openIncidents", { n: incidents })} className="grid h-4 w-4 place-items-center rounded-full bg-warning text-white ring-2 ring-card">
          <ShieldAlert className="h-2.5 w-2.5" strokeWidth={2.5} aria-hidden />
          <span className="sr-only">{text("incidentBadge")}</span>
        </span>
      )}
    </span>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{children}</p>;
}

export function Empty({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-border px-5 py-8 text-center">
      {title ? <p className="text-sm font-medium text-foreground">{title}</p> : null}
      {children ? <div className={cn("mx-auto max-w-md text-xs text-muted-foreground", title && "mt-1")}>{children}</div> : null}
    </div>
  );
}

/** Things to tick, each a whole row to press. */
export function TickList({ items, chosen, onChange, label }: {
  items: { id: string; label: string; hint?: string; lead?: ReactNode }[];
  chosen: string[];
  onChange: (ids: string[]) => void;
  label: string;
}) {
  return (
    <ul aria-label={label} className="max-h-64 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border">
      {items.map((item) => {
        const on = chosen.includes(item.id);
        return (
          <li key={item.id}>
            <label className="flex min-h-[2.75rem] cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent/40">
              <Checkbox checked={on} onCheckedChange={(v) => onChange(v ? [...chosen, item.id] : chosen.filter((id) => id !== item.id))} />
              {item.lead}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-foreground">{item.label}</span>
                {item.hint ? <span className="block truncate text-xs text-muted-foreground">{item.hint}</span> : null}
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

export function Field({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-sm font-medium text-foreground">{label}</label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
