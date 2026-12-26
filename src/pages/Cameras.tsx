import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Camera, Plus, Wifi, WifiOff, AlertCircle, Maximize2, X, Loader2, Trash2, Search, ChevronDown, Link, Radar, Copy, Server, ChevronRight, Grid3x3, Pencil, AlertTriangle, HardDrive, Router, LayoutGrid, Network, Play, Settings, MoreHorizontal, ScanFace, Fingerprint, UserCheck, MonitorPlay } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { GridSizePicker, fittingSize, sizesFor } from "@/components/cameras/GridSizePicker";
import { VmsConnectDialog } from "@/components/cameras/VmsConnectDialog";
import { LiveGrid } from "@/components/cameras/LiveGrid";
import { AddNvrDialog } from "@/components/edge/AddNvrDialog";
import { useI18n } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { useTenant } from "@/contexts/TenantContext";
import { useCameras, useAddCamera, useDeleteCamera, type CameraRow } from "@/hooks/useCameras";
import { useCameraThumbnails, type CameraThumb } from "@/hooks/useCameraThumbnails";
import { useGateways, useCreateCommand, usePollCommand, type GatewayCommand } from "@/hooks/useGateways";
import { KIND_ICON } from "@/components/edge/helpers";
import { KIND_LABEL } from "@/lib/edgeInstall";
import {
  SERVER_SECTION, actionGatewayId, camerasIn, flatCameras, gatewayScopes, groupByDevice, managers, readGrouping,
  saveGrouping, sectionsIn, type CameraGrouping, type DeviceSection, type Manager, type NvrGroup,
} from "@/lib/cameraGroups";
import { toast } from "sonner";
import StableInputField from "@/components/StableInputField";
import { isOfflineMode, API_BASE, getStreamMjpegUrl, assertSecureMediaUrl, getCameraThumbnailUrl } from "@/lib/offlineMode";
import { getAuthHeaders } from "@/lib/apiAuth";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerDescription, DrawerTrigger } from "@/components/ui/drawer";
import IpChangeBanner from "@/components/cameras/IpChangeBanner";
import EditCameraDialog from "@/components/cameras/EditCameraDialog";
import { RelayPlayer } from "@/components/cameras/RelayPlayer";
import { CameraFaces } from "@/components/cameras/CameraFaces";
import { isEdgeCamera, liveStatus } from "@/lib/cameraStatus";
import WebcamTile from "@/components/verification/WebcamTile";
import { functionUrl } from "@/lib/backend";

interface DiscoveredDevice {
  ip: string;
  port: number;
  xaddr: string;
  xaddrs?: string[];
  uuid?: string;
  manufacturer: string;
  model: string;
  authRequired: boolean;
}

interface ApiDebugError {
  title: string;
  url: string;
  method: string;
  status: number;
  body: string;
}

const STREAM_URI_TIMEOUT_MS = 30000;

// Detect known ONVIF gateway issues and convert raw backend errors into
// actionable, user-friendly guidance shown in the camera onboarding modal.
const detectOnvifIssue = (
  message: string | null | undefined,
): { kind: "wsdl_missing"; title: string; hint: string } | null => {
  if (!message) return null;
  const m = String(message);
  // Matches: "No such file: C:\WINDOWS\TEMP\_MEI...\wsdl\devicemgmt.wsdl"
  // Also matches generic missing-WSDL phrasing from onvif-zeep / PyInstaller bundles.
  if (
    /\bwsdl\b/i.test(m) &&
    (/no such file/i.test(m) || /not found/i.test(m) || /_MEI[\w-]*/i.test(m) || /devicemgmt\.wsdl/i.test(m))
  ) {
    return {
      kind: "wsdl_missing",
      title: "Gateway is missing ONVIF WSDL files",
      hint:
        "Your Ayonix Gateway version cannot locate the bundled ONVIF schemas. " +
        "Update the gateway to v1.0.82 or later — this release re-bundles the WSDL files into the installer. " +
        "On Windows: right-click the Ayonix Gateway tray icon → Check for Updates…, or reinstall the latest gateway from the Gateways page.",
    };
  }
  return null;
};

const CameraPreview = ({ cam, onClose, onDelete, t, enrolFor }: {
  cam: CameraRow;
  onClose: () => void;
  onDelete: () => void;
  t: (k: string) => string;
  /** The company its faces can be enrolled into; null: not by this user. */
  enrolFor: string | null;
}) => {
  const [showEdit, setShowEdit] = useState(false);
  const [streamAttempt, setStreamAttempt] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const mjpegBase = useMemo(() => getStreamMjpegUrl(cam.id, "main"), [cam.id, streamAttempt]);
  const mjpegSrc = useMemo(
    () => assertSecureMediaUrl(mjpegBase ? `${mjpegBase}&_=${streamAttempt}_${Date.now()}` : null),
    [mjpegBase, streamAttempt],
  );

  const handleClose = () => {
    onClose();
  };
  const status = liveStatus(cam);
  // The faces this camera saw and who they were, beside its video.
  const showFaces = !isOfflineMode && cam.type !== "WEBCAM";

  return (
    <div className="glass-card rounded p-6 opacity-0 animate-fade-in">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-display text-xl text-foreground">{cam.name}</h3>
        <div className="flex items-center gap-3">
          {cam.type !== "WEBCAM" && (
            <button
              onClick={() => setShowEdit(true)}
              className="text-muted-foreground hover:text-foreground transition-colors"
              title="Edit camera">
              <Pencil className="w-4 h-4" strokeWidth={1.5} />
            </button>
          )}
          <button onClick={onDelete} className="text-destructive hover:text-destructive/80 transition-colors"><Trash2 className="w-4 h-4" strokeWidth={1.5} /></button>
          <button onClick={handleClose} className="text-muted-foreground hover:text-foreground transition-colors text-sm">{t("cameras.close")}</button>
        </div>
      </div>
      <div className={showFaces ? "grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]" : ""}>
      <div className="aspect-video bg-background rounded flex items-center justify-center border border-border/30 overflow-hidden relative">
        {cam.type === "WEBCAM" ? (
          <WebcamTile tileId={`camera-page-${cam.id}`} label={cam.name} />
        ) : status === "ONLINE" && isOfflineMode && mjpegSrc ? (
          <>
            <img
              key={mjpegSrc}
              src={mjpegSrc}
              alt={`${cam.name} live stream`}
              className="w-full h-full object-contain"
              onError={() => {
                setStreamError("Stream unavailable — check gateway connectivity");
                setTimeout(() => setStreamAttempt(a => a + 1), 4000);
              }}
              onLoad={() => setStreamError(null)}
            />
            <div className="absolute top-2 left-2">
              <span className="flex items-center gap-1 text-10 bg-background/80 px-2 py-0.5 rounded text-muted-foreground">
                <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" /> Live · RTSP
              </span>
            </div>
            {streamError && (
              <div className="absolute bottom-2 left-2 right-2 text-10 text-destructive bg-background/80 rounded px-2 py-1 truncate">
                {streamError}
              </div>
            )}
          </>
        ) : !isOfflineMode && (status === "ONLINE" || isEdgeCamera(cam)) ? (
          // Cloud mode: stream exclusively over the HTTPS/WSS relay (the
          // server's own, or the hosted service's). Never load LAN HTTP URLs
          // from the browser. A camera on an AI box is always tried: the relay
          // says what it is waiting for when its device is away.
          <div className="w-full h-full">
            <RelayPlayer cam={cam} quality="main" showStatusPanel={!isEdgeCamera(cam)} />
          </div>
        ) : (
          <div className="text-center">
            <Camera className="w-12 h-12 text-muted-foreground/30 mx-auto mb-3" strokeWidth={1} />
            <p className="text-sm text-muted-foreground">{status === "ONLINE" ? t("cameras.liveStream") : "Camera offline"}</p>
            <p className="text-xs text-muted-foreground/50 mt-1">{cam.rtsp_url || cam.ip}</p>
          </div>
        )}
      </div>
      {showFaces && <CameraFaces cameraId={cam.id} cameraName={cam.name} enrolFor={enrolFor} />}
      </div>
      <IpChangeBanner camera={cam} />
      {showEdit && <EditCameraDialog camera={cam} onClose={() => setShowEdit(false)} />}
    </div>
  );
};

const StatusIndicator = ({ status, t }: { status: string; t: (k: string) => string }) => {
  if (status === "ONLINE") return <span className="flex items-center gap-1.5 text-xs text-success"><span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />{t("cameras.online")}</span>;
  if (status === "OFFLINE") return <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><WifiOff className="w-3 h-3" />{t("cameras.offline")}</span>;
  if (status === "ERROR") return <span className="flex items-center gap-1.5 text-xs text-warning"><AlertCircle className="w-3 h-3" />{t("cameras.error")}</span>;
  return <span className="flex items-center gap-1.5 text-xs text-muted-foreground">Unknown</span>;
};

/**
 * The camera tile's picture. Offline mode: live video, or the inference
 * server's latest JPEG every 5 s. Otherwise: the camera's last frame, which
 * its AI box sends every minute (`thumb`, read again as often), shown dimmed
 * when the camera is not online. A camera glyph when there is no frame yet.
 */
export const CameraThumbnail = ({ cam, thumb }: { cam: CameraRow; thumb?: CameraThumb | null }) => {
  const [tick, setTick] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [errored, setErrored] = useState(false);
  const [streamFailed, setStreamFailed] = useState(false);

  // Live MJPEG for online cameras (offline mode) — the grid streams motion video, not a
  // 5s-refreshed still. Falls back to the polled JPEG thumbnail if the stream can't load.
  const live = cam.type !== "WEBCAM" && cam.status === "ONLINE" && isOfflineMode && !streamFailed;
  const mjpegSrc = useMemo(
    () => (live ? assertSecureMediaUrl(getStreamMjpegUrl(cam.id, "sub")) : null),
    [live, cam.id],
  );

  const url = useMemo(
    () =>
      cam.type === "WEBCAM"
        ? null
        : isOfflineMode
          ? getCameraThumbnailUrl(cam.id, { width: 480, quality: 70, cacheBust: tick })
          : thumb?.url ?? null,
    [cam.id, cam.type, tick, thumb?.url],
  );

  // Poll the inference server's still only when not streaming live video
  // (a server's frames come with the list, read again every minute).
  useEffect(() => {
    if (!isOfflineMode || (live && mjpegSrc) || !url) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 5000);
    return () => window.clearInterval(id);
  }, [live, mjpegSrc, url]);

  // Live streaming tile.
  if (live && mjpegSrc) {
    return (
      <>
        {!loaded && (
          <div className="absolute inset-0 animate-pulse bg-gradient-to-br from-muted/10 via-muted/5 to-transparent" />
        )}
        <img
          key={mjpegSrc}
          src={mjpegSrc}
          alt={`${cam.name} live`}
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => { setStreamFailed(true); setLoaded(false); }}
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-500 ${loaded ? "opacity-100" : "opacity-0"}`}
          style={{ willChange: "opacity" }}
        />
        {!loaded && <Camera className="w-8 h-8 text-muted-foreground/20 relative" strokeWidth={1} />}
      </>
    );
  }

  if (!url) {
    return <Camera className="w-8 h-8 text-muted-foreground/20" strokeWidth={1} />;
  }

  const takenAt = thumb && !isOfflineMode ? new Date(thumb.at) : null;
  return (
    <>
      {!loaded && !errored && (
        <div className="absolute inset-0 animate-pulse bg-gradient-to-br from-muted/10 via-muted/5 to-transparent" />
      )}
      <img
        src={url}
        alt={`${cam.name} preview`}
        title={takenAt && !Number.isNaN(takenAt.getTime()) ? `Last frame, ${takenAt.toLocaleString()}` : undefined}
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={() => { setLoaded(true); setErrored(false); }}
        onError={() => setErrored(true)}
        className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-500 ${loaded && !errored ? "opacity-100" : "opacity-0"} ${liveStatus(cam) !== "ONLINE" ? "blur-[2px] saturate-50" : ""}`}
        style={{ willChange: "opacity" }}
      />
      {(!loaded || errored) && (
        <Camera className="w-8 h-8 text-muted-foreground/20 relative" strokeWidth={1} />
      )}
    </>
  );
};

