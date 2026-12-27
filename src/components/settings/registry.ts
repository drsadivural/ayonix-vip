/**
 * What Settings holds: four groups of rows (the design's cards), and the
 * settings each row opens.
 *
 * Each row's settings are listed once, as data, so the page draws them and the
 * search finds them from the same list: searching "threshold" finds Face
 * Recognition because one of its sliders is called that.
 */
import { useMemo } from "react";
import {
  Camera, Cctv, Eye, Globe, KeyRound, Lock, ScanFace, Server, Settings as Gear, Shield, ShieldCheck,
  SlidersHorizontal, Users, Wrench, type LucideIcon,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, type Locale } from "@/contexts/I18nContext";
import { useLicense } from "@/contexts/LicenseContext";
import { useTenant } from "@/contexts/TenantContext";
import type { Control } from "./controls";
import { useLicenseSummary } from "./licenseSummary";
import { useSettingsText } from "./strings";
import { KINDS } from "@/components/security/data";
import { useSecurityText } from "@/components/security/strings";

export const SECTION_IDS = ["system", "language", "camera-defaults", "face-recognition", "privacy", "security", "roles"] as const;
export type SectionId = (typeof SECTION_IDS)[number];
export const isSectionId = (s: string | undefined): s is SectionId => !!s && (SECTION_IDS as readonly string[]).includes(s);

// ── What each section holds ─────────────────────────────────────────────────

export const SYSTEM: Control[] = [
  { kind: "toggle", key: "autoStart", label: "settings.autoStart" },
  { kind: "toggle", key: "enableNotifications", label: "settings.enableNotifications" },
  { kind: "toggle", key: "systemLogging", label: "settings.systemLogging" },
  { kind: "toggle", key: "diagnosticTelemetry", label: "settings.diagnosticTelemetry" },
];

export const CAMERA_DEFAULTS: Control[] = [
  { kind: "slider", key: "defaultFrameRate", label: "settings.defaultFrameRate", min: 1, max: 60, step: 1, unit: " fps" },
  { kind: "slider", key: "motionSensitivity", label: "settings.motionSensitivity", min: 0, max: 100, step: 1, unit: "%" },
  { kind: "toggle", key: "autoReconnect", label: "settings.autoReconnect" },
  { kind: "toggle", key: "onvifDiscovery", label: "settings.onvifDiscovery" },
  { kind: "toggle", key: "mirrorVideo", label: "Mirror Video" },
];

export const MATCHING: Control[] = [
  { kind: "toggle", key: "recognitionEnabled", label: "Recognition Enabled" },
  { kind: "slider", key: "recognitionFps", label: "Recognition FPS", min: 1, max: 30, step: 1, unit: " fps" },
  { kind: "slider", key: "matchThreshold", label: "Match Threshold", min: 0, max: 1, step: 0.01 },
  { kind: "slider", key: "maxFaces", label: "Max Faces", min: 1, max: 50, step: 1 },
  { kind: "slider", key: "minFaceSize", label: "Min Face Size", min: 20, max: 512, step: 1, unit: " px" },
  { kind: "slider", key: "detectionConfidence", label: "settings.detectionThreshold", min: 0, max: 1, step: 0.01 },
  { kind: "slider", key: "bboxPadding", label: "BBox Padding", min: 0, max: 0.5, step: 0.01 },
  { kind: "slider", key: "livenessDetection", label: "settings.livenessDetection", min: 0, max: 100, step: 1, unit: "%" },
  { kind: "toggle", key: "antiSpoofing", label: "settings.antiSpoofing" },
];

export const DISPLAY: Control[] = [
  { kind: "toggle", key: "showLandmarks", label: "Show Landmarks" },
  { kind: "toggle", key: "showBbox", label: "Show Bounding Box" },
  { kind: "toggle", key: "showMesh", label: "Show Face Mesh", disabled: (s) => !s.showLandmarks },
  { kind: "toggle", key: "showLandmarkPoints", label: "Show Landmark Points", disabled: (s) => !s.showLandmarks },
];

