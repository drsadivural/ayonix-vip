/** Each section's own page: the settings it holds (listed in registry.ts), drawn as the design's cards. */
import { useId, useMemo } from "react";
import { Link } from "react-router-dom";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/sonner";
import { useTenant } from "@/contexts/TenantContext";
import { useLearnSetting, useSetLearnSetting } from "@/hooks/useLearnedFaces";
import { useMaskedFacesStatus, usePrepareMaskedFaces } from "@/hooks/useMaskedFaces";
import { Button } from "@/components/ui/button";
import { isOfflineMode } from "@/lib/offlineMode";
import { Check, ChevronRight, Lock, ShieldCheck, Users, type LucideIcon } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { cn } from "@/lib/utils";
import { MfaPolicyPanel } from "@/components/security/MfaPolicyPanel";
import { RetentionPanel } from "@/components/security/RetentionPanel";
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
      <MfaPolicyPanel />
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

/**
 * Whether the company's templates learn faces from sure camera matches: a
 * setting on the server (every console and device of the company), not this
 * browser's; administrators change it.
 */
function LearningPanel() {
  const text = useSettingsText();
  const { currentTenant } = useTenant();
  const { currentRole, isPlatformAdmin } = useAuth();
  const tenantId = currentTenant?.id ?? null;
  const { data: on = true, isLoading } = useLearnSetting(tenantId);
  const save = useSetLearnSetting(tenantId);
  const canChange = isPlatformAdmin || currentRole === "admin";
  const id = useId();
  if (isOfflineMode) return null;
  return (
    <SettingsPanel title={text("learning")}>
      <div className="space-y-2 px-6 py-4">
        <div className="flex items-center justify-between gap-6">
          <label htmlFor={id} className={cn("text-base text-foreground", canChange && "cursor-pointer")}>
            {text("learnFromCameras")}
          </label>
          <Switch
            id={id}
            checked={on}
            disabled={!canChange || isLoading || save.isPending}
            onCheckedChange={(checked) =>
              save.mutate(checked, {
                onSuccess: (v) => toast(text(v ? "learnOn" : "learnOff"), { id: "settings-saved", duration: 1600 }),
                onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
              })}
          />
        </div>
        <p className="max-w-prose text-sm text-muted-foreground">{text("learnFromCamerasHint")}</p>
        {!canChange && <p className="text-sm text-muted-foreground">{text("learnAdminOnly")}</p>}
      </div>
    </SettingsPanel>
  );
}

/**
 * Masked faces: how many enrolment photos have the masked and visor-cut
 * versions the server matches faces in a mask against, and preparing the
 * rest (photos enrolled before the server's engine made them). Anyone who
 * enrols may run it: it only adds to what the photos already give.
 */
function MaskedFacesPanel() {
  const text = useSettingsText();
  const { currentTenant } = useTenant();
  const { currentRole, isPlatformAdmin } = useAuth();
  const tenantId = currentTenant?.id ?? null;
  const { data: status } = useMaskedFacesStatus(tenantId);
  const prep = usePrepareMaskedFaces(tenantId);
  const canRun = isPlatformAdmin || currentRole === "admin" || currentRole === "operator";
  if (isOfflineMode || !status) return null;
  const shown = prep.progress ?? status;
  const counts = { prepared: text.number(shown.prepared), total: text.number(shown.templates) };
  return (
    <SettingsPanel title={text("maskedFaces")}>
      <div className="space-y-3 px-6 py-4" data-testid="masked-faces">
        <p className="max-w-prose text-sm text-muted-foreground">{text("maskedFacesHint")}</p>
        {!shown.supported ? (
          <p className="text-sm text-muted-foreground">{text("maskedUnsupported")}</p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="text-base text-foreground" aria-live="polite">
              {prep.running
                ? text("maskedPreparing", counts)
                : shown.remaining > 0 ? text("maskedReady", counts) : text("maskedAllReady")}
            </p>
            {canRun && shown.remaining > 0 && (
              prep.running
                ? <Button variant="outline" onClick={prep.cancel}>{text("maskedStop")}</Button>
                : <Button onClick={() => void prep.start()}>{text("maskedPrepare")}</Button>
            )}
          </div>
        )}
        {prep.error && <p className="text-sm text-destructive">{prep.error}</p>}
      </div>
    </SettingsPanel>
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
          <LearningPanel />
          <MaskedFacesPanel />
          <Panel title="matching" controls={MATCHING} />
          <Panel title="display" controls={DISPLAY} />
          <Panel title="strictValidation" controls={STRICT_VALIDATION} />
        </>
      );
    case "privacy":
      return (
        <>
          <RetentionPanel />
          <Panel controls={PRIVACY} />
        </>
      );
    case "security":
      return <SecurityBody />;
    case "roles":
      return <RolesBody />;
  }
}
