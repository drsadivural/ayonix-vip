import { useState } from "react";
import { ChevronDown, ChevronRight, Download, Shield, Lock } from "lucide-react";
import { useTenant } from "@/contexts/TenantContext";

type Section = "system" | "camera" | "recognition" | "privacy" | "security" | "roles";

const SettingsPage = () => {
  const [openSection, setOpenSection] = useState<Section | null>("system");
  const { currentTenant } = useTenant();
  const isEnterprise = currentTenant?.plan === "enterprise";

  const toggle = (s: Section) => setOpenSection(openSection === s ? null : s);

  const SectionHeader = ({ id, title, subtitle, badge }: { id: Section; title: string; subtitle: string; badge?: string }) => (
    <button
      onClick={() => toggle(id)}
      className="w-full flex items-center justify-between px-6 py-5 border-b border-border/30 hover:bg-accent/20 transition-colors"
    >
      <div className="text-left flex items-center gap-3">
        <div>
          <p className="text-sm text-foreground">{title}</p>
          <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>
        </div>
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
        <button
          onClick={() => !disabled && setOn(!on)}
          className={`w-10 h-5 rounded-full relative transition-colors ${on ? "bg-primary" : "bg-muted"}`}
          disabled={disabled}
        >
          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-foreground transition-transform ${on ? "left-5" : "left-0.5"}`} />
        </button>
      </div>
    );
  };

  const Slider = ({ label, value, unit }: { label: string; value: number; unit: string }) => (
    <div className="py-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-sm text-foreground">{label}</span>
        <span className="text-xs text-muted-foreground">{value}{unit}</span>
      </div>
      <div className="w-full h-1 bg-muted rounded-full">
        <div className="h-full bg-primary rounded-full" style={{ width: `${value}%` }} />
      </div>
    </div>
  );

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Settings</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">
          {currentTenant?.name} · System configuration
        </p>
      </div>

      <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in max-w-3xl">
        <SectionHeader id="system" title="System Settings" subtitle="General system configuration" />
        {openSection === "system" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <Toggle label="Auto-start on boot" defaultOn />
            <Toggle label="Enable notifications" defaultOn />
            <Toggle label="System logging" defaultOn />
            <Toggle label="Diagnostic telemetry" />
          </div>
        )}

        <SectionHeader id="camera" title="Camera Defaults" subtitle="Default camera configuration" />
        {openSection === "camera" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <Slider label="Default Frame Rate" value={30} unit=" fps" />
            <Slider label="Motion Sensitivity" value={65} unit="%" />
            <Toggle label="Auto-reconnect" defaultOn />
            <Toggle label="ONVIF discovery" defaultOn />
          </div>
        )}

        <SectionHeader id="recognition" title="Face Recognition" subtitle="Detection & matching thresholds" />
        {openSection === "recognition" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <Slider label="Detection Threshold" value={75} unit="%" />
            <Slider label="Recognition Confidence" value={85} unit="%" />
            <Slider label="Liveness Detection" value={90} unit="%" />
            <Toggle label="Anti-spoofing" defaultOn />
          </div>
        )}

        <SectionHeader id="privacy" title="Privacy & Data Retention" subtitle="Compliance settings" />
        {openSection === "privacy" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <Toggle label="Auto-delete after retention period" defaultOn />
            <Slider label="Retention period" value={30} unit=" days" />
            <Toggle label="GDPR compliance mode" defaultOn />
            <Toggle label="Encrypt stored faces" defaultOn />
          </div>
        )}

        <SectionHeader id="security" title="Security" subtitle="Access control & compliance" badge={isEnterprise ? "" : "Enterprise"} />
        {openSection === "security" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-3">
            <Toggle label="SSO / SAML" defaultOn={isEnterprise} disabled={!isEnterprise} />
            <Toggle label="IP Allowlist" disabled={!isEnterprise} />
            <Toggle label="MFA for all users" />
            <div className="border-t border-border/30 pt-3 mt-3 space-y-2">
              <button className="flex items-center gap-2 text-sm text-foreground hover:text-primary transition-colors">
                <Download className="w-4 h-4" strokeWidth={1.5} />Export Events (CSV)
              </button>
              <button className="flex items-center gap-2 text-sm text-foreground hover:text-primary transition-colors">
                <Shield className="w-4 h-4" strokeWidth={1.5} />View Audit Logs
              </button>
            </div>
            {!isEnterprise && (
              <div className="flex items-center gap-2 mt-3 p-3 rounded bg-primary/5 border border-primary/10">
                <Lock className="w-4 h-4 text-primary" strokeWidth={1.5} />
                <p className="text-xs text-muted-foreground">SSO and IP Allowlist require Enterprise plan. <span className="text-primary cursor-pointer">Upgrade →</span></p>
              </div>
            )}
          </div>
        )}

        <SectionHeader id="roles" title="User Roles & Access" subtitle="Admin, Operator, Viewer" />
        {openSection === "roles" && (
          <div className="px-6 py-4 space-y-3">
            {["Tenant Admin", "Operator", "Viewer"].map(role => (
              <div key={role} className="flex items-center justify-between py-2">
                <div>
                  <p className="text-sm text-foreground">{role}</p>
                  <p className="text-xs text-muted-foreground">
                    {role === "Tenant Admin" ? "Full org access" : role === "Operator" ? "Camera & enrollment" : "Read-only"}
                  </p>
                </div>
                <span className="text-xs text-muted-foreground px-3 py-1 border border-border rounded">
                  {role === "Tenant Admin" ? "2 users" : role === "Operator" ? "5 users" : "8 users"}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default SettingsPage;