export const STRICT_VALIDATION: Control[] = [
  { kind: "slider", key: "minFaceWidth", label: "Min Face Width", min: 20, max: 400, step: 1, unit: " px" },
  { kind: "slider", key: "minFaceHeight", label: "Min Face Height", min: 20, max: 400, step: 1, unit: " px" },
  { kind: "slider", key: "minEyeDistRatio", label: "Min Eye Distance Ratio", min: 0.05, max: 0.5, step: 0.01 },
  { kind: "slider", key: "faceAspectMin", label: "Aspect Ratio Min", min: 0.3, max: 1.0, step: 0.01 },
  { kind: "slider", key: "faceAspectMax", label: "Aspect Ratio Max", min: 1.0, max: 2.0, step: 0.01 },
  { kind: "slider", key: "maxYaw", label: "Max Yaw", min: 5, max: 90, step: 1, unit: "°" },
  { kind: "slider", key: "maxPitch", label: "Max Pitch", min: 5, max: 90, step: 1, unit: "°" },
  { kind: "slider", key: "maxRoll", label: "Max Roll", min: 5, max: 90, step: 1, unit: "°" },
  { kind: "slider", key: "minBlurScore", label: "Min Blur Score", min: 0, max: 500, step: 1 },
  { kind: "slider", key: "minBrightness", label: "Min Brightness", min: 0, max: 255, step: 1 },
  { kind: "slider", key: "maxBrightness", label: "Max Brightness", min: 0, max: 255, step: 1 },
  { kind: "slider", key: "minContrast", label: "Min Contrast", min: 0, max: 128, step: 1 },
  { kind: "slider", key: "nmsIou", label: "NMS IoU Threshold", min: 0.1, max: 0.9, step: 0.01 },
  { kind: "slider", key: "consecutiveFramesRequired", label: "Consecutive Frames Required", min: 1, max: 15, step: 1, unit: " frames" },
  { kind: "slider", key: "invalidFramesToDrop", label: "Drop After Invalid Frames", min: 1, max: 30, step: 1, unit: " frames" },
  { kind: "toggle", key: "verificationLargestOnly", label: "Verification: Largest Valid Face Only" },
  { kind: "toggle", key: "showRejectedDetections", label: "Show Rejected Detections (Debug)" },
];

export const PRIVACY: Control[] = [
  { kind: "toggle", key: "gdprCompliance", label: "settings.gdprCompliance" },
  { kind: "toggle", key: "encryptFaces", label: "settings.encryptFaces" },
];

export const SECURITY: Control[] = [
  { kind: "toggle", key: "ssoSaml", label: "settings.ssoSaml" },
  { kind: "toggle", key: "ipAllowlist", label: "settings.ipAllowlist" },
];
/** Settings only an Enterprise plan has. */
export const ENTERPRISE_ONLY = new Set<string>(["ssoSaml", "ipAllowlist"]);

export const LANGUAGES: Locale[] = ["en", "ja", "ar", "es", "ru"];

export const ROLES = [
  { id: "admin", icon: Shield, name: "settings.tenantAdmin", desc: "settings.fullOrgAccess" },
  { id: "operator", icon: Wrench, name: "settings.operator", desc: "settings.cameraEnrollment" },
  { id: "viewer", icon: Eye, name: "settings.viewer", desc: "settings.readOnly" },
] as const;

/** A language's own name ("日本語"), and its name in the console's language ("Japanese"). */
export function languageNames(code: Locale, uiLocale: Locale): { own: string; shown: string } {
  const name = (inLocale: string) => {
    try {
      return new Intl.DisplayNames([inLocale], { type: "language" }).of(code) ?? code;
    } catch {
      return code;
    }
  };
  const own = name(code);
  return { own: own.charAt(0).toLocaleUpperCase(code) + own.slice(1), shown: name(uiLocale) };
}

// ── The rows on the first page ──────────────────────────────────────────────

const HEADS: Record<SectionId, { icon: LucideIcon; title: string; subtitle: string }> = {
  system: { icon: Gear, title: "settings.systemSettings", subtitle: "settings.generalConfig" },
  language: { icon: Globe, title: "settings.language", subtitle: "settings.languageSub" },
  "camera-defaults": { icon: Camera, title: "settings.cameraDefaults", subtitle: "settings.defaultCameraConfig" },
  "face-recognition": { icon: ScanFace, title: "settings.faceRecognition", subtitle: "settings.detectionMatching" },
  privacy: { icon: ShieldCheck, title: "settings.privacyData", subtitle: "settings.complianceSettings" },
  security: { icon: Lock, title: "settings.security", subtitle: "settings.accessControl" },
  roles: { icon: Users, title: "settings.userRoles", subtitle: "settings.adminOperatorViewer" },
};

