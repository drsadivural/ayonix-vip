import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, ChevronRight, Download, Shield, Lock, Key } from "lucide-react";
import { useTenant } from "@/contexts/TenantContext";
import { useI18n, type Locale } from "@/contexts/I18nContext";
import { useSettings } from "@/stores/settingsStore";
import { useLicense } from "@/contexts/LicenseContext";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { toast } from "@/components/ui/sonner";

type Section = "language" | "system" | "camera" | "recognition" | "privacy" | "security" | "roles" | "gateways" | "license";

const SettingsPage = () => {
  const [openSection, setOpenSection] = useState<Section | null>("language");
  const { currentTenant } = useTenant();
  const navigate = useNavigate();
  const { t, locale, setLocale } = useI18n();
  const { settings, updateSettings } = useSettings();
  const { license } = useLicense();
  const isEnterprise = currentTenant?.plan === "enterprise";

  const toggle = (s: Section) => setOpenSection(openSection === s ? null : s);

  const persist = (patch: Record<string, unknown>) => {
    updateSettings(patch);
    toast("Settings saved", { duration: 1200 });
  };

  const SectionHeader = ({ id, title, subtitle, badge }: { id: Section; title: string; subtitle: string; badge?: string }) => (
    <button onClick={() => toggle(id)} className="w-full flex items-center justify-between px-6 py-5 border-b border-border/30 hover:bg-accent/20 transition-colors">
      <div className="text-left flex items-center gap-3">
        <div><p className="text-sm text-foreground">{title}</p><p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p></div>
        {badge && <span className="text-[10px] px-2 py-0.5 rounded bg-primary/10 text-primary uppercase tracking-widest">{badge}</span>}
      </div>
      {openSection === id ? <ChevronDown className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} /> : <ChevronRight className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />}
    </button>
  );

  const SettingToggle = ({ label, settingKey, disabled = false }: { label: string; settingKey: keyof typeof settings; disabled?: boolean }) => (
    <div className={`flex items-center justify-between py-3 ${disabled ? "opacity-40" : ""}`}>
      <span className="text-sm text-foreground">{label}</span>
      <Switch
        checked={!!settings[settingKey]}
        onCheckedChange={(checked) => !disabled && persist({ [settingKey]: checked })}
        disabled={disabled}
      />
    </div>
  );

  const SettingSlider = ({ label, settingKey, min, max, step, unit, displayMultiplier = 1 }: {
    label: string; settingKey: keyof typeof settings; min: number; max: number; step: number; unit: string; displayMultiplier?: number;
  }) => {
    const raw = settings[settingKey] as number;
    const display = Math.round(raw * displayMultiplier * 100) / 100;
    return (
      <div className="py-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm text-foreground">{label}</span>
          <span className="text-xs text-muted-foreground tabular-nums">{display}{unit}</span>
        </div>
        <Slider
          value={[raw]}
          min={min}
          max={max}
          step={step}
          onValueChange={(v) => persist({ [settingKey]: v[0] })}
          className="cursor-pointer"
        />
      </div>
    );
  };

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">{t("settings.title")}</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">{currentTenant?.company_name} · {t("settings.systemConfig")}</p>
      </div>

      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in max-w-3xl">
        {/* License */}
        <button onClick={() => setOpenSection(openSection === "license" ? null : "license")} className="w-full flex items-center justify-between px-6 py-5 border-b border-border/30 hover:bg-accent/20 transition-colors">
          <div className="text-left flex items-center gap-3">
            <Key className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
            <div>
              <p className="text-sm text-foreground">License</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {license.status === "active"
                  ? `Active · ${license.daysRemaining === Infinity ? "Unlimited" : `${license.daysRemaining} days remaining`}`
                  : license.status === "expired"
                    ? "Expired — click to renew"
                    : "Not activated — click to enter key"}
              </p>
            </div>
          </div>
          <ChevronRight className={`w-4 h-4 text-muted-foreground transition-transform ${openSection === "license" ? "rotate-90" : ""}`} strokeWidth={1.5} />
        </button>
        {openSection === "license" && (
          <div className="px-6 py-5 border-b border-border/30 space-y-3">
            <div className="space-y-2">
              {license.payload?.customerName && (
                <div className="flex justify-between items-center"><span className="text-xs text-muted-foreground">Licensed to</span><span className="text-xs text-foreground">{license.payload.customerName}</span></div>
              )}
              {license.payload?.edition && (
                <div className="flex justify-between items-center"><span className="text-xs text-muted-foreground">Edition</span><span className="text-xs text-foreground">{license.payload.edition}</span></div>
              )}
              {license.payload?.licenseId && (
                <div className="flex justify-between items-center"><span className="text-xs text-muted-foreground">License ID</span><span className="text-xs text-foreground font-mono">{license.payload.licenseId}</span></div>
              )}
              {license.expiryDate && (
                <div className="flex justify-between items-center"><span className="text-xs text-muted-foreground">Expires</span><span className="text-xs text-foreground">{new Date(license.expiryDate).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}</span></div>
              )}
              {license.status === "active" && (
                <div className="flex justify-between items-center"><span className="text-xs text-muted-foreground">Days remaining</span><span className="text-xs text-primary font-medium">{license.daysRemaining === Infinity ? "Unlimited" : String(license.daysRemaining)}</span></div>
              )}
            </div>
            <button onClick={() => navigate("/license")} className="w-full flex items-center justify-center gap-2 px-5 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity">
              <Key className="w-4 h-4" strokeWidth={1.5} />
              Open License Management
            </button>
          </div>
        )}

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
            <div className="flex flex-wrap gap-3">
              {([
                { key: "en" as Locale, label: "English", flag: "🇺🇸" },
                { key: "ja" as Locale, label: "日本語", flag: "🇯🇵" },
                { key: "ar" as Locale, label: "العربية", flag: "🇸🇦" },
                { key: "es" as Locale, label: "Español", flag: "🇪🇸" },
                { key: "ru" as Locale, label: "Русский", flag: "🇷🇺" },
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

        {/* System */}
        <SectionHeader id="system" title={t("settings.systemSettings")} subtitle={t("settings.generalConfig")} />
        {openSection === "system" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <SettingToggle label={t("settings.autoStart")} settingKey="autoStart" />
            <SettingToggle label={t("settings.enableNotifications")} settingKey="enableNotifications" />
            <SettingToggle label={t("settings.systemLogging")} settingKey="systemLogging" />
            <SettingToggle label={t("settings.diagnosticTelemetry")} settingKey="diagnosticTelemetry" />
          </div>
        )}

        {/* Camera Defaults */}
        <SectionHeader id="camera" title={t("settings.cameraDefaults")} subtitle={t("settings.defaultCameraConfig")} />
        {openSection === "camera" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <SettingSlider label={t("settings.defaultFrameRate")} settingKey="defaultFrameRate" min={1} max={60} step={1} unit=" fps" />
            <SettingSlider label={t("settings.motionSensitivity")} settingKey="motionSensitivity" min={0} max={100} step={1} unit="%" />
            <SettingToggle label={t("settings.autoReconnect")} settingKey="autoReconnect" />
            <SettingToggle label={t("settings.onvifDiscovery")} settingKey="onvifDiscovery" />
            <SettingToggle label="Mirror Video" settingKey="mirrorVideo" />
          </div>
        )}

        {/* Face Recognition */}
        <SectionHeader id="recognition" title={t("settings.faceRecognition")} subtitle={t("settings.detectionMatching")} />
        {openSection === "recognition" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <SettingToggle label="Recognition Enabled" settingKey="recognitionEnabled" />
            <SettingSlider label="Recognition FPS" settingKey="recognitionFps" min={1} max={30} step={1} unit=" fps" />
            <SettingSlider label="Match Threshold" settingKey="matchThreshold" min={0} max={1} step={0.01} unit="" />
            <SettingSlider label="Max Faces" settingKey="maxFaces" min={1} max={50} step={1} unit="" />
            <SettingSlider label="Min Face Size" settingKey="minFaceSize" min={20} max={512} step={1} unit=" px" />
            <SettingSlider label={t("settings.detectionThreshold")} settingKey="detectionConfidence" min={0} max={1} step={0.01} unit="" />
            <SettingSlider label="BBox Padding" settingKey="bboxPadding" min={0} max={0.5} step={0.01} unit="" />
            <SettingSlider label={t("settings.livenessDetection")} settingKey="livenessDetection" min={0} max={100} step={1} unit="%" />
            <SettingToggle label={t("settings.antiSpoofing")} settingKey="antiSpoofing" />
            <SettingToggle label="Show Landmarks" settingKey="showLandmarks" />
            <SettingToggle label="Show Bounding Box" settingKey="showBbox" />
            <SettingToggle label="Show Face Mesh" settingKey="showMesh" disabled={!settings.showLandmarks} />
            <SettingToggle label="Show Landmark Points" settingKey="showLandmarkPoints" disabled={!settings.showLandmarks} />

            <div className="pt-4 mt-2 border-t border-border/30">
              <p className="text-xs text-muted-foreground tracking-widest uppercase mb-2">Strict Validation</p>
              <SettingSlider label="Min Face Width" settingKey="minFaceWidth" min={20} max={400} step={1} unit=" px" />
              <SettingSlider label="Min Face Height" settingKey="minFaceHeight" min={20} max={400} step={1} unit=" px" />
              <SettingSlider label="Min Eye Distance Ratio" settingKey="minEyeDistRatio" min={0.05} max={0.5} step={0.01} unit="" />
              <SettingSlider label="Aspect Ratio Min" settingKey="faceAspectMin" min={0.3} max={1.0} step={0.01} unit="" />
              <SettingSlider label="Aspect Ratio Max" settingKey="faceAspectMax" min={1.0} max={2.0} step={0.01} unit="" />
              <SettingSlider label="Max Yaw" settingKey="maxYaw" min={5} max={90} step={1} unit="°" />
              <SettingSlider label="Max Pitch" settingKey="maxPitch" min={5} max={90} step={1} unit="°" />
              <SettingSlider label="Max Roll" settingKey="maxRoll" min={5} max={90} step={1} unit="°" />
              <SettingSlider label="Min Blur Score" settingKey="minBlurScore" min={0} max={500} step={1} unit="" />
              <SettingSlider label="Min Brightness" settingKey="minBrightness" min={0} max={255} step={1} unit="" />
              <SettingSlider label="Max Brightness" settingKey="maxBrightness" min={0} max={255} step={1} unit="" />
              <SettingSlider label="Min Contrast" settingKey="minContrast" min={0} max={128} step={1} unit="" />
              <SettingSlider label="NMS IoU Threshold" settingKey="nmsIou" min={0.1} max={0.9} step={0.01} unit="" />
              <SettingSlider label="Consecutive Frames Required" settingKey="consecutiveFramesRequired" min={1} max={15} step={1} unit=" frames" />
              <SettingSlider label="Drop After Invalid Frames" settingKey="invalidFramesToDrop" min={1} max={30} step={1} unit=" frames" />
              <SettingToggle label="Verification: Largest Valid Face Only" settingKey="verificationLargestOnly" />
              <SettingToggle label="Show Rejected Detections (Debug)" settingKey="showRejectedDetections" />
            </div>
          </div>
        )}

        {/* Privacy */}
        <SectionHeader id="privacy" title={t("settings.privacyData")} subtitle={t("settings.complianceSettings")} />
        {openSection === "privacy" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <SettingToggle label={t("settings.autoDelete")} settingKey="autoDelete" />
            <SettingSlider label={t("settings.retentionPeriod")} settingKey="retentionPeriod" min={1} max={365} step={1} unit={` ${t("billing.days")}`} />
            <SettingToggle label={t("settings.gdprCompliance")} settingKey="gdprCompliance" />
            <SettingToggle label={t("settings.encryptFaces")} settingKey="encryptFaces" />
          </div>
        )}

        {/* Security */}
        <SectionHeader id="security" title={t("settings.security")} subtitle={t("settings.accessControl")} badge={isEnterprise ? "" : "Enterprise"} />
        {openSection === "security" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-3">
            <SettingToggle label={t("settings.ssoSaml")} settingKey="ssoSaml" disabled={!isEnterprise} />
            <SettingToggle label={t("settings.ipAllowlist")} settingKey="ipAllowlist" disabled={!isEnterprise} />
            <SettingToggle label={t("settings.mfaAll")} settingKey="mfaAll" />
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

        {/* Roles */}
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
