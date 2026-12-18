/** Each section's own page: the settings it holds (listed in registry.ts), drawn as the design's cards. */
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { Check, ChevronRight, Lock, ShieldCheck, Users, type LucideIcon } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { cn } from "@/lib/utils";
import { ControlRows, SettingsPanel, type Control } from "./controls";
import {
  CAMERA_DEFAULTS, DISPLAY, ENTERPRISE_ONLY, LANGUAGES, MATCHING, PRIVACY, ROLES, SECURITY, STRICT_VALIDATION, SYSTEM,
  languageNames, useEnterprise, type SectionId,
} from "./registry";
import { useSettingsText, type SettingsTextKey } from "./strings";

function LanguagePicker() {
  const { t, locale, setLocale } = useI18n();
  return (
    <SettingsPanel>
      <div role="radiogroup" aria-label={t("settings.language")} className="grid gap-3 p-4 sm:grid-cols-2">
        {LANGUAGES.map((code) => {
          const active = locale === code;
          const { own, shown } = languageNames(code, locale);
          return (
            <button
              key={code}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setLocale(code)}
              className={cn(
                "flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active ? "border-primary bg-primary/5" : "border-border hover:border-primary/40 hover:bg-accent/40",
              )}
            >
              <span className="min-w-0">
                <span lang={code} className="block text-base font-semibold text-foreground">{own}</span>
                {shown.toLocaleLowerCase() !== own.toLocaleLowerCase() && (
                  <span className="block text-sm text-muted-foreground">{shown}</span>
                )}
              </span>
              {active && <Check className="h-5 w-5 shrink-0 text-primary" strokeWidth={2} aria-hidden />}
            </button>
          );
        })}
      </div>
    </SettingsPanel>
  );
}

function SecurityBody() {
  const { t } = useI18n();
  const { currentRole, isPlatformAdmin } = useAuth();
  const enterprise = useEnterprise();
  const controls = useMemo<Control[]>(
    () => SECURITY.map((c) => (ENTERPRISE_ONLY.has(c.key) ? ({ ...c, disabled: () => !enterprise } as Control) : c)),
    [enterprise],
  );
  return (
    <>
      <SettingsPanel>
        <ControlRows controls={controls} />
      </SettingsPanel>
      {!enterprise && (
        <div className="flex items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 px-5 py-4">
          <Lock className="h-5 w-5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden />
          <p className="text-sm text-muted-foreground">{t("settings.ssoRequiresEnterprise")}</p>
        </div>
      )}
      {(isPlatformAdmin || currentRole === "admin") && (
        <LinkRow to="/admin/audit" icon={ShieldCheck} label={t("settings.viewAuditLogs")} />
      )}
    </>
  );
}

function RolesBody() {
  const { t } = useI18n();
  const text = useSettingsText();
  const { hasPermission } = useAuth();
  return (
    <>
      <p className="text-base text-muted-foreground">{text("rolesIntro")}</p>
      <SettingsPanel>
        {ROLES.map((r) => (
          <div key={r.id} className="flex items-center gap-4 px-6 py-4">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <r.icon className="h-5 w-5" strokeWidth={1.75} aria-hidden />
            </div>
            <div className="min-w-0">
              <p className="text-base font-semibold text-foreground">{t(r.name)}</p>
              <p className="text-sm text-muted-foreground">{t(r.desc)}</p>
            </div>
          </div>
        ))}
      </SettingsPanel>
      {hasPermission("manage_users") && <LinkRow to="/users" icon={Users} label={text("manageUsers")} />}
    </>
  );
}

/** A card that goes to another page of the console. */
function LinkRow({ to, icon: Icon, label }: { to: string; icon: LucideIcon; label: string }) {
  return (
    <Link
      to={to}
      className="group flex items-center gap-4 rounded-2xl border border-border bg-card px-6 py-4 shadow-sm transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon className="h-6 w-6 shrink-0 text-primary" strokeWidth={1.75} aria-hidden />
      <span className="flex-1 text-base font-semibold text-foreground">{label}</span>
      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground rtl:rotate-180" strokeWidth={1.75} aria-hidden />
    </Link>
  );
}

function Panel({ title, controls }: { title?: SettingsTextKey; controls: Control[] }) {
  const text = useSettingsText();
  return (
    <SettingsPanel title={title ? text(title) : undefined}>
      <ControlRows controls={controls} />
    </SettingsPanel>
  );
}

/** The settings a section holds, under its heading. */
export function SectionBody({ id }: { id: SectionId }) {
  switch (id) {
    case "system":
      return <Panel controls={SYSTEM} />;
    case "language":
      return <LanguagePicker />;
    case "camera-defaults":
      return <Panel controls={CAMERA_DEFAULTS} />;
    case "face-recognition":
      return (
        <>
          <Panel title="matching" controls={MATCHING} />
          <Panel title="display" controls={DISPLAY} />
          <Panel title="strictValidation" controls={STRICT_VALIDATION} />
        </>
      );
    case "privacy":
      return <Panel controls={PRIVACY} />;
    case "security":
      return <SecurityBody />;
    case "roles":
      return <RolesBody />;
  }
}
