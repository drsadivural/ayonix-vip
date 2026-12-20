/** How an alert reads and looks: its title, where it happened, and its badges' colours. */
import { Cpu, ScanFace, ServerOff, UserRoundCheck, VideoOff, type LucideIcon } from "lucide-react";
import type { AlertRow, AlertSeverity, AlertStatus } from "./data";
import type { AlertsText, AlertsTextKey } from "./strings";

/** A camera recognised someone: on the watchlist (to verify), or anyone else (their visit). */
export function isMatch(kind: AlertRow["kind"]): boolean {
  return kind === "watchlist_match" || kind === "person_match";
}

export function titleKey(alert: Pick<AlertRow, "kind" | "details">): AlertsTextKey {
  if (alert.kind === "gateway_offline") {
    const kind = alert.details?.gateway_kind;
    return kind === "aibox" || kind === "nvr" ? `kind.gateway_offline.${kind}` : "kind.gateway_offline.gateway";
  }
  return `kind.${alert.kind}` as AlertsTextKey;
}

export function alertTitle(alert: Pick<AlertRow, "kind" | "details">, text: AlertsText): string {
  return text(titleKey(alert));
}

/** Where: the camera and the device it is on, or the device, or nothing (the engine). */
export function alertPlace(alert: Pick<AlertRow, "kind" | "details">): string {
  const d = alert.details ?? {};
  if (alert.kind === "gateway_offline") return d.gateway_name ?? "";
  if (alert.kind === "engine_offline") return "";
  return [d.camera_name, d.gateway_name].filter(Boolean).join(" · ");
}

/** The short label on the photo: the camera, or the device. */
export function alertLabel(alert: Pick<AlertRow, "kind" | "details">): string {
  const d = alert.details ?? {};
  return (alert.kind === "gateway_offline" ? d.gateway_name : d.camera_name) ?? "";
}

export const KIND_ICON: Record<AlertRow["kind"], LucideIcon> = {
  watchlist_match: ScanFace,
  person_match: UserRoundCheck,
  camera_offline: VideoOff,
  gateway_offline: ServerOff,
  engine_offline: Cpu,
};

export const SEVERITY_TONE: Record<AlertSeverity, { badge: string; dot: string }> = {
  critical: { badge: "bg-destructive/15 text-destructive", dot: "bg-destructive" },
  high: { badge: "bg-destructive/10 text-destructive", dot: "bg-destructive" },
  medium: { badge: "bg-warning/15 text-warning", dot: "bg-warning" },
  low: { badge: "bg-muted text-muted-foreground", dot: "bg-muted-foreground" },
};

/** The status badge: open and under review in blue; closed by its resolution. */
export function statusBadge(alert: Pick<AlertRow, "status" | "resolution">, text: AlertsText): { label: string; tone: string } {
  const status: AlertStatus = alert.status;
  if (status === "resolved") {
    if (alert.resolution === "dismissed") return { label: text("status.dismissed"), tone: "bg-muted text-muted-foreground" };
    if (alert.resolution === "auto") return { label: text("status.auto"), tone: "bg-success/15 text-success" };
    return { label: text("status.resolved"), tone: "bg-success/15 text-success" };
  }
  return { label: text(status === "open" ? "status.open" : "status.under_review"), tone: "bg-primary/10 text-primary" };
}
