import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, ChevronRight, Download, Shield, Lock, Globe, Radio } from "lucide-react";
import { useTenant } from "@/contexts/TenantContext";
import { useI18n, type Locale } from "@/contexts/I18nContext";

type Section = "language" | "system" | "camera" | "recognition" | "privacy" | "security" | "roles" | "gateways";

const SettingsPage = () => {
  const [openSection, setOpenSection] = useState<Section | null>("language");
  const { currentTenant } = useTenant();
  const navigate = useNavigate();
  const { t, locale, setLocale } = useI18n();
  const isEnterprise = currentTenant?.plan === "enterprise";

  const toggle = (s: Section) => setOpenSection(openSection === s ? null : s);

  const SectionHeader = ({ id, title, subtitle, badge }: { id: Section; title: string; subtitle: string; badge?: string }) => (
    <button onClick={() => toggle(id)} className="w-full flex items-center justify-between px-6 py-5 border-b border-border/30 hover:bg-accent/20 transition-colors">
      <div className="text-left flex items-center gap-3">
        <div><p className="text-sm text-foreground">{title}</p><p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p></div>
        {badge && <span className="text-[10px] px-2 py-0.5 rounded bg-primary/10 text-primary uppercase tracking-widest">{badge}</span>}
      </div>
      {openSection === id ? <ChevronDown className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} /> : <ChevronRight className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />}
    </button>
  );

  const Toggle = ({ label, defaultOn = false, disabled = false }: { label: string; defaultOn?: boolean; disabled?: boolean }) => {
    const [on, setOn] = useState(defaultOn);
    return (
      <div className={`flex items-center justify-between py-3 ${disabled ? "opacity-40" : ""}`}>
        <span className="text-sm text-foreground">{label}</span>
        <button onClick={() => !disabled && setOn(!on)} className={`w-10 h-5 rounded-full relative transition-colors ${on ? "bg-primary" : "bg-muted"}`} disabled={disabled}>
          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-foreground transition-transform ${on ? "left-5" : "left-0.5"}`} />
        </button>
      </div>
    );
  };

  const Slider = ({ label, value, unit }: { label: string; value: number; unit: string }) => (
    <div className="py-3 space-y-2">
      <div className="flex items-center justify-between"><span className="text-sm text-foreground">{label}</span><span className="text-xs text-muted-foreground">{value}{unit}</span></div>
      <div className="w-full h-1 bg-muted rounded-full"><div className="h-full bg-primary rounded-full" style={{ width: `${value}%` }} /></div>
    </div>
  );

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">{t("settings.title")}</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">{currentTenant?.name} · {t("settings.systemConfig")}</p>
      </div>

      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in max-w-3xl">
        {/* Gateways */}
        <button onClick={() => navigate("/settings/gateways")} className="w-full flex items-center justify-between px-6 py-5 border-b border-border/30 hover:bg-accent/20 transition-colors">
          <div className="text-left flex items-center gap-3">
            <div><p className="text-sm text-foreground">Camera Gateways</p><p className="text-xs text-muted-foreground mt-0.5">Install, pair, and manage camera gateways</p></div>
          </div>
          <ChevronRight className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
        </button>

        {/* Language */}
        <SectionHeader id="language" title={t("settings.language")} subtitle={t("settings.languageSub")} />
        {openSection === "language" && (
          <div className="px-6 py-5 border-b border-border/30">
            <div className="flex gap-3">
              {([
                { key: "en" as Locale, label: "English", flag: "🇺🇸" },
                { key: "ja" as Locale, label: "日本語", flag: "🇯🇵" },
              ]).map(lang => (
                <button
                  key={lang.key}
                  onClick={() => setLocale(lang.key)}
                  className={`flex items-center gap-3 px-5 py-3 rounded border transition-all ${locale === lang.key ? "border-primary bg-primary/5" : "border-border hover:border-primary/30"}`}
                >
                  <span className="text-xl">{lang.flag}</span>
                  <span className="text-sm text-foreground">{lang.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <SectionHeader id="system" title={t("settings.systemSettings")} subtitle={t("settings.generalConfig")} />
        {openSection === "system" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <Toggle label={t("settings.autoStart")} defaultOn />
            <Toggle label={t("settings.enableNotifications")} defaultOn />
            <Toggle label={t("settings.systemLogging")} defaultOn />
            <Toggle label={t("settings.diagnosticTelemetry")} />
          </div>
        )}

        <SectionHeader id="camera" title={t("settings.cameraDefaults")} subtitle={t("settings.defaultCameraConfig")} />
        {openSection === "camera" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <Slider label={t("settings.defaultFrameRate")} value={30} unit=" fps" />
            <Slider label={t("settings.motionSensitivity")} value={65} unit="%" />
            <Toggle label={t("settings.autoReconnect")} defaultOn />
            <Toggle label={t("settings.onvifDiscovery")} defaultOn />
          </div>
        )}

        <SectionHeader id="recognition" title={t("settings.faceRecognition")} subtitle={t("settings.detectionMatching")} />
        {openSection === "recognition" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <Slider label={t("settings.detectionThreshold")} value={75} unit="%" />
            <Slider label={t("settings.recognitionConfidence")} value={85} unit="%" />
            <Slider label={t("settings.livenessDetection")} value={90} unit="%" />
            <Toggle label={t("settings.antiSpoofing")} defaultOn />
          </div>
        )}

        <SectionHeader id="privacy" title={t("settings.privacyData")} subtitle={t("settings.complianceSettings")} />
        {openSection === "privacy" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <Toggle label={t("settings.autoDelete")} defaultOn />
            <Slider label={t("settings.retentionPeriod")} value={30} unit={` ${t("billing.days")}`} />
            <Toggle label={t("settings.gdprCompliance")} defaultOn />
            <Toggle label={t("settings.encryptFaces")} defaultOn />
          </div>
        )}

        <SectionHeader id="security" title={t("settings.security")} subtitle={t("settings.accessControl")} badge={isEnterprise ? "" : "Enterprise"} />
        {openSection === "security" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-3">
            <Toggle label={t("settings.ssoSaml")} defaultOn={isEnterprise} disabled={!isEnterprise} />
            <Toggle label={t("settings.ipAllowlist")} disabled={!isEnterprise} />
            <Toggle label={t("settings.mfaAll")} />
            <div className="border-t border-border/30 pt-3 mt-3 space-y-2">
              <button className="flex items-center gap-2 text-sm text-foreground hover:text-primary transition-colors"><Download className="w-4 h-4" strokeWidth={1.5} />{t("settings.exportEvents")}</button>
              <button className="flex items-center gap-2 text-sm text-foreground hover:text-primary transition-colors"><Shield className="w-4 h-4" strokeWidth={1.5} />{t("settings.viewAuditLogs")}</button>
            </div>
            {!isEnterprise && (
              <div className="flex items-center gap-2 mt-3 p-3 rounded bg-primary/5 border border-primary/10">
                <Lock className="w-4 h-4 text-primary" strokeWidth={1.5} />
                <p className="text-xs text-muted-foreground">{t("settings.ssoRequiresEnterprise")} <span className="text-primary cursor-pointer">{t("settings.upgrade")}</span></p>
              </div>
            )}
          </div>
        )}

        <SectionHeader id="roles" title={t("settings.userRoles")} subtitle={t("settings.adminOperatorViewer")} />
        {openSection === "roles" && (
          <div className="px-6 py-4 space-y-3">
            {[
              { name: t("settings.tenantAdmin"), desc: t("settings.fullOrgAccess"), count: 2 },
              { name: t("settings.operator"), desc: t("settings.cameraEnrollment"), count: 5 },
              { name: t("settings.viewer"), desc: t("settings.readOnly"), count: 8 },
            ].map(role => (
              <div key={role.name} className="flex items-center justify-between py-2">
                <div><p className="text-sm text-foreground">{role.name}</p><p className="text-xs text-muted-foreground">{role.desc}</p></div>
                <span className="text-xs text-muted-foreground px-3 py-1 border border-border rounded">{role.count} {t("settings.users")}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default SettingsPage;