/** When a last frame was taken: the time if today, else the day and the time. */
export function frameTime(at: string, now = new Date()): string | null {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

const EDGE_ROLE_LABEL: Record<string, string> = { detection: "Detection", extraction: "Extraction", recognition: "Recognition" };

/** Which device reads the camera, on its tile when the list is by camera. */
const ManagedBy = ({ manager, t }: { manager: Manager; t: (k: string) => string }) => {
  const Icon = manager.device ? KIND_ICON[manager.device.kind ?? "gateway"] ?? Router : Server;
  const name = manager.device?.name ?? t("cameras.server");
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      <p className="flex min-w-0 items-center gap-1.5" title={`${t("cameras.managedBy")} ${name}`}>
        <Icon className="h-3.5 w-3.5 shrink-0 text-brand" strokeWidth={1.5} />
        <span className="shrink-0">{t("cameras.managedBy")}</span>
        <span className="min-w-0 truncate text-foreground">{name}</span>
      </p>
      {manager.nvr && (
        <p className="flex min-w-0 items-center gap-1.5 pl-5" title={manager.nvr.name}>
          <span className="shrink-0">NVR</span>
          <span className="min-w-0 truncate text-foreground">{manager.nvr.name}</span>
        </p>
      )}
    </div>
  );
};

/** The face steps done for a camera, lit to the step its device goes to (the server does all three). */
export const FACE_STEPS = [
  { key: "detection", label: "Detection", Icon: ScanFace },
  { key: "extraction", label: "Feature extraction", Icon: Fingerprint },
  { key: "recognition", label: "Face recognition", Icon: UserCheck },
] as const;
export function stepsDone(role: string | null | undefined): number {
  return role === "detection" ? 1 : role === "extraction" ? 2 : 3;
}

const FaceSteps = ({ role }: { role: string | null | undefined }) => {
  const done = stepsDone(role);
  return (
    <div className="flex items-center gap-1" data-testid="camera-steps">
      {FACE_STEPS.map(({ key, label, Icon }, i) => (
        <span key={key} title={`${label}${i < done ? (role ? " on the device" : " on the server") : ": not on this camera's device"}`}
          className={`flex h-6 w-6 items-center justify-center rounded bg-background/80 ${i < done ? "text-brand" : "text-muted-foreground/40"}`}>
          <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
        </span>
      ))}
    </div>
  );
};

/** A camera: its last frame with what it does, its status and stream, and where it is read. */
const CameraTile = ({ cam, thumb, t, onClick, delayMs = 0, manager, compact = false }: { cam: CameraRow; thumb?: CameraThumb | null; t: (k: string) => string; onClick: () => void; delayMs?: number; manager?: Manager; compact?: boolean }) => {
  const status = liveStatus(cam);
  const online = status === "ONLINE";
  const [editing, setEditing] = useState(false);
  const stream = [cam.resolution, cam.fps ? `${cam.fps} fps` : null].filter(Boolean).join(" · ");
  const open = (e?: { stopPropagation: () => void }) => { e?.stopPropagation(); onClick(); };
  return (
  <div
    role="button"
    tabIndex={0}
    aria-label={cam.name}
    title={compact ? `${cam.name}${cam.ip ? ` · ${cam.ip}` : ""}` : undefined}
    data-testid="camera-card"
    className={`glass-card rounded overflow-hidden group cursor-pointer transition-all duration-500 hover:border-primary/30 opacity-0 animate-fade-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${online ? "" : "opacity-70"}`}
    style={{ animationDelay: `${delayMs}ms` }}
    onClick={onClick}
    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } }}>
    <div className="aspect-video bg-background relative flex items-center justify-center">
      <CameraThumbnail cam={cam} thumb={thumb} />
      {!compact && <div className="absolute top-2 left-2"><FaceSteps role={cam.edge_role} /></div>}
      <div className="absolute top-2 right-2">
        {compact ? (
          <span className={`block h-2 w-2 rounded-full ${online ? "bg-success" : "bg-muted-foreground"}`} />
        ) : (
          <span className={`flex items-center gap-1.5 rounded px-2 py-0.5 text-10 ${online ? "bg-success/15 text-success" : "bg-background/80 text-muted-foreground"}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${online ? "bg-success animate-pulse" : "bg-muted-foreground"}`} />
            {online ? t("cameras.online") : t("cameras.offline")}
          </span>
        )}
      </div>
      {!compact && (online ? stream : thumb && !isOfflineMode && frameTime(thumb.at)) && (
        <div className="absolute bottom-2 left-2">
          <span className="text-10 bg-background/80 px-2 py-0.5 rounded text-muted-foreground">
            {online ? stream : `Last frame · ${frameTime(thumb!.at)}`}
          </span>
        </div>
      )}
      {!compact && (
        <button type="button" onClick={open} aria-label={`Open live view of ${cam.name}`}
          className="absolute inset-0 m-auto flex h-11 w-11 items-center justify-center rounded-full bg-background/70 text-foreground opacity-80 transition-opacity group-hover:opacity-100 hover:bg-primary hover:text-primary-foreground">
          <Play className="ml-0.5 h-5 w-5" strokeWidth={1.75} fill="currentColor" />
        </button>
      )}
    </div>
    {!compact && (
      <div className="p-4 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 truncate text-sm text-foreground">{cam.name}</span>
            {cam.channel_number != null && <span className="text-9 px-1.5 py-0.5 rounded bg-primary/5 text-muted-foreground border border-border/30 uppercase tracking-wider">CH {cam.channel_number}</span>}
            {cam.discovered_ip && cam.discovered_ip !== cam.ip && (
              <span
                title={`Discovered on ${cam.discovered_ip} — needs review`}
                className="flex items-center gap-1 text-9 px-1.5 py-0.5 rounded bg-warning/10 text-warning border border-warning/30 uppercase tracking-wider">
                <AlertTriangle className="w-3 h-3" strokeWidth={2} /> IP Drift
              </span>
            )}
          </div>
          <span className="shrink-0 text-xs text-muted-foreground uppercase">{cam.type}</span>
        </div>
        <p className="text-xs text-muted-foreground">IP address <span className="font-mono text-foreground">{cam.ip || "—"}</span></p>
        {manager && <ManagedBy manager={manager} t={t} />}
        <div className="flex items-center justify-between border-t border-border/30 pt-2">
          <button type="button" onClick={open} className="flex items-center gap-1.5 text-xs text-brand hover:underline">
            <Play className="h-3 w-3" strokeWidth={2} />Open live view
          </button>
          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setEditing(true)} aria-label={`Settings of ${cam.name}`} title="Settings"
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
              <Settings className="h-4 w-4" strokeWidth={1.5} />
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={`More for ${cam.name}`} className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
                  <MoreHorizontal className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => onClick()}>Open live view</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setEditing(true)}>Settings</DropdownMenuItem>
                {cam.ip && <DropdownMenuItem onSelect={() => navigator.clipboard?.writeText(cam.ip!)}>Copy IP address</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
    )}
    {editing && <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><EditCameraDialog camera={cam} onClose={() => setEditing(false)} /></div>}
  </div>
  );
};

/** An NVR and its channels, which open and close together. */
const NvrGroupCard = ({ group, thumbs, t, collapsed, onToggle, onSelect, gridSize = 4 }: {
  group: NvrGroup; thumbs: Record<string, CameraThumb>; t: (k: string) => string; gridSize?: number;
  collapsed: boolean; onToggle: () => void; onSelect: (id: string) => void;
}) => {
  const { nvr, channels } = group;
  return (
    <div className="glass-card rounded overflow-hidden">
      <button type="button" onClick={onToggle} aria-expanded={!collapsed}
        className="w-full flex items-center justify-between p-4 hover:bg-accent/20 transition-colors">
        <div className="flex items-center gap-3">
          <ChevronRight className={`w-4 h-4 text-muted-foreground transition-transform ${collapsed ? "" : "rotate-90"}`} strokeWidth={1.5} />
          <HardDrive className="w-5 h-5 text-brand" strokeWidth={1.5} />
          <div className="text-left">
            <p className="text-sm text-foreground">{nvr.name}</p>
            <p className="text-xs text-muted-foreground font-mono">
              {nvr.vendor || "NVR"} · {nvr.ip || "—"} · {channels.length} channel{channels.length === 1 ? "" : "s"}
            </p>
          </div>
        </div>
        <StatusIndicator status={nvr.status} t={t} />
      </button>
      {!collapsed && (
        <div className="grid gap-4 p-4 pt-0 border-t border-border/30" style={gridStyle(gridSize)}>
          {channels.map((cam) => (
            <CameraTile key={cam.id} cam={cam} thumb={thumbs[cam.id]} t={t} onClick={() => onSelect(cam.id)} compact={gridSize >= COMPACT_FROM} />
          ))}
          {channels.length === 0 && (
            <p className="text-xs text-muted-foreground col-span-full py-4 text-center">No channels enumerated.</p>
          )}
        </div>
      )}
    </div>
  );
};

