import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

type Section = "system" | "camera" | "recognition" | "privacy" | "roles";

const SettingsPage = () => {
  const [openSection, setOpenSection] = useState<Section | null>("system");

  const toggle = (s: Section) => setOpenSection(openSection === s ? null : s);

  const SectionHeader = ({ id, title, subtitle }: { id: Section; title: string; subtitle: string }) => (
    <button
      onClick={() => toggle(id)}
      className="w-full flex items-center justify-between px-6 py-5 border-b border-border/30 hover:bg-accent/20 transition-colors"
    >
      <div className="text-left">
        <p className="text-sm text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>
      </div>
      {openSection === id ? (
        <ChevronDown className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
      ) : (
        <ChevronRight className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
      )}
    </button>
  );

  const Toggle = ({ label, defaultOn = false }: { label: string; defaultOn?: boolean }) => {
    const [on, setOn] = useState(defaultOn);
    return (
      <div className="flex items-center justify-between py-3">
        <span className="text-sm text-foreground">{label}</span>
        <button
          onClick={() => setOn(!on)}
          className={`w-10 h-5 rounded-full relative transition-colors ${on ? "bg-primary" : "bg-muted"}`}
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
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">System configuration</p>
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

        <SectionHeader id="privacy" title="Privacy & Data" subtitle="Retention and compliance settings" />
        {openSection === "privacy" && (
          <div className="px-6 py-4 border-b border-border/30 space-y-1">
            <Toggle label="Auto-delete after retention period" defaultOn />
            <Slider label="Retention period" value={30} unit=" days" />
            <Toggle label="GDPR compliance mode" defaultOn />
            <Toggle label="Encrypt stored faces" defaultOn />
          </div>
        )}

        <SectionHeader id="roles" title="User Roles & Access" subtitle="Admin, Operator, Viewer" />
        {openSection === "roles" && (
          <div className="px-6 py-4 space-y-3">
            {["Admin", "Operator", "Viewer"].map(role => (
              <div key={role} className="flex items-center justify-between py-2">
                <div>
                  <p className="text-sm text-foreground">{role}</p>
                  <p className="text-xs text-muted-foreground">
                    {role === "Admin" ? "Full access" : role === "Operator" ? "Camera & enrollment" : "Read-only"}
                  </p>
                </div>
                <span className="text-xs text-muted-foreground px-3 py-1 border border-border rounded">
                  {role === "Admin" ? "2 users" : role === "Operator" ? "5 users" : "8 users"}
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