export interface SettingsRow {
  id: string;
  icon: LucideIcon;
  title: string;
  subtitle: string;
  badge?: string;
  /** The badge's colours, when not the usual (the licence's state). */
  badgeTone?: string;
  /** Where the row goes: one of these sections, or a page of its own. */
  to: string;
  /** What else it holds, for the search. */
  keywords: string[];
}

export interface SettingsGroup {
  id: string;
  icon: LucideIcon;
  title: string;
  rows: SettingsRow[];
}

/** Whether the company's plan is Enterprise (SSO and the IP allowlist come with it). */
export function useEnterprise() {
  const { currentTenant } = useTenant();
  return currentTenant?.plan === "enterprise";
}

/** The four groups of rows, in the design's order, in the console's language. */
export function useSettingsGroups(base: string): SettingsGroup[] {
  const { t, locale } = useI18n();
  const text = useSettingsText();
  const { text: security } = useSecurityText();
  const { isTrial } = useAuth();
  const enterprise = useEnterprise();
  const { license } = useLicense();
  const licence = useLicenseSummary(license);

  return useMemo(() => {
    const labels = (...lists: Control[][]) => lists.flat().map((c) => t(c.label));
    const row = (id: SectionId, keywords: string[], badge?: string): SettingsRow => ({
      id,
      icon: HEADS[id].icon,
      title: t(HEADS[id].title),
      subtitle: t(HEADS[id].subtitle),
      badge,
      to: `${base}/${id}`,
      keywords,
    });
    // The licence: its state and the days it has left, at a glance; its own page has the rest.
    const licenceRow: SettingsRow = {
      id: "license",
      icon: KeyRound,
      title: t("settings.license"),
      subtitle: licence.standing,
      badge: licence.status,
      badgeTone: licence.tone,
      to: "/license",
      keywords: [t("settings.license"), "licence", "license", "key", text("activateLicense"), text("viewLicense")],
    };
    const gateways: SettingsRow = {
      id: "gateways",
      icon: Server,
      title: text("gateways"),
      subtitle: text("gatewaysSub"),
      to: "/gateway",
      keywords: [t("nav.gateway"), "AI box", "NVR", "ONVIF", "RTSP"],
    };
    return [
      {
        id: "system",
        icon: SlidersHorizontal,
        title: text("groupSystem"),
        rows: [
          licenceRow,
          row("system", labels(SYSTEM)),
          row("language", LANGUAGES.flatMap((code) => Object.values(languageNames(code, locale)))),
        ],
      },
      {
        id: "devices",
        icon: Cctv,
        title: text("groupDevices"),
        // A free test has no gateways (the menu leaves them out too).
        rows: [...(isTrial ? [] : [gateways]), row("camera-defaults", labels(CAMERA_DEFAULTS))],
      },
      {
        id: "recognition",
        icon: ScanFace,
        title: text("groupRecognition"),
        rows: [
          row("face-recognition", [
            text("learning"), text("learnFromCameras"), text("matching"), text("display"), text("strictValidation"),
            ...labels(MATCHING, DISPLAY, STRICT_VALIDATION),
          ]),
          row("privacy", [security("ret.title"), security("hold.title"), ...KINDS.map((k) => security(`ret.${k}`)), ...labels(PRIVACY)]),
        ],
      },
      {
        id: "access",
        icon: ShieldCheck,
        title: text("groupAccess"),
        rows: [
          row("security", [security("policy.title"), "MFA 2FA", ...labels(SECURITY), t("settings.viewAuditLogs")], enterprise ? undefined : text("enterprise")),
          row("roles", ROLES.flatMap((r) => [t(r.name), t(r.desc)])),
        ],
      },
    ];
  }, [t, locale, text, security, isTrial, enterprise, base, licence]);
}

/** The row's title, subtitle and icon, as its own page shows them. */
export function useSectionHead(id: SectionId): { icon: LucideIcon; title: string; subtitle: string } {
  const { t } = useI18n();
  return { icon: HEADS[id].icon, title: t(HEADS[id].title), subtitle: t(HEADS[id].subtitle) };
}

/** Whether a section is marked Enterprise on this company's plan. */
export function useSectionBadge(id: SectionId): string | undefined {
  const text = useSettingsText();
  const enterprise = useEnterprise();
  return id === "security" && !enterprise ? text("enterprise") : undefined;
}