/** One device's cameras, its NVRs' channels nested; the server's own as well. */
const DeviceSectionCard = ({ section, thumbs, t, collapsed, onToggle, isCollapsed, onToggleNvr, onSelect, gridSize = 4 }: {
  section: DeviceSection; thumbs: Record<string, CameraThumb>; t: (k: string) => string; gridSize?: number;
  collapsed: boolean; onToggle: () => void;
  isCollapsed: (id: string) => boolean; onToggleNvr: (id: string) => void; onSelect: (id: string) => void;
}) => {
  const { device, set, count } = section;
  const Icon = device ? KIND_ICON[device.kind ?? "gateway"] ?? Router : Server;
  const what = device ? KIND_LABEL[device.kind ?? "gateway"] ?? "Gateway" : t("cameras.serverCameras");
  const address = device?.address || device?.hostname;
  return (
    <section className="glass-card rounded overflow-hidden opacity-0 animate-fade-in" aria-label={section.id === SERVER_SECTION ? t("cameras.server") : section.name}>
      <button type="button" onClick={onToggle} aria-expanded={!collapsed}
        className="w-full flex items-center justify-between gap-3 p-4 hover:bg-accent/20 transition-colors">
        <div className="flex min-w-0 items-center gap-3">
          <ChevronRight className={`w-4 h-4 shrink-0 text-muted-foreground transition-transform ${collapsed ? "" : "rotate-90"}`} strokeWidth={1.5} />
          <Icon className="w-5 h-5 shrink-0 text-brand" strokeWidth={1.5} />
          <div className="min-w-0 text-left">
            <p className="truncate text-sm text-foreground">{section.id === SERVER_SECTION ? t("cameras.server") : section.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {what}{address ? <span className="font-mono"> · {address}</span> : null}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-4">
          <span className="text-xs text-muted-foreground">{cameraCount(count, t)}</span>
          {device && <StatusIndicator status={device.status === "ONLINE" ? "ONLINE" : "OFFLINE"} t={t} />}
        </div>
      </button>
      {!collapsed && (
        <div className="space-y-4 border-t border-border/30 p-4">
          {set.nvrs.map((g) => (
            <NvrGroupCard key={g.nvr.id} group={g} thumbs={thumbs} t={t}
              collapsed={isCollapsed(g.nvr.id)} onToggle={() => onToggleNvr(g.nvr.id)} onSelect={onSelect} gridSize={gridSize} />
          ))}
          {set.cameras.length > 0 && (
            <div className="grid gap-4" style={gridStyle(gridSize)}>
              {set.cameras.map((cam) => (
                <CameraTile key={cam.id} cam={cam} thumb={thumbs[cam.id]} t={t} onClick={() => onSelect(cam.id)} compact={gridSize >= COMPACT_FROM} />
              ))}
            </div>
          )}
          {set.nvrs.length === 0 && set.cameras.length === 0 && (
            <p className="py-2 text-center text-xs text-muted-foreground">{t("cameras.noCamerasOnDevice")}</p>
          )}
        </div>
      )}
    </section>
  );
};

/** "1 camera", "4 cameras", in the console's language. */
function cameraCount(n: number, t: (k: string) => string): string {
  return n === 1 ? t("cameras.countOne") : t("cameras.countMany").replace("{n}", String(n));
}

export const GRID_SIZES = [1, 2, 4, 8, 16, 32] as const;
export type GridSize = (typeof GRID_SIZES)[number];
type StatusFilter = "all" | "online" | "offline";
/** From this many cameras a row, a card is its picture only (name and IP on hover). */
const COMPACT_FROM = 8;
const GRID_KEY = "ayonix.cameras.gridSize";
function readGridSize(): GridSize {
  try {
    const n = Number(localStorage.getItem(GRID_KEY));
    return (GRID_SIZES as readonly number[]).includes(n) ? (n as GridSize) : 4;
  } catch {
    return 4;
  }
}
function saveGridSize(n: GridSize) {
  try { localStorage.setItem(GRID_KEY, String(n)); } catch { /* private mode: not remembered */ }
}
/** n cameras a row ("4x4": four a row). */
export const gridStyle = (n: number) => ({ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` });

/** A camera the search (name or IP, any case) and the status choice let through. */
export function cameraMatches(c: CameraRow, query: string, status: StatusFilter): boolean {
  const q = query.trim().toLowerCase();
  if (q && !`${c.name ?? ""} ${c.ip ?? ""}`.toLowerCase().includes(q)) return false;
  if (status === "all") return true;
  return (liveStatus(c) === "ONLINE") === (status === "online");
}

/** The device sections with only the cameras that match; empty ones dropped while filtering. */
function filterSections(sections: DeviceSection[], query: string, status: StatusFilter): DeviceSection[] {
  if (!query.trim() && status === "all") return sections;
  const ok = (c: CameraRow) => cameraMatches(c, query, status);
  return sections
    .map((s) => {
      const nvrs = s.set.nvrs.map((g) => ({ ...g, channels: g.channels.filter(ok) })).filter((g) => g.channels.length > 0);
      const cams = s.set.cameras.filter(ok);
      return { ...s, set: { ...s.set, nvrs, cameras: cams }, count: cams.length + nvrs.reduce((n, g) => n + g.channels.length, 0) };
    })
    .filter((s) => s.count > 0);
}

const Cameras = () => {
  const { t } = useI18n();
  const { hasPermission } = useAuth();
  const { currentTenant } = useTenant();
  // Faces a camera saw can be enrolled by whoever manages enrolment.
  const enrolFor = hasPermission("manage_enrollment") && currentTenant?.id ? currentTenant.id : null;
  const queryClient = useQueryClient();
  const [showVms, setShowVms] = useState(false);
  const { data: cameras = [], isLoading } = useCameras();
  // Each camera's last frame, for its tile (read again every minute).
  const thumbs = useCameraThumbnails();
  const addCamera = useAddCamera();
  const deleteCamera = useDeleteCamera();
  const { data: devices = [] } = useGateways();
  const onlineGateways = useMemo(() => devices.filter((g) => g.status === "ONLINE"), [devices]);

  const createCommand = useCreateCommand();

  const [selectedCamera, setSelectedCamera] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showScanModal, setShowScanModal] = useState(false);
  const [showNvrModal, setShowNvrModal] = useState(false);
  // Online: the device chosen above checks the NVR over ONVIF (as on the Gateways page).
  const [nvrDevice, setNvrDevice] = useState<(typeof devices)[number] | null>(null);
  // Live view is part of the address (?view=live), so that the browser's
  // Back button returns to the cameras as the page's own Back button does.
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const showLiveGrid = params.get("view") === "live";
  const openedLiveHere = useRef(false);
  useEffect(() => {
    if (!showLiveGrid) openedLiveHere.current = false;
  }, [showLiveGrid]);
  const openLiveGrid = () => {
    openedLiveHere.current = true;
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("view", "live");
      return next;
    });
  };
  const closeLiveGrid = () => {
    if (openedLiveHere.current) {
      openedLiveHere.current = false;
      navigate(-1);
      return;
    }
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("view");
      return next;
    }, { replace: true });
  };
  const [nvrForm, setNvrForm] = useState({ vendor: "hikvision", name: "", ip: "", port: 80, username: "admin", password: "" });
  const [nvrCommandId, setNvrCommandId] = useState<string | null>(null);
  const { data: nvrCmd } = usePollCommand(nvrCommandId);
  useEffect(() => {
    if (nvrCmd?.status === "DONE") {
      const r = nvrCmd.result as any;
      toast.success(`NVR added with ${r?.count ?? 0} channel(s)`);
      setShowNvrModal(false);
      setNvrCommandId(null);
      queryClient.invalidateQueries({ queryKey: ["cameras"] });
    } else if (nvrCmd?.status === "ERROR") {
      toast.error(`NVR add failed: ${nvrCmd.error}`);
      setNvrCommandId(null);
    }
  }, [nvrCmd?.status, nvrCmd?.result, nvrCmd?.error, queryClient]);

  const updateNvrField = useCallback((field: keyof typeof nvrForm, value: string | number) => {
    setNvrForm(prev => ({ ...prev, [field]: value }));
  }, []);

  const handleAddNvr = async () => {
    if (!nvrForm.ip || !nvrForm.username || !nvrForm.password) {
      toast.error("IP, username, and password are required");
      return;
    }
    if (isOfflineMode) {
      try {
        const res = await fetch(`${API_BASE}/v1/nvr/add`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nvrForm),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || data.error || `HTTP ${res.status}`);
        toast.success(`NVR added with ${data.count ?? 0} channel(s)`);
        setShowNvrModal(false);
        queryClient.invalidateQueries({ queryKey: ["cameras"] });
      } catch (e: any) {
        toast.error(`NVR add failed: ${e.message}`);
      }
      return;
    }
    if (!selectedGatewayId) {
      toast.error("Select a gateway first");
      return;
    }
    try {
      const cmd = await createCommand.mutateAsync({
        gateway_id: selectedGatewayId,
        command_type: "NVR_ADD",
        params: nvrForm,
      });
      setNvrCommandId(cmd.id);
    } catch {
      // toast handled by mutation
    }
  };

  // The list: under the device that reads each camera, or one list of
  // cameras that says which device manages each (the choice is remembered).
  const [grouping, setGroupingState] = useState<CameraGrouping>(readGrouping);
  const setGrouping = (g: CameraGrouping) => {
    setGroupingState(g);
    saveGrouping(g);
  };
  const allSections = useMemo(() => groupByDevice(devices, cameras), [devices, cameras]);
  const managerOf = useMemo(() => managers(devices, cameras), [devices, cameras]);
  // The gateway chosen at the top: the list shows only its cameras ("": every
  // camera), and it is the device that runs Auto Scan, Add NVR and stream
  // checks. A choice whose device has gone falls back to every camera.
  const [gatewayChoice, setGatewayChoice] = useState<string>("");
  const scopeChoices = useMemo(() => gatewayScopes(allSections), [allSections]);
  const gatewayScope = scopeChoices.some((s) => s.id === gatewayChoice) ? gatewayChoice : "";
  const scopedCameras = useMemo(() => camerasIn(gatewayScope, devices, cameras), [gatewayScope, devices, cameras]);
  const sections = useMemo(() => sectionsIn(gatewayScope, allSections), [gatewayScope, allSections]);
  const flatList = useMemo(() => flatCameras(scopedCameras), [scopedCameras]);
  const selectedGatewayId = actionGatewayId(gatewayScope, onlineGateways);
  const actionGateway = onlineGateways.find((g) => g.id === selectedGatewayId) ?? null;
  const scopeDevice = devices.find((d) => d.id === gatewayScope) ?? null;
  const actionTitle = actionGateway
    ? `${t("cameras.runsOn")} ${actionGateway.name}`
    : scopeDevice
      ? `${scopeDevice.name} ${t("cameras.gatewayIsOffline")}`
      : t("cameras.noOnlineGateway");
  // Closed devices and NVRs, by id (all open at first).
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggleCollapsed = (id: string) => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // Search, status and grid size of the list (the grid size is remembered).
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [chosenGrid, setGridSizeState] = useState<GridSize>(readGridSize);
  const setGridSize = (n: GridSize) => { setGridSizeState(n); saveGridSize(n); };
  const filtering = query.trim() !== "" || statusFilter !== "all";
  const shownList = useMemo(() => flatList.filter((c) => cameraMatches(c, query, statusFilter)), [flatList, query, statusFilter]);
  const shownSections = useMemo(() => filterSections(sections, query, statusFilter), [sections, query, statusFilter]);

  // Scan state
  const [scanCommandId, setScanCommandId] = useState<string | null>(null);
  const [discoveredDevices, setDiscoveredDevices] = useState<DiscoveredDevice[]>([]);
  const [scanElapsed, setScanElapsed] = useState(0);
  const scanTimerRef = useRef<ReturnType<typeof setInterval>>();
  const scanTimeoutRef = useRef<ReturnType<typeof setTimeout>>();

  // Scan polling
  const { data: scanCommand } = usePollCommand(scanCommandId, true);

  useEffect(() => {
    if (scanCommand?.status === "DONE" && scanCommand.result) {
      const found = (scanCommand.result as any).found || [];
      setDiscoveredDevices(found);
      clearInterval(scanTimerRef.current);
      clearTimeout(scanTimeoutRef.current);
    }
    if (scanCommand?.status === "ERROR") {
      toast.error(`Scan failed: ${scanCommand.error}`);
      clearInterval(scanTimerRef.current);
      clearTimeout(scanTimeoutRef.current);
    }
  }, [scanCommand?.status, scanCommand?.result, scanCommand?.error]);

  // Add-from-discovery state
  const [addingDevice, setAddingDevice] = useState<DiscoveredDevice | null>(null);
  const [profileCommandId, setProfileCommandId] = useState<string | null>(null);
  const [testCommandId, setTestCommandId] = useState<string | null>(null);
  const [onvifCreds, setOnvifCreds] = useState({ username: "", password: "" });
  const [profiles, setProfiles] = useState<any[]>([]);
  const [selectedProfile, setSelectedProfile] = useState("");
  const [rtspUrl, setRtspUrl] = useState("");
  const [manualOnvifUrl, setManualOnvifUrl] = useState("");
  const [scanDiagnostics, setScanDiagnostics] = useState<any>(null);
  const [deviceServiceUrl, setDeviceServiceUrl] = useState("");
  const [mediaServiceUrl, setMediaServiceUrl] = useState("");
  const [fetchingProfiles, setFetchingProfiles] = useState(false);
  const [fetchingStreamUri, setFetchingStreamUri] = useState(false);
  const [onvifError, setOnvifError] = useState<string | null>(null);
  const [lastApiError, setLastApiError] = useState<ApiDebugError | null>(null);
  const [lastSoapAction, setLastSoapAction] = useState("");
  const { data: profileCmd } = usePollCommand(profileCommandId);
  const { data: testCmd } = usePollCommand(testCommandId);

  useEffect(() => {
    if (profileCmd?.status === "DONE" && profileCmd.result) {
      const r = profileCmd.result as any;
      setProfiles(r.profiles || []);
      if (r.profiles?.length > 0) setSelectedProfile(r.profiles[0].token);
    }
    if (profileCmd?.status === "ERROR") {
      const issue = detectOnvifIssue(profileCmd.error);
      if (issue) {
        setOnvifError(`${issue.title}. ${issue.hint}`);
        toast.error(issue.title, { description: issue.hint, duration: 10000 });
      } else {
        toast.error(`Failed to get profiles: ${profileCmd.error}`);
      }
    }
  }, [profileCmd?.status]);

  useEffect(() => {
    if (testCmd?.status === "DONE") toast.success("Connection test passed");
    if (testCmd?.status === "ERROR") toast.error(`Connection test failed: ${testCmd.error}`);
  }, [testCmd?.status]);

  // Manual add form - stable state
  const [addForm, setAddForm] = useState({
    name: "", type: "RTSP" as "ONVIF" | "RTSP" | "WEBCAM", ip: "", port: 80,
    onvif_username: "", onvif_password: "", rtsp_url: "", resolution: "1080p", fps: 30,
  });

  // Stable callbacks for form field updates
  const updateAddFormField = useCallback((field: string, value: string) => {
    setAddForm(prev => ({ ...prev, [field]: value }));
  }, []);

  const updateOnvifCredsField = useCallback((field: string, value: string) => {
    setOnvifCreds(prev => ({ ...prev, [field]: value }));
  }, []);

  // An NVR is not a camera: its channels are.
  // The grids this many cameras can use; the remembered one comes back when there are more.
  const gridOffered = sizesFor(GRID_SIZES, flatList.length);
  const gridSize = fittingSize(chosenGrid, gridOffered);
  const onlineCount = flatList.filter(c => liveStatus(c) === "ONLINE").length;

  // Helper: check if a discovered device is already saved
  const isCameraAlreadyAdded = useCallback((dev: DiscoveredDevice) => {
    return cameras.some(c => c.ip === dev.ip || (c.xaddr && c.xaddr === dev.xaddr));
  }, [cameras]);

  // Cleanup timers
  useEffect(() => {
    return () => {
      clearInterval(scanTimerRef.current);
      clearTimeout(scanTimeoutRef.current);
    };
  }, []);

  const scanInProgress = scanCommandId != null && (scanCommandId === "direct-scan" || (scanCommand && scanCommand.status !== "DONE" && scanCommand.status !== "ERROR"));

  const handleScan = async (mode: string = "fast") => {
    // In offline/local mode, scan directly via inference server
    if (isOfflineMode) {
      setShowScanModal(true);
      setDiscoveredDevices([]);
      setScanElapsed(0);
      setScanCommandId("direct-scan"); // marker for "scanning"

      clearInterval(scanTimerRef.current);
      scanTimerRef.current = setInterval(() => setScanElapsed(prev => prev + 1), 1000);

      try {
        const scanUrl = `${API_BASE}/api/onvif/scan`;
        const res = await fetch(scanUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode }),
        });
        const contentType = res.headers.get("content-type") || "";
        if (!contentType.includes("application/json")) {
          const text = await res.text();
          console.error("[Scan] Non-JSON response:", res.status, contentType, text.substring(0, 300));
          throw new Error(
            `Backend returned ${res.status} (${contentType || "no content-type"}). ` +
            `Check that the inference server is running and reachable.`
          );
        }
        const data = await res.json();
        const normalized = (data.found || []).map((dev: any) => ({
          ...dev,
          xaddrs: Array.isArray(dev.xaddrs) ? dev.xaddrs : (dev.xaddr ? [dev.xaddr] : []),
          uuid: dev.uuid || "",
        }));
        setDiscoveredDevices(normalized);
        if (data.found?.length > 0) {
          toast.success(`Found ${data.found.length} ONVIF device(s)`);
        } else {
          toast.info("No ONVIF devices found. Try Deep Scan or add manually.");
        }
        // Store scan info for diagnostics
        setScanDiagnostics(data);
      } catch (err: any) {
        toast.error(`Scan failed: ${err.message}`);
      } finally {
        setScanCommandId(null);
        clearInterval(scanTimerRef.current);
      }
      return;
    }

    // Online mode: use gateway commands
    if (!selectedGatewayId) {
      toast.error("Select a gateway first");
      return;
    }
    if (!showAddModal) setShowScanModal(true);
    setDiscoveredDevices([]);
    setScanCommandId(null);
    setScanElapsed(0);

    clearInterval(scanTimerRef.current);
    scanTimerRef.current = setInterval(() => setScanElapsed(prev => prev + 1), 1000);

    clearTimeout(scanTimeoutRef.current);
    scanTimeoutRef.current = setTimeout(() => {
      clearInterval(scanTimerRef.current);
      if (scanCommandId) {
        setScanCommandId(null);
        toast.info("Scan timed out after 60 seconds");
      }
    }, 60000);

    try {
      const cmd = await createCommand.mutateAsync({
        gateway_id: selectedGatewayId,
        command_type: "ONVIF_DISCOVER",
        params: { timeoutSec: mode === "deep" ? 30 : 10, mode },
      });
      setScanCommandId(cmd.id);
    } catch {
      clearInterval(scanTimerRef.current);
      clearTimeout(scanTimeoutRef.current);
    }
  };

  const handleStopScan = () => {
    setScanCommandId(null);
    clearInterval(scanTimerRef.current);
    clearTimeout(scanTimeoutRef.current);
    toast.info("Scan stopped");
  };

  const handleAddFromDiscovery = (dev: DiscoveredDevice) => {
    setAddingDevice(dev);
    setOnvifCreds({ username: "", password: "" });
    setProfiles([]);
    setSelectedProfile("");
    setRtspUrl("");
    setDeviceServiceUrl("");
    setMediaServiceUrl("");
    setOnvifError(null);
    setLastApiError(null);
    setLastSoapAction("");
    setFetchingProfiles(false);
    setFetchingStreamUri(false);
    setProfileCommandId(null);
    setTestCommandId(null);
  };

  const handleManualOnvifAdd = () => {
    if (!manualOnvifUrl.trim()) return;
    try {
      const url = new URL(manualOnvifUrl.trim());
      const dev: DiscoveredDevice = {
        ip: url.hostname,
        port: parseInt(url.port) || 80,
        xaddr: manualOnvifUrl.trim(),
        xaddrs: [manualOnvifUrl.trim()],
        uuid: "",
        manufacturer: "Manual",
        model: url.hostname,
        authRequired: true,
      };
      handleAddFromDiscovery(dev);
      setManualOnvifUrl("");
    } catch {
      toast.error("Invalid URL. Use format: http://192.168.1.100:80/onvif/device_service");
    }
  };

  const _toDebugBody = (data: any) => {
    try {
      const raw = typeof data === "string" ? data : JSON.stringify(data);
      return raw.slice(0, 500);
    } catch {
      return String(data).slice(0, 500);
    }
  };

  const _setApiDebugError = (title: string, method: string, url: string, status: number, data: any) => {
    const body = _toDebugBody(data);
    setLastApiError({ title, method, url, status, body });
    const detail = data?.detail || data;
    const errorCode = detail?.error || detail?.code;
    if (errorCode === "AUTH_FAILED" || status === 401 || status === 403) return "Authentication failed";
    if (errorCode === "ONVIF_ENDPOINT_NOT_FOUND") return "Device service URL invalid or unreachable";
    if (errorCode === "ROUTE_NOT_FOUND") return "Backend route not found";
    if (errorCode === "RTSP_PROBE_FAILED") return "RTSP probe failed";
    if (errorCode === "MEDIA_SERVICE_NOT_SUPPORTED") return "Media service not supported";
    return `${title} failed: ${status} ${url} → ${body}`;
  };

  const _setStreamUriTimeoutError = (url: string) => {
    const message = `Get Stream URI timed out after ${STREAM_URI_TIMEOUT_MS / 1000}s. Check the ONVIF profile, camera credentials, and that the camera is reachable from the gateway.`;
    setOnvifError(message);
    setLastApiError({ title: "Get Stream URI", method: "POST", url, status: 408, body: message });
    setLastSoapAction("Media.GetStreamUri");
    toast.error(message);
    return message;
  };

  const handleFetchProfiles = async () => {
    if (!addingDevice) return;
    setOnvifError(null);
    setFetchingProfiles(true);
    setProfiles([]);
    setSelectedProfile("");
    setRtspUrl("");

    if (isOfflineMode) {
      try {
        // Step 1: Resolve device service URL via getDeviceInfo
        let resolvedDeviceUrl = deviceServiceUrl;
        if (!resolvedDeviceUrl) {
          const infoUrl = `${API_BASE}/api/onvif/device-info`;
          const infoRes = await fetch(infoUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ip: addingDevice.ip,
              port: addingDevice.port,
              xaddr: addingDevice.xaddr,
              xaddrs: addingDevice.xaddrs || (addingDevice.xaddr ? [addingDevice.xaddr] : []),
              username: onvifCreds.username,
              password: onvifCreds.password,
            }),
          });
          const infoData = await infoRes.json();
          if (!infoRes.ok) {
            const errMsg = _setApiDebugError("Get Device Info", "POST", infoUrl, infoRes.status, infoData);
            setLastSoapAction(infoData?.detail?.lastSoapAction || "GetDeviceInformation");
            setOnvifError(errMsg);
            toast.error(errMsg);
            setFetchingProfiles(false);
            return;
          }
          resolvedDeviceUrl = infoData.deviceServiceUrl;
          setDeviceServiceUrl(resolvedDeviceUrl);
          setMediaServiceUrl(infoData.mediaServiceUrl || "");
          setLastSoapAction(infoData?.diagnostics?.lastSoapAction || "GetCapabilities");
          toast.success(`Connected: ${infoData.manufacturer || ""} ${infoData.model || ""}`);
        }

        // Step 2: Get profiles using resolved URL
        const profilesUrl = `${API_BASE}/api/onvif/profiles`;
        const profRes = await fetch(profilesUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deviceServiceUrl: resolvedDeviceUrl, username: onvifCreds.username, password: onvifCreds.password }),
        });
        const profData = await profRes.json();
        if (!profRes.ok) {
          const errMsg = _setApiDebugError("Get Profiles", "POST", profilesUrl, profRes.status, profData);
          setLastSoapAction(profData?.detail?.lastSoapAction || "Media.GetProfiles");
          setOnvifError(errMsg);
          toast.error(errMsg);
          setFetchingProfiles(false);
          return;
        }
        setLastApiError(null);
        setLastSoapAction(profData?.diagnostics?.lastSoapAction || "Media.GetProfiles");
        setMediaServiceUrl(profData.mediaServiceUrl || "");
        const fetchedProfiles = profData.profiles || [];
        setProfiles(fetchedProfiles);
        if (fetchedProfiles.length > 0) {
          setSelectedProfile(fetchedProfiles[0].token);
          toast.success(`Found ${fetchedProfiles.length} profile(s)`);
        } else {
          setOnvifError("No media profiles found on device");
          toast.warning("No media profiles found");
        }
      } catch (err: any) {
        setOnvifError(err.message);
        toast.error(err.message);
      }
      setFetchingProfiles(false);
      return;
    }
    if (!selectedGatewayId) return;
    try {
      const cmd = await createCommand.mutateAsync({
        gateway_id: selectedGatewayId,
        command_type: "ONVIF_PROFILES",
        params: { xaddr: addingDevice.xaddr, username: onvifCreds.username, password: onvifCreds.password },
      });
      setProfileCommandId(cmd.id);
    } catch {}
    setFetchingProfiles(false);
  };

  const fetchStreamUriNow = async (): Promise<string | null> => {
    if (!addingDevice || !selectedProfile) return null;
    if (isOfflineMode) {
      try {
        const mUrl = mediaServiceUrl || deviceServiceUrl.replace("/device_service", "/media_service");
        const streamUriUrl = `${API_BASE}/api/onvif/stream-uri`;
        const res = await fetch(streamUriUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mediaServiceUrl: mUrl, deviceServiceUrl, username: onvifCreds.username, password: onvifCreds.password, profileToken: selectedProfile }),
        });
        const data = await res.json();
        if (!res.ok) {
          const errMsg = _setApiDebugError("Get Stream URI", "POST", streamUriUrl, res.status, data);
          setLastSoapAction(data?.detail?.lastSoapAction || "Media.GetStreamUri");
          setOnvifError(errMsg);
          toast.error(errMsg);
          return null;
        }
          setLastApiError(null);
          setLastSoapAction(data?.diagnostics?.lastSoapAction || "Media.GetStreamUri");
          const url = data.rtspUrl || "";
          setRtspUrl(url);
          return url || null;
      } catch (err: any) {
        setOnvifError(err.message);
        toast.error(err.message);
        return null;
      }
    }
    if (!selectedGatewayId) return null;
    return await new Promise<string | null>(async (resolve) => {
      let poll: ReturnType<typeof setInterval> | null = null;
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (poll) clearInterval(poll);
        if (timeout) clearTimeout(timeout);
      };
      try {
        const cmd = await createCommand.mutateAsync({
          gateway_id: selectedGatewayId,
          command_type: "ONVIF_STREAM_URI",
          params: { xaddr: addingDevice.xaddr, username: onvifCreds.username, password: onvifCreds.password, profileToken: selectedProfile },
        });
        const commandUrl = `${functionUrl("gateway-api")}/commands/${cmd.id}`;
        timeout = setTimeout(() => {
          cleanup();
          _setStreamUriTimeoutError(commandUrl);
          resolve(null);
        }, STREAM_URI_TIMEOUT_MS);
        poll = setInterval(async () => {
        try {
          const headers = await getAuthHeaders();
          const res = await fetch(commandUrl, { headers });
          const data = await res.json();
          if (data.status === "DONE") {
            const url = (data.result as any)?.rtspUrl || "";
            if (!url) {
              const errMsg = (data.result as any)?.error || "Gateway did not return an RTSP URL";
              setOnvifError(errMsg);
              setLastApiError({ title: "Get Stream URI", method: "GET", url: commandUrl, status: 200, body: _toDebugBody(data.result || data) });
              toast.error(errMsg);
            } else {
              setLastApiError(null);
            }
            setRtspUrl(url);
            cleanup();
            resolve(url || null);
          }
          if (data.status === "ERROR") {
            const errMsg = data.error || "Failed to get stream URI";
            setOnvifError(errMsg);
            setLastApiError({ title: "Get Stream URI", method: "GET", url: commandUrl, status: res.status, body: _toDebugBody(data) });
            toast.error(errMsg);
            cleanup();
            resolve(null);
          }
        } catch (err: any) {
          cleanup();
          setOnvifError(err.message || "Failed to poll stream URI command");
          resolve(null);
        }
        }, 1500);
      } catch (err: any) {
        cleanup();
        setOnvifError(err.message || "Failed to request stream URI");
        resolve(null);
      }
    });
  };

  const handleGetStreamUri = async () => {
    if (!addingDevice || !selectedProfile) return;
    setOnvifError(null);
    setFetchingStreamUri(true);
    await fetchStreamUriNow();
    setFetchingStreamUri(false);
  };

  const handleTestFromDiscovery = async () => {
    if (!rtspUrl) return;
    if (isOfflineMode) {
      try {
        const res = await fetch(`${API_BASE}/api/rtsp/test`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rtsp_url: rtspUrl, timeout: 8 }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || data.error || "Test failed");
        if (data.ok || data.success) toast.success("Connection test passed");
        else toast.error(`Connection test failed: ${data.error || "Unknown error"}`);
      } catch (err: any) { toast.error(err.message); }
      return;
    }
    if (!selectedGatewayId) return;
    try {
      const cmd = await createCommand.mutateAsync({
        gateway_id: selectedGatewayId,
        command_type: "RTSP_TEST",
        params: { rtspUrl, timeoutSec: 8 },
      });
      setTestCommandId(cmd.id);
    } catch {}
  };

  const [confirmingConnection, setConfirmingConnection] = useState(false);
  const [confirmResult, setConfirmResult] = useState<{ ok: boolean; device?: any; error?: string } | null>(null);

  const handleSaveFromDiscovery = async () => {
    if (!addingDevice) return;
    setOnvifError(null);

    const cameraName = addForm.name.trim() || `${addingDevice.manufacturer} ${addingDevice.model}`;

    // Auto-fetch the RTSP stream URI if it hasn't been resolved yet.
    let resolvedRtspUrl = rtspUrl;
    if (!resolvedRtspUrl && selectedProfile) {
      setFetchingStreamUri(true);
      const fetched = await fetchStreamUriNow();
      setFetchingStreamUri(false);
      if (!fetched) {
        return;
      }
      resolvedRtspUrl = fetched;
    }

    // In offline mode, use the new addFromOnvif endpoint
    if (isOfflineMode) {
      setConfirmingConnection(true);
      setConfirmResult(null);
      try {
        const addFromOnvifUrl = `${API_BASE}/api/cameras/add-from-onvif`;
        const res = await fetch(addFromOnvifUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: cameraName,
            deviceServiceUrl: deviceServiceUrl || addingDevice.xaddr,
            mediaServiceUrl: mediaServiceUrl,
            profileToken: selectedProfile,
            rtspUrl: resolvedRtspUrl,
            username: onvifCreds.username,
            password: onvifCreds.password,
            ip: addingDevice.ip,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          const errMsg = _setApiDebugError("Add Camera", "POST", addFromOnvifUrl, res.status, data);
          setLastSoapAction(data?.detail?.lastSoapAction || "Add Camera");
          setOnvifError(errMsg);
          if (res.status === 401 || data?.detail?.error === "AUTH_FAILED") {
            toast.error(errMsg);
          } else if (res.status === 409) {
            toast.warning("Camera already exists");
          } else {
            toast.error(`Failed to add camera: ${errMsg}`);
          }
          setConfirmingConnection(false);
          return;
        }
        setLastApiError(null);
        setLastSoapAction(data?.diagnostics?.lastSoapAction || "GetDeviceInformation");
        toast.success("Camera added successfully");
        setAddingDevice(null);
        setShowAddModal(false);
        setShowScanModal(false);
        setConfirmResult(null);
        // Invalidate camera list
        queryClient.invalidateQueries({ queryKey: ["cameras"] });
      } catch (err: any) {
        setOnvifError(err.message);
        toast.error(`Failed to add camera: ${err.message}`);
      }
      setConfirmingConnection(false);
      return;
    }

    // Online mode: use the existing addCamera hook
    try {
      await addCamera.mutateAsync({
        name: cameraName,
        type: "ONVIF",
        ip: addingDevice.ip,
        port: addingDevice.port,
        onvif_username: onvifCreds.username,
        onvif_password: onvifCreds.password,
        ...(resolvedRtspUrl ? { rtsp_url: resolvedRtspUrl } : {}),
        xaddr: addingDevice.xaddr,
        gateway_id: selectedGatewayId || undefined,
      });
      setAddingDevice(null);
      setShowAddModal(false);
      setShowScanModal(false);
      setConfirmResult(null);
      toast.success("Camera added successfully");
      queryClient.invalidateQueries({ queryKey: ["cameras"] });
    } catch {
      // error already toasted by hook — keep modal open so user can retry
    }
  };

  const handleManualTest = async () => {
    if (isOfflineMode) {
      if (!addForm.rtsp_url) { toast.error("Enter an RTSP URL first"); return; }
      try {
        const res = await fetch(`${API_BASE}/api/rtsp/test`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rtsp_url: addForm.rtsp_url, timeout: 8 }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || data.error || "Test failed");
        if (data.ok || data.success) toast.success("Connection test passed");
        else toast.error(`Connection test failed: ${data.error || "Unknown error"}`);
      } catch (err: any) { toast.error(err.message); }
      return;
    }
    if (!selectedGatewayId) {
      toast.error("No online gateway available for testing");
      return;
    }
    try {
      const cmd = await createCommand.mutateAsync({
        gateway_id: selectedGatewayId,
        command_type: "RTSP_TEST",
        params: { rtspUrl: addForm.rtsp_url, timeoutSec: 8 },
      });
      setTestCommandId(cmd.id);
    } catch {}
  };

  const handleSubmitAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addForm.name.trim()) return;
    await addCamera.mutateAsync(addForm);
    setShowAddModal(false);
    setAddForm({ name: "", type: "RTSP" as "ONVIF" | "RTSP" | "WEBCAM", ip: "", port: 80, onvif_username: "", onvif_password: "", rtsp_url: "", resolution: "1080p", fps: 30 });
  };

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-4xl font-display tracking-wide text-foreground">{t("cameras.title")}</h1>
          <p className="text-muted-foreground text-sm mt-2 tracking-wide" data-testid="cameras-online">{onlineCount} of {flatList.length} cameras online</p>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <button onClick={() => handleScan("fast")} disabled={!isOfflineMode && !selectedGatewayId}
            title={isOfflineMode ? undefined : actionTitle}
            className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors disabled:opacity-50">
            <Search className="w-4 h-4" strokeWidth={1.5} />{t("cameras.autoScan")}
          </button>
          <button onClick={() => (isOfflineMode ? setShowNvrModal(true) : setNvrDevice(devices.find((d) => d.id === selectedGatewayId) ?? null))}
            disabled={!isOfflineMode && !selectedGatewayId}
            title={isOfflineMode ? undefined : actionTitle}
            className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors disabled:opacity-50">
            <Server className="w-4 h-4" strokeWidth={1.5} />Add NVR
          </button>
          <button onClick={() => setShowVms(true)} data-testid="open-vms"
            className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
            <MonitorPlay className="w-4 h-4" strokeWidth={1.5} />Connect to VMS
          </button>
          <button onClick={openLiveGrid}
            className="flex items-center gap-2 px-4 py-2 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors">
            <Grid3x3 className="w-4 h-4" strokeWidth={1.5} />Live View
          </button>
          <button onClick={() => setShowAddModal(true)} className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity">
            <Plus className="w-4 h-4" strokeWidth={1.5} />{t("cameras.addCamera")}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="camera-stats">
        {([
          ["Total cameras", flatList.length, Camera, "text-brand"],
          ["Online", onlineCount, Wifi, "text-success"],
          ["Offline", flatList.length - onlineCount, WifiOff, "text-muted-foreground"],
          ["Gateways", isOfflineMode ? "—" : `${onlineGateways.length} / ${devices.length}`, Router, "text-brand"],
        ] as const).map(([label, value, Icon, tone]) => (
          <div key={label} className="glass-card rounded px-4 py-3 flex items-center gap-3">
            <span className={`flex h-9 w-9 items-center justify-center rounded bg-primary/5 ${tone}`}><Icon className="h-4 w-4" strokeWidth={1.5} /></span>
            <div>
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="text-xl text-foreground tabular-nums">{value}</p>
            </div>
          </div>
        ))}
      </div>

      {!isOfflineMode && onlineGateways.length === 0 && (
        <div className="glass-card rounded p-6 border-warning/20 opacity-0 animate-fade-in">
          <p className="text-sm text-foreground">No online gateways</p>
          <p className="text-xs text-muted-foreground mt-1">Install and pair a Camera Gateway from the <a href="/gateway" className="text-brand hover:underline">Gateway</a> page to enable ONVIF discovery and RTSP testing.</p>
        </div>
      )}

      {/* Scan Modal */}
      {showScanModal && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center" onClick={() => !scanInProgress && setShowScanModal(false)}>
          <div className="glass-card rounded p-8 w-full max-w-2xl max-h-[80vh] overflow-y-auto animate-fade-in" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-6">
              <h3 className="font-display text-2xl text-foreground">ONVIF Discovery</h3>
              <button onClick={() => setShowScanModal(false)} className="text-muted-foreground hover:text-foreground"><X className="w-5 h-5" strokeWidth={1.5} /></button>
            </div>

            {scanInProgress && (
              <div className="mb-6 space-y-3">
                <div className="flex items-center justify-between p-4 rounded bg-primary/5 border border-primary/10">
                  <div className="flex items-center gap-3">
                    <Loader2 className="w-5 h-5 text-primary animate-spin" strokeWidth={1.5} />
                    <div>
                      <span className="text-sm text-foreground">Scanning network… ({scanElapsed}s)</span>
                      <p className="text-xs text-muted-foreground mt-0.5">WS-Discovery multicast + subnet probing on ports 80, 8080, 8899</p>
                    </div>
                  </div>
                  <button onClick={handleStopScan} className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors text-foreground">
                    Stop
                  </button>
                </div>
              </div>
            )}

            {!scanInProgress && discoveredDevices.length === 0 && !addingDevice && (
              <div className="text-center py-6 space-y-4">
                <p className="text-sm text-muted-foreground">
                  {scanDiagnostics
                    ? "No ONVIF devices found. Check that cameras and PC are on the same subnet and ONVIF is enabled."
                    : scanCommand?.status === "ERROR" ? `Error: ${scanCommand.error}` : scanCommand?.status === "DONE"
                    ? "No ONVIF devices found."
                    : isOfflineMode ? "Click Scan to discover ONVIF cameras on your network." : "Waiting for scan to start…"}
                </p>
                {scanDiagnostics?.interfaces && (
                  <div className="text-left max-w-md mx-auto text-xs text-muted-foreground space-y-1">
                    <p className="tracking-widest uppercase">Detected Interfaces:</p>
                    {scanDiagnostics.interfaces.map((i: any, idx: number) => (
                      <p key={idx} className="font-mono">{i.iface}: {i.ip} (mask: {i.netmask})</p>
                    ))}
                    <p className="mt-2">Try <button type="button" onClick={() => handleScan("deep")} className="text-primary underline">Deep Scan</button> to probe all IPs on your subnet.</p>
                  </div>
                )}
                <div className="space-y-3 text-left max-w-md mx-auto">
                  <p className="text-xs text-muted-foreground tracking-widest uppercase">Manual ONVIF Entry</p>
                  <div className="flex gap-2">
                    <input type="text" value={manualOnvifUrl} onChange={e => setManualOnvifUrl(e.target.value)}
                      placeholder="http://192.168.1.100:80/onvif/device_service"
                      className="flex-1 bg-background border border-border rounded px-3 py-2 text-sm text-foreground font-mono focus:border-primary/50 focus:outline-none" />
                    <button onClick={handleManualOnvifAdd} disabled={!manualOnvifUrl.trim()}
                      className="px-3 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">Connect</button>
                  </div>
                </div>
              </div>
            )}

            {/* Discovery add modal */}
            {addingDevice && (
              <div className="mb-6 p-5 border border-primary/20 rounded bg-primary/5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-foreground">{addingDevice.manufacturer} {addingDevice.model}</p>
                    <p className="text-xs text-muted-foreground font-mono">{addingDevice.ip}:{addingDevice.port}</p>
                    {deviceServiceUrl && <p className="text-10 text-success font-mono mt-1">✓ {deviceServiceUrl}</p>}
                  </div>
                  <button onClick={() => setAddingDevice(null)}><X className="w-4 h-4 text-muted-foreground" /></button>
                </div>
                {addingDevice.authRequired && (
                  <div className="grid grid-cols-2 gap-3">
                    <StableInputField label="Username" value={onvifCreds.username} onChange={v => updateOnvifCredsField("username", v)} placeholder="admin" />
                    <StableInputField label="Password" value={onvifCreds.password} onChange={v => updateOnvifCredsField("password", v)} placeholder="••••••" />
                  </div>
                )}
                {onvifError && (() => {
                  const issue = detectOnvifIssue(onvifError);
                  return (
                    <div className="text-xs p-3 rounded border border-destructive/30 bg-destructive/5 text-destructive space-y-2">
                      {issue ? (
                        <>
                          <p className="font-semibold">{issue.title}</p>
                          <p className="text-destructive/90">{issue.hint}</p>
                          <div className="flex gap-2 pt-1">
                            <a href="/gateways" className="px-2 py-1 rounded border border-destructive/40 hover:bg-destructive/10 transition-colors">Open Gateways</a>
                            <a href="https://docs.ayonix.com/gateway/troubleshooting#onvif-wsdl-missing" target="_blank" rel="noreferrer" className="px-2 py-1 rounded border border-destructive/40 hover:bg-destructive/10 transition-colors">Troubleshooting</a>
                          </div>
                        </>
                      ) : (
                        <p>{onvifError}</p>
                      )}
                    </div>
                  );
                })()}
                <div className="flex gap-2 flex-wrap">
                  <button onClick={handleFetchProfiles} disabled={fetchingProfiles || profileCmd?.status === "IN_PROGRESS"}
                    className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors disabled:opacity-50">
                    {fetchingProfiles ? <Loader2 className="w-3 h-3 animate-spin inline mr-1" /> : null}
                    Get Profiles
                  </button>
                  {profiles.length > 0 && (
                    <>
                      <select value={selectedProfile} onChange={e => setSelectedProfile(e.target.value)}
                        className="bg-background border border-border rounded px-2 py-1 text-xs text-foreground">
                        {profiles.map((p: any) => (
                          <option key={p.token} value={p.token}>
                            {p.name}{p.video?.width ? ` (${p.video.width}×${p.video.height})` : ""}{p.encoding ? ` · ${p.encoding}` : ""}
                          </option>
                        ))}
                      </select>
                      <button onClick={handleGetStreamUri} disabled={fetchingStreamUri}
                        className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors disabled:opacity-50">
                        {fetchingStreamUri ? <Loader2 className="w-3 h-3 animate-spin inline mr-1" /> : null}
                        Get Stream URI
                      </button>
                    </>
                  )}
                </div>
                {rtspUrl && (
                  <p className="text-xs text-muted-foreground font-mono break-all">{rtspUrl}</p>
                )}
                {profiles.length > 0 && selectedProfile && (
                  <div className="flex gap-2 pt-2 border-t border-border/30">
                    {rtspUrl && (
                      <button onClick={handleTestFromDiscovery}
                        disabled={testCmd?.status === "IN_PROGRESS" || testCmd?.status === "PENDING"}
                        className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors disabled:opacity-50">
                        {testCmd?.status === "IN_PROGRESS" || testCmd?.status === "PENDING" ? <Loader2 className="w-3 h-3 animate-spin inline mr-1" /> : <Wifi className="w-3 h-3 inline mr-1" />}
                        Test
                      </button>
                    )}
                    <button
                      onClick={handleSaveFromDiscovery}
                      disabled={
                        addCamera.isPending ||
                        confirmingConnection ||
                        fetchingStreamUri ||
                        !onvifCreds.username ||
                        !onvifCreds.password ||
                        !selectedProfile
                      }
                      className="flex-1 flex items-center justify-center gap-2 px-4 py-2 text-xs bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50">
                      {(addCamera.isPending || confirmingConnection || fetchingStreamUri)
                        ? <Loader2 className="w-3 h-3 animate-spin" />
                        : <Plus className="w-3 h-3" />}
                      {confirmingConnection || addCamera.isPending ? "Saving…" : fetchingStreamUri ? "Resolving stream…" : "Add Camera"}
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-3">
              {discoveredDevices.map((r, i) => (
                <div key={`${r.ip}-${r.port}`} className="flex items-center justify-between p-4 border border-border/30 rounded hover:bg-accent/20 transition-colors">
                  <div>
                    <p className="text-sm text-foreground">{r.manufacturer} {r.model}</p>
                    <p className="text-xs text-muted-foreground font-mono">{r.ip}:{r.port}</p>
                    {r.authRequired && <p className="text-10 text-warning mt-1">Auth required</p>}
                  </div>
                  {isCameraAlreadyAdded(r) ? (
                    <span className="px-3 py-1.5 text-xs text-success border border-success/30 rounded">✓ Added</span>
                  ) : (
                    <button onClick={() => handleAddFromDiscovery(r)} className="px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded hover:opacity-90">Add</button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Add Camera Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center" onClick={() => setShowAddModal(false)}>
          <div className="glass-card rounded p-8 w-full max-w-2xl max-h-[85vh] overflow-y-auto animate-fade-in space-y-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="font-display text-2xl text-foreground">{t("cameras.addCamera")}</h3>
              <button type="button" onClick={() => setShowAddModal(false)} className="text-muted-foreground hover:text-foreground"><X className="w-5 h-5" strokeWidth={1.5} /></button>
            </div>

            {/* Type selector */}
            <div>
              <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">Type</label>
              <div className="flex gap-2">
                {(["ONVIF", "RTSP", "WEBCAM"] as const).map(tp => (
                  <button key={tp} type="button" onClick={() => { setAddForm(f => ({ ...f, type: tp })); setAddingDevice(null); setDiscoveredDevices([]); setScanCommandId(null); }}
                    className={`px-4 py-2 text-xs rounded border transition-all ${addForm.type === tp ? "border-primary bg-primary/5 text-primary" : "border-border text-muted-foreground hover:border-primary/30"}`}>
                    {tp}
                  </button>
                ))}
              </div>
            </div>

            {/* ─── ONVIF Flow ─── */}
            {addForm.type === "ONVIF" && (
              <div className="space-y-4">
                {/* Step 1: Scan or Manual */}
                {!addingDevice && (
                  <>
                     <div className="flex items-center gap-3">
                      <button type="button" onClick={() => handleScan("fast")} disabled={(!isOfflineMode && !selectedGatewayId) || !!scanInProgress}
                        className="flex items-center gap-2 px-4 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity disabled:opacity-50">
                        {scanInProgress ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" strokeWidth={1.5} />}
                        {scanInProgress ? "Scanning…" : "Fast Scan"}
                      </button>
                      {!scanInProgress && (
                        <button type="button" onClick={() => handleScan("deep")} disabled={!!scanInProgress}
                          className="flex items-center gap-2 px-4 py-2.5 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors disabled:opacity-50">
                          <Radar className="w-4 h-4" strokeWidth={1.5} />
                          Deep Scan
                        </button>
                      )}
                      {scanInProgress && (
                        <button type="button" onClick={handleStopScan}
                          className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors text-foreground">
                          Stop
                        </button>
                      )}
                      {!isOfflineMode && !selectedGatewayId && (
                        <p className="text-xs text-warning">
                          {scopeDevice ? `${scopeDevice.name} ${t("cameras.gatewayIsOffline")}` : "Select a gateway first (top bar)"}
                        </p>
                      )}
                    </div>

                    {scanInProgress && (
                      <div className="flex items-center gap-3 p-4 rounded bg-primary/5 border border-primary/10">
                        <Loader2 className="w-5 h-5 text-primary animate-spin" strokeWidth={1.5} />
                        <div>
                          <span className="text-sm text-foreground">Scanning network… ({scanElapsed}s)</span>
                          <p className="text-xs text-muted-foreground mt-1">
                            WS-Discovery multicast + subnet probing (192.168.x.1–254) on ports 80, 8080, 8899, 2020
                          </p>
                        </div>
                      </div>
                    )}

                    {!scanInProgress && (scanDiagnostics || scanCommand?.status === "DONE") && discoveredDevices.length === 0 && (
                      <div className="p-4 rounded border border-warning/20 bg-warning/5 space-y-2">
                        <p className="text-sm text-foreground">No ONVIF devices found</p>
                        <ul className="text-xs text-muted-foreground space-y-1 list-disc list-inside">
                          <li>Ensure camera and PC are on the same subnet</li>
                          <li>Verify ONVIF is enabled on the camera</li>
                          <li>Check that multicast is allowed on the network</li>
                          <li>Try adding manually below using the camera's ONVIF URL</li>
                        </ul>
                      </div>
                    )}

                    {/* Manual ONVIF entry */}
                    <div className="border-t border-border/30 pt-4 space-y-3">
                      <p className="text-xs text-muted-foreground tracking-widest uppercase flex items-center gap-2">
                        <Link className="w-3 h-3" strokeWidth={1.5} />
                        Manual ONVIF Entry
                      </p>
                      <p className="text-xs text-muted-foreground">
                        If your camera wasn't discovered, enter its ONVIF URL directly (e.g. <code className="text-foreground">http://192.168.1.100:80/onvif/device_service</code>)
                      </p>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={manualOnvifUrl}
                          onChange={e => setManualOnvifUrl(e.target.value)}
                          placeholder="http://192.168.1.100:80/onvif/device_service"
                          className="flex-1 bg-background border border-border rounded px-4 py-2.5 text-sm text-foreground font-mono focus:border-primary/50 focus:outline-none transition-colors"
                        />
                        <button
                          type="button"
                          onClick={handleManualOnvifAdd}
                          disabled={!manualOnvifUrl.trim()}
                          className="px-4 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity disabled:opacity-50"
                        >
                          Connect
                        </button>
                      </div>
                    </div>

                    {discoveredDevices.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-xs text-muted-foreground tracking-widest uppercase">Discovered Cameras ({discoveredDevices.length})</p>
                        {discoveredDevices.map((dev) => (
                          <div key={`${dev.ip}-${dev.port}`} className="flex items-center justify-between p-4 border border-border/30 rounded hover:bg-accent/20 transition-colors">
                            <div>
                              <p className="text-sm text-foreground">{dev.manufacturer} {dev.model}</p>
                              <p className="text-xs text-muted-foreground font-mono">{dev.ip}:{dev.port}</p>
                              {dev.authRequired && <p className="text-10 text-warning mt-1">Auth required</p>}
                            </div>
                            {isCameraAlreadyAdded(dev) ? (
                              <span className="px-3 py-1.5 text-xs text-success border border-success/30 rounded">✓ Added</span>
                            ) : (
                              <button type="button" onClick={() => handleAddFromDiscovery(dev)}
                                className="px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded hover:opacity-90">
                                Select
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {/* Step 2: Selected device — credentials, profiles, save */}
                {addingDevice && (
                  <div className="space-y-4 p-5 border border-primary/20 rounded bg-primary/5">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm text-foreground font-medium">{addingDevice.manufacturer} {addingDevice.model}</p>
                        <p className="text-xs text-muted-foreground font-mono">{addingDevice.ip}:{addingDevice.port}</p>
                        {deviceServiceUrl && <p className="text-10 text-success font-mono mt-1">✓ {deviceServiceUrl}</p>}
                      </div>
                      <button type="button" onClick={() => setAddingDevice(null)} className="text-muted-foreground hover:text-foreground">
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Camera name */}
                    <StableInputField label="Camera Name" value={addForm.name} onChange={v => updateAddFormField("name", v)}
                      placeholder={`${addingDevice.manufacturer} ${addingDevice.model}`} />

                    {/* Credentials */}
                    <div className="grid grid-cols-2 gap-3">
                      <StableInputField label="Username" value={onvifCreds.username} onChange={v => updateOnvifCredsField("username", v)} placeholder="admin" />
                      <StableInputField label="Password" value={onvifCreds.password} onChange={v => updateOnvifCredsField("password", v)} placeholder="••••••" />
                    </div>

                    {/* Error display */}
                    {onvifError && (() => {
                      const issue = detectOnvifIssue(onvifError);
                      return (
                      <div className="text-xs p-3 rounded border border-destructive/30 bg-destructive/5 text-destructive space-y-2">
                        {issue ? (
                          <>
                            <p className="font-semibold">{issue.title}</p>
                            <p className="text-destructive/90">{issue.hint}</p>
                            <div className="flex gap-2 pt-1">
                              <a href="/gateways" className="px-2 py-1 rounded border border-destructive/40 hover:bg-destructive/10 transition-colors">Open Gateways</a>
                              <a href="https://docs.ayonix.com/gateway/troubleshooting#onvif-wsdl-missing" target="_blank" rel="noreferrer" className="px-2 py-1 rounded border border-destructive/40 hover:bg-destructive/10 transition-colors">Troubleshooting</a>
                            </div>
                          </>
                        ) : (
                          <p>{onvifError}</p>
                        )}
                        {lastApiError && (
                          <div className="space-y-1 text-11">
                            <p className="font-mono break-all">{lastApiError.method} {lastApiError.status} {lastApiError.url}</p>
                            <p className="font-mono break-all">{lastApiError.body}</p>
                            <button
                              type="button"
                              onClick={async () => {
                                const payload = `${lastApiError.title}\n${lastApiError.method} ${lastApiError.url}\nHTTP ${lastApiError.status}\n${lastApiError.body}`;
                                await navigator.clipboard.writeText(payload);
                                toast.success("Debug info copied");
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border text-foreground hover:bg-accent transition-colors"
                            >
                              <Copy className="w-3 h-3" /> Copy Debug
                            </button>
                          </div>
                        )}
                      </div>
                      );
                    })()}

                    <Drawer>
                      <DrawerTrigger asChild>
                        <button type="button" className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors">Diagnostics</button>
                      </DrawerTrigger>
                      <DrawerContent>
                        <DrawerHeader>
                          <DrawerTitle>ONVIF Diagnostics</DrawerTitle>
                          <DrawerDescription>Inspect resolved URLs and last backend/soap state for this camera.</DrawerDescription>
                        </DrawerHeader>
                        <div className="px-4 pb-6 space-y-2 text-xs">
                          <p><span className="text-muted-foreground">IP:</span> <span className="font-mono">{addingDevice.ip}</span></p>
                          <p><span className="text-muted-foreground">UUID:</span> <span className="font-mono">{addingDevice.uuid || "-"}</span></p>
                          <p><span className="text-muted-foreground">XAddrs:</span> <span className="font-mono break-all">{(addingDevice.xaddrs || [addingDevice.xaddr]).join(", ")}</span></p>
                          <p><span className="text-muted-foreground">deviceServiceUrl:</span> <span className="font-mono break-all">{deviceServiceUrl || "-"}</span></p>
                          <p><span className="text-muted-foreground">mediaServiceUrl:</span> <span className="font-mono break-all">{mediaServiceUrl || "-"}</span></p>
                          <p><span className="text-muted-foreground">last SOAP action:</span> <span className="font-mono">{lastSoapAction || "-"}</span></p>
                          <p><span className="text-muted-foreground">last error JSON:</span></p>
                          <pre className="bg-background border border-border rounded p-2 overflow-x-auto whitespace-pre-wrap font-mono">{lastApiError ? JSON.stringify(lastApiError, null, 2) : "{}"}</pre>
                        </div>
                      </DrawerContent>
                    </Drawer>

                    {/* Fetch profiles + stream URI */}
                    <div className="flex gap-2 flex-wrap items-center">
                      <button type="button" onClick={handleFetchProfiles} disabled={fetchingProfiles || profileCmd?.status === "IN_PROGRESS"}
                        className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors disabled:opacity-50">
                        {fetchingProfiles ? <Loader2 className="w-3 h-3 animate-spin inline mr-1" /> : null}
                        Get Profiles
                      </button>
                      {profiles.length > 0 && (
                        <>
                          <div className="relative">
                            <select value={selectedProfile} onChange={e => setSelectedProfile(e.target.value)}
                              className="appearance-none bg-background border border-border rounded px-2 py-1.5 pr-6 text-xs text-foreground">
                              {profiles.map((p: any) => (
                                <option key={p.token} value={p.token}>
                                  {p.name}{p.video?.width ? ` (${p.video.width}×${p.video.height})` : ""}{p.encoding ? ` · ${p.encoding}` : ""}
                                </option>
                              ))}
                            </select>
                            <ChevronDown className="absolute right-1.5 top-1/2 -translate-y-1/2 w-3 h-3 text-muted-foreground pointer-events-none" />
                          </div>
                          <button type="button" onClick={handleGetStreamUri} disabled={fetchingStreamUri}
                            className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors disabled:opacity-50">
                            {fetchingStreamUri ? <Loader2 className="w-3 h-3 animate-spin inline mr-1" /> : null}
                            Get Stream URI
                          </button>
                        </>
                      )}
                    </div>

                    {rtspUrl && (
                      <div className="space-y-2">
                        <p className="text-xs text-muted-foreground font-mono break-all border border-border/30 rounded p-2 bg-background">{rtspUrl}</p>
                        <button type="button" onClick={handleTestFromDiscovery}
                          disabled={testCmd?.status === "IN_PROGRESS" || testCmd?.status === "PENDING"}
                          className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent transition-colors disabled:opacity-50">
                          {testCmd?.status === "IN_PROGRESS" || testCmd?.status === "PENDING" ? <Loader2 className="w-3 h-3 animate-spin inline mr-1" /> : <Wifi className="w-3 h-3 inline mr-1" />}
                          Test Connection
                        </button>
                      </div>
                    )}

                    {/* Sticky footer save button */}
                    <div className="sticky bottom-0 -mx-5 -mb-5 mt-4 px-5 py-3 border-t border-border/30 bg-background/80 backdrop-blur flex gap-2">
                      <button
                        type="button"
                        onClick={() => setAddingDevice(null)}
                        className="px-4 py-2.5 text-sm border border-border rounded hover:bg-accent transition-colors">
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveFromDiscovery}
                        disabled={
                          addCamera.isPending ||
                          confirmingConnection ||
                          fetchingStreamUri ||
                          !onvifCreds.username ||
                          !onvifCreds.password ||
                          profiles.length === 0 ||
                          !selectedProfile
                        }
                        className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity disabled:opacity-50">
                        {(addCamera.isPending || confirmingConnection || fetchingStreamUri)
                          ? <Loader2 className="w-4 h-4 animate-spin" />
                          : <Plus className="w-4 h-4" />}
                        {confirmingConnection || addCamera.isPending
                          ? "Saving…"
                          : fetchingStreamUri
                          ? "Resolving stream…"
                          : "Add Camera"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ─── WEBCAM ─── */}
            {addForm.type === "WEBCAM" && (
              <form onSubmit={handleSubmitAdd} className="space-y-5">
                <StableInputField label="Camera Name" value={addForm.name} onChange={v => updateAddFormField("name", v)} placeholder="e.g., USB Webcam" />
                <div className="p-4 rounded border border-border/30 bg-accent/10 space-y-2">
                  <p className="text-sm text-foreground">Webcam</p>
                  <p className="text-xs text-muted-foreground">This camera will use the browser's MediaDevices API to capture video from a connected USB or built-in webcam.</p>
                </div>
                <button type="submit" disabled={addCamera.isPending || !addForm.name.trim()}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity disabled:opacity-50">
                  {addCamera.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  Save Camera
                </button>
              </form>
            )}

            {/* ─── RTSP ─── */}
            {addForm.type === "RTSP" && (
              <form onSubmit={handleSubmitAdd} className="space-y-5">
                <StableInputField label="Camera Name" value={addForm.name} onChange={v => updateAddFormField("name", v)} placeholder="e.g., Entrance A" />
                <StableInputField label="RTSP URL" value={addForm.rtsp_url} onChange={v => updateAddFormField("rtsp_url", v)} placeholder="rtsp://192.168.1.100:554/stream1" />
                <div className="flex gap-3 pt-2">
                  <button type="button" onClick={handleManualTest}
                    disabled={!selectedGatewayId || testCmd?.status === "IN_PROGRESS" || testCmd?.status === "PENDING"}
                    className="flex items-center gap-2 px-4 py-2.5 text-sm border border-border text-foreground rounded hover:bg-accent transition-colors disabled:opacity-50">
                    {testCmd?.status === "IN_PROGRESS" || testCmd?.status === "PENDING" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wifi className="w-4 h-4" />}
                    Test Connection
                  </button>
                  <button type="submit" disabled={addCamera.isPending || !addForm.name.trim()}
                    className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity disabled:opacity-50">
                    {addCamera.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                    Save Camera
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Preview panel */}
      {selectedCamera && (() => {
        const cam = cameras.find(c => c.id === selectedCamera);
        if (!cam) return null;
        return (
          <CameraPreview
            cam={cam}
            onClose={() => setSelectedCamera(null)}
            onDelete={() => { if (confirm("Delete this camera?")) deleteCamera.mutate(cam.id); setSelectedCamera(null); }}
            t={t}
            enrolFor={enrolFor}
          />
        );
      })()}

      {isLoading && (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-6 h-6 text-muted-foreground animate-spin" />
        </div>
      )}

      {!isLoading && cameras.length === 0 && (
        <div className="glass-card rounded p-12 text-center opacity-0 animate-fade-in">
          <Camera className="w-12 h-12 text-muted-foreground/30 mx-auto mb-4" strokeWidth={1} />
          <p className="text-sm text-muted-foreground">No cameras configured yet.</p>
          <p className="text-xs text-muted-foreground/60 mt-1">Use "Auto Scan" to discover ONVIF devices or add one manually.</p>
        </div>
      )}

      {!isLoading && cameras.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3" data-testid="camera-filters">
            <div className="relative min-w-[200px] flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.5} />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search cameras by name or IP"
                aria-label="Search cameras" data-testid="camera-search"
                className="w-full rounded border border-border bg-background py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none" />
            </div>
            {!isOfflineMode && (
              <div className="relative">
                <select value={gatewayScope} onChange={e => setGatewayChoice(e.target.value)} aria-label={t("cameras.gateway")}
                  className="appearance-none bg-background border border-border rounded px-3 py-2 pr-8 text-sm text-foreground focus:border-primary/50 focus:outline-none">
                  <option value="">{t("cameras.allGateways")}</option>
                  {scopeChoices.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.id === SERVER_SECTION ? t("cameras.serverCameras") : s.online ? s.name : `${s.name} (${t("cameras.offline")})`}
                    </option>
                  ))}
                </select>
                <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
              </div>
            )}
            <div className="relative">
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)} aria-label="Status" data-testid="camera-status-filter"
                className="appearance-none bg-background border border-border rounded px-3 py-2 pr-8 text-sm text-foreground focus:border-primary/50 focus:outline-none">
                <option value="all">All statuses</option>
                <option value="online">Online</option>
                <option value="offline">Offline</option>
              </select>
              <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-3">
              <span id="camera-grouping-label" className="text-xs text-muted-foreground">{t("cameras.groupBy")}</span>
              <div role="group" aria-labelledby="camera-grouping-label" className="inline-flex rounded border border-border p-0.5">
                {([
                  ["cameras", LayoutGrid, t("cameras.byCamera")],
                  ["gateways", Network, t("cameras.byGateway")],
                ] as const).map(([value, Icon, label]) => (
                  <button key={value} type="button" aria-pressed={grouping === value} onClick={() => setGrouping(value)}
                    className={`flex items-center gap-1.5 rounded px-3 py-1.5 text-xs transition-colors ${
                      grouping === value ? "bg-primary/10 text-brand" : "text-muted-foreground hover:text-foreground"}`}>
                    <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />{label}
                  </button>
                ))}
              </div>
              {gridOffered.length > 1 && (
                <>
                  <span id="camera-grid-label" className="text-xs text-muted-foreground">Grid size</span>
                  <GridSizePicker offered={gridOffered} value={gridSize} onChange={setGridSize} labelledBy="camera-grid-label" testId="camera-grid-size" />
                </>
              )}
            </div>
          </div>

          {grouping === "gateways" ? (
            shownSections.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No cameras match.</p>
            ) : shownSections.map((section) => (
              <DeviceSectionCard key={section.id} section={section} thumbs={thumbs} t={t}
                collapsed={collapsed.has(section.id)} onToggle={() => toggleCollapsed(section.id)}
                isCollapsed={(id) => collapsed.has(id)} onToggleNvr={toggleCollapsed}
                onSelect={setSelectedCamera} gridSize={gridSize} />
            ))
          ) : shownList.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{filtering ? "No cameras match." : t("cameras.noCamerasOnDevice")}</p>
          ) : (
            <div className={`grid gap-4 ${flatList.length === 1 ? "max-w-3xl" : ""}`} style={gridStyle(gridSize)} data-testid="camera-grid">
              {shownList.map((cam, i) => (
                <CameraTile key={cam.id} cam={cam} thumb={thumbs[cam.id]} t={t} delayMs={Math.min(i, 12) * 60}
                  manager={managerOf.get(cam.id)} onClick={() => setSelectedCamera(cam.id)} compact={gridSize >= COMPACT_FROM} />
              ))}
            </div>
          )}
        </div>
      )}

      {!isLoading && (
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border/40 pt-4 text-xs text-muted-foreground" data-testid="camera-status-bar">
          <span>{flatList.length} camera{flatList.length === 1 ? "" : "s"}{isOfflineMode ? "" : ` · ${devices.length} gateway${devices.length === 1 ? "" : "s"}`}</span>
          <span className="flex flex-wrap items-center gap-4">
            {FACE_STEPS.map(({ key, label, Icon }) => (
              <span key={key} className="flex items-center gap-1.5"><Icon className="h-3.5 w-3.5 text-brand" strokeWidth={1.75} />{label}</span>
            ))}
          </span>
        </footer>
      )}

      <VmsConnectDialog open={showVms} onOpenChange={setShowVms} tenantId={currentTenant?.id ?? ""}
        devices={onlineGateways.map((g) => ({ id: g.id, name: g.name }))} defaultDeviceId={selectedGatewayId} />

      {showLiveGrid && (
        <LiveGrid cameras={scopedCameras} onClose={closeLiveGrid} />
      )}
      {!isOfflineMode && nvrDevice && <AddNvrDialog device={nvrDevice} onClose={() => setNvrDevice(null)} />}
      {showNvrModal && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center" onClick={() => setShowNvrModal(false)}>
          <div className="glass-card rounded p-8 w-full max-w-lg animate-fade-in space-y-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="font-display text-2xl text-foreground">Add NVR</h3>
              <button type="button" onClick={() => setShowNvrModal(false)} className="text-muted-foreground hover:text-foreground"><X className="w-5 h-5" strokeWidth={1.5} /></button>
            </div>
            <p className="text-xs text-muted-foreground">
              Connect a Hikvision, Dahua, or generic ONVIF NVR. All channels will be enumerated and registered automatically.
            </p>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">Vendor</label>
                <div className="flex gap-2">
                  {(["hikvision", "dahua", "onvif"] as const).map(v => (
                    <button key={v} type="button" onClick={() => updateNvrField("vendor", v)}
                      className={`px-3 py-1.5 text-xs rounded border transition-all ${nvrForm.vendor === v ? "border-primary bg-primary/5 text-primary" : "border-border text-muted-foreground hover:border-primary/30"}`}>
                      {v}
                    </button>
                  ))}
                </div>
              </div>
              <StableInputField label="Display Name" value={nvrForm.name} onChange={v => updateNvrField("name", v)} placeholder="e.g., Main Building NVR" />
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <StableInputField label="IP Address" value={nvrForm.ip} onChange={v => updateNvrField("ip", v)} placeholder="192.168.1.64" />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground tracking-widest uppercase block mb-2">Port</label>
                  <input type="number" value={nvrForm.port} onChange={e => updateNvrField("port", parseInt(e.target.value) || 80)}
                    className="w-full bg-background border border-border rounded px-3 py-2 text-sm text-foreground focus:border-primary/50 focus:outline-none" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <StableInputField label="Username" value={nvrForm.username} onChange={v => updateNvrField("username", v)} placeholder="admin" />
                <StableInputField label="Password" value={nvrForm.password} onChange={v => updateNvrField("password", v)} placeholder="••••••" />
              </div>
            </div>
            <button type="button" onClick={handleAddNvr}
              disabled={!!nvrCommandId && nvrCmd?.status !== "DONE" && nvrCmd?.status !== "ERROR"}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity disabled:opacity-50">
              {nvrCommandId && nvrCmd?.status !== "DONE" && nvrCmd?.status !== "ERROR" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Server className="w-4 h-4" />}
              Enumerate & Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default Cameras;
